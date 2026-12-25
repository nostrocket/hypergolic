import CryptoKit
import Foundation

/// One selected transport feeds the native route registry and the scoped EVENT/OK path.
final class NeighborLinks: @unchecked Sendable {
  static let shared = NeighborLinks()
  private let lan = NeighborLan.shared
  private let lock = NSLock()
  private var bluetooth = false
  private var owner = ""
  private var observer: NeighborLan.Emit?

  private init() {
    lan.observe { [weak self] name, payload in self?.emit(name, payload, bluetooth: false) }
  }

  private func state(_ original: [String: String], bluetooth: Bool) -> [String: String] {
    guard !bluetooth else { return original }
    var result = original
    result["transport"] = "wifi"
    if original["phase"] == "connected", let session = original["session"] {
      result["peerKey"] = SHA256.hash(data: Data(("neighbor-lan|" + session).utf8)).map { String(format: "%02x", $0) }.joined()
    }
    return result
  }

  private func emit(_ name: String, _ payload: [String: String], bluetooth: Bool) {
    var data = payload
    if name == "onNeighborState" { data = state(payload, bluetooth: bluetooth) }
    if name == "onNeighborPacket", !bluetooth {
      guard let text = payload["packet"], let input = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any],
            input.count == 2, input.first as? String == "EVENT",
            let bytes = try? JSONSerialization.data(withJSONObject: ["EVENT", "nearby", "neighborhood", input[1]] as [Any]) else { return }
      data["packet"] = String(decoding: bytes, as: UTF8.self)
    }
    let callback: NeighborLan.Emit? = lock.withLock {
      guard self.bluetooth == bluetooth else { return nil }
      if name == "onNeighborState" {
        let live: NativeNeighborRoutes.Link?
        if data["phase"] == "connected", let session = data["session"], let peerKey = data["peerKey"] {
          live = .init(user: owner, session: session, peerKey: peerKey, lan: !bluetooth)
        } else { live = nil }
        NativeNeighborRoutes.shared.updateLink(live)
      }
      return observer
    }
    callback?(name, data)
  }

  private func onMain<T: Sendable>(_ action: @MainActor @Sendable () throws -> T) rethrows -> T {
    if Thread.isMainThread { return try MainActor.assumeIsolated { try action() } }
    return try DispatchQueue.main.sync { try action() }
  }
  @MainActor func deleteIdentity(_ account: String) throws {
    guard NativeOutboxPlan.hex(account, 64) else { throw NativeOutboxPlan.Failure.invalid }
    if lock.withLock({ owner == account }) { close() }
    try NeighborBleIdentity.remove(account)
  }

  func observe(_ callback: NeighborLan.Emit?) { lock.withLock { observer = callback } }
  private var usingBluetooth: Bool { lock.withLock { bluetooth } }

  @MainActor func startBluetooth(account: String, fips: Bool = false) throws {
    guard NativeOutboxPlan.hex(account, 64) else { throw NativeOutboxPlan.Failure.invalid }
    guard status()["phase"] == "idle" else { throw NeighborLan.Failure("End the current connection before starting another.") }
    lock.withLock { bluetooth = true; owner = account }
    NeighborBluetooth.shared.emit = { [weak self] name, payload in self?.emit(name, payload, bluetooth: true) }
    try NeighborBluetooth.shared.start(account: account, fips: fips)
  }

  @MainActor func join(_ invite: String, account: String) throws {
    guard NativeOutboxPlan.hex(account, 64) else { throw NativeOutboxPlan.Failure.invalid }
    if usingBluetooth { NeighborBluetooth.shared.close() }
    lock.withLock { bluetooth = false; owner = account }
    try lan.join(invite)
  }

  @MainActor func approve(_ session: String, code: String) throws {
    guard usingBluetooth else { throw NeighborLan.Failure("Compare this invitation on the hosting phone.") }
    try NeighborBluetooth.shared.approve(session, code: code)
  }

  func close() {
    NativeNeighborRoutes.shared.clearHistory()
    if usingBluetooth { onMain { NeighborBluetooth.shared.close() } } else { lan.close() }
  }

  @MainActor func closeSession(_ session: String) {
    guard !session.isEmpty, status()["session"] == session else { return }
    close()
  }

  func status() -> [String: String] {
    usingBluetooth ? onMain { NeighborBluetooth.shared.status() } : state(lan.status(), bluetooth: false)
  }

  /// Only a successful handoff registers a callback. The transport resolves it once on ACK, close or timeout.
  @MainActor func enqueue(_ route: NativeNeighborRoutes.Binding, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    guard NativeNeighborRoutes.shared.current(route) else { return false }
    if route.link.lan { return lan.enqueue(route.link.session, event: event, frame: frame, acknowledged: acknowledged) }
    return NeighborBluetooth.shared.enqueue(route, event: event, frame: frame, acknowledged: acknowledged)
  }

  @MainActor func reportPublished(_ route: NativeNeighborRoutes.Binding, frame: String) -> Bool {
    guard let payload = try? JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [Any], payload.count == 2,
          payload.first as? String == "EVENT", let signed = payload[1] as? [String: Any],
          let canonical = try? JSONSerialization.data(withJSONObject: signed, options: .sortedKeys) else { return false }
    // Link-state updates take this lock before updating routes. Release it before claiming the notification.
    let (selected, callback) = lock.withLock { (bluetooth == !route.link.lan, observer) }
    guard selected else { return false }
    let notice = ["session": route.link.session, "peerKey": route.link.peerKey, "user": route.link.user,
                  "wireKey": route.row.wireKey, "scope": route.mode, "event": String(decoding: canonical, as: UTF8.self)]
    return NativeNeighborRoutes.shared.withCurrent(route) { callback?("onNeighborPublished", notice) }
  }

  func update(_ session: String, wire: String, event: String) async throws -> Bool {
    guard usingBluetooth else { throw NativeOutboxPlan.Failure.revoked }
    return try await NeighborBluetooth.shared.update(session, wire: wire, event: event)
  }
  func acknowledge(_ session: String, wireKey: String, scope: String, event: String) async throws {
    if usingBluetooth { try await NeighborBluetooth.shared.acknowledge(session, wireKey: wireKey, scope: scope, event: event) }
    else {
      guard wireKey == "nearby", scope == "neighborhood" else { throw NativeOutboxPlan.Failure.invalid }
      try await lan.acknowledge(session, event: event)
    }
  }

  @MainActor func control(_ session: String, payload: String) throws {
    guard usingBluetooth else { throw NativeOutboxPlan.Failure.invalid }
    try NeighborBluetooth.shared.control(session, payload: payload)
  }

  @MainActor func forward(_ session: String, wireKey: String, scope: String, event: String) throws {
    guard usingBluetooth else { throw NativeOutboxPlan.Failure.invalid }
    try NeighborBluetooth.shared.forward(session, wireKey: wireKey, scope: scope, event: event)
  }
}
