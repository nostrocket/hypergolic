import Foundation
import CoreFoundation

/// App-only, bounded native EVENT owner. Read-query bridges remain read-only.
final class OutboxPublicationOwner: @unchecked Sendable {
  static let shared = OutboxPublicationOwner()
  private let lock = NSLock()
  private var active = 0
  private struct DeliveryAccount: Equatable { let user: String; let epoch: UInt64 }
  private final class Delivery: @unchecked Sendable {
    let deadline: ContinuousClock.Instant
    var remaining: [String: NativeOutboxPlan.Send]
    init(_ remaining: [String: NativeOutboxPlan.Send], deadline: ContinuousClock.Instant) {
      self.remaining = remaining; self.deadline = deadline
    }
  }
  private var deliveryForeground = false
  private var deliveryAccount: DeliveryAccount?
  private var deliveries: [String: Delivery] = [:]
  func redeliveryForeground(_ value: Bool) { lock.withLock {
    deliveryForeground = value
    if !value { deliveries.removeAll() }
  } }
  func synchronizeRedelivery(user: String, epoch: UInt64, connected: Bool) { lock.withLock {
    let selected = connected ? DeliveryAccount(user: user, epoch: epoch) : nil
    if deliveryAccount != selected { deliveries.removeAll() }
    deliveryAccount = selected
  } }
  func revokeRedelivery() { lock.withLock { deliveries.removeAll(); deliveryAccount = nil } }
  func beginRedelivery(token: String, user: String, epoch: UInt64, event: String, relays: String) throws -> Bool {
    guard UUID(uuidString: token)?.uuidString.lowercased() == token, relays.utf8.count <= 32_768,
      let destinations = try JSONSerialization.jsonObject(with: Data(relays.utf8)) as? [String] else { throw NativeOutboxPlan.Failure.invalid }
    return try lock.withLock {
      let now = ContinuousClock.now
      deliveries = deliveries.filter { $0.value.deadline > now }
      guard deliveryForeground, deliveryAccount == DeliveryAccount(user: user, epoch: epoch),
        deliveries.count < 4, deliveries[token] == nil else { return false }
      let deadline = now.advanced(by: .seconds(30))
      deliveries[token] = Delivery(try NativeOutboxPlan.redelivery(event, user: user, relays: destinations, deadline: deadline), deadline: deadline)
      return true
    }
  }
  func cancelRedelivery(_ token: String) { lock.withLock { _ = deliveries.removeValue(forKey: token) } }
  func publishRedelivery(token: String, relay: String) async throws -> String {
    let (delivery, send) = try lock.withLock {
      guard let delivery = deliveries[token], let send = delivery.remaining.removeValue(forKey: relay) else { throw NativeOutboxPlan.Failure.revoked }
      return (delivery, send)
    }
    guard lock.withLock({ if active >= 4 { return false }; active += 1; return true }) else {
      return try Self.receipt(send, status: "cancelled-before-send", reason: "publication capacity unavailable")
    }
    defer { lock.withLock { active -= 1 } }
    return await publishPublic(send: send, maySend: {
      self.lock.withLock { self.deliveryForeground && self.deliveries[token] === delivery }
    }, authorize: { emit in
      try self.lock.withLock {
        guard self.deliveryForeground, self.deliveries[token] === delivery, ContinuousClock.now < send.deadline else { throw NativeOutboxPlan.Failure.revoked }
        send.markAttempted(); emit()
      }
    })
  }
  typealias NearbySend = @MainActor @Sendable (NativeNeighborRoutes.Binding, String, String, @escaping @Sendable (Bool) -> Void) -> Bool
  typealias NearbyReport = @MainActor @Sendable (NativeNeighborRoutes.Binding, String) -> Bool
  private struct NearbyTransport: Sendable {
    let send: NearbySend
    let report: NearbyReport
  }
  private var nearbyTransport: NearbyTransport?
  func configureNearby(send: @escaping NearbySend, report: @escaping NearbyReport) {
    lock.withLock { nearbyTransport = NearbyTransport(send: send, report: report) }
  }
#if HYPERGOLIC_NETWORK_PROOF
  /// Only separate native QA builds may select a controlled endpoint or trust anchor.
  struct ProofTarget: Sendable {
    let url: String
    let addresses: [PublishedPinnedHTTPS.Address]
    let anchorDER: Data
    let beforeSend: @Sendable () -> Void
    var onFailure: (@Sendable (String) -> Void)? = nil
  }
  private let proofTarget: ProofTarget?
  init(proofTarget: ProofTarget? = nil) { self.proofTarget = proofTarget }
#endif

  func publish(token: String, group: String, event: String, relay: String) async throws -> String {
    let send = try ApprovalTransport.registry.reserveOutbox(token, group: group, wire: event, relay: relay)
    guard lock.withLock({ if active >= 4 { return false }; active += 1; return true }) else {
      return try Self.receipt(send, status: "cancelled-before-send", reason: "publication capacity unavailable")
    }
    defer { lock.withLock { active -= 1 } }
    if let route = send.neighbor { return try await publishNearby(token, send: send, route: route) }
    return await publishPublic(send: send, maySend: { ApprovalTransport.isApproved(token) },
      authorize: { emit in try ApprovalTransport.registry.sendOutbox(token, operation: send, send: emit) })
  }
  @MainActor
  private func publishNearby(_ token: String, send: NativeOutboxPlan.Send, route: NativeNeighborRoutes.Binding) async throws -> String {
    let transport = lock.withLock { nearbyTransport }
    let registry = ApprovalTransport.registry
    let acknowledged = await withCheckedContinuation { (result: CheckedContinuation<Bool, Never>) in
      guard let transport, !Task.isCancelled, registry.enqueueNearbyOutbox(token, operation: send, enqueue: {
        transport.send(route, send.eventId, send.frame) { result.resume(returning: $0) }
      }) else { result.resume(returning: false); return }
    }
    let cancelled = Task.isCancelled
    let live = registry.finishNearbyOutbox(token, operation: send, acknowledged: acknowledged && !cancelled) {
      transport?.report(route, send.frame) == true
    }
    if acknowledged && !cancelled && live {
      return try Self.receipt(send, status: "accepted", reason: "paired phone accepted the event")
    }
    let status = send.wasAttempted ? "unknown" : "cancelled-before-send"
    if !live { return try Self.receipt(send, status: status, reason: "revoked") }
    let reason = cancelled ? "publication cancelled" : "peer acknowledgement unavailable"
    return try Self.receipt(send, status: status, reason: reason)
  }
  private func publishPublic(send: NativeOutboxPlan.Send, maySend: @escaping @Sendable () -> Bool,
    authorize: @escaping @Sendable (@Sendable () -> Void) throws -> Void) async -> String {
    let run = Run(send: send, maySend: maySend, authorize: authorize)
#if HYPERGOLIC_NETWORK_PROOF
    run.proofTarget = proofTarget
#endif
    return await withTaskCancellationHandler {
      await run.execute()
    } onCancel: { run.cancel() }
  }
  private static func receipt(_ send: NativeOutboxPlan.Send, status: String, reason: String) throws -> String {
    let value = ["relay": send.relay, "eventId": send.eventId, "status": status, "reason": reason]
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  private final class Run: @unchecked Sendable {
    let maySend: @Sendable () -> Bool
    let authorize: @Sendable (@Sendable () -> Void) throws -> Void
    let send: NativeOutboxPlan.Send
    let acknowledgement: OutboxAcknowledgement
    private let lock = NSLock()
    private var operation: PublishedRelayWebSocketQuery.Operation?
    private var continuation: CheckedContinuation<String, Never>?
    private var timer: DispatchSourceTimer?
    private var ended = false
    private var cancelled = false
#if HYPERGOLIC_NETWORK_PROOF
    fileprivate var proofTarget: ProofTarget?
#endif
    init(send: NativeOutboxPlan.Send, maySend: @escaping @Sendable () -> Bool, authorize: @escaping @Sendable (@Sendable () -> Void) throws -> Void) {
      self.send = send; self.maySend = maySend; self.authorize = authorize
      acknowledgement = OutboxAcknowledgement(send.eventId)
    }
    func mayContinue() -> Bool {
      !lock.withLock { cancelled || ended } && ContinuousClock.now < send.deadline && maySend()
    }
    func execute() async -> String {
      await withCheckedContinuation { continuation in
        lock.withLock { self.continuation = continuation }
        guard mayContinue() else { complete(.failure(NativeOutboxPlan.Failure.revoked)); return }
        do {
          let operation = try makeOperation()
          let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
          timer.schedule(deadline: .now(), repeating: .milliseconds(20))
          timer.setEventHandler { if !self.mayContinue() { self.cancel() } }
          let stop = lock.withLock { if ended || cancelled { return true }; self.operation = operation; self.timer = timer; return false }
          timer.resume()
          if stop { timer.cancel(); operation.cancel() }
        } catch { complete(.failure(error)) }
      }
    }
    private func makeOperation() throws -> PublishedRelayWebSocketQuery.Operation {
#if HYPERGOLIC_NETWORK_PROOF
      if let proofTarget {
        return try PublishedRelayWebSocketQuery.queryForProof(proofTarget.url, subscription: send.frame,
          addresses: proofTarget.addresses, anchorDER: proofTarget.anchorDER,
          publication: .init(mayContinue: { self.mayContinue() }, send: { emit in
            proofTarget.beforeSend()
            try self.performSend(emit)
          }), classifyText: { try self.acknowledgement.classify($0) }, completion: { self.complete($0) })
      }
#endif
      return try PublishedRelayWebSocketQuery.query(send.relay, subscription: send.frame,
        publication: .init(mayContinue: { self.mayContinue() }, send: { emit in
          try self.performSend(emit)
        }), classifyText: { try self.acknowledgement.classify($0) }, completion: { self.complete($0) })
    }
    private func performSend(_ emit: @Sendable () -> Void) throws {
      try lock.withLock {
        guard !cancelled, !ended else { throw NativeOutboxPlan.Failure.revoked }
        try authorize(emit)
      }
    }
    func cancel() {
      let operation = lock.withLock { cancelled = true; return self.operation }
      operation?.cancel()
      complete(.failure(NativeOutboxPlan.Failure.revoked))
    }
    func complete(_ result: Result<[String], Error>) {
#if HYPERGOLIC_NETWORK_PROOF
      if case .failure(let error) = result { proofTarget?.onFailure?(String(describing: error)) }
#endif
      let captured: (CheckedContinuation<String, Never>, DispatchSourceTimer?)? = lock.withLock {
        guard !ended, let continuation else { return nil }
        ended = true; let timer = self.timer; self.timer = nil; self.continuation = nil; self.operation = nil
        return (continuation, timer)
      }
      guard let captured else { return }
      captured.1?.cancel()
      var status = send.wasAttempted ? "unknown" : "cancelled-before-send"
      var reason = send.wasAttempted ? "relay acknowledgement unavailable" : "publication stopped before send"
      if let ack = acknowledgement.result { status = ack.accepted ? "accepted" : "rejected"; reason = ack.reason }
      let receipt = try? OutboxPublicationOwner.receipt(send, status: status, reason: reason)
      // Encoding has only captured, bounded native strings; a failure remains a finite failure envelope.
      captured.0.resume(returning: receipt ?? "{}")
    }
  }
}
