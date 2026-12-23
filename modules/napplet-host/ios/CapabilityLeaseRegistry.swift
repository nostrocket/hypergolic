import Foundation

/// Synchronous native authority. All mutable state is protected by the same lock;
/// no UIKit/WebKit reference or user key is stored here.
final class CapabilityLeaseRegistry: @unchecked Sendable {
  static let maxBytes = 2 * 1024 * 1024
  private static let maxWaiting = 16
  private static let maxWaitingPerSession = 8
  private static let maxPending = 8
  private static let maxPerSession = 4
  /// Places in each shared limit that only the focused generation can use, even while none is focused.
  private static let focusedPending = 2
  private static let focusedWaiting = 4
  private struct Session { var sequence: UInt64 = 0 }
  private struct Request {
    let generation: String
    let snapshot: String
    let admitted: ContinuousClock.Instant
    var expires: ContinuousClock.Instant
    var claimed = false
  }
  private struct Waiting {
    let token: String
    let request: Request
    let bytes: Int
  }
  private let lock = NSLock()
  private let now: @Sendable () -> ContinuousClock.Instant
  private var sessions: [String: Session] = [:]
  private var requests: [String: Request] = [:]
  private var waiting: [Waiting] = []
  private var foreground = true
  private var focused: String?
  private var backgroundRevision: UInt64 = 0
  func pollRevision() -> UInt64 { lock.withLock { backgroundRevision } }
  func pollInterrupted(_ generation: String, revision: UInt64) -> Bool {
    lock.withLock { sessions[generation] != nil && (!foreground || revision != backgroundRevision) }
  }

  /// Background permanently invalidates pending work, retaining loaded sessions and replay counters.
  func setForeground(_ value: Bool) -> [String] {
    lock.withLock {
      if foreground && !value { backgroundRevision &+= 1 }
      foreground = value
      guard !value else { return [] }
      let revoked = Array(requests.keys) + waiting.map(\.token)
      requests.removeAll()
      waiting.removeAll()
      return revoked
    }
  }

  init(now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }) {
    self.now = now
  }
  func register(_ generation: String) -> Bool {
    lock.withLock {
      guard generation.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil,
        sessions[generation] == nil, sessions.count < 64 else { return false }
      sessions[generation] = Session()
      return true
    }
  }
  /// Focus changes only the order and share of capacity. It never grants a capability.
  func focus(_ generation: String, active: Bool) {
    lock.withLock {
      if active, sessions[generation] != nil { focused = generation }
      else if !active, focused == generation { focused = nil }
    }
  }
  func sessionActive(_ generation: String) -> Bool { lock.withLock { sessions[generation] != nil } }
  func revoke(_ generation: String) {
    lock.withLock {
      sessions.removeValue(forKey: generation)
      if focused == generation { focused = nil }
      requests = requests.filter { $0.value.generation != generation }
      waiting.removeAll { $0.request.generation == generation }
    }
  }
  /// Consumes the next transport sequence without creating an ordinary 25-second lease.
  /// Approval and ordinary capability requests share this exact replay boundary.
  func consumeSequence(_ generation: String, sequence: UInt64) -> Bool {
    lock.withLock { consumeSequenceLocked(generation, sequence: sequence) }
  }
  /// Snapshot is complete JSON constructed by the host from native registration and the original serialized request.
  func admit(_ generation: String, sequence: UInt64, snapshot: String, userSelection: Bool = false) -> String? {
    lock.withLock {
      prune()
      guard consumeSequenceLocked(generation, sequence: sequence) else { return nil }
      guard foreground, snapshot.utf8.count <= Self.maxBytes, canAdmit(generation) else { return nil }
      let token = UUID().uuidString.lowercased()
      let admitted = now()
      requests[token] = Request(generation: generation, snapshot: snapshot, admitted: admitted, expires: admitted.advanced(by: .seconds(userSelection ? 120 : 25)))
      return token
    }
  }
  /// A waiting ID cannot be taken or authorize an effect before promotion.
  func enqueue(_ generation: String, sequence: UInt64, snapshot: String) -> String? {
    lock.withLock {
      prune()
      guard consumeSequenceLocked(generation, sequence: sequence), foreground,
        hasRoom(waiting.map(\.request.generation), generation, limit: Self.maxWaiting,
          reserved: Self.focusedWaiting, perSession: Self.maxWaitingPerSession) else { return nil }
      let bytes = snapshot.utf8.count
      // Bytes held by background work cannot refuse the focused generation.
      let held = waiting.filter { generation != focused || $0.request.generation == generation }.reduce(0) { $0 + $1.bytes }
      guard bytes <= Self.maxBytes - held else { return nil }
      let token = UUID().uuidString.lowercased()
      let admitted = now()
      let request = Request(generation: generation, snapshot: snapshot, admitted: admitted, expires: admitted.advanced(by: .seconds(25)))
      waiting.append(Waiting(token: token, request: request, bytes: bytes))
      return token
    }
  }
  func promote() -> [String] {
    lock.withLock {
      prune()
      guard foreground else { return [] }
      var promoted: [String] = []
      // The focused generation goes first. Each generation keeps its own arrival order.
      for own in [true, false] {
        for entry in waiting where (entry.request.generation == focused) == own && canAdmit(entry.request.generation) {
          requests[entry.token] = entry.request
          promoted.append(entry.token)
        }
      }
      waiting.removeAll { requests[$0.token] != nil }
      return promoted
    }
  }
  func retained(_ token: String) -> Bool {
    lock.withLock {
      prune()
      return requests[token] != nil || waiting.contains { $0.token == token }
    }
  }
  private func canAdmit(_ generation: String) -> Bool {
    hasRoom(requests.values.map(\.generation), generation, limit: Self.maxPending,
      reserved: Self.focusedPending, perSession: Self.maxPerSession)
  }
  private func hasRoom(_ held: [String], _ generation: String, limit: Int, reserved: Int, perSession: Int) -> Bool {
    guard held.count < limit, held.filter({ $0 == generation }).count < perSession else { return false }
    return generation == focused || held.filter({ $0 != focused }).count < limit - reserved
  }
  private func consumeSequenceLocked(_ generation: String, sequence: UInt64) -> Bool {
    guard var session = sessions[generation], sequence > 0,
      sequence <= 9_007_199_254_740_991, sequence == session.sequence + 1 else { return false }
    // Overload consumes its transport sequence; a dropped request cannot become a later replay.
    session.sequence = sequence
    sessions[generation] = session
    return true
  }
  func take(_ token: String) -> String? {
    lock.withLock {
      prune()
      guard var request = requests[token], !request.claimed, sessions[request.generation] != nil else { return nil }
      request.claimed = true
      requests[token] = request
      return request.snapshot
    }
  }
  func isActive(_ token: String) -> Bool {
    lock.withLock {
      prune()
      guard let request = requests[token] else { return false }
      return request.claimed && sessions[request.generation] != nil
    }
  }
  /// An authenticated signed-update source can use the fixed private-transfer budget.
  func extendNeighborResource(_ token: String, address: String, hash: String) -> Bool {
    lock.withLock {
      prune()
      guard var request = requests[token], request.claimed, foreground,
            sessions[request.generation] != nil, Self.permitsResource(request.snapshot, address: address, hash: hash) else { return false }
      request.expires = request.admitted.advanced(by: .seconds(310))
      requests[token] = request
      return true
    }
  }

  private static func permitsResource(_ snapshot: String, address: String, hash: String) -> Bool {
    func hex(_ text: String) -> Bool { text.utf8.count == 64 && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
    guard address.hasPrefix("neighborhood://"), hex(String(address.dropFirst(15))), hex(hash),
          let envelope = (try? JSONSerialization.jsonObject(with: Data(snapshot.utf8))) as? [String: Any],
          let registration = envelope["registration"] as? [String: Any], registration["fixture"] as? String == "published",
          let domains = registration["domains"] as? [String], domains.contains("resource"), domains.contains("neighbor"),
          let raw = envelope["request"] as? String, let body = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { return false }
    let urls: [String]
    switch body["type"] as? String {
    case "resource.bytes": guard let url = body["url"] as? String else { return false }; urls = [url]
    case "resource.bytesMany":
      if let requests = body["requests"] as? [[String: Any]] { urls = requests.compactMap { $0["url"] as? String } }
      else if let list = body["urls"] as? [String] { urls = list } else { return false }
    default: return false
    }
    return urls.count <= 8 && urls.contains { url in
      guard url.utf8.count <= 8192, !url.contains("#"), let q = url.firstIndex(of: "?") else { return false }
      let path = String(url[..<q]), bare = "blossom:" + hash
      let file = path.hasPrefix(bare + ".") ? String(path.dropFirst(bare.count + 1)) : ""
      let extensionOK = (1...12).contains(file.utf8.count) && file.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) }
      guard path == "blossom:sha256:" + hash || path == bare || extensionOK else { return false }
      return url[url.index(after: q)...].split(separator: "&").contains { item in
        let field = item.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        return field.count == 2 && String(field[0]).removingPercentEncoding == "xs" && String(field[1]).removingPercentEncoding == address
      }
    }
  }

  func remaining(_ token: String) -> Duration? {
    lock.withLock {
      prune()
      return requests[token].map { now().duration(to: $0.expires) }
    }
  }
  /// Read-only native borrowing after the one-use claim; this never grants or extends a lease.
  func borrowedSnapshot(_ token: String) -> String? {
    lock.withLock {
      prune()
      guard let request = requests[token], request.claimed, sessions[request.generation] != nil else { return nil }
      return request.snapshot
    }
  }
  /// Consumes exactly this request. Delivery must still recheck its generation on the main actor.
  func finish(_ token: String) -> Bool {
    lock.withLock {
      prune()
      guard let request = requests.removeValue(forKey: token) else { return false }
      return request.claimed && sessions[request.generation] != nil
    }
  }
  private func prune() {
    let current = now()
    requests = requests.filter { current < $0.value.expires && sessions[$0.value.generation] != nil }
    waiting.removeAll { current >= $0.request.expires || sessions[$0.request.generation] == nil }
  }
}
