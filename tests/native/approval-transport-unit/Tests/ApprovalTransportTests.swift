import Foundation
import Testing
@testable import ApprovalTransport

private final class TestClock: NativeApprovalClock, @unchecked Sendable {
  private let lock = NSLock()
  private var value: Duration = .zero
  func now() -> Duration { lock.withLock { value } }
  func advance(_ seconds: Int64) { lock.withLock { value += .seconds(seconds) } }
}
private struct TestEntropy: NativeApprovalEntropy {
  func namespace() -> String { "approval-transport-test" }
}
private final class LeaseClock: @unchecked Sendable {
  private let lock = NSLock()
  private let origin = ContinuousClock.now
  private var offset: Duration = .zero
  func now() -> ContinuousClock.Instant { lock.withLock { origin.advanced(by: offset) } }
  func advance(_ seconds: Int64) { lock.withLock { offset += .seconds(seconds) } }
}
private final class TokenSource: @unchecked Sendable {
  private let lock = NSLock()
  private var next: Int
  init(start: Int = 0) { next = start }
  func token() -> String { lock.withLock { next += 1; return String(format: "00000000-0000-4000-8000-%012x", next) } }
}
private final class Scheduler: @unchecked Sendable {
  private let lock = NSLock()
  private var entries: [(Int, @Sendable () -> Void)] = []
  func add(_ seconds: Int, _ work: @escaping @Sendable () -> Void) { lock.withLock { entries.append((seconds, work)) } }
  var delays: [Int] { lock.withLock { entries.map(\.0) } }
}
private final class Replies: @unchecked Sendable {
  private let lock = NSLock()
  private var values: [String?] = []
  func add(_ value: String?) { lock.withLock { values.append(value) } }
  var all: [String?] { lock.withLock { values } }
}
private struct Harness {
  let generation: String
  let approvalClock: TestClock
  let leaseClock: LeaseClock
  let leases: CapabilityLeaseRegistry
  let scheduler: Scheduler
  let registry: ApprovalTransportRegistry

  init(generation: String = "generation-a", tokenSource: TokenSource = TokenSource()) {
    self.generation = generation
    approvalClock = TestClock()
    leaseClock = LeaseClock()
    leases = CapabilityLeaseRegistry(now: leaseClock.now)
    scheduler = Scheduler()
    let authority = NativeApprovalAuthority(testingClock: approvalClock, testingEntropy: TestEntropy())
    registry = ApprovalTransportRegistry(leases: leases, authority: authority,
      token: tokenSource.token, schedule: scheduler.add)
    #expect(leases.register(generation))
    #expect(registry.register(generation))
  }

  func focusAndForeground() {
    registry.setForeground(true)
    registry.setFocused(generation, active: true)
  }

  func admit(_ sequence: UInt64, id: String? = "wire-id", snapshot: String? = nil,
             replies: Replies = Replies()) -> (String, Replies) {
    let request: [String: Any] = ["type": "relay.publish", "id": id ?? "wire-id",
      "event": ["kind": 1, "content": "Owned ordinary approval fixture", "tags": [], "created_at": 1]]
    let raw = String(decoding: try! JSONSerialization.data(withJSONObject: request), as: UTF8.self)
    let ordinary = String(decoding: try! JSONSerialization.data(withJSONObject:
      ["registration": [String: String](), "request": raw]), as: UTF8.self)
    #expect(leases.consumeSequence(generation, sequence: sequence))
    let token = registry.admit(generation, snapshot: snapshot ?? ordinary, wireId: id) { replies.add($0) }
    return (try! #require(token), replies)
  }
}

private func waitForReplies(_ replies: Replies, count: Int) async {
  for _ in 0..<100 {
    if replies.all.count == count { return }
    try? await Task.sleep(for: .milliseconds(5))
  }
}

@Test func interleavedSequenceAndIndependentDeadlines() async {
  let harness = Harness()
  harness.focusAndForeground()
  let ordinary = try! #require(harness.leases.admit(harness.generation, sequence: 1, snapshot: "ordinary"))
  let (approval, replies) = harness.admit(2)
  #expect(!harness.leases.consumeSequence(harness.generation, sequence: 2))
  #expect(harness.leases.admit(harness.generation, sequence: 3, snapshot: "next") != nil)
  #expect(harness.scheduler.delays == [600])
  #expect(harness.registry.take(approval) != nil)

  harness.leaseClock.advance(26)
  #expect(!harness.leases.isActive(ordinary))
  #expect(harness.registry.isLive(approval))
  harness.approvalClock.advance(599)
  #expect(harness.registry.isLive(approval))
  harness.approvalClock.advance(1)
  harness.registry.sweep()
  await waitForReplies(replies, count: 1)
  #expect(!harness.registry.isLive(approval))
  let denial = try! #require(replies.all.first!)
  let value = try! #require(JSONSerialization.jsonObject(with: Data(denial.utf8)) as? [String: Any])
  #expect(value["id"] as? String == "wire-id")
  #expect(value["error"] as? String == "approval denied")
}

@Test func pendingSurvivesBackgroundButApprovedGrantIsRevoked() async {
  let harness = Harness()
  harness.focusAndForeground()
  let (token, replies) = harness.admit(1)
  #expect(harness.registry.take(token) != nil)
  harness.registry.setForeground(false)
  #expect(harness.registry.isLive(token))
  #expect(!harness.registry.mayReview(token))
  harness.registry.setForeground(true)
  #expect(!harness.registry.mayReview(token), "Background pauses review until explicit resume")
  harness.registry.resume()
  #expect(harness.registry.mayReview(token))
  #expect(harness.registry.approve(token))
  #expect(harness.registry.isApproved(token))
  harness.registry.setForeground(false)
  await waitForReplies(replies, count: 1)
  #expect(!harness.registry.isLive(token))
  #expect(!harness.registry.isApproved(token))
}

@Test func focusChangeRevokesApprovedGrantButRetainsPendingRows() async {
  let harness = Harness()
  harness.focusAndForeground()
  let (approved, approvedReplies) = harness.admit(1, id: "approved")
  let (pending, _) = harness.admit(2, id: "pending")
  #expect(harness.registry.take(approved) != nil)
  #expect(harness.registry.take(pending) != nil)
  #expect(harness.registry.approve(approved))
  #expect(harness.leases.register("generation-b"))
  #expect(harness.registry.register("generation-b"))
  harness.registry.setFocused("generation-b", active: true)
  await waitForReplies(approvedReplies, count: 1)
  #expect(!harness.registry.isApproved(approved))
  #expect(harness.registry.isLive(pending))
  #expect(!harness.registry.mayReview(pending))
  harness.registry.setFocused("generation-b", active: false)
  harness.registry.setFocused(harness.generation, active: true)
  #expect(harness.registry.mayReview(pending))
}

@Test func takeApproveAndReplayAreOneUseAndStaleTokensCannotAffectReplacement() {
  let harness = Harness()
  harness.focusAndForeground()
  let (token, _) = harness.admit(1)
  #expect(harness.registry.take(token) != nil)
  #expect(harness.registry.take(token) == nil)
  #expect(harness.registry.approve(token))
  #expect(!harness.registry.approve(token))
  #expect(harness.registry.isApproved(token))
  harness.registry.revoke(harness.generation)
  #expect(!harness.registry.isLive(token))
  #expect(!harness.registry.isApproved(token))
  #expect(harness.registry.register(harness.generation))
  harness.focusAndForeground()
  let (replacement, _) = harness.admit(2, id: "replacement")
  #expect(harness.registry.take(replacement) != nil)
  harness.registry.cancel(token)
  harness.registry.finish(token, response: nil)
  #expect(harness.registry.isLive(replacement))
  #expect(!harness.registry.isLive("00000000-0000-4000-8000-ffffffffffff"))
}

@Test func tokenFromForeignTransportCannotAffectAnotherOwner() {
  let first = Harness(generation: "first", tokenSource: TokenSource(start: 10))
  let second = Harness(generation: "second", tokenSource: TokenSource(start: 20))
  first.focusAndForeground(); second.focusAndForeground()
  let (foreign, _) = first.admit(1)
  let (local, _) = second.admit(1)
  #expect(first.registry.take(foreign) != nil)
  #expect(second.registry.take(local) != nil)
  second.registry.cancel(foreign)
  second.registry.finish(foreign, response: nil)
  #expect(second.registry.isLive(local))
  #expect(first.registry.isLive(foreign))
}

@Test func dismissRejectsCurrentAndPausesRemainingReview() async {
  let harness = Harness()
  harness.focusAndForeground()
  let (first, firstReplies) = harness.admit(1, id: "first")
  let (second, _) = harness.admit(2, id: "second")
  #expect(harness.registry.take(first) != nil)
  #expect(harness.registry.take(second) != nil)
  #expect(harness.registry.mayReview(first))
  harness.registry.dismiss(first)
  await waitForReplies(firstReplies, count: 1)
  #expect(!harness.registry.isLive(first))
  #expect(!harness.registry.mayReview(second))
  harness.registry.resume()
  #expect(harness.registry.mayReview(second))
}

@Test func terminalSuccessChecksCorrelationAndConsumesBeforeReply() async {
  let harness = Harness()
  harness.focusAndForeground()
  let replies = Replies()
  let (token, _) = harness.admit(1, id: "publish-1", replies: replies)
  #expect(harness.registry.take(token) != nil)
  #expect(harness.registry.approve(token))
  let response = "{\"type\":\"relay.publish.result\",\"id\":\"publish-1\",\"ok\":true,\"eventId\":\"" +
    String(repeating: "a", count: 64) + "\"}"
  harness.registry.finish(token, response: response)
  await waitForReplies(replies, count: 1)
  #expect(replies.all == [response])
  #expect(!harness.registry.isLive(token))
  #expect(!harness.registry.isApproved(token))
}

@MainActor @Test func terminalSuccessIsRecheckedAfterBackgroundBeforeMainActorDelivery() async {
  let harness = Harness()
  harness.focusAndForeground()
  let (token, replies) = harness.admit(1, id: "publish-race")
  #expect(harness.registry.take(token) != nil)
  #expect(harness.registry.approve(token))
  let response = "{\"type\":\"relay.publish.result\",\"id\":\"publish-race\",\"ok\":true}"
  // finish queues its final guard on this actor. Revocation wins before this turn yields.
  harness.registry.finish(token, response: response)
  harness.registry.setForeground(false)
  await waitForReplies(replies, count: 1)
  let denial = try! #require(replies.all.first!)
  let value = try! #require(JSONSerialization.jsonObject(with: Data(denial.utf8)) as? [String: Any])
  #expect(value["id"] as? String == "publish-race")
  #expect(value["ok"] as? Bool == false)
  #expect(replies.all == [denial])
}

@Test func wrongOrMalformedTerminalResponseFailsClosedWithExactDenial() async {
  for (index, response) in [
    "{\"type\":\"relay.publish.result\",\"id\":\"wrong\",\"ok\":true}",
    "{\"type\":\"relay.publish.result\",\"id\":\"publish-1\"}",
    "not-json",
  ].enumerated() {
    let harness = Harness(generation: "generation-\(index)")
    harness.focusAndForeground()
    let (token, replies) = harness.admit(1, id: "publish-1")
    #expect(harness.registry.take(token) != nil)
    #expect(harness.registry.approve(token))
    harness.registry.finish(token, response: response)
    await waitForReplies(replies, count: 1)
    let denial = try! #require(replies.all.first!)
    let value = try! #require(JSONSerialization.jsonObject(with: Data(denial.utf8)) as? [String: Any])
    #expect(value["type"] as? String == "relay.publish.result")
    #expect(value["id"] as? String == "publish-1")
    #expect(value["ok"] as? Bool == false)
    #expect(!harness.registry.isLive(token))
  }
}

@Test func malformedWireIdUsesNullDenialAndCleansUp() async {
  let harness = Harness()
  harness.focusAndForeground()
  let (token, replies) = harness.admit(1, id: nil)
  #expect(harness.registry.take(token) != nil)
  harness.registry.cancel(token)
  await waitForReplies(replies, count: 1)
  #expect(replies.all.count == 1)
  #expect(replies.all[0] == nil)
  #expect(!harness.registry.isLive(token))
}

@Test func exactConfigurationDomainsAndPublishRecognition() throws {
  func raw(fixture: String, domains: [String]) throws -> String {
    let value: [String: Any] = ["sessionId": "session", "epoch": 1,
      "user": String(repeating: "1", count: 64), "publisher": String(repeating: "2", count: 64),
      "appId": "approval-lab", "version": String(repeating: "3", count: 64),
      "instanceId": "instance", "fixture": fixture, "domains": domains]
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  let archive = try CapabilityConfiguration(raw(fixture: "approval-lab-v1",
    domains: ["identity", "relay", "theme"]), generation: "generation")
  #expect(archive.fixture == "approval-lab-v1")
  #expect(archive.approvalWireId("{\"type\":\"relay.publish\",\"id\":\"archived\",\"event\":{}}").wireId == "archived")
  let archive2 = try CapabilityConfiguration(raw(fixture: "approval-lab-v2",
    domains: ["identity", "relay", "theme"]), generation: "generation")
  #expect(archive2.fixture == "approval-lab-v2")
  #expect(archive2.approvalWireId("{\"type\":\"relay.publish\",\"id\":\"archive2\",\"event\":{}}").wireId == "archive2")
  let archive3 = try CapabilityConfiguration(raw(fixture: "approval-lab-v3",
    domains: ["identity", "relay", "theme"]), generation: "generation")
  #expect(archive3.fixture == "approval-lab-v3")
  #expect(archive3.domains == Set(["identity", "relay", "theme"]))
  #expect(archive3.approvalWireId("{\"type\":\"relay.publish\",\"id\":\"archive3\",\"event\":{}}").wireId == "archive3")
  for fixture in ["approval-lab-v1", "approval-lab-v2", "approval-lab-v3"] {
    #expect(throws: (any Error).self) {
      _ = try CapabilityConfiguration(raw(fixture: fixture, domains: ["identity", "theme"]), generation: "generation")
    }
    #expect(throws: (any Error).self) {
      _ = try CapabilityConfiguration(raw(fixture: fixture, domains: ["identity", "relay", "theme", "storage"]), generation: "generation")
    }
    #expect(throws: (any Error).self) {
      _ = try CapabilityConfiguration(raw(fixture: fixture, domains: ["identity", "relay", "theme", "relay"]), generation: "generation")
    }
  }
  #expect(throws: (any Error).self) {
    _ = try CapabilityConfiguration(raw(fixture: "approval-lab-v4", domains: ["identity", "relay", "theme"]), generation: "generation")
  }
  for fixture in ["routing-lab-v1", "routing-lab-peer-v1"] {
    let domains = ["intent", "inc", "notify", "config", "theme"]
    let restored = try CapabilityConfiguration(raw(fixture: fixture, domains: domains), generation: "generation")
    #expect(restored.fixture == fixture)
    #expect(throws: (any Error).self) {
      _ = try CapabilityConfiguration(raw(fixture: fixture, domains: domains + ["relay"]), generation: "generation")
    }
  }
  for fixture in ["feed-lab-v1", "feed-lab-v2"] {
    let domains = ["identity", "outbox", "relay", "theme"]
    let archivedFeed = try CapabilityConfiguration(raw(fixture: fixture, domains: domains), generation: "feed-generation")
    #expect(archivedFeed.fixture == fixture)
    #expect(archivedFeed.domains == Set(domains))
    for invalid in [["identity", "relay", "theme"], domains + ["storage"], domains + ["relay"]] {
      #expect(throws: (any Error).self) {
        _ = try CapabilityConfiguration(raw(fixture: fixture, domains: invalid), generation: "generation")
      }
    }
  }
  #expect(throws: (any Error).self) {
    _ = try CapabilityConfiguration(raw(fixture: "feed-lab-v3", domains: ["identity", "outbox", "relay", "theme"]), generation: "generation")
  }
  let configuration = try CapabilityConfiguration(raw(fixture: "approval-lab",
    domains: ["identity", "relay", "theme"]), generation: "generation")
  #expect(configuration.approvalWireId("{\"type\":\"relay.publish\",\"id\":\"exact\",\"event\":{}}")
    .wireId == "exact")
  #expect(configuration.approvalWireId("{\"type\":\"relay.query\",\"id\":\"read\"}").recognized == false)
  #expect(configuration.approvalWireId("{\"type\":\"relay.publish\",\"id\":42}").recognized)
  #expect(configuration.approvalWireId("{\"type\":\"relay.publish\",\"id\":42}").wireId == nil)
  #expect(throws: (any Error).self) {
    _ = try CapabilityConfiguration(raw(fixture: "approval-lab", domains: ["identity", "theme"]), generation: "generation")
  }
  #expect(throws: (any Error).self) {
    _ = try CapabilityConfiguration(raw(fixture: "state-lab", domains: ["identity", "storage", "relay", "theme"]), generation: "generation")
  }
}


@Test func malformedEnvelopeOrRequestCannotReachReviewOrApproval() {
  for snapshot in ["not-json", "{\"registration\":{},\"request\":\"exact\"}",
      "{\"registration\":{},\"request\":\"[]\"}"] {
    let harness = Harness()
    harness.focusAndForeground()
    let (token, _) = harness.admit(1, snapshot: snapshot)
    #expect(harness.registry.take(token) != nil)
    #expect(!harness.registry.mayReview(token))
    #expect(!harness.registry.approve(token))
    #expect(!harness.registry.isApproved(token))
    harness.registry.finish(token, response: nil)
  }
}

@Test func claimedRawAppDataReportsOnlyCorrelatedPreApprovalFailure() async throws {
  let harness = Harness()
  harness.focusAndForeground()
  let snapshot = #"{"registration":{},"request":"{\"type\":\"relay.publish\",\"id\":\"soy-error\",\"event\":{\"kind\":30078,\"content\":\"{}\",\"tags\":[[\"d\",\"soy.app-data/1:claimed\"]]}}"}"#
  let (token, replies) = harness.admit(1, id: "soy-error", snapshot: snapshot)
  #expect(harness.registry.take(token) != nil)
  #expect(!harness.registry.mayReview(token))
  #expect(!harness.registry.approve(token))
  harness.registry.failOutbox(token, error: "app-data-conflict")
  await waitForReplies(replies, count: 1)
  let response = try #require(replies.all.first!)
  let row = try #require(JSONSerialization.jsonObject(with: Data(response.utf8)) as? [String: Any])
  #expect(row["type"] as? String == "relay.publish.result")
  #expect(row["id"] as? String == "soy-error")
  #expect(row["ok"] as? Bool == false)
  #expect(row["error"] as? String == "app-data-conflict")
  #expect(!harness.registry.isLive(token))
  harness.registry.failOutbox(token, error: "stale-second-error")
  await waitForReplies(replies, count: 2)
  #expect(replies.all.count == 1)
}

@Test func rawAppDataReporterCannotAffectOrdinaryMalformedOrForeignRows() async {
  let tokens = TokenSource()
  let owner = Harness(generation: "owner", tokenSource: tokens)
  let foreign = Harness(generation: "foreign", tokenSource: tokens)
  let ordinary = Harness(generation: "ordinary", tokenSource: tokens)
  let malformed = Harness(generation: "malformed", tokenSource: tokens)
  for harness in [owner, foreign, ordinary, malformed] { harness.focusAndForeground() }
  let snapshot = #"{"registration":{},"request":"{\"type\":\"relay.publish\",\"id\":\"soy-error\",\"event\":{\"kind\":30078,\"content\":\"{}\",\"tags\":[[\"d\",\"soy.app-data/1:claimed\"]]}}"}"#
  let (owned, ownedReplies) = owner.admit(1, snapshot: snapshot)
  let (other, otherReplies) = foreign.admit(1, snapshot: snapshot)
  let (plain, plainReplies) = ordinary.admit(1)
  let (bad, badReplies) = malformed.admit(1, snapshot: "not-json")
  for (harness, token) in [(owner, owned), (foreign, other), (ordinary, plain), (malformed, bad)] { #expect(harness.registry.take(token) != nil) }
  foreign.registry.failOutbox(owned, error: "foreign-error")
  ordinary.registry.failOutbox(plain, error: "ordinary-error")
  malformed.registry.failOutbox(bad, error: "malformed-error")
  await waitForReplies(plainReplies, count: 1)
  for replies in [ownedReplies, otherReplies, plainReplies, badReplies] { #expect(replies.all.isEmpty) }
  for (harness, token) in [(owner, owned), (foreign, other), (ordinary, plain), (malformed, bad)] {
    #expect(harness.registry.isLive(token))
    harness.registry.finish(token, response: nil)
  }
}

@Test func devicePromptReturnsOnlyToItsReviewedPublication() {
  let harness = Harness()
  harness.focusAndForeground()
  let (token, _) = harness.admit(1)
  #expect(harness.registry.take(token) != nil)
  #expect(harness.registry.approve(token))
  harness.registry.setForeground(false, presenting: token)
  #expect(!harness.registry.isApproved(token))
  harness.registry.setForeground(true)
  #expect(harness.registry.isApproved(token))
  harness.registry.setForeground(false, presenting: "different-operation")
  harness.registry.setForeground(true)
  #expect(!harness.registry.isLive(token))
}

/// Drive the same native plan and one-shot signing claim as the vault. No key or network is used.
@Suite(.serialized)
struct NearbySigningTests {
  private let harness = Harness()
  private let routes = NativeNeighborRoutes.shared
  private let user = String(repeating: "a", count: 64)
  private let peer = String(repeating: "b", count: 64)
  private let address = "neighborhood://" + String(repeating: "c", count: 64)
  private var registry: ApprovalTransportRegistry { harness.registry }
  private var registration: [String: Any] {
    ["fixture": "published", "domains": ["neighbor", "outbox"], "generation": harness.generation,
     "sessionId": "document", "instanceId": "view", "epoch": 3, "user": user, "publisher": peer,
     "appId": "test", "version": String(repeating: "d", count: 64)]
  }
  private func json(_ value: Any) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  private func project(direct: Bool = true, wire: String = "nearby") throws {
    harness.focusAndForeground()
    routes.updateLink(.init(user: user, session: "link", peerKey: peer, lan: false))
    var row: [String: Any] = ["address": address, "wireKey": wire, "peers": [["peerKey": peer, "session": "link"]]]
    if direct { row["peerKey"] = peer }
    try routes.replace(json(registration), rows: json([row]))
  }
  private struct Pending {
    let token, hash, event: String
    let replies: Replies
  }
  private func prepare(_ sequence: UInt64, text: String = "move", kind: Int = 1,
    tags: [[String]] = [["t", "test.v1"]]) throws -> Pending {
    let event: [String: Any] = ["kind": kind, "tags": tags, "content": text, "created_at": sequence]
    let hash = try NativeOutboxPlan.eventHash(event, identity: user)
    let options: [String: Any] = ["relays": [address], "toOutbox": false]
    let request: [String: Any] = ["type": "outbox.publish", "id": "wire-id", "event": event, "options": options]
    let snapshot = try json(["registration": registration, "request": json(request)] as [String: Any])
    let review: [String: Any] = ["event": event, "hash": hash, "selectedPubkey": user, "destinations": [address]]
    let plan: [String: Any] = ["requestId": "wire-id", "event": review, "destinations": [["relay": address]],
      "requiredInboxes": [], "ownSource": "skipped", "ancillary": NSNull()]
    let (token, replies) = harness.admit(sequence, snapshot: snapshot)
    try #require(registry.take(token) == snapshot)
    let raw = try json(plan), signing = try json(review)
    try #require(registry.prepareOutbox(token, raw: raw))
    try #require(registry.prepareSigning(token, raw: signing))
    try #require(registry.approve(token))
    var signed = event
    signed["id"] = hash; signed["pubkey"] = user; signed["sig"] = String(repeating: "0", count: 128)
    return Pending(token: token, hash: hash, event: try json(signed), replies: replies)
  }
  private func offer(_ pending: Pending, revision: UInt64 = 3) -> NativeNearbySigningOffer? {
    registry.nearbyOffer(pending.token, vaultID: "local", revision: revision)
  }
  private func claim(_ pending: Pending) throws {
    let snapshot = try #require(registry.signingSnapshot(pending.token))
    try #require(registry.claimNativeSigning(pending.token, expected: snapshot))
  }
  private func allow(_ pending: Pending, automatic: Bool = false) throws {
    let choice = try #require(offer(pending))
    #expect(choice.automatic == automatic)
    #expect(choice.sign { Issue.record("unexpected signature"); return "bad" } == nil)
    try claim(pending)
    try #require(choice.sign { "signed" } == "signed")
    #expect(choice.isLive())
    #expect(choice.sign { Issue.record("unexpected signature"); return "bad" } == nil)
    #expect(registry.nearbySigningDisposition(pending.token) == "session")
  }
  private func status() throws -> [String: Any] {
    try NativeOutboxPlan.object(#require(registry.nearbySigningStatus()))
  }

  @Test func singleApprovalDoesNotGrantAndChangedScopeRequiresReview() throws {
    try project()
    defer { routes.updateLink(nil) }
    let once = try prepare(1)
    try claim(once)
    #expect(registry.nearbySigningDisposition(once.token) == "once")
    #expect(registry.nearbySigningStatus() == nil)
    registry.cancel(once.token)
    let first = try prepare(2)
    try allow(first)
    registry.cancel(first.token)
    try project()
    let next = try prepare(3, text: String(repeating: "🙂", count: 1024))
    #expect(offer(next, revision: 4)?.automatic == false)
    try allow(next, automatic: true)
    let value = try status()
    #expect(value["count"] as? Int == 2 && value["topic"] as? String == "test.v1")
    #expect(value["sessionId"] as? String == "document" && value["linkSession"] as? String == "link")
    registry.cancel(next.token)
    let changed = try prepare(4, tags: [["t", "other"]])
    #expect(offer(changed)?.automatic == false)
    registry.cancel(changed.token)
    let invalid = [([], 1, "a"), ([["t", "a", "extra"]], 1, "a"), ([["t", "a\n"]], 1, "a"),
      ([["t", "test.v1"], ["p", peer]], 1, "a"), ([["t", "test.v1"]], 9, "a"),
      ([["t", "test.v1"]], 1, ""), ([["t", "test.v1"]], 1, String(repeating: "🙂", count: 1025))]
    for (index, input) in invalid.enumerated() {
      let pending = try prepare(UInt64(5 + index), text: input.2, kind: input.1, tags: input.0)
      #expect(offer(pending) == nil)
      registry.cancel(pending.token)
    }
    try project(direct: false)
    #expect(registry.nearbySigningStatus() == nil)
    let group = try prepare(12)
    #expect(offer(group) == nil)
  }

  @Test func stopCancelsStaleOffersAndQueuedDispatch() throws {
    try project()
    defer { routes.updateLink(nil) }
    let pending = try prepare(1)
    let stale = try #require(offer(pending))
    registry.stopNearbySigning()
    try claim(pending)
    #expect(!stale.isLive())
    #expect(stale.sign { Issue.record("signature after Stop"); return "bad" } == nil)
    registry.cancel(pending.token)
    let first = try prepare(2)
    try allow(first)
    let send = try registry.reserveOutbox(first.token, group: "primary", wire: first.event, relay: address)
    registry.stopNearbySigning()
    #expect(registry.nearbySigningDisposition(first.token) == "revoked")
    #expect(!registry.enqueueNearbyOutbox(first.token, operation: send) { Issue.record("sent after Stop"); return true })
    #expect(registry.nearbySigningStatus() == nil)
  }

  @Test func cancelledAdmissionAndFailedSignatureNeverGrant() throws {
    try project()
    defer { routes.updateLink(nil) }
    let pending = try prepare(1)
    registry.stopNearbySigning()
    let stale = try #require(offer(pending))
    #expect(!stale.isLive())
    registry.cancel(pending.token)
    let fresh = try prepare(2)
    let choice = try #require(offer(fresh))
    try claim(fresh)
    #expect(throws: NativeOutboxPlan.Failure.self) {
      try choice.sign { throw NativeOutboxPlan.Failure.invalid }
    }
    #expect(registry.nearbySigningStatus() == nil)
  }

  @Test func budgetEndsAfter120Signatures() throws {
    try project()
    defer { routes.updateLink(nil) }
    for index in 1...120 {
      let pending = try prepare(UInt64(index))
      try allow(pending, automatic: index > 1)
      registry.cancel(pending.token)
    }
    #expect(try status()["count"] as? Int == 120)
    let fresh = try prepare(121)
    try allow(fresh)
    #expect(try status()["count"] as? Int == 1)
  }

  @Test func routeAndLifecycleRevocationAreFinal() throws {
    try project()
    defer { routes.updateLink(nil) }
    for index in 1...7 {
      let pending = try prepare(UInt64(index))
      try allow(pending)
      switch index {
      case 1: try project(wire: peer)
      case 2: routes.updateLink(nil)
      case 3: registry.setFocused(harness.generation, active: false)
      case 4: registry.setForeground(false)
      case 5: registry.cancelAllSigningSources()
      case 6:
        var withdrawn = registration
        withdrawn["domains"] = ["neighbor"]
        #expect(throws: NativeOutboxPlan.Failure.self) { try routes.replace(json(withdrawn), rows: "[]") }
      default:
        var changed = registration
        changed["version"] = user
        try routes.replace(json(changed), rows: "[]")
      }
      try project()
      registry.resume()
      #expect(registry.nearbySigningStatus() == nil)
      #expect(registry.nearbySigningDisposition(pending.token) == "revoked")
      registry.cancel(pending.token)
    }
  }

  @Test func receiptCannotLeakSignatureOrReportSuccessAfterStop() async throws {
    try project()
    defer { routes.updateLink(nil) }
    for index in 1...3 {
      let pending = try prepare(UInt64(index))
      try allow(pending, automatic: index > 1)
      let send = try registry.reserveOutbox(pending.token, group: "primary", wire: pending.event, relay: address)
      try #require(registry.enqueueNearbyOutbox(pending.token, operation: send) { true })
      if index == 3 { registry.stopNearbySigning() }
      let accepted = registry.finishNearbyOutbox(pending.token, operation: send, acknowledged: true) { true }
      #expect(accepted == (index != 3))
      var response: [String: Any] = ["type": "outbox.publish.result", "id": "wire-id", "ok": true,
        "eventId": pending.hash, "relays": [address: true]]
      if index == 2 { response["event"] = try NativeOutboxPlan.object(pending.event) }
      registry.finish(pending.token, response: try json(response))
      await waitForReplies(pending.replies, count: 1)
      let raw = try #require(pending.replies.all.first ?? nil)
      let result = try NativeOutboxPlan.object(raw)
      #expect(result["ok"] as? Bool == (index == 1))
      #expect(result["event"] == nil)
      if index != 1 { #expect(result["error"] as? String == "publication result unknown") }
    }
  }
}
