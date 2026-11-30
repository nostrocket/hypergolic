import Foundation

/// One selected transport feeds the existing Outbox session lookup and receipt path.
final class NeighborLinks: @unchecked Sendable {
  static let shared = NeighborLinks()
  private let lan = NeighborLan.shared
  private let lock = NSLock()
  private var bluetooth = false
  private var observer: NeighborLan.Emit?

  private init() {
    lan.observe { [weak self] name, payload in self?.emit(name, payload, bluetooth: false) }
  }

  private func emit(_ name: String, _ payload: [String: String], bluetooth: Bool) {
    let callback = lock.withLock { self.bluetooth == bluetooth ? observer : nil }
    callback?(name, payload)
  }

  private func onMain<T: Sendable>(_ action: @MainActor @Sendable () throws -> T) rethrows -> T {
    if Thread.isMainThread { return try MainActor.assumeIsolated { try action() } }
    return try DispatchQueue.main.sync { try action() }
  }

  func observe(_ callback: NeighborLan.Emit?) { lock.withLock { observer = callback } }
  private var usingBluetooth: Bool { lock.withLock { bluetooth } }

  @MainActor func startBluetooth() throws {
    if !usingBluetooth, lan.status()["phase"] != "idle" { lan.close() }
    lock.withLock { bluetooth = true }
    NeighborBluetooth.shared.emit = { [weak self] name, payload in self?.emit(name, payload, bluetooth: true) }
    try NeighborBluetooth.shared.start()
  }

  @MainActor func join(_ invite: String) throws {
    if usingBluetooth { NeighborBluetooth.shared.close() }
    lock.withLock { bluetooth = false }
    try lan.join(invite)
  }

  @MainActor func approve() throws {
    guard usingBluetooth else { throw NeighborLan.Failure("Compare this invitation on the hosting phone.") }
    try NeighborBluetooth.shared.approve()
  }

  func close() {
    if usingBluetooth { onMain { NeighborBluetooth.shared.close() } } else { lan.close() }
  }

  func status() -> [String: String] {
    usingBluetooth ? onMain { NeighborBluetooth.shared.status() } : lan.status()
  }

  func connectedSession() -> String? {
    usingBluetooth ? onMain { NeighborBluetooth.shared.connectedSession() } : lan.connectedSession()
  }

  func enqueue(_ id: String, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    if usingBluetooth { return onMain { NeighborBluetooth.shared.enqueue(id, event: event, frame: frame, acknowledged: acknowledged) } }
    return lan.enqueue(id, event: event, frame: frame, acknowledged: acknowledged)
  }

  func acknowledge(_ id: String, event: String) async throws {
    if usingBluetooth { try await NeighborBluetooth.shared.acknowledge(id, event: event) }
    else { try await lan.acknowledge(id, event: event) }
  }
}
