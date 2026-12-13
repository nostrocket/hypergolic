import Foundation

/// A bounded prop containing claims and a one-use handle, never HTML or a URL.
struct PublishedArtifactHostInput {
  let claims: PublishedArtifactRegistry.Claims
  let handle: String
  let manifestFormat: String?
  let configuration: String?

  init?(_ raw: String) {
    guard raw.utf8.count <= 12 * 1024, let data = raw.data(using: .utf8),
      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      Set(["sessionId", "publisher", "appId", "eventId", "version", "htmlHash", "handle"]).isSubset(of: Set(value.keys)),
      Set(value.keys).subtracting(["sessionId", "publisher", "appId", "eventId", "version", "htmlHash", "handle", "configuration", "snapshot", "root", "manifestFormat"]).isEmpty,
      value["manifestFormat"] == nil || value["manifestFormat"] as? String == "nip-5d",
      let sessionId = value["sessionId"] as? String,
      let publisher = value["publisher"] as? String,
      let appId = value["appId"] as? String,
      let eventId = value["eventId"] as? String,
      let version = value["version"] as? String,
      let htmlHash = value["htmlHash"] as? String,
      let handle = value["handle"] as? String,
      handle == UUID(uuidString: handle)?.uuidString.lowercased(),
      value["configuration"] == nil || value["configuration"] is String,
      (value["configuration"] as? String)?.utf8.count ?? 0 <= 8192 else { return nil }
    let snapshot = value["snapshot"].flatMap(PublishedArtifactRegistry.Snapshot.init)
    guard value["snapshot"] == nil || (snapshot != nil && value["configuration"] != nil) else { return nil }
    let root = value["root"].flatMap(PublishedArtifactRegistry.Root.init)
    guard value["root"] == nil || (root != nil && value["configuration"] != nil &&
      value["snapshot"] == nil && value["manifestFormat"] as? String == "nip-5d") else { return nil }
    let claims = PublishedArtifactRegistry.Claims(sessionId: sessionId, publisher: publisher, identifier: appId,
      eventId: eventId, aggregateHash: version, htmlHash: htmlHash, snapshot: snapshot, root: root)
    guard PublishedArtifactRegistry.valid(claims) else { return nil }
    manifestFormat = value["manifestFormat"] as? String
    self.claims = claims
    self.handle = handle
    configuration = value["configuration"] as? String
  }
}

/// Sequential, one-use byte owner for the native host generation.
/// The claimed copy disappears on the last read, any invalid sequence or teardown.
final class PublishedArtifactReadOwner {
  static let maximumChunkBytes = 256 * 1024
  private let claims: PublishedArtifactRegistry.Claims
  private let generation: String
  private let totalBytes: Int
  private let domains: [String]
  private let manifestFormat: String?
  private let appData: String?
  private let legacyReadOnly: String?
  private let cvmProfile: String?
  private var bytes: Data?
  private var offset = 0
  private var nextSequence = 0

  init(claimed: PublishedArtifactRegistry.ClaimedArtifact, domains: Set<String>, manifestFormat: String? = nil, appData: String? = nil, legacyReadOnly: String? = nil, cvmProfile: String? = nil) {
    claims = claimed.claims
    generation = claimed.viewGeneration
    totalBytes = claimed.htmlBytes.count
    self.manifestFormat = manifestFormat
    self.domains = domains.sorted()
    self.appData = appData
    self.legacyReadOnly = legacyReadOnly
    self.cvmProfile = cvmProfile
    bytes = claimed.htmlBytes
  }

  func read(sequence: Int) -> String? {
    guard let bytes, sequence >= 0, sequence == nextSequence else { clear(); return nil }
    var end = min(offset + Self.maximumChunkBytes, totalBytes)
    // Keep each UTF-8 scalar intact across the WebKit message boundary.
    while end < totalBytes && bytes[end] & 0xc0 == 0x80 { end -= 1 }
    guard end > offset else { clear(); return nil }
    let chunk = bytes[offset..<end]
    let done = end == totalBytes
    var response: [String: Any] = [
      "type": "artifact.chunk", "sessionId": generation, "sequence": sequence,
      "byteLength": chunk.count,
      "totalBytes": totalBytes, "publisher": claims.publisher,
      "appId": claims.identifier, "eventId": claims.eventId,
      "version": claims.aggregateHash, "htmlHash": claims.htmlHash, "done": done,
      "domains": domains
    ]
    if let cvmProfile { response["cvmProfile"] = cvmProfile }
    if let manifestFormat { response["manifestFormat"] = manifestFormat }
    if let snapshot = claims.snapshot { response["snapshot"] = snapshot.wire }
    if let root = claims.root { response["root"] = root.wire }
    if let legacyReadOnly, let data = legacyReadOnly.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data) { response["legacyReadOnly"] = value }
    if let appData, let data = appData.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with:data) { response["appData"] = value }
    guard let encoded = try? JSONSerialization.data(withJSONObject: response, options: .withoutEscapingSlashes) else { clear(); return nil }
    offset = end
    nextSequence += 1
    if done { clear() }
    return String(decoding: encoded, as: UTF8.self) + "\n" + String(decoding: chunk, as: UTF8.self)
  }

  func clear() { bytes = nil }
  deinit { clear() }
}
