import CryptoKit
import Foundation

private final class PublishedReceipts: @unchecked Sendable {
  private let lock = NSLock()
  private var receipts: [[String: String]] = []
  func append(_ receipt: [String: String]) { lock.withLock { receipts.append(receipt) } }
  var items: [[String: String]] { lock.withLock { receipts } }
}

@MainActor @main struct NeighborReceiptProof {
  private let registry = ApprovalTransport.registry
  private let routes = NativeNeighborRoutes.shared
  private let links = NeighborLinks.shared
  private let peer = NeighborLan.shared
  private let owner = OutboxPublicationOwner()
  private let notices = PublishedReceipts()
  private let replies = AsyncStream<String>.makeStream()
  private let generation = "controlled-neighbor-generation"
  private let session = "controlled-neighbor-link"
  private let publisher = String(repeating: "a", count: 64)
  private let app = "controlled-neighbor-publication"
  private let signed: [String: Any]
  private let event: String
  private let signedWire: String
  private var address = ""
  private let unrelatedAddress = "neighborhood://" + String(repeating: "c", count: 64)
  private var registration = ""
  private var rows = ""
  private var snapshot = ""
  private var plan = ""

  private init(_ fixture: [String: Any]) throws {
    signed = fixture["primary"] as! [String: Any]
    event = signed["id"] as! String
    signedWire = try proofWire(signed)
    let user = signed["pubkey"] as! String
    let digest = SHA256.hash(data: Data([session, user, publisher, app].joined(separator: "\u{0}").utf8))
    address = "neighborhood://" + digest.map { String(format: "%02x", $0) }.joined()
    try links.join(session, account: user)
    let peerKey = links.status()["peerKey"]!
    let fields: [String: Any] = ["fixture": "published", "user": user, "publisher": publisher, "appId": app,
      "version": String(repeating: "b", count: 64), "epoch": 1, "generation": generation,
      "sessionId": "controlled-native-session", "instanceId": "controlled-instance", "domains": ["relay", "outbox", "neighbor"]]
    registration = try proofWire(fields)
    rows = try proofWire([address, unrelatedAddress].map { address in
      ["address": address, "wireKey": "nearby", "peers": [["peerKey": peerKey, "session": session]]] as [String: Any]
    })
    try routes.replace(registration, rows: rows)
    var envelope = try NativeOutboxPlan.object(fixture["snapshot"] as! String)
    var request = try NativeOutboxPlan.object(envelope["request"] as! String)
    request["options"] = ["toOutbox": false, "relays": [address]] as [String: Any]
    envelope["registration"] = fields
    envelope["request"] = try proofWire(request)
    snapshot = try proofWire(envelope)
    var prepared = fixture["plan"] as! [String: Any]
    var review = prepared["event"] as! [String: Any]
    review["destinations"] = [address]
    prepared["event"] = review
    prepared["destinations"] = [["relay": address, "sources": [["kind": "explicit"]]]]
    prepared["ownSource"] = "skipped"
    plan = try proofWire(prepared)
    require(CapabilityTransport.leases.register(generation), "register lease")
    require(registry.register(generation), "register approval")
    registry.setForeground(true)
    registry.setFocused(generation, active: true)
    links.observe { [notices] name, data in if name == "onNeighborPublished" { notices.append(data) } }
    owner.configureNearby(send: { [links] route, id, frame, ack in
      links.enqueue(route, event: id, frame: frame, acknowledged: ack)
    }, report: { [links] route, frame in links.reportPublished(route, frame: frame) })
  }

  private func require(_ condition: Bool, _ message: String) {
    precondition(condition, message)
  }

  private func approve(_ id: String) -> String {
    let token = registry.admit(generation, snapshot: snapshot, wireId: id) { [reply = replies.continuation] raw in
      if let raw { reply.yield(raw) }
    }!
    require(registry.take(token) == snapshot, "read admitted request")
    require(registry.prepareOutbox(token, raw: plan), "freeze exact reviewed event and route")
    require(registry.mayReview(token) && registry.approve(token), "approve native request")
    return token
  }

  private func start(_ token: String) -> Task<String, Error> {
    Task { [owner, signedWire, address] in
      try await owner.publish(token: token, group: "primary", event: signedWire, relay: address)
    }
  }

  private func wait(_ stream: inout AsyncStream<NeighborLan.Delivery>.Iterator) async throws -> NeighborLan.Delivery {
    let delivery = await stream.next(isolation: MainActor.shared)!
    let wire = try JSONSerialization.jsonObject(with: Data(delivery.frame.utf8)) as! [Any]
    require(delivery.session == session && delivery.event == event, "peer received the correct routed event ID")
    require(wire.count == 2 && wire[0] as? String == "EVENT", "peer received a native EVENT")
    let displayed = wire[1] as! [String: Any]
    require(NSDictionary(dictionary: displayed).isEqual(to: signed), "peer received the exact signed event")
    return delivery
  }

  private func result(_ task: Task<String, Error>) async throws -> [String: String] {
    let receipt = try NativeOutboxPlan.object(await task.value) as! [String: String]
    require(Set(receipt.keys) == Set(["relay", "eventId", "status", "reason"]), "ordinary native receipt shape")
    require(receipt["relay"] == address && receipt["eventId"] == event, "receipt stays correlated to destination and event")
    proofOwnerIdle(owner)
    return receipt
  }

  private func checkNotice() throws {
    let items = notices.items
    require(items.count == 1, "only one authorized success notification")
    let value = items[0]
    require(value["session"] == session && value["peerKey"] == links.status()["peerKey"] &&
      value["user"] == signed["pubkey"] as? String && value["wireKey"] == "nearby" && value["scope"] == "neighborhood",
      "authorized success notification keeps original route scope")
    let event = try NativeOutboxPlan.object(value["event"]!)
    require(NSDictionary(dictionary: event).isEqual(to: signed), "authorized success notification keeps original signed event")
  }

  private func run(_ mode: String) async throws -> [String: Any] {
    let token = approve("native-outbox-publication")
    if mode == "revoked-before-handoff" {
      registry.cancel(token)
      do {
        _ = try await start(token).value
        preconditionFailure("Revoked approval permitted publication")
      } catch NativeOutboxPlan.Failure.revoked { /* expected */ }
      proofOwnerIdle(owner)
      require(peer.handoffs == 0 && notices.items.isEmpty, "revoked operation did not reach the peer")
      return ["status": "passed", "handoffs": 0, "published": 0]
    }

    var deliveries = peer.packets.stream.makeAsyncIterator()
    let publication = start(token)
    let delivered = try await wait(&deliveries)
    require(notices.items.isEmpty, "event handoff alone is not success")
    require(peer.handoffs == 1, "one native handoff before the peer's ACK")
    var followup: String?
    if mode == "approval-revoked-and-regranted" {
      registry.cancel(token)
      var replies = replies.stream.makeAsyncIterator()
      let denial = try NativeOutboxPlan.object(await replies.next(isolation: MainActor.shared)!)
      require(denial["id"] as? String == "native-outbox-publication" && denial["ok"] as? Bool == false &&
        denial["error"] as? String == "publication result unknown", "revocation preserves uncertain delivery in correlated response")
      followup = approve("fresh-approval")
      require(!registry.isApproved(token), "a fresh grant cannot revive the old approval")
    } else if mode == "route-revoked-and-regranted" {
      let scope = try NativeNeighborRoutes.Scope(NativeOutboxPlan.object(registration))
      let unrelated = try routes.capture(scope, address: unrelatedAddress)
      try routes.remove(registration, address: address)
      require(routes.current(unrelated), "targeted withdrawal leaves the unrelated route intact")
      try routes.replace(registration, rows: rows)
      require(routes.current(unrelated), "regrant leaves the unrelated route revision intact")
      require(registry.isApproved(token), "the approval is still live, but its original route revision is not")
    }
    delivered.acknowledge(mode != "peer-ack-unavailable")
    let receipt = try await result(publication)
    let published = notices.items.count
    let live = mode == "approved-live"
    let expectedStatus = live ? "accepted" : "unknown"
    let expectedReason = live ? "paired phone accepted the event" : (mode == "peer-ack-unavailable" ? "peer acknowledgement unavailable" : "revoked")
    var report: [String: Any] = ["status": "failed", "receipt": receipt, "published": published, "handoffs": peer.handoffs]
    guard receipt["status"] == expectedStatus, receipt["reason"] == expectedReason,
      published == (live ? 1 : 0) else { return report }

    if live {
      try checkNotice()
    } else if mode != "peer-ack-unavailable" {
      if followup == nil {
        registry.cancel(token)
        followup = approve("fresh-approval")
      }
      let freshPublication = start(followup!)
      let freshDelivery = try await wait(&deliveries)
      freshDelivery.acknowledge(true)
      let fresh = try await result(freshPublication)
      require(fresh["status"] == "accepted" && peer.handoffs == 2, "new review authorizes an independent successful publication")
      try checkNotice()
      report["freshReceipt"] = fresh
      report["freshPublished"] = notices.items.count
    }
    report["status"] = "passed"
    return report
  }

  static func main() async throws {
    let args = CommandLine.arguments
    let fixture = try NativeOutboxPlan.object(String(contentsOfFile: args[1], encoding: .utf8))
    let proof = try NeighborReceiptProof(fixture)
    let report = try await proof.run(args[2])
    print(try proofWire(report))
    if report["status"] as? String != "passed" { exit(1) }
  }
}
