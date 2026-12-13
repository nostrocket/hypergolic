import Foundation

// Only the system link is simulated. NeighborLinks, routing, approval and the receipt owner are production.
final class NeighborLan: @unchecked Sendable {
  struct Failure: Error { init(_ message: String) {} }
  typealias Emit = @Sendable (String, [String: String]) -> Void
  struct Delivery: Sendable {
    let session, event, frame: String
    let acknowledge: @Sendable (Bool) -> Void
  }

  static let shared = NeighborLan()
  let packets = AsyncStream<Delivery>.makeStream(bufferingPolicy: .bufferingOldest(2))
  private let lock = NSLock()
  private var observer: Emit?
  private var session = ""
  private var count = 0
  var handoffs: Int { lock.withLock { count } }

  func observe(_ callback: Emit?) { lock.withLock { observer = callback } }
  func join(_ invite: String) throws {
    let callback = lock.withLock { session = invite; return observer }
    callback?("onNeighborState", ["phase": "connected", "session": invite])
  }
  func close() {
    let callback = lock.withLock { session = ""; return observer }
    callback?("onNeighborState", ["phase": "idle"])
  }
  func status() -> [String: String] {
    lock.withLock { session.isEmpty ? ["phase": "idle"] : ["phase": "connected", "session": session] }
  }
  func enqueue(_ routeSession: String, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    lock.withLock {
      guard !session.isEmpty, routeSession == session else { return false }
      count += 1
      packets.continuation.yield(Delivery(session: session, event: event, frame: frame, acknowledge: acknowledged))
      return true
    }
  }
  func acknowledge(_ id: String, event: String) async throws { preconditionFailure("No inbound publication") }
}

@MainActor struct NeighborBleIdentity {
  static func remove(_ account: String) throws { preconditionFailure("No Bluetooth identity") }
}

@MainActor final class NeighborBluetooth {
  static let shared = NeighborBluetooth()
  var emit: NeighborLan.Emit?
  func start(account: String, fips: Bool) throws { preconditionFailure("The controlled peer uses LAN") }
  func approve(_ session: String, code: String) throws { preconditionFailure("No Bluetooth link") }
  func close() { preconditionFailure("No Bluetooth link") }
  func status() -> [String: String] { preconditionFailure("No Bluetooth link") }
  func enqueue(_ route: NativeNeighborRoutes.Binding, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool { preconditionFailure("No Bluetooth link") }
  func update(_ session: String, wire: String, event: String) async throws -> Bool { preconditionFailure("No Bluetooth link") }
  func acknowledge(_ session: String, wireKey: String, scope: String, event: String) throws { preconditionFailure("No Bluetooth link") }
  func control(_ session: String, payload: String) throws { preconditionFailure("No Bluetooth link") }
  func forward(_ session: String, wireKey: String, scope: String, event: String) throws { preconditionFailure("No Bluetooth link") }
}

#if canImport(UIKit)
// No signer prompt is installed by the harness.
enum NativeSigningSourceFacade {
  static func promptingToken(kind: String) -> String? { nil }
}
#endif
