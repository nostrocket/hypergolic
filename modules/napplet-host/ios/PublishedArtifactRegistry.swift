import CoreFoundation
import CryptoKit
import Foundation

/// Private, one-use transfer of already verified HTML into a native host generation.
/// This registry checks bytes and ownership claims; it does not verify Nostr signatures.
final class PublishedArtifactRegistry: @unchecked Sendable {
  static let maximumHTMLBytes = 20 * 1024 * 1024
  static let maximumPendingBytes = 32 * 1024 * 1024
  static let maximumPending = 4
  static let lifetime: Duration = .seconds(60)

  struct Snapshot: Equatable, Sendable {
    let eventId: String
    let title: String

    init?(eventId: String, title: String) {
      guard PublishedArtifactRegistry.validSnapshotHex(eventId), (1...128).contains(title.utf8.count),
        (title as NSString).range(of: Self.invalidTitle, options: .regularExpression).location == NSNotFound else { return nil }
      self.eventId = eventId
      self.title = title
    }

    init?(_ raw: Any) {
      guard let fields = raw as? [String: Any], Set(fields.keys) == ["kind", "eventId", "title"],
        let kind = fields["kind"] as? NSNumber, CFGetTypeID(kind) != CFBooleanGetTypeID(),
        kind.doubleValue == 5129, let eventId = fields["eventId"] as? String,
        let title = fields["title"] as? String else { return nil }
      self.init(eventId: eventId, title: title)
    }

    var appKey: String { " 5129:" + eventId }
    var wire: [String: Any] { ["kind": 5129, "eventId": eventId, "title": title] }

    func requester(publisher: String) -> String {
      "Snapshot (kind 5129): \(title)\nManifest event ID: \(eventId)\nPublisher: \(publisher)"
    }

    static func == (lhs: Snapshot, rhs: Snapshot) -> Bool {
      lhs.eventId == rhs.eventId && lhs.title.utf8.elementsEqual(rhs.title.utf8)
    }

    private static let invalidTitle = #"\A | \z| {2}|[\x{0}-\x{1f}\x{7f}-\x{9f}\x{a0}\x{ad}\x{61c}\x{1680}\x{2000}-\x{200b}\x{200e}\x{200f}\x{2028}-\x{202f}\x{205f}\x{2060}\x{2066}-\x{206f}\x{3000}\x{feff}]"#
  }

  struct Root: Equatable, Sendable {
    let publisher: String
    private let verified: Snapshot
    var eventId: String { verified.eventId }
    var title: String { verified.title }
    var appKey: String { " 15129:" + publisher }
    var wire: [String: Any] { ["kind":15129, "publisher":publisher, "eventId":eventId, "title":title] }
    var requester: String { "Root (kind 15129): \(title)\nManifest event ID: \(eventId)\nPublisher: \(publisher)" }

    init?(publisher: String, eventId: String, title: String) {
      guard PublishedArtifactRegistry.validSnapshotHex(publisher),
        let verified = Snapshot(eventId: eventId, title: title) else { return nil }
      self.publisher = publisher
      self.verified = verified
    }
    init?(_ raw: Any) {
      guard let fields = raw as? [String: Any], Set(fields.keys) == ["kind", "publisher", "eventId", "title"],
        let kind = fields["kind"] as? NSNumber, CFGetTypeID(kind) != CFBooleanGetTypeID(), kind.doubleValue == 15129,
        let publisher = fields["publisher"] as? String, let event = fields["eventId"] as? String,
        let title = fields["title"] as? String else { return nil }
      self.init(publisher: publisher, eventId: event, title: title)
    }
  }

  struct Claims: Equatable, Sendable {
    let sessionId: String
    let publisher: String
    let identifier: String
    let eventId: String
    let aggregateHash: String
    let htmlHash: String
    let snapshot: Snapshot?
    let root: Root?

    init(sessionId: String, publisher: String, identifier: String, eventId: String,
         aggregateHash: String, htmlHash: String, snapshot: Snapshot? = nil, root: Root? = nil) {
      self.sessionId = sessionId
      self.publisher = publisher
      self.identifier = identifier
      self.eventId = eventId
      self.aggregateHash = aggregateHash
      self.htmlHash = htmlHash
      self.snapshot = snapshot
      self.root = root
    }
  }

  struct ClaimedArtifact: Sendable {
    let claims: Claims
    let viewGeneration: String
    let htmlBytes: Data
  }

  private struct Pending {
    let claims: Claims
    let htmlBytes: Data
    let expires: ContinuousClock.Instant
  }

  private let lock = NSLock()
  private let now: @Sendable () -> ContinuousClock.Instant
  private var pending: [String: Pending] = [:]
  private var activeSessions: Set<String> = []

  init(now: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }) {
    self.now = now
  }

  /// Only the trusted app owner registers a live shell session. Re-registration after
  /// revocation is explicit, so a saved session can open a new view generation.
  func registerSession(_ sessionId: String) -> Bool {
    lock.withLock {
      guard Self.validGeneration(sessionId), activeSessions.count < 64 else { return false }
      return activeSessions.insert(sessionId).inserted
    }
  }

  func isSessionRegistered(_ sessionId: String) -> Bool {
    lock.withLock { activeSessions.contains(sessionId) }
  }

  func stage(_ input: Data, claims: Claims) -> String? {
    guard Self.valid(claims), !input.isEmpty, input.count <= Self.maximumHTMLBytes,
      String(data: input, encoding: .utf8) != nil else { return nil }
    let htmlHash = Self.sha256(input)
    guard htmlHash == claims.htmlHash,
      Self.sha256(Data("\(htmlHash) /index.html\n".utf8)) == claims.aggregateHash else { return nil }
    return lock.withLock {
      pruneLocked()
      let reserved = pending.values.reduce(input.count) { $0 + $1.htmlBytes.count }
      guard activeSessions.contains(claims.sessionId), reserved <= Self.maximumPendingBytes,
        pending.count < Self.maximumPending else { return nil }
      // The caller may reuse its buffer. Copy only after reserving budget.
      let copy = Self.copy(input)
      var handle: String
      repeat { handle = UUID().uuidString.lowercased() } while pending[handle] != nil
      pending[handle] = Pending(claims: claims, htmlBytes: copy, expires: now().advanced(by: Self.lifetime))
      return handle
    }
  }

  /// A wrong claim consumes the handle. The host must supply its own freshly minted generation.
  /// The returned byte copy belongs to the host and must be discarded at view teardown.
  func claim(_ handle: String, claims: Claims, viewGeneration: String) -> ClaimedArtifact? {
    lock.withLock {
      pruneLocked()
      guard let staged = pending.removeValue(forKey: handle),
        activeSessions.contains(staged.claims.sessionId),
        Self.validGeneration(viewGeneration), staged.claims == claims,
        (staged.claims.snapshot == nil && staged.claims.root == nil) || UUID(uuidString: viewGeneration)?.uuidString.lowercased() == viewGeneration
        else { return nil }
      return ClaimedArtifact(claims: staged.claims, viewGeneration: viewGeneration,
                             htmlBytes: Self.copy(staged.htmlBytes))
    }
  }

  func revokeSession(_ sessionId: String) {
    lock.withLock {
      pending = pending.filter { $0.value.claims.sessionId != sessionId }
      activeSessions.remove(sessionId)
    }
  }

  func revokeAll() {
    lock.withLock {
      activeSessions.removeAll()
      pending.removeAll()
    }
  }

  private func pruneLocked() {
    let instant = now()
    pending = pending.filter { instant < $0.value.expires }
  }

  static func valid(_ claims: Claims) -> Bool {
    let identityMatches: Bool
    if let root = claims.root {
      identityMatches = claims.snapshot == nil && root.appKey == claims.identifier && root.publisher == claims.publisher
        && root.eventId == claims.eventId && [claims.aggregateHash, claims.htmlHash].allSatisfy(validSnapshotHex)
        && claims.sessionId.range(of: #"\A[A-Za-z0-9_-]{1,80}\z"#, options: .regularExpression) != nil
    } else if let snapshot = claims.snapshot {
      identityMatches = snapshot.appKey == claims.identifier && snapshot.eventId == claims.eventId
        && claims.sessionId.range(of: #"\A[A-Za-z0-9_-]{1,80}\z"#, options: .regularExpression) != nil
        && [claims.publisher, claims.aggregateHash, claims.htmlHash].allSatisfy(validSnapshotHex)
    } else {
      identityMatches = !claims.identifier.isEmpty
        && claims.identifier.utf8.count <= 255
        && claims.identifier == claims.identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        && claims.identifier.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) }
    }
    return identityMatches && validGeneration(claims.sessionId)
      && validHex(claims.publisher) && validHex(claims.eventId)
      && validHex(claims.aggregateHash) && validHex(claims.htmlHash)
  }

  private static func validGeneration(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil
  }

  private static func validSnapshotHex(_ value: String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  private static func validHex(_ value: String) -> Bool {
    value.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil
  }

  private static func sha256(_ bytes: Data) -> String {
    SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }

  private static func copy(_ bytes: Data) -> Data {
    bytes.withUnsafeBytes { Data(bytes: $0.baseAddress!, count: $0.count) }
  }
}
