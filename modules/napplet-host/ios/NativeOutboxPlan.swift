import Foundation
import CoreFoundation
import CryptoKit

/// Frozen app-only review. Mutable one-use pairs are accessed only under the approval registry lock.
/// Exact template/hash checks complement mandatory app Schnorr verification.
final class NativeOutboxPlan: @unchecked Sendable {
  static let bookmarkPublish = "lists.publishBookmarks"
  static let directPublish = "relay.publishDirect"
  enum Failure: Error { case invalid, replay, revoked }
  private let neighbor: NativeNeighborRoutes.Binding?
  private let bookmarks: Bool
  private let direct: Bool
  let requestId: String
  let destinations: [String]
  private let template: String
  private let identity: String
  private let hash: String
  func conversationName() -> String? { neighbor.flatMap { NativeNeighborRoutes.shared.conversationName($0) } }
  /// The immutable plan already requires a sole explicit destination and no outbox or inbox fanout.
  func nearbySigningTarget() -> (NativeNeighborRoutes.Binding, String)? {
    guard let neighbor, !neighbor.link.lan, neighbor.row.peerKey == neighbor.link.peerKey,
      neighbor.row.peers == [.init(peerKey: neighbor.link.peerKey, session: neighbor.link.session)],
      let event = try? Self.object(template), event["kind"] as? Int == 1,
      let text = event["content"] as? String, (1...4096).contains(text.utf8.count),
      let tags = event["tags"] as? [[String]], tags.count == 1,
      let tag = tags.first, tag.count == 2, tag[0] == "t",
      ConversationEvent.valid(tag[1], punctuation: "._-", limit: 64) else { return nil }
    return (neighbor, tag[1])
  }

  func validSessionReceipt(_ response: [String: Any], acknowledged: Bool) -> Bool {
    guard response["event"] == nil else { return false }
    if response["ok"] as? Bool != true { return true }
    return acknowledged && Set(response.keys) == ["type", "id", "ok", "eventId", "relays"] &&
      response["eventId"] as? String == hash && response["relays"] as? [String: Bool] == [destinations[0]: true]
  }

  private let ownerId = UUID()
  private var consumed: Set<String> = []
  private var primary: String?
  private var deadline: ContinuousClock.Instant?

  final class Send: @unchecked Sendable {
    fileprivate let ownerId: UUID
    let neighbor: NativeNeighborRoutes.Binding?
    let relay: String
    let eventId: String
    let frame: String
    let deadline: ContinuousClock.Instant
    private let lock = NSLock()
    private var attempted = false
    var wasAttempted: Bool { lock.withLock { attempted } }
    func markAttempted() { lock.withLock { attempted = true } }
    fileprivate init(_ ownerId: UUID, _ relay: String, _ id: String, _ frame: String, _ deadline: ContinuousClock.Instant, neighbor: NativeNeighborRoutes.Binding?) {
      self.neighbor=neighbor
      self.ownerId = ownerId; self.relay = relay; eventId = id; self.frame = frame; self.deadline = deadline
    }
  }
  private init(_ id: String, _ destinations: [String], _ template: String, _ identity: String, _ hash: String, neighbor: NativeNeighborRoutes.Binding?, bookmarks: Bool, direct: Bool) {
    self.neighbor=neighbor; self.bookmarks = bookmarks; self.direct = direct
    requestId = id; self.destinations = destinations; self.template = template
    self.identity = identity; self.hash = hash
  }
  func reserve(group: String, wire: String, relay: String) throws -> Send {
    guard destinations.contains(relay), group == "primary" else { throw Failure.invalid }
    if let neighbor { guard NativeNeighborRoutes.shared.current(neighbor) else { throw Failure.revoked } }
    let value = try Self.object(wire), signed = try Self.signed(value, identity: identity)
    guard Self.bytesEqual(try Self.unsigned(value, bookmarks: bookmarks, direct: direct), template), value["id"] as? String == hash,
      primary == nil || primary.map({ Self.bytesEqual($0, signed) }) == true else { throw Failure.invalid }
    guard consumed.insert(relay).inserted else { throw Failure.replay }
    primary = signed
    if deadline == nil { deadline = ContinuousClock.now.advanced(by: .seconds(15)) }
    return Send(ownerId, relay, hash, "[\"EVENT\"," + signed + "]", deadline!, neighbor:neighbor)
  }
  func owns(_ operation: Send) -> Bool { operation.ownerId == ownerId }
  static func signingSnapshot(snapshot: String, raw: String, derived:[String:Any]? = nil) throws -> (json: String, destinations: [String]) {
    let envelope = try object(snapshot), review = try object(raw)
    guard let registration = envelope["registration"] as? [String: Any],
      let identity = registration["user"] as? String, hex(identity, 64),
      let requestRaw = envelope["request"] as? String else { throw Failure.invalid }
    let request = try object(requestRaw)
    let bookmarks = request["type"] as? String == bookmarkPublish
    let direct = request["type"] as? String == directPublish
    guard (["relay.publish", "outbox.publish", bookmarkPublish, directPublish].contains(request["type"] as? String ?? "") && derived == nil || derived != nil && NativeCommonPlan.granted(registration) && NativeCommonPlan.operations.contains(request["type"] as? String ?? "")),
      let original = derived ?? request["event"] as? [String: Any], let event = review["event"] as? [String: Any] else { throw Failure.invalid }
    try fields(review, ["event", "selectedPubkey", "destinations", "hash"])
    let originalTemplate = try unsigned(original, strict: true, bookmarks: bookmarks, direct: direct), capturedTemplate = try unsigned(event, strict: true, bookmarks: bookmarks, direct: direct)
    let capturedHash = try eventHash(event, identity: identity)
    guard review["selectedPubkey"] as? String == identity, bytesEqual(originalTemplate, capturedTemplate),
      review["hash"] as? String == capturedHash,
      let destinations = review["destinations"] as? [String], (1...16).contains(destinations.count),
      Set(destinations).count == destinations.count else { throw Failure.invalid }
    _ = try validateDestinations(registration,request,destinations,template:originalTemplate)
    var capturedEvent = event; capturedEvent["pubkey"] = identity
    let encoded: [String: Any] = ["registration": registration, "event": capturedEvent, "destinations": destinations]
    return (String(decoding: try JSONSerialization.data(withJSONObject: encoded, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self), destinations)
  }
  static func capture(snapshot: String, raw: String, derived:[String:Any]? = nil) throws -> NativeOutboxPlan {
    let envelope = try object(snapshot), plan = try object(raw)
    guard let registration = envelope["registration"] as? [String: Any],
      let requestText = envelope["request"] as? String, let identity = registration["user"] as? String,
      hex(identity, 64), let domains = registration["domains"] as? [String]
    else { throw Failure.invalid }
    let request = try object(requestText)
    let bookmarks = request["type"] as? String == bookmarkPublish && Set(domains).isSuperset(of: ["identity", "lists", "relay"])
    let direct = request["type"] as? String == directPublish && domains.contains("relay") && registration["fixture"] as? String == "published"
    try fields(plan, ["requestId", "event", "destinations", "requiredInboxes", "ownSource", "ancillary"])
    guard plan["ancillary"] is NSNull else { throw Failure.invalid }
    guard (derived == nil && (bookmarks || direct || domains.contains("outbox") && request["type"] as? String == "outbox.publish" || domains.contains("relay") && request["type"] as? String == "relay.publish") || derived != nil && NativeCommonPlan.granted(registration) && NativeCommonPlan.operations.contains(request["type"] as? String ?? "")), let id = request["id"] as? String,
      plan["requestId"] as? String == id, let event = plan["event"] as? [String: Any],
      let source = derived ?? request["event"] as? [String: Any], let captured = event["event"] as? [String: Any],
      event["selectedPubkey"] as? String == identity else { throw Failure.invalid }
    try fields(event, ["event", "selectedPubkey", "destinations", "hash"])
    let template = try unsigned(source, strict: true, bookmarks: bookmarks, direct: direct), kind = try integer(source["kind"], maximum: 65535)
    guard bytesEqual(try unsigned(captured, strict: true, bookmarks: bookmarks, direct: direct), template), kind != 22242, kind != 24242, kind != 27235 else { throw Failure.invalid }
    let hash = try eventHash(captured, identity: identity)
    guard event["hash"] as? String == hash, let destinations = event["destinations"] as? [String],
      (1...16).contains(destinations.count), Set(destinations).count == destinations.count,
      let reviewed = plan["destinations"] as? [[String: Any]], reviewed.count == destinations.count,
      zip(reviewed, destinations).allSatisfy({ $0["relay"] as? String == $1 }),
      let required = plan["requiredInboxes"] as? [String], required.allSatisfy({ destinations.contains($0) })
    else { throw Failure.invalid }
    let neighbor = try validateDestinations(registration,request,destinations,template:template)
    if neighbor != nil { guard derived == nil, required.isEmpty, plan["ownSource"] as? String == "skipped" else { throw Failure.invalid } }
    if request["type"] as? String == "relay.publish" || bookmarks || direct {
      try fields(request, ["type", "id", "event"])
      guard required.isEmpty else { throw Failure.invalid }
    }
    if NativeAppDataPolicy.claims(request) {
      try NativeAppDataPolicy.validatePublication(registration, request, destinations: destinations)
    }
    let skipped = (request["options"] as? [String: Any])?["toOutbox"] as? Bool == false
    guard !skipped || plan["ownSource"] as? String == "skipped" else { throw Failure.invalid }
    var dummy = captured; dummy["id"] = hash; dummy["pubkey"] = identity; dummy["sig"] = String(repeating: "0", count: 128)
    let follow = derived != nil && kind == 3 && ["common.follow", "common.unfollow"].contains(request["type"] as? String ?? "")
    let maximum = follow ? PublishedRelayWebSocketClientFrames.maxFollowBytes : PublishedRelayWebSocketClientFrames.maxTextBytes
    guard try ("[\"EVENT\"," + signed(dummy, identity: identity) + "]").utf8.count <= maximum else { throw Failure.invalid }
    return NativeOutboxPlan(id, destinations, template, identity, hash, neighbor:neighbor, bookmarks:bookmarks, direct:direct)
  }
  private static func validateDestinations(_ registration:[String:Any],_ request:[String:Any],_ destinations:[String],template:String) throws -> NativeNeighborRoutes.Binding? {
    guard template.range(of:"neighborhood://[0-9a-f]{64}",options:[.regularExpression,.caseInsensitive]) == nil else { throw Failure.invalid }
    let options=request["options"] as? [String:Any], requested=options?["relays"] as? [String] ?? []
    guard (requested+destinations).contains(where:{$0.lowercased().hasPrefix("neighborhood:")}) else {
      for relay in destinations { try relayURL(relay) }; return nil
    }
    try fields(request,["type","id","event","options"])
    guard registration["fixture"] as? String == "published", request["type"] as? String == "outbox.publish", let grants=registration["domains"] as? [String], grants.contains("outbox"), grants.contains("neighbor"),
      let options, let flag=options["toOutbox"] as? NSNumber, CFGetTypeID(flag)==CFBooleanGetTypeID(), !flag.boolValue else { throw Failure.invalid }
    if let inboxes = options["toInboxes"] {
      guard let destinations = inboxes as? [Any], destinations.isEmpty else { throw Failure.invalid }
      try fields(options,["relays","toOutbox","toInboxes"])
    } else {
      try fields(options,["relays","toOutbox"])
    }
    guard requested.count == 1, requested == destinations, let address = requested.first else { throw Failure.invalid }
    return try NativeNeighborRoutes.shared.capture(NativeNeighborRoutes.Scope(registration), address: address)
  }
  private static func bytesEqual(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }
  static func object(_ raw: String) throws -> [String: Any] {
    guard boundedJSON(raw), let data = raw.data(using: .utf8),
      let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Failure.invalid }
    return value
  }
  static func boundedJSON(_ raw: String) -> Bool {
    guard raw.utf8.count <= 2 * 1024 * 1024 else { return false }
    var depth = 0, quoted = false, escaped = false
    for value in raw.utf8 {
      if quoted {
        if escaped { escaped = false } else if value == 92 { escaped = true } else if value == 34 { quoted = false }
      } else if value == 34 { quoted = true }
      else if value == 91 || value == 123 { depth += 1; if depth > 12 { return false } }
      else if value == 93 || value == 125 { depth -= 1; if depth < 0 { return false } }
    }
    return depth == 0 && !quoted
  }
  static func fields(_ value: [String: Any], _ expected: Set<String>) throws {
    guard Set(value.keys) == expected else { throw Failure.invalid }
  }
  static func integer(_ value: Any?, maximum: Int64) throws -> Int64 {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, number.doubleValue.rounded(.towardZero) == number.doubleValue,
      number.doubleValue >= 0, number.doubleValue <= Double(maximum) else { throw Failure.invalid }
    return number.int64Value
  }
  private static func tags(_ value: Any?) throws -> String {
    guard let rows = value as? [[String]], rows.allSatisfy({ !$0.isEmpty }) else { throw Failure.invalid }
    return "[" + rows.map { "[" + $0.map(quote).joined(separator: ",") + "]" }.joined(separator: ",") + "]"
  }
  static func unsigned(_ value: [String: Any], strict: Bool = false, bookmarks: Bool = false, direct: Bool = false) throws -> String {
    if strict { try fields(value, ["kind", "content", "tags", "created_at"]) }
    let kind = try integer(value["kind"], maximum: 65535), created = try integer(value["created_at"], maximum: 9_007_199_254_740_991)
    guard let content = value["content"] as? String else { throw Failure.invalid }
    let legacy = content.range(of: #"^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]{22}==$"#, options: .regularExpression) != nil
    let encrypted = content.utf8.count >= 132 && content.utf8.count.isMultiple(of: 4) &&
      content.range(of: #"^A[g-v][A-Za-z0-9+/]*={0,2}$"#, options: .regularExpression) != nil
    if direct {
      guard kind == 4, content.utf8.count <= 23_000, encrypted || legacy,
        let rows = value["tags"] as? [[String]], rows.count == 1,
        let recipient = rows.first, recipient.count == 2, recipient[0] == "p", hex(recipient[1], 64) else { throw Failure.invalid }
    } else if bookmarks {
      guard (kind == 10003 && encrypted) ||
        ([10000, 30000, 39089].contains(kind) && (content.isEmpty || encrypted)) else { throw Failure.invalid }
    } else {
      guard ![4, 13, 1059].contains(kind), !encrypted, !legacy else { throw Failure.invalid }
    }
    return "{\"kind\":\(kind),\"content\":\(quote(content)),\"tags\":\(try tags(value["tags"])),\"created_at\":\(created)}"
  }
  static func eventHash(_ value: [String: Any], identity: String) throws -> String {
    let kind = try integer(value["kind"], maximum: 65535), created = try integer(value["created_at"], maximum: 9_007_199_254_740_991)
    guard let content = value["content"] as? String else { throw Failure.invalid }
    let canonical = "[0,\(quote(identity)),\(created),\(kind),\(try tags(value["tags"])),\(quote(content))]"
    return SHA256.hash(data: Data(canonical.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  private static func signed(_ value: [String: Any], identity: String) throws -> String {
    try fields(value, ["id", "pubkey", "created_at", "kind", "tags", "content", "sig"])
    guard value["pubkey"] as? String == identity, let signature = value["sig"] as? String, hex(signature, 128),
      let content = value["content"] as? String else { throw Failure.invalid }
    let hash = try eventHash(value, identity: identity)
    guard value["id"] as? String == hash else { throw Failure.invalid }
    return "{\"id\":\(quote(hash)),\"pubkey\":\(quote(identity)),\"created_at\":\(try integer(value["created_at"], maximum: 9_007_199_254_740_991)),\"kind\":\(try integer(value["kind"], maximum: 65535)),\"tags\":\(try tags(value["tags"])),\"content\":\(quote(content)),\"sig\":\(quote(signature))}"
  }
  static func redelivery(_ raw: String, user: String, relays: [String], deadline: ContinuousClock.Instant) throws -> [String: Send] {
    guard raw.utf8.count <= PublishedRelayWebSocketClientFrames.maxTextBytes,
      !raw.lowercased().contains("neighborhood:"), (1...16).contains(relays.count),
      Set(relays).count == relays.count else { throw Failure.invalid }
    let event = try object(raw), kind = try integer(event["kind"], maximum: 65535)
    guard ![22242, 24242, 27235].contains(kind), let eventID = event["id"] as? String else { throw Failure.invalid }
    _ = try unsigned(event)
    let frame = "[\"EVENT\"," + (try signed(event, identity: user)) + "]"
    guard frame.utf8.count <= PublishedRelayWebSocketClientFrames.maxTextBytes else { throw Failure.invalid }
    let owner = UUID()
    return try Dictionary(uniqueKeysWithValues: relays.map { relay in
      try relayURL(relay)
      return (relay, Send(owner, relay, eventID, frame, deadline, neighbor: nil))
    })
  }
  static func publishedUpdate(_ raw: String) throws -> [String: Any] {
    guard raw.utf8.count <= 32000 else { throw Failure.invalid }
    let event = try object(raw)
    guard let publisher = event["pubkey"] as? String, hex(publisher, 64),
          try integer(event["kind"], maximum: 65535) == 35129,
          let tags = event["tags"] as? [[String]], tags.contains(where: { $0.count > 1 && $0[0] == "d" && !$0[1].isEmpty }),
          tags.contains(where: {
            ($0.count == 2 && $0[0] == "x" && hex($0[1], 64)) ||
            ($0.count == 3 && $0[0] == "path" && $0[1] == "/index.html" && hex($0[2], 64))
          }),
          !(try signed(event, identity: publisher)).lowercased().contains("neighborhood:") else { throw Failure.invalid }
    return event
  }
  static func hex(_ value: String, _ size: Int) -> Bool {
    value.utf8.count == size && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
  private static func quote(_ value: String) -> String { NativeCanonicalJSON.quote(value) }
  private static func relayURL(_ raw: String) throws {
    guard raw.utf8.count <= 2048, raw.utf8.allSatisfy({ (33...126).contains($0) }), !raw.contains("\\"),
      let url = URLComponents(string: raw), url.scheme == "wss", url.user == nil, url.password == nil,
      url.query == nil, url.fragment == nil, let host = url.host, host.contains("."), !host.contains(":"),
      url.port == nil || (1...65535).contains(url.port!) else { throw Failure.invalid }
  }
}

/// The trusted shell replaces a registration's routes when membership or grants change.
/// An unchanged row keeps its revision. Removing then re-adding the same row invalidates old approvals.
final class NativeNeighborRoutes: @unchecked Sendable {
  static let shared = NativeNeighborRoutes()
  struct Link: Equatable, Sendable {
    let user, session, peerKey: String
    let lan: Bool
  }
  struct Peer: Decodable, Hashable, Sendable { let peerKey, session: String }
  struct Row: Decodable, Equatable, Sendable {
    let address, wireKey: String
    let peerKey: String?
    var conversationName: String? = nil
    var peers: [Peer]
  }
  struct Scope: Hashable, Sendable {
    let user, publisher, app, version, session, generation, instance: String
    let epoch: Int64
    init(_ r: [String: Any]) throws {
      guard r["fixture"] as? String == "published", let grants = r["domains"] as? [String], grants.contains("neighbor"),
            let user = r["user"] as? String, NativeOutboxPlan.hex(user, 64),
            let publisher = r["publisher"] as? String, NativeOutboxPlan.hex(publisher, 64),
            let version = r["version"] as? String, NativeOutboxPlan.hex(version, 64),
            let app = r["appId"] as? String, (1...1024).contains(app.utf8.count),
            let session = r["sessionId"] as? String, let generation = r["generation"] as? String, let instance = r["instanceId"] as? String,
            [session, generation, instance].allSatisfy({ (1...128).contains($0.utf8.count) }) else { throw NativeOutboxPlan.Failure.invalid }
      self.user = user; self.publisher = publisher; self.app = app; self.version = version
      self.session = session; self.generation = generation; self.instance = instance
      epoch = try NativeOutboxPlan.integer(r["epoch"], maximum: 9_007_199_254_740_991)
    }
  }
  struct Binding: Equatable, Sendable {
    let scope: Scope
    let row: Row
    let revision: UUID
    let link: Link
    var mode: String { row.peerKey == nil ? "neighborhood" : "peer" }
  }
  private let lock = NSLock()
  private var link: Link?
  private struct Inbound: Hashable { let owner, wire, event: String }
  private struct VerifiedEvent {
    let origin: String
    let canonical: Data
    let expires: ContinuousClock.Instant
    var forwarded = Set<String>()
  }
  private var history = [Inbound: VerifiedEvent]()
  private var historyOwner: String?

  private struct Entry { let row: Row; let revision: UUID }
  private var registrations = [Scope: [String: Entry]]()

  static func wireKey(_ value: String) -> Bool { value == "nearby" || NativeOutboxPlan.hex(value, 64) }

  func updateLink(_ value: Link?) {
    lock.withLock {
      if link != value { registrations.removeAll(); link = value }
      if let value, historyOwner != value.user { history.removeAll(); historyOwner = value.user }
    }
  }

  func replace(_ rawRegistration: String, rows rawRows: String) throws {
    guard rawRegistration.utf8.count <= 16384 else { throw NativeOutboxPlan.Failure.invalid }
    let registration = try NativeOutboxPlan.object(rawRegistration)
    guard let generation = registration["generation"] as? String else { throw NativeOutboxPlan.Failure.invalid }
    do {
      guard let grants = registration["domains"] as? [String], grants.contains("outbox"),
        rawRows.utf8.count <= 262144 else { throw NativeOutboxPlan.Failure.invalid }
      try replace(try Scope(registration), rawRows)
    } catch {
      // A withdrawn grant or malformed projection must not leave a usable older route.
      lock.withLock { registrations = registrations.filter { $0.key.generation != generation } }
      throw error
    }
  }

  private func replace(_ scope: Scope, _ rawRows: String) throws {
    var rows = try JSONDecoder().decode([Row].self, from: Data(rawRows.utf8))
    guard rows.count <= 256, Set(rows.map(\.address)).count == rows.count else { throw NativeOutboxPlan.Failure.invalid }
    for i in rows.indices {
      let row = rows[i]
      guard row.address.hasPrefix("neighborhood://"), NativeOutboxPlan.hex(String(row.address.dropFirst(15)), 64),
            Self.wireKey(row.wireKey), row.peers.count <= 64, Set(row.peers.map(\.peerKey)).count == row.peers.count,
            row.peers.allSatisfy({ NativeOutboxPlan.hex($0.peerKey, 64) && (1...128).contains($0.session.utf8.count) }) else {
        throw NativeOutboxPlan.Failure.invalid
      }
      if let name = row.conversationName {
        guard row.wireKey != "nearby", row.peerKey == nil, !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
          name.utf16.count <= 128, name.rangeOfCharacter(from:.controlCharacters) == nil else { throw NativeOutboxPlan.Failure.invalid }
      }
      if let peer = row.peerKey {
        guard NativeOutboxPlan.hex(peer, 64), row.peers.allSatisfy({ $0.peerKey == peer }) else { throw NativeOutboxPlan.Failure.invalid }
      }
      rows[i].peers.sort { $0.peerKey < $1.peerKey }
    }
    try lock.withLock {
      // One document generation has one immutable source.
      registrations = registrations.filter { $0.key.generation != scope.generation || $0.key == scope }
      if rows.isEmpty { registrations[scope] = nil; return }
      guard link?.user == scope.user, registrations[scope] != nil || registrations.count < 64 else { throw NativeOutboxPlan.Failure.revoked }
      var next = [String: Entry]()
      for row in rows {
        if let prior = registrations[scope]?[row.address], prior.row == row { next[row.address] = prior }
        else { next[row.address] = Entry(row: row, revision: UUID()) }
      }
      registrations[scope] = next
    }
  }

  func remove(_ registration: String, address: String) throws {
    guard registration.utf8.count <= 16384, address.hasPrefix("neighborhood://"),
          NativeOutboxPlan.hex(String(address.dropFirst(15)), 64) else { throw NativeOutboxPlan.Failure.invalid }
    let scope = try Scope(NativeOutboxPlan.object(registration))
    lock.withLock {
      registrations[scope]?.removeValue(forKey: address)
      if registrations[scope]?.isEmpty == true { registrations[scope] = nil }
    }
  }

  func capture(_ scope: Scope, address: String) throws -> Binding {
    try lock.withLock {
      guard let link, link.user == scope.user, let entry = registrations[scope]?[address],
            entry.row.peers.contains(Peer(peerKey: link.peerKey, session: link.session)),
            !link.lan || (entry.row.wireKey == "nearby" && entry.row.peerKey == nil) else { throw NativeOutboxPlan.Failure.revoked }
      return Binding(scope: scope, row: entry.row, revision: entry.revision, link: link)
    }
  }

  func clearHistory() { lock.withLock { history.removeAll(); historyOwner = nil } }

  func remember(_ canonical: Data, event: String, wire: String, mode: String, session: String) {
    lock.withLock {
      guard let link, !link.lan, link.session == session, mode == "neighborhood", Self.wireKey(wire),
            canonical.count <= 32768 else { return }
      let now = ContinuousClock.now
      history = history.filter { $0.value.expires > now }
      let key = Inbound(owner: link.user, wire: wire, event: event)
      guard history[key] == nil else { return }
      if history.count >= 64, let oldest = history.min(by: { $0.value.expires < $1.value.expires })?.key { history.removeValue(forKey: oldest) }
      historyOwner = link.user
      history[key] = VerifiedEvent(origin: link.peerKey, canonical: canonical, expires: now + .seconds(120))
    }
  }

  func reserveForward(_ canonical: Data, event: String, wire: String, mode: String, session: String) throws -> Data {
    try lock.withLock {
      guard let link, !link.lan, link.session == session, mode == "neighborhood",
            registrations.contains(where: { scope, rows in
              scope.user == link.user && rows.values.contains {
                $0.row.wireKey == wire && $0.row.peerKey == nil && $0.row.peers.contains(Peer(peerKey: link.peerKey, session: session))
              }
            }) else { throw NativeOutboxPlan.Failure.revoked }
      let key = Inbound(owner: link.user, wire: wire, event: event)
      guard var accepted = history[key], accepted.expires > .now, accepted.origin != link.peerKey,
            accepted.canonical == canonical, accepted.forwarded.count < 64, accepted.forwarded.insert(link.peerKey).inserted else {
        throw NativeOutboxPlan.Failure.revoked
      }
      history[key] = accepted
      return accepted.canonical
    }
  }

  func conversationName(_ binding: Binding) -> String? { current(binding) ? binding.row.conversationName : nil }

  func current(_ binding: Binding) -> Bool { withCurrent(binding) {} }

  /// Orders a synchronous signature or notification enqueue with route withdrawal. No re-entry.
  func withCurrent(_ binding: Binding, _ work: () throws -> Void) rethrows -> Bool {
    try lock.withLock {
      guard link == binding.link, registrations[binding.scope]?[binding.row.address]?.revision == binding.revision else { return false }
      try work()
      return true
    }
  }
}

struct ConversationEvent: Sendable {
  let fields: [String]
  let kind: Int
  let metadata: String
  init?(registration: [String:Any], event: Any, destinations: [String]) {
    guard let body = event as? [String:Any], let kind = body["kind"] as? Int, [1,9].contains(kind),
      let text = body["content"] as? String, (1...4096).contains(text.utf8.count),
      let tags = body["tags"] as? [[String]], tags.count <= 16, destinations.count == 1,
      let user = registration["user"] as? String, let publisher = registration["publisher"] as? String,
      let app = registration["appId"] as? String, let version = registration["version"] as? String else { return nil }
    var group = ""
    var hasLabel = false
    for tag in tags {
      guard tag.count == 2 else { return nil }
      switch tag[0] {
      case "t": guard Self.valid(tag[1], punctuation: "_-", limit: 64) else { return nil }
      case "n":
        let value = tag[1]
        guard !hasLabel, (1...64).contains(value.utf8.count), value.first != " ", value.last != " ",
          value.utf8.allSatisfy({ (32...126).contains($0) }) else { return nil }
        hasLabel = true
      case "h":
        guard kind == 9, group.isEmpty, Self.valid(tag[1], punctuation: "._:-", limit: 128) else { return nil }
        group = tag[1]
      default: return nil
      }
    }
    guard kind == 1 || !group.isEmpty else { return nil }
    self.fields = [user,publisher,app,version,destinations[0]]; self.kind = kind
    guard let encoded = try? JSONSerialization.data(withJSONObject: tags, options: .withoutEscapingSlashes) else { return nil }
    self.metadata = tags.isEmpty ? "" : String(decoding: encoded, as: UTF8.self)
  }
  fileprivate static func valid(_ text: String, punctuation: String, limit: Int) -> Bool {
    (1...limit).contains(text.utf8.count) && text.utf8.allSatisfy {
      (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || punctuation.utf8.contains($0)
    }
  }
  func scope(_ room: String) -> String? {
    let parts: [Any] = fields + [room]
    guard let data = try? JSONSerialization.data(withJSONObject: parts + [kind,metadata], options: .withoutEscapingSlashes) else { return nil }
    return String(decoding: data, as: UTF8.self)
  }
}
