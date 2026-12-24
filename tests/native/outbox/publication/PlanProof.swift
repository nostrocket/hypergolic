import Foundation
import CryptoKit

// Composition stub only for the static facade; tested registries receive the actual native lease core.
enum CapabilityTransport { static let leases = CapabilityLeaseRegistry() }
enum AuthorityEvents { struct Stub: Sendable { func changed() {} }; static let shared = Stub() }

@MainActor @main struct PlanProof {
  static var assertions = 0
  static func check(_ value: Bool) { assertions += 1; precondition(value, "Plan assertion \(assertions)") }
  static func denied(_ work: () throws -> Void) { assertions += 1; do { try work() } catch { return }; preconditionFailure("Expected denial") }
  static func wire(_ value: Any) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self) }
  static func deniedAck(_ id: String, _ text: String) {
    let ack = OutboxAcknowledgement(id)
    denied { _ = try ack.classify(text) }; check(ack.result == nil)
  }
  static func acknowledgementBounds(_ id: String) throws {
    for reason in ["", String(repeating: "x", count: 4096), String(repeating: "😀", count: 1024)] {
      let ack = OutboxAcknowledgement(id)
      check(try ack.classify(wire(["OK", id, false, reason])) == .eose)
      check(ack.result?.accepted == false); check(ack.result?.reason == reason)
    }
    deniedAck(id, try wire(["OK", id, true, String(repeating: "x", count: 4097)]))
    deniedAck(id, try wire(["OK", id, true, String(repeating: "😀", count: 1025)]))
    deniedAck(id, try wire(["OK", id, true]))
    deniedAck(id, try wire(["OK", id, true, "stored", "extra"]))
    deniedAck(id, try wire(["OK", id, true, NSNull()]))
    deniedAck(id, String(repeating: "[", count: 13) + "0" + String(repeating: "]", count: 13))
    let valid = try wire(["OK", id, true, "stored"])
    let exact = String(repeating: " ", count: 2 * 1024 * 1024 - valid.utf8.count) + valid
    let maximum = OutboxAcknowledgement(id)
    check(try maximum.classify(exact) == .eose); check(maximum.result?.accepted == true)
    deniedAck(id, " " + exact)
    deniedAck(id, valid + " trailing data")
    deniedAck(id, valid + "\u{0}")
    deniedAck(id, valid + "\u{0} trailing data")
    deniedAck(id, valid + (try wire(["OK", id, false, "second response"])))
    for text in [
      "['OK','\(id)',true,'stored']",
      "[OK,\"\(id)\",true,stored]",
      "[\"OK\",\"\(id)\",TRUE,\"stored\"]",
      "[\"OK\";\"\(id)\";true;\"stored\"]",
      "/* comment */ " + valid,
      "// comment\n" + valid,
      "[\"OK\",\"\(id)\",true,\"sto\tred\"]"
    ] { deniedAck(id, text) }
  }
  static func exactUnicodeSource(_ fixture: [String: Any]) throws {
    let composed = "\u{00e9}", decomposed = "e\u{0301}"
    check(composed == decomposed); check(!composed.utf8.elementsEqual(decomposed.utf8))
    var envelope = try JSONSerialization.jsonObject(with: Data((fixture["snapshot"] as! String).utf8)) as! [String: Any]
    var request = try JSONSerialization.jsonObject(with: Data((envelope["request"] as! String).utf8)) as! [String: Any]
    var source = request["event"] as! [String: Any]; source["content"] = composed; source["tags"] = [["t", composed]]
    request["event"] = source; envelope["request"] = try wire(request)
    let original = try wire(envelope), pubkey = (fixture["primary"] as! [String: Any])["pubkey"] as! String
    func review(_ event: [String: Any]) throws -> [String: Any] {
      let canonical: [Any] = [0, pubkey, event["created_at"]!, event["kind"]!, event["tags"]!, event["content"]!]
      let hash = SHA256.hash(data: try JSONSerialization.data(withJSONObject: canonical, options: .withoutEscapingSlashes)).map { String(format: "%02x", $0) }.joined()
      return ["event": event, "selectedPubkey": pubkey, "destinations": (fixture["plan"] as! [String: Any])["event"].flatMap { ($0 as? [String: Any])?["destinations"] }!, "hash": hash]
    }
    let exactReview = try review(source)
    _ = try NativeOutboxPlan.signingSnapshot(snapshot: original, raw: wire(exactReview)); check(true)
    var exactPlan = fixture["plan"] as! [String: Any]; exactPlan["event"] = exactReview
    _ = try NativeOutboxPlan.capture(snapshot: original, raw: wire(exactPlan)); check(true)
    for field in ["content", "tags"] {
      var altered = source; altered[field] = field == "content" ? decomposed as Any : [["t", decomposed]] as Any
      let changedReview = try review(altered); var changedPlan = exactPlan; changedPlan["event"] = changedReview
      denied { _ = try NativeOutboxPlan.signingSnapshot(snapshot: original, raw: wire(changedReview)) }
      denied { _ = try NativeOutboxPlan.capture(snapshot: original, raw: wire(changedPlan)) }
    }
    let escapedReview = try wire(exactReview).replacingOccurrences(of: composed, with: "\\u00e9")
    _ = try NativeOutboxPlan.signingSnapshot(snapshot: original, raw: escapedReview); check(true)
    let leases = CapabilityLeaseRegistry(), registry = ApprovalTransportRegistry(leases: leases, schedule: { _, _ in })
    check(leases.register("unicode-owner")); check(registry.register("unicode-owner")); registry.setForeground(true); registry.setFocused("unicode-owner", active: true)
    let token = registry.admit("unicode-owner", snapshot: original, wireId: "native-outbox-publication", reply: { _ in })!
    check(registry.take(token) != nil); check(registry.prepareOutbox(token, raw: try wire(exactPlan)))
    check(registry.prepareSigning(token, raw: try wire(exactReview)))
    let frozen = registry.signingSnapshot(token)!
    check(!registry.claimNativeSigning(token, expected: frozen.replacingOccurrences(of: composed, with: decomposed)))
    check(registry.claimNativeSigning(token, expected: frozen))
  }
  static func neighborPlans(_ fixture: [String:Any]) throws {
    var envelope = try NativeOutboxPlan.object(fixture["snapshot"] as! String)
    var registration = envelope["registration"] as! [String:Any], request = try NativeOutboxPlan.object(envelope["request"] as! String)
    let user = registration["user"] as! String, publisher = String(repeating:"a",count:64), app = "test", session = "local-session"
    let address="neighborhood://"+SHA256.hash(data:Data([session,user,publisher,app].joined(separator:"\u{0}").utf8)).map {String(format:"%02x",$0)}.joined()
    registration["publisher"]=publisher; registration["appId"]=app; registration["fixture"]="published"; registration["domains"]=["relay","outbox","neighbor"]
    registration["version"]=String(repeating:"b",count:64); registration["epoch"]=1
    registration["sessionId"]="app-session"; registration["instanceId"]="instance"; registration["generation"]="gen"
    request["options"]=["toOutbox":false,"relays":[address]] as [String:Any]; envelope["request"]=try wire(request); envelope["registration"]=registration
    var plan = fixture["plan"] as! [String:Any], review = plan["event"] as! [String:Any]
    review["destinations"]=[address];plan["event"]=review; plan["ownSource"]="skipped";plan["requiredInboxes"]=[]; plan["ancillary"]=NSNull(); plan["destinations"]=[["relay":address,"sources":[["kind":"explicit"]]]] as [[String:Any]]
    let raw=try wire(plan), primary=try wire(fixture["primary"]!)
    let routes = NativeNeighborRoutes.shared, peer = String(repeating: "d", count: 64), wireKey = "nearby"
    let scope = try wire(registration)
    let rows = try wire([["address": address, "wireKey": wireKey, "peers": [["peerKey":peer,"session":session]]]] as [[String:Any]])
    let link = NativeNeighborRoutes.Link(user: user, session: session, peerKey: peer, lan: false)
    routes.updateLink(link); try routes.replace(scope, rows: rows)
    defer { routes.updateLink(nil); routes.clearHistory() }
    var emptyInbox = envelope
    request["options"] = ["toOutbox":false,"relays":[address],"toInboxes":[]] as [String:Any]
    emptyInbox["request"] = try wire(request)
    _ = try NativeOutboxPlan.capture(snapshot:wire(emptyInbox),raw:raw)
    request["options"] = ["toOutbox":false,"relays":[address],"toInboxes":[user]] as [String:Any]
    emptyInbox["request"] = try wire(request)
    denied { _ = try NativeOutboxPlan.capture(snapshot:wire(emptyInbox),raw:raw) }
    let captured=try NativeOutboxPlan.capture(snapshot:wire(envelope),raw:raw)
    check(try captured.reserve(group:"primary",wire:primary,relay:address).neighbor?.link.session == session)
    let prior=try NativeOutboxPlan.capture(snapshot:wire(envelope),raw:raw)
    try routes.replace(scope, rows: "[]"); try routes.replace(scope, rows: rows)
    denied { _ = try prior.reserve(group:"primary",wire:primary,relay:address) }
    routes.updateLink(.init(user: user, session: "repaired-session", peerKey: peer, lan: false))
    denied { _ = try prior.reserve(group:"primary",wire:primary,relay:address) }
    denied { _ = try NativeOutboxPlan.capture(snapshot:wire(envelope),raw:raw) }
    routes.updateLink(link); try routes.replace(scope, rows: rows)
    registration["appId"]="another-app"; envelope["registration"]=registration
    denied { _ = try NativeOutboxPlan.capture(snapshot:wire(envelope),raw:raw) }
    registration["appId"]=app; envelope["registration"]=registration
    request["options"]=["toOutbox":true,"relays":[address]] as [String:Any]; envelope["request"]=try wire(request)
    denied { _ = try NativeOutboxPlan.capture(snapshot:wire(envelope),raw:raw) }
  }
  static func main() async throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
    let fixture = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    try neighborPlans(fixture)
    let source = URL(fileURLWithPath: CommandLine.arguments[1]).deletingLastPathComponent().appendingPathComponent("conversation-cases.json")
    let vectors = try JSONSerialization.jsonObject(with: Data(contentsOf:source)) as! [[String:Any]]
    let conversationRegistration = ["user":"user","publisher":"publisher","appId":"app","version":"version"]
    for vector in vectors {
      let event = vector["event"] as! [String:Any]
      let scope = ConversationEvent(registration:conversationRegistration,event:event,destinations:["address"])?.scope("Room")
      check((scope != nil) == (vector["allowed"] as! Bool))
      if let scope {
        let fields = try JSONSerialization.jsonObject(with: Data(scope.utf8)) as! [Any]
        check(fields.count == 8 && fields[0] as? String == "user" && fields[6] as? Int == event["kind"] as? Int)
        let metadata = fields[7] as! String
        let tags = event["tags"] as! [[String]]
        let bound = metadata.isEmpty ? [] : try JSONSerialization.jsonObject(with: Data(metadata.utf8)) as! [[String]]
        check(bound == tags)
      }
    }
    for row in fixture["appData"] as! [[String: Any]] {
      let snapshot = row["snapshot"] as! String, raw = try wire(row["plan"]!)
      let envelope = try NativeOutboxPlan.object(snapshot), request = try NativeOutboxPlan.object(envelope["request"] as! String)
      check(NativeAppDataPolicy.claims(request))
      let leases = CapabilityLeaseRegistry(), registry = ApprovalTransportRegistry(leases: leases, schedule: { _, _ in })
      check(leases.register("soy-owner")); check(registry.register("soy-owner")); registry.setForeground(true); registry.setFocused("soy-owner", active: true)
      let token = registry.admit("soy-owner", snapshot: snapshot, wireId: "native-soy", reply: { _ in })!
      check(registry.take(token) != nil); check(!registry.mayReview(token)); check(!registry.approve(token))
      if row["accepted"] as! Bool {
        let captured = try NativeOutboxPlan.capture(snapshot: snapshot, raw: raw)
        check(captured.destinations.count == 2); check(registry.prepareOutbox(token, raw: raw)); check(registry.mayReview(token)); check(registry.approve(token))
        let send = try registry.reserveOutbox(token, group: "primary", wire: wire(row["primary"]!), relay: captured.destinations[0])
        var sends = 0; try registry.sendOutbox(token, operation: send) { sends += 1 }; check(sends == 1)
        denied { try registry.sendOutbox(token, operation: send) { sends += 1 } }; check(sends == 1)
      } else {
        denied { _ = try NativeOutboxPlan.capture(snapshot: snapshot, raw: raw) }
        check(!registry.prepareOutbox(token, raw: raw)); check(!registry.mayReview(token)); check(!registry.approve(token))
      }
    }
    for row in fixture["appDataMarkers"] as! [[String: Any]] {
      let snapshot = row["snapshot"] as! String, envelope = try NativeOutboxPlan.object(snapshot)
      check(NativeAppDataPolicy.claims(try NativeOutboxPlan.object(envelope["request"] as! String)))
      let leases = CapabilityLeaseRegistry(), registry = ApprovalTransportRegistry(leases: leases, schedule: { _, _ in })
      check(leases.register("marker-sign")); check(registry.register("marker-sign")); registry.setForeground(true); registry.setFocused("marker-sign", active: true)
      let token = registry.admit("marker-sign", snapshot: snapshot, wireId: "native-soy", reply: { _ in })!
      check(registry.take(token) != nil); check(!registry.mayReview(token)); check(!registry.prepareSigning(token, raw: try wire(row["signing"]!))); check(!registry.approve(token))
    }
    let markerRow = (fixture["appData"] as! [[String: Any]])[0]
    var markerEnvelope = try NativeOutboxPlan.object(markerRow["snapshot"] as! String)
    var markerRequest = try NativeOutboxPlan.object(markerEnvelope["request"] as! String)
    var markerEvent = markerRequest["event"] as! [String: Any]; markerEvent["tags"] = [(markerEvent["tags"] as! [[String]])[0]]
    markerRequest["event"] = markerEvent; markerEnvelope["request"] = try wire(markerRequest)
    check(NativeAppDataPolicy.claims(markerRequest))
    let markerLeases = CapabilityLeaseRegistry(), markerRegistry = ApprovalTransportRegistry(leases: markerLeases, schedule: { _, _ in })
    check(markerLeases.register("marker-owner")); check(markerRegistry.register("marker-owner")); markerRegistry.setForeground(true); markerRegistry.setFocused("marker-owner", active: true)
    let markerToken = markerRegistry.admit("marker-owner", snapshot: try wire(markerEnvelope), wireId: "native-soy", reply: { _ in })!
    check(markerRegistry.take(markerToken) != nil); check(!markerRegistry.mayReview(markerToken)); check(!markerRegistry.approve(markerToken))
    try exactUnicodeSource(fixture)
    let snapshot = fixture["snapshot"] as! String, raw = try wire(fixture["plan"]!)
    let primary = try wire(fixture["primary"]!), list = try wire(fixture["list"]!)
    let plan = try NativeOutboxPlan.capture(snapshot: snapshot, raw: raw)
    check(plan.destinations.count == 2); let relay = plan.destinations[0]
    let send = try plan.reserve(group: "primary", wire: primary, relay: relay)
    check(send.eventId == (fixture["primary"] as! [String: Any])["id"] as! String)
    check(send.frame.hasPrefix("[\"EVENT\",")); check(!send.wasAttempted)
    let author = (fixture["primary"] as! [String: Any])["pubkey"] as! String
    let resumedEvent = try NativeOutboxPlan.redelivery(primary, user: author, relays: plan.destinations, deadline: send.deadline)
    check(resumedEvent[relay]?.frame == send.frame)
    check(resumedEvent[relay]?.eventId == send.eventId)
    denied { _ = try NativeOutboxPlan.redelivery(primary, user: String(repeating: "f", count: 64), relays: [relay], deadline: send.deadline) }
    denied { _ = try NativeOutboxPlan.redelivery(primary, user: author, relays: [relay,relay], deadline: send.deadline) }
    let sender = OutboxPublicationOwner()
    let redeliveryID = UUID().uuidString.lowercased()
    sender.synchronizeRedelivery(user: author, epoch: 1, connected: true)
    check(try !sender.beginRedelivery(token: redeliveryID, user: author, epoch: 1, event: primary, relays: wire([relay])))
    sender.redeliveryForeground(true)
    check(try !sender.beginRedelivery(token: redeliveryID, user: author, epoch: 2, event: primary, relays: wire([relay])))
    check(try sender.beginRedelivery(token: redeliveryID, user: author, epoch: 1, event: primary, relays: wire([relay])))
    check(try !sender.beginRedelivery(token: redeliveryID, user: author, epoch: 1, event: primary, relays: wire([relay])))
    sender.redeliveryForeground(false)
    denied { _ = try plan.reserve(group: "primary", wire: primary, relay: relay) }
    var secondEvent = fixture["plan"] as! [String: Any]; secondEvent["ancillary"] = fixture["list"]
    denied { _ = try NativeOutboxPlan.capture(snapshot: snapshot, raw: wire(secondEvent)) }
    denied { _ = try plan.reserve(group: "primary", wire: list, relay: plan.destinations[1]) }
    denied { _ = try plan.reserve(group: "relay-list", wire: list, relay: relay) }
    denied { _ = try plan.reserve(group: "primary", wire: primary, relay: "wss://elsewhere.org/") }
    denied { _ = try plan.reserve(group: "unknown", wire: primary, relay: plan.destinations[1]) }
    var changed = fixture["primary"] as! [String: Any]; changed["content"] = "changed"
    denied { _ = try plan.reserve(group: "primary", wire: wire(changed), relay: plan.destinations[1]) }
    changed = fixture["primary"] as! [String: Any]; changed["sig"] = String(repeating: "0", count: 128)
    denied { _ = try plan.reserve(group: "primary", wire: wire(changed), relay: plan.destinations[1]) }
    check(try plan.reserve(group: "primary", wire: primary, relay: plan.destinations[1]).deadline == send.deadline)
    for key in ["selectedPubkey", "hash"] {
      var mutation = fixture["plan"] as! [String: Any]; var event = mutation["event"] as! [String: Any]
      event[key] = String(repeating: "0", count: 64); mutation["event"] = event
      denied { _ = try NativeOutboxPlan.capture(snapshot: snapshot, raw: wire(mutation)) }
    }
    var noGrant = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as! [String: Any]
    var registration = noGrant["registration"] as! [String: Any]; registration["domains"] = ["relay"]; noGrant["registration"] = registration
    denied { _ = try NativeOutboxPlan.capture(snapshot: wire(noGrant), raw: raw) }
    var bookmarkEnvelope = try NativeOutboxPlan.object(snapshot)
    var bookmarkRequest = try NativeOutboxPlan.object(bookmarkEnvelope["request"] as! String)
    bookmarkRequest["type"] = NativeOutboxPlan.bookmarkPublish
    bookmarkRequest.removeValue(forKey: "options")
    let bookmarkEvent: [String: Any] = ["kind": 10003, "created_at": 1, "tags": [[String]](), "content": "Ag" + String(repeating: "A", count: 130)]
    bookmarkRequest["event"] = bookmarkEvent
    var bookmarkOwner = bookmarkEnvelope["registration"] as! [String: Any]
    bookmarkOwner["domains"] = ["identity", "lists", "relay"]
    bookmarkEnvelope["registration"] = bookmarkOwner
    bookmarkEnvelope["request"] = try wire(bookmarkRequest)
    var bookmarkPlan = fixture["plan"] as! [String: Any]
    var bookmarkReview = bookmarkPlan["event"] as! [String: Any]
    bookmarkReview["event"] = bookmarkEvent
    bookmarkReview["hash"] = try NativeOutboxPlan.eventHash(bookmarkEvent, identity: bookmarkOwner["user"] as! String)
    bookmarkPlan["event"] = bookmarkReview
    let privatePlan = try NativeOutboxPlan.capture(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkPlan))
    check(privatePlan.destinations == plan.destinations)
    _ = try NativeOutboxPlan.signingSnapshot(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkReview))
    bookmarkRequest["type"] = "relay.publish"
    bookmarkEnvelope["request"] = try wire(bookmarkRequest)
    denied { _ = try NativeOutboxPlan.capture(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkPlan)) }
    denied { _ = try NativeOutboxPlan.signingSnapshot(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkReview)) }
    let approvedRecipient = String(repeating: "b", count: 64)
    bookmarkOwner["fixture"] = "published"
    bookmarkOwner["domains"] = ["relay"]
    bookmarkEnvelope["registration"] = bookmarkOwner
    for ciphertext in [bookmarkEvent["content"] as! String, "AAAAAAAAAAAAAAAAAAAAAA==?iv=AAAAAAAAAAAAAAAAAAAAAA=="] {
      let directEvent: [String: Any] = ["kind": 4, "created_at": 1, "tags": [["p", approvedRecipient]], "content": ciphertext]
      bookmarkRequest["type"] = NativeOutboxPlan.directPublish
      bookmarkRequest["event"] = directEvent
      bookmarkEnvelope["request"] = try wire(bookmarkRequest)
      bookmarkReview["event"] = directEvent
      bookmarkReview["hash"] = try NativeOutboxPlan.eventHash(directEvent, identity: bookmarkOwner["user"] as! String)
      bookmarkPlan["event"] = bookmarkReview
      let directPlan = try NativeOutboxPlan.capture(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkPlan))
      check(directPlan.destinations == plan.destinations)
      _ = try NativeOutboxPlan.signingSnapshot(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkReview))
      bookmarkRequest["type"] = "relay.publish"
      bookmarkEnvelope["request"] = try wire(bookmarkRequest)
      denied { _ = try NativeOutboxPlan.capture(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkPlan)) }
      denied { _ = try NativeOutboxPlan.signingSnapshot(snapshot: wire(bookmarkEnvelope), raw: wire(bookmarkReview)) }
    }
    var relayRequest = try NativeOutboxPlan.object(noGrant["request"] as! String)
    relayRequest["type"] = "relay.publish"; relayRequest.removeValue(forKey:"options")
    noGrant["request"] = try wire(relayRequest)
    let rawOwner = try NativeOutboxPlan.capture(snapshot: wire(noGrant), raw: raw)
    check(try rawOwner.reserve(group:"primary", wire:primary, relay:relay).eventId == send.eventId)
    denied { _ = try NativeOutboxPlan.capture(snapshot: snapshot, raw: String(repeating: "[", count: 30) + "0" + String(repeating: "]", count: 30)) }
    let leases = CapabilityLeaseRegistry(); check(leases.register("owner-a"))
    let registry = ApprovalTransportRegistry(leases: leases, schedule: { _, _ in })
    check(registry.register("owner-a")); registry.setForeground(true); registry.setFocused("owner-a", active: true)
    let (replies, receiver) = AsyncStream<String?>.makeStream()
    let token = registry.admit("owner-a", snapshot: snapshot, wireId: "native-outbox-publication", reply: { receiver.yield($0) })!
    check(registry.take(token) == snapshot); check(!registry.mayReview(token)); check(!registry.approve(token))
    check(registry.prepareOutbox(token, raw: raw)); check(!registry.prepareOutbox(token, raw: raw))
    check(registry.mayReview(token)); check(registry.approve(token)); check(!registry.prepareOutbox(token, raw: raw))
    let operation = try registry.reserveOutbox(token, group: "primary", wire: primary, relay: relay)
    var sends = 0
    denied { try registry.sendOutbox(token, operation: send) { sends += 1 } }; check(sends == 0)
    try registry.sendOutbox(token, operation: operation) { sends += 1 }; check(sends == 1)
    denied { try registry.sendOutbox(token, operation: operation) { sends += 1 } }; check(sends == 1)
    let next = try registry.reserveOutbox(token, group: "primary", wire: primary, relay: plan.destinations[1])
    registry.setForeground(false)
    var iterator = replies.makeAsyncIterator()
    let interrupted = try NativeOutboxPlan.object(await iterator.next()!! )
    check(interrupted["error"] as? String == "publication result unknown")
    denied { try registry.sendOutbox(token, operation: next) { sends += 1 } }; check(sends == 1)
    registry.setForeground(true); registry.resume()
    denied { try registry.sendOutbox(token, operation: next) { sends += 1 } }; check(sends == 1)
    var tooLarge = fixture["plan"] as! [String: Any], largeEvent = (tooLarge["event"] as! [String: Any])["event"] as! [String: Any]
    largeEvent["content"] = String(repeating: "x", count: 8192)
    let canonical: [Any] = [0, (fixture["primary"] as! [String: Any])["pubkey"]!, largeEvent["created_at"]!, largeEvent["kind"]!, largeEvent["tags"]!, largeEvent["content"]!]
    let largeHash = SHA256.hash(data: try JSONSerialization.data(withJSONObject: canonical, options: [.withoutEscapingSlashes])).map { String(format: "%02x", $0) }.joined()
    var largeCaptured = tooLarge["event"] as! [String: Any]; largeCaptured["event"] = largeEvent; largeCaptured["hash"] = largeHash; tooLarge["event"] = largeCaptured
    var largeSnapshot = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as! [String: Any]
    var largeRequest = try JSONSerialization.jsonObject(with: Data((largeSnapshot["request"] as! String).utf8)) as! [String: Any]; largeRequest["event"] = largeEvent; largeSnapshot["request"] = try wire(largeRequest)
    denied { _ = try NativeOutboxPlan.capture(snapshot: wire(largeSnapshot), raw: wire(tooLarge)) }
    let ack = OutboxAcknowledgement(send.eventId)
    check(try ack.classify("[\"NOTICE\",\"ordinary\"]") == .other); check(ack.result == nil)
    check(try ack.classify("[\"OK\",\"wrong-id\",true,\"other\"]") == .other); check(ack.result == nil)
    denied { _ = try ack.classify("[\"OK\",\"\(send.eventId)\",1,\"bad\"]") }; check(ack.result == nil)
    check(try ack.classify("[\"OK\",\"\(send.eventId)\",true,\"accepted\"]") == .eose)
    check(ack.result?.accepted == true); check(ack.result?.reason == "accepted")
    denied { _ = try ack.classify("invalid JSON") }; check(ack.result?.accepted == true)
    _ = try ack.classify("[\"OK\",\"\(send.eventId)\",false,\"later contradictory response\"]"); check(ack.result?.accepted == true)
    let rejected = OutboxAcknowledgement(send.eventId)
    _ = try rejected.classify("[\"OK\",\"\(send.eventId)\",false,\"blocked\"]")
    check(rejected.result?.accepted == false); check(rejected.result?.reason == "blocked")
    try acknowledgementBounds(send.eventId)
    print("{\"status\":\"passed\",\"assertions\":\(assertions),\"scope\":\"native plan and approval core only\"}")
  }
}
