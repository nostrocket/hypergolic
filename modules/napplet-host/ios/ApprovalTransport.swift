import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// An offer is native-only. The signer can accept it for exactly one pending source.
public struct NativeNearbySigningOffer: Sendable {
  fileprivate struct Scope: Equatable, Sendable {
    let route: NativeNeighborRoutes.Binding
    let topic, vaultID: String
    let revision: UInt64
  }
  fileprivate let registry: ApprovalTransportRegistry
  fileprivate let token: String
  fileprivate let request: NativeApprovalRequestHandle
  fileprivate let scope: Scope
  fileprivate let epoch: UUID
  fileprivate let grant: UUID
  public let automatic: Bool
  public var topic: String { scope.topic }
  public var peerKey: String { scope.route.link.peerKey }
  public func isLive() -> Bool { registry.offerLive(self) }
  public func sign(_ signature: () throws -> String) rethrows -> String? {
    try registry.sign(self, signature)
  }
}

/// Synchronous native owner for the long approval lane. Private authority handles
/// never cross Expo; JavaScript sees only a random lookup token.
final class ApprovalTransportRegistry: @unchecked Sendable {
  typealias Reply = @MainActor @Sendable (String?) -> Void
  typealias Scheduler = @Sendable (Int, @escaping @Sendable () -> Void) -> Void

  private struct Row {
    let generation: String
    let session: NativeApprovalSessionHandle
    let request: NativeApprovalRequestHandle
    let snapshot: String
    let wireId: String?
    let reply: Reply
    var claimed = false
    var outboxPlan: NativeOutboxPlan?
    var commonPlan:NativeCommonPlan?
    var approval: NativeApprovalHandle?
    var signingSnapshot: String?
    var publicationDispatched = false
    let nearbyAdmission: UUID
    var nearbyGrant: UUID?
    var nearbyAcknowledged = false
    var nativeSigningClaimed = false
    var nativeHandoffPending = false
  }
  private struct Delivery: Sendable {
    let reply: Reply
    let response: String?
  }

  private let lock = NSLock()
  private let leases: CapabilityLeaseRegistry
  private let authority: NativeApprovalAuthority
  private let token: @Sendable () -> String
  private let schedule: Scheduler
  private var sessions: [String: NativeApprovalSessionHandle] = [:]
  private var rows: [String: Row] = [:]
  private var focus: String?
  private var nearbyEpoch = UUID()
  private struct Permit {
    let scope: NativeNearbySigningOffer.Scope
    let grant: UUID
    var count: Int
  }
  private var permit: Permit?
  private static let messageLimit = 120

  init(leases: CapabilityLeaseRegistry, authority: NativeApprovalAuthority = NativeApprovalAuthority(),
       token: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
       schedule: @escaping Scheduler = { seconds, work in
         DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds), execute: work)
       }) {
    self.leases = leases
    self.authority = authority
    self.token = token
    self.schedule = schedule
  }

  func register(_ generation: String) -> Bool {
    var deliveries: [Delivery] = []
    let registered = lock.withLock {
      deliveries = sweepLocked()
      guard sessions[generation] == nil, leases.sessionActive(generation),
        let session = authority.register(generation: generation) else { return false }
      sessions[generation] = session
      return true
    }
    dispatch(deliveries)
    return registered
  }

  func admit(_ generation: String, snapshot: String, wireId: String?, reply: @escaping Reply) -> String? {
    var deliveries: [Delivery] = []
    let admitted: String? = lock.withLock {
      deliveries = sweepLocked()
      guard snapshot.utf8.count <= CapabilityLeaseRegistry.maxBytes,
        let session = sessions[generation], leases.sessionActive(generation),
        let request = authority.admit(session, snapshot: snapshot) else { return nil }
      var candidate = token()
      var attempts = 0
      while rows[candidate] != nil && attempts < 4 { candidate = token(); attempts += 1 }
      guard rows[candidate] == nil,
        candidate.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
          options: .regularExpression) != nil else {
        _ = authority.cancel(request)
        return nil
      }
      rows[candidate] = Row(generation: generation, session: session, request: request,
        snapshot: snapshot, wireId: wireId, reply: reply, nearbyAdmission: nearbyEpoch)
      schedule(600) { [weak self] in self?.sweep() }
      return candidate
    }
    dispatch(deliveries)
    return admitted
  }

  func take(_ token: String) -> String? {
    var deliveries: [Delivery] = []
    let result: String? = lock.withLock {
      deliveries = sweepLocked()
      guard var row = rows[token], !row.claimed, sessionLiveLocked(row),
        authority.contains(row.request) else { return nil }
      row.claimed = true
      rows[token] = row
      return row.snapshot
    }
    dispatch(deliveries)
    return result
  }

  func isLive(_ token: String) -> Bool {
    var deliveries: [Delivery] = []
    let result = lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows[token] else { return false }
      return !row.nativeHandoffPending && row.claimed && sessionLiveLocked(row) && authority.contains(row.request)
    }
    dispatch(deliveries)
    return result
  }

  func mayReview(_ token: String) -> Bool {
    var deliveries: [Delivery] = []
    let result = lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows[token], row.claimed, !row.nativeHandoffPending, sessionLiveLocked(row),
        !requiresPlan(row) || row.outboxPlan != nil, let review = authority.currentReview() else { return false }
      return review.request == row.request && review.snapshot.utf8.elementsEqual(row.snapshot.utf8)
    }
    dispatch(deliveries)
    return result
  }

  func approve(_ token: String) -> Bool {
    var deliveries: [Delivery] = []
    let result = lock.withLock {
      deliveries = sweepLocked()
      guard var row = rows[token], row.claimed, row.approval == nil, !row.nativeHandoffPending, sessionLiveLocked(row),
        !requiresPlan(row) || row.outboxPlan != nil, let review = authority.currentReview(), review.request == row.request,
        review.snapshot.utf8.elementsEqual(row.snapshot.utf8), let approval = authority.approve(row.request) else { return false }
      guard authority.take(approval) == row.snapshot else {
        _ = authority.cancel(approval)
        rows.removeValue(forKey: token)
        if sessionLiveLocked(row) { deliveries.append(denial(row)) }
        return false
      }
      row.approval = approval
      rows[token] = row
      return true
    }
    dispatch(deliveries)
    return result
  }


  func prepareSigning(_ token: String, raw: String) -> Bool {
    lock.withLock {
      guard var row = rows[token], row.claimed, signingEligibleLocked(row),
        let captured = try? NativeOutboxPlan.signingSnapshot(snapshot: row.snapshot, raw: raw, derived:row.commonPlan?.template),
        row.outboxPlan == nil || row.outboxPlan?.destinations == captured.destinations else { return false }
      if let existing = row.signingSnapshot { return existing.utf8.elementsEqual(captured.json.utf8) }
      guard !row.nativeSigningClaimed else { return false }
      row.signingSnapshot = captured.json; rows[token] = row; return true
    }
  }
  func conversationName(_ token: String) -> String? {
    lock.withLock {
      guard let row = rows[token], row.claimed, requestType(row) == "outbox.publish",
        sessionLiveLocked(row) else { return nil }
      return row.outboxPlan?.conversationName()
    }
  }
  func nearbyOffer(_ token: String, vaultID: String, revision: UInt64) -> NativeNearbySigningOffer? {
    lock.withLock {
      guard let row = rows[token], !row.nativeSigningClaimed, row.signingSnapshot != nil,
        let approval = row.approval, authority.isApproved(approval), sessionLiveLocked(row),
        let (route, topic) = row.outboxPlan?.nearbySigningTarget(), route.scope.generation == row.generation,
        focus == row.generation else { return nil }
      let scope = NativeNearbySigningOffer.Scope(route: route, topic: topic, vaultID: vaultID, revision: revision)
      let existing = permit.flatMap { $0.scope == scope && $0.count < Self.messageLimit ? $0.grant : nil }
      return NativeNearbySigningOffer(registry: self, token: token, request: row.request, scope: scope, epoch: row.nearbyAdmission,
        grant: existing ?? UUID(), automatic: existing != nil)
    }
  }

  fileprivate func offerLive(_ offer: NativeNearbySigningOffer) -> Bool {
    lock.withLock { offerLiveLocked(offer) }
  }

  private func offerLiveLocked(_ offer: NativeNearbySigningOffer) -> Bool {
    guard let row = rows[offer.token], row.request == offer.request, let approval = row.approval, authority.isApproved(approval),
      sessionLiveLocked(row), focus == row.generation, NativeNeighborRoutes.shared.current(offer.scope.route)
    else { return false }
    if let grant = row.nearbyGrant { return grant == offer.grant && grant == permit?.grant }
    guard offer.epoch == nearbyEpoch else { return false }
    return !offer.automatic || (permit?.grant == offer.grant && (permit?.count ?? Self.messageLimit) < Self.messageLimit)
  }

  /// The vault invokes this only for a validated local key. Stop and route withdrawal cannot
  /// race the signature, and a failed signature neither spends budget nor grants consent.
  fileprivate func sign(_ offer: NativeNearbySigningOffer, _ signature: () throws -> String) rethrows -> String? {
    try lock.withLock {
      guard let row = rows[offer.token], row.nativeSigningClaimed, row.nearbyGrant == nil,
        offerLiveLocked(offer) else { return nil }
      var signed: String?
      _ = try NativeNeighborRoutes.shared.withCurrent(offer.scope.route) {
        signed = try signature()
        if !offer.automatic { permit = Permit(scope: offer.scope, grant: offer.grant, count: 0) }
        permit?.count += 1
        rows[offer.token]?.nearbyGrant = offer.grant
      }
      return signed
    }
  }

  private func nearbyLiveLocked(_ row: Row) -> Bool {
    guard let grant = row.nearbyGrant else { return true }
    guard let permit, permit.grant == grant, focus == row.generation else { return false }
    return NativeNeighborRoutes.shared.current(permit.scope.route)
  }

  func nearbySigningDisposition(_ token: String) -> String {
    lock.withLock {
      guard let row = rows[token], sessionLiveLocked(row), nearbyLiveLocked(row) else { return "revoked" }
      guard row.nearbyGrant != nil else { return "once" }
      guard let approval = row.approval, authority.isApproved(approval) else { return "revoked" }
      return "session"
    }
  }

  func nearbySigningStatus() -> String? {
    lock.withLock {
      guard let permit else { return nil }
      let route = permit.scope.route, generation = route.scope.generation
      guard focus == generation, leases.sessionActive(generation), NativeNeighborRoutes.shared.current(route)
      else { stopNearbyLocked(); return nil }
      let value: [String: Any] = ["sessionId": route.scope.session, "generation": generation,
        "linkSession": route.link.session, "topic": permit.scope.topic, "count": permit.count]
      guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
      return String(decoding: data, as: UTF8.self)
    }
  }

  private func stopNearbyLocked() { nearbyEpoch = UUID(); permit = nil }
  func stopNearbySigning() { lock.withLock { stopNearbyLocked() } }

  func signingSnapshot(_ token: String) -> String? {
    lock.withLock {
      guard let row = rows[token], row.claimed, !row.nativeSigningClaimed,
        signingEligibleLocked(row) else { return nil }
      return row.signingSnapshot
    }
  }
  func claimNativeSigning(_ token: String, expected: String) -> Bool {
    lock.withLock {
      guard var row = rows[token], row.claimed, !row.nativeSigningClaimed,
        row.signingSnapshot.map({ $0.utf8.elementsEqual(expected.utf8) }) == true, signingEligibleLocked(row) else { return false }
      row.nativeSigningClaimed = true; rows[token] = row; return true
    }
  }
  private func signingEligibleLocked(_ row: Row) -> Bool {
    guard sessionLiveLocked(row), authority.contains(row.request), !requiresPlan(row) || row.outboxPlan != nil else { return false }
    if let approval = row.approval { return authority.isApproved(approval) }
    guard let review = authority.currentReview() else { return false }
    return review.request == row.request && review.snapshot.utf8.elementsEqual(row.snapshot.utf8)
  }
  func isSigningLive(_ token: String) -> Bool {
    lock.withLock {
      guard let row = rows[token], row.claimed else { return false }
      if row.nativeSigningClaimed { return sessionLiveLocked(row) && authority.signingLifetime(row.request) }
      return signingEligibleLocked(row)
    }
  }
  func pauseNativeSigning(_ token: String, paused: Bool) -> Bool {
    lock.withLock {
      guard var row = rows[token], row.nativeSigningClaimed, row.nativeHandoffPending != paused,
        sessionLiveLocked(row), authority.pauseExecution(row.request, paused: paused) else { return false }
      row.nativeHandoffPending = paused; rows[token] = row; return true
    }
  }
  func prepareCommon(_ token:String,raw:String)->Bool{
    lock.withLock{
      guard var row=rows[token],row.claimed,row.approval==nil,row.outboxPlan==nil,sessionLiveLocked(row),authority.contains(row.request),NativeCommonPlan.operations.contains(requestType(row)),let plan=try? NativeCommonPlan.capture(snapshot:row.snapshot,raw:raw),let publication=plan.publication else{return false}
      row.commonPlan=plan;row.outboxPlan=publication;rows[token]=row;return true
    }
  }
  func completeCommonNoop(_ token:String,raw:String)->Bool{
    var deliveries:[Delivery]=[]
    let result=lock.withLock{
      guard let row=rows[token],row.claimed,row.approval==nil,row.outboxPlan==nil,sessionLiveLocked(row),authority.contains(row.request),let plan=try? NativeCommonPlan.capture(snapshot:row.snapshot,raw:raw),plan.publication==nil,let id=row.wireId else{return false}
      let value:[String:Any]=["type":resultType(row),"id":id,"ok":true]
      guard let data=try? JSONSerialization.data(withJSONObject:value) else{return false}
      rows.removeValue(forKey:token);_ = authority.cancel(row.request)
      deliveries.append(Delivery(reply:row.reply,response:String(decoding:data,as:UTF8.self)));return true
    };dispatch(deliveries);return result
  }
  func failCommon(_ token:String,error:String){
    let deliveries:[Delivery]=lock.withLock{
      guard let row=rows[token],NativeCommonPlan.operations.contains(requestType(row)) else{return []}
      rows.removeValue(forKey:token);if let approval=row.approval{_ = authority.cancel(approval)}else{_ = authority.cancel(row.request)}
      return sessionLiveLocked(row) ? [denial(row,error:error.utf8.count<=4096 && !error.isEmpty ? error:"user-denied")]:[]
    };dispatch(deliveries)
  }
  func prepareOutbox(_ token: String, raw: String) -> Bool {
    lock.withLock {
      guard var row = rows[token], row.claimed, row.approval == nil, row.outboxPlan == nil,
        sessionLiveLocked(row), authority.contains(row.request),
        let plan = try? NativeOutboxPlan.capture(snapshot: row.snapshot, raw: raw) else { return false }
      row.outboxPlan = plan; rows[token] = row; return true
    }
  }
  func reserveOutbox(_ token: String, group: String, wire: String, relay: String) throws -> NativeOutboxPlan.Send {
    try lock.withLock {
      guard let row = rows[token], !row.nativeHandoffPending, sessionLiveLocked(row), let approval = row.approval,
        authority.isApproved(approval), nearbyLiveLocked(row), let plan = row.outboxPlan else { throw NativeOutboxPlan.Failure.revoked }
      return try plan.reserve(group: group, wire: wire, relay: relay)
    }
  }
  /// Native revocation and exact EVENT enqueue share this lock.
  func sendOutbox(_ token: String, operation: NativeOutboxPlan.Send, send: () -> Void) throws {
    try lock.withLock {
      guard outboxSendLiveLocked(token, operation: operation), !operation.wasAttempted else {
        throw NativeOutboxPlan.Failure.revoked
      }
      rows[token]?.publicationDispatched = true
      operation.markAttempted(); send()
    }
  }
  private func outboxSendLiveLocked(_ token: String, operation: NativeOutboxPlan.Send) -> Bool {
    guard let row = rows[token], !row.nativeHandoffPending, sessionLiveLocked(row), let approval = row.approval,
      authority.isApproved(approval), nearbyLiveLocked(row), row.outboxPlan?.owns(operation) == true else { return false }
    return ContinuousClock.now < operation.deadline
  }
  private func nearbySendLiveLocked(_ token: String, operation: NativeOutboxPlan.Send) -> Bool {
    guard let route = operation.neighbor, outboxSendLiveLocked(token, operation: operation) else { return false }
    return NativeNeighborRoutes.shared.current(route)
  }
  func enqueueNearbyOutbox(_ token: String, operation: NativeOutboxPlan.Send, enqueue: () -> Bool) -> Bool {
    lock.withLock {
      guard nearbySendLiveLocked(token, operation: operation), !operation.wasAttempted, enqueue() else { return false }
      rows[token]?.publicationDispatched = true
      operation.markAttempted()
      return true
    }
  }
  /// The same approval row and route revision must still own the handoff when a peer ACK arrives.
  func finishNearbyOutbox(_ token: String, operation: NativeOutboxPlan.Send, acknowledged: Bool,
    report: () -> Bool) -> Bool {
    lock.withLock {
      guard nearbySendLiveLocked(token, operation: operation) else { return false }
      guard acknowledged else { return true }
      guard operation.wasAttempted, report() else { return false }
      rows[token]?.nearbyAcknowledged = true
      return true
    }
  }
  func failOutbox(_ token: String, error: String) {
    let deliveries: [Delivery] = lock.withLock {
      guard let row = rows[token], isOutbox(row) || [NativeOutboxPlan.bookmarkPublish, NativeOutboxPlan.directPublish].contains(requestType(row)) || appDataClaim(row) == true else { return [] }
      rows.removeValue(forKey: token)
      if let approval = row.approval { _ = authority.cancel(approval) } else { _ = authority.cancel(row.request) }
      guard sessionLiveLocked(row) else { return [] }
      return [denial(row, error: error.utf8.count <= 4096 && !error.isEmpty ? error : "approval denied")]
    }
    dispatch(deliveries)
  }
  private func requestType(_ row:Row)->String{
    guard let envelope=try? NativeOutboxPlan.object(row.snapshot),let raw=envelope["request"] as? String,let request=try? NativeOutboxPlan.object(raw) else{return ""};return request["type"] as? String ?? ""
  }
  private func resultType(_ row:Row)->String{let type=requestType(row);return NativeCommonPlan.operations.contains(type) || [NativeOutboxPlan.bookmarkPublish, NativeOutboxPlan.directPublish].contains(type) || isOutbox(row) ? type + ".result" : "relay.publish.result"}
  private func appDataClaim(_ row:Row)->Bool?{
    guard let envelope=try? NativeOutboxPlan.object(row.snapshot),let raw=envelope["request"] as? String,
      let request=try? NativeOutboxPlan.object(raw) else{return nil}
    return NativeAppDataPolicy.claims(request)
  }
  private func requiresPlan(_ row:Row)->Bool{isOutbox(row) || [NativeOutboxPlan.bookmarkPublish, NativeOutboxPlan.directPublish].contains(requestType(row)) || NativeCommonPlan.operations.contains(requestType(row)) || appDataClaim(row) != false}
  private func isOutbox(_ row: Row) -> Bool {
    guard let envelope = try? JSONSerialization.jsonObject(with: Data(row.snapshot.utf8)) as? [String: Any],
      let raw = envelope["request"] as? String,
      let request = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else { return false }
    return request["type"] as? String == "outbox.publish"
  }
  func isApproved(_ token: String) -> Bool {
    var deliveries: [Delivery] = []
    let result = lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows[token], row.claimed, !row.nativeHandoffPending, sessionLiveLocked(row),
        let approval = row.approval else { return false }
      return authority.isApproved(approval)
    }
    dispatch(deliveries)
    return result
  }

  func cancel(_ token: String) {
    var deliveries: [Delivery] = []
    lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows.removeValue(forKey: token) else { return }
      // Revoke synchronously before any reply can reach the original renderer.
      if let approval = row.approval { _ = authority.cancel(approval) }
      else { _ = authority.cancel(row.request) }
      if sessionLiveLocked(row) { deliveries.append(denial(row)) }
    }
    dispatch(deliveries)
  }

  func dismiss(_ token: String) {
    var deliveries: [Delivery] = []
    lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows[token], row.claimed, !row.nativeHandoffPending, sessionLiveLocked(row),
        let review = authority.currentReview(), review.request == row.request,
        authority.dismiss(row.request) else { return }
      rows.removeValue(forKey: token)
      deliveries.append(denial(row))
    }
    dispatch(deliveries)
  }

  func finish(_ token: String, response: String?) {
    Task { @MainActor [weak self] in self?.finishNow(token, response: response) }
  }

  @MainActor
  private func finishNow(_ token: String, response: String?) {
    var deliveries: [Delivery] = []
    var success: Delivery?
    lock.withLock {
      deliveries = sweepLocked()
      guard let row = rows[token] else { return }
      guard let response else {
        rows.removeValue(forKey: token)
        if let approval = row.approval { _ = authority.cancel(approval) }
        else { _ = authority.cancel(row.request) }
        if sessionLiveLocked(row) { deliveries.append(denial(row)) }
        return
      }
      guard validResponse(response, row: row), row.claimed, sessionLiveLocked(row), nearbyLiveLocked(row),
        let approval = row.approval, authority.isApproved(approval), authority.finish(approval) else {
        rows.removeValue(forKey: token)
        if let approval = row.approval { _ = authority.cancel(approval) }
        else { _ = authority.cancel(row.request) }
        if sessionLiveLocked(row) { deliveries.append(denial(row)) }
        return
      }
      // Consume both row and native grant before dispatching the original reply.
      rows.removeValue(forKey: token)
      success = Delivery(reply: row.reply, response: response)
    }
    dispatch(deliveries)
    // The final live-grant check, consumption and successful reply share one main-actor turn.
    if let success { success.reply(success.response) }
  }

  func setFocused(_ generation: String, active: Bool) {
    var deliveries: [Delivery] = []
    lock.withLock {
      deliveries = sweepLocked()
      guard let session = sessions[generation] else { return }
      if active {
        if focus != generation { stopNearbyLocked(); focus = generation }
        _ = authority.setFocused(session)
      } else {
        if focus == generation { stopNearbyLocked(); focus = nil }
        _ = authority.clearFocused(session)
      }
      deliveries += sweepLocked()
    }
    dispatch(deliveries)
  }

  private var suspendedPrompt: String?
  func setForeground(_ foreground: Bool, presenting token: String? = nil) {
    var deliveries: [Delivery] = []
    lock.withLock {
      deliveries = sweepLocked()
      let retained = token.flatMap { rows[$0]?.request }
      if !foreground { stopNearbyLocked() }
      authority.setForeground(foreground, retaining: retained)
      if foreground, let suspendedPrompt, rows[suspendedPrompt] != nil { _ = authority.resumeReview() }
      suspendedPrompt = foreground || retained == nil ? nil : token
      deliveries += sweepLocked()
    }
    dispatch(deliveries)
  }

  func pause() { lock.withLock { stopNearbyLocked(); authority.pauseReview() } }

  func resume() {
    var deliveries: [Delivery] = []
    lock.withLock {
      deliveries = sweepLocked()
      _ = authority.resumeReview()
      deliveries += sweepLocked()
    }
    dispatch(deliveries)
  }

  func revoke(_ generation: String) {
    defer { AuthorityEvents.shared.changed() }
    lock.withLock {
      guard let session = sessions.removeValue(forKey: generation) else { return }
      if focus == generation { stopNearbyLocked(); focus = nil }
      _ = authority.teardown(session)
      for token in rows.filter({ $0.value.generation == generation }).keys { rows.removeValue(forKey: token) }
    }
  }

  func cancelAllSigningSources() {
    let deliveries: [Delivery] = lock.withLock {
      stopNearbyLocked()
      let deliveries = rows.values.filter { sessionLiveLocked($0) }.map { denial($0) }
      for row in rows.values {
        if let approval = row.approval { _ = authority.cancel(approval) } else { _ = authority.cancel(row.request) }
      }
      rows.removeAll(); return deliveries
    }
    dispatch(deliveries)
  }

  func sweep() {
    let deliveries = lock.withLock { sweepLocked() }
    dispatch(deliveries)
  }

  private func sweepLocked() -> [Delivery] {
    _ = authority.expire()
    var deliveries: [Delivery] = []
    let expired = rows.compactMap {
      authority.contains($0.value.request) && sessionLiveLocked($0.value) ? nil : $0.key
    }
    for token in expired {
      guard let row = rows.removeValue(forKey: token) else { continue }
      if sessionLiveLocked(row) { deliveries.append(denial(row)) }
    }
    return deliveries
  }

  private func sessionLiveLocked(_ row: Row) -> Bool {
    sessions[row.generation] == row.session && leases.sessionActive(row.generation)
  }

  private func denial(_ row: Row, error: String = "approval denied") -> Delivery {
    guard let id = row.wireId else { return Delivery(reply: row.reply, response: nil) }
    let common = NativeCommonPlan.operations.contains(requestType(row))
    let message: String
    if row.publicationDispatched {
      if appDataClaim(row) == true { message = "app-data-publication-unknown" }
      else { message = common ? "publication-result-unknown" : "publication result unknown" }
    } else { message = common && error == "approval denied" ? "user-denied" : error }
    let value: [String: Any] = ["type": resultType(row), "id": id, "ok": false, "error": message]
    let data = try? JSONSerialization.data(withJSONObject: value)
    return Delivery(reply: row.reply, response: data.map { String(decoding: $0, as: UTF8.self) })
  }

  private func validResponse(_ response: String, row: Row) -> Bool {
    guard response.utf8.count <= CapabilityLeaseRegistry.maxBytes,
      let id = row.wireId, let data = response.data(using: .utf8),
      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      value["type"] as? String == (resultType(row)), value["id"] as? String == id,
      value["ok"] is Bool else { return false }
    return row.nearbyGrant == nil || row.outboxPlan?.validSessionReceipt(value, acknowledged: row.nearbyAcknowledged) == true
  }

  private func dispatch(_ deliveries: [Delivery]) {
    if !deliveries.isEmpty { AuthorityEvents.shared.changed() }
    for delivery in deliveries {
      Task { @MainActor in delivery.reply(delivery.response) }
    }
  }
}

enum ApprovalTransport {
  nonisolated static let registry = ApprovalTransportRegistry(leases: CapabilityTransport.leases)

  @MainActor static func register(_ generation: String) -> Bool {
    #if canImport(UIKit)
    ApprovalApplicationLifecycle.shared.install(registry)
    #endif
    return registry.register(generation)
  }
  static func admit(_ generation: String, snapshot: String, wireId: String?,
                    reply: @escaping ApprovalTransportRegistry.Reply) -> String? {
    registry.admit(generation, snapshot: snapshot, wireId: wireId, reply: reply)
  }
  static func take(_ token: String) -> String? { registry.take(token) }
  static func isLive(_ token: String) -> Bool { registry.isLive(token) }
  static func mayReview(_ token: String) -> Bool { registry.mayReview(token) }
  static func approve(_ token: String) -> Bool { registry.approve(token) }
  static func isApproved(_ token: String) -> Bool { registry.isApproved(token) }
  static func cancel(_ token: String) { registry.cancel(token) }
  static func dismiss(_ token: String) { registry.dismiss(token) }
  static func finish(_ token: String, response: String?) { registry.finish(token, response: response) }
  static func pause() { registry.pause() }
  static func resume() { registry.resume() }
  static func setFocused(_ generation: String, active: Bool) { registry.setFocused(generation, active: active) }
  static func revoke(_ generation: String) { registry.revoke(generation) }
}

#if canImport(UIKit)
@MainActor
private final class ApprovalApplicationLifecycle {
  static let shared = ApprovalApplicationLifecycle()
  private weak var registry: ApprovalTransportRegistry?
  private var observers: [NSObjectProtocol] = []

  func install(_ registry: ApprovalTransportRegistry) {
    guard self.registry == nil else { return }
    self.registry = registry
    // Initial inactive/background construction leaves the core's unpaused empty state intact.
    // A real activation enables review; only a later background transition pauses it.
    if UIApplication.shared.applicationState == .active { registry.setForeground(true) }
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification,
      object: nil, queue: .main) { [weak registry] _ in registry?.setForeground(false, presenting: NativeSigningSourceFacade.promptingToken(kind: "approval")) })
    observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification,
      object: nil, queue: .main) { [weak registry] _ in registry?.setForeground(false) })
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification,
      object: nil, queue: .main) { [weak registry] _ in registry?.setForeground(true) })
  }

}
#endif
