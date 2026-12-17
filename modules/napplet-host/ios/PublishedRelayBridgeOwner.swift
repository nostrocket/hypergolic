import Foundation
import UIKit

/// App-only owner for bounded relay reads. No napplet WebView receives this bridge.
final class PublishedRelayBridgeOwner: @unchecked Sendable {
  enum Failure: Error { case invalidOperation, invalidRequest, busy, inactive }

  private struct Pending {
    let continuation: CheckedContinuation<[String], Error>
    var operation: PublishedRelayWebSocketQuery.Operation?
  }

  private let lock = NSLock()
  private var pending: [String: Pending] = [:]
  private var foreground = true
  private var observers: [NSObjectProtocol] = []

  init() {
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { [weak self] _ in
      self?.setForeground(false)
    })
    observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
      self?.setForeground(false)
    })
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
      self?.setForeground(true)
    })
  }

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    revokeAll()
  }

  func count(token: String, operationId: String, url: String, wire: String, subscriptionId: String) async throws -> [String] {
    let leases = CapabilityTransport.leases
    guard let snapshot = leases.borrowedSnapshot(token),
          let row = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as? [String:Any],
          let registration = row["registration"] as? [String:Any], let grants = registration["domains"] as? [String],
          grants.contains("count"), let raw = row["request"] as? String,
          let request = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String:Any],
          request["type"] as? String == "count.query", let filters = request["filters"] as? NSArray,
          let frame = try JSONSerialization.jsonObject(with: Data(wire.utf8)) as? [Any], frame.count >= 3,
          filters.isEqual(to: Array(frame.dropFirst(2))), leases.isActive(token) else { throw Failure.inactive }
    return try await query(operationId: operationId, url: url, requestText: wire, subscriptionId: subscriptionId,
                           profile: .count, readAuthorized: { leases.isActive(token) })
  }

  func queryOutbox(token: String, operationId: String, url: String, requestText: String, subscriptionId: String,
    timeoutMs: Double) async throws -> [String] {
    guard timeoutMs.isFinite, timeoutMs >= 1, timeoutMs <= 10_000,
      timeoutMs.rounded(.towardZero) == timeoutMs else { throw Failure.invalidRequest }
    let leases = CapabilityTransport.leases
    guard CapabilityTransport.outboxAdmitted(token, leases: leases) else { throw Failure.inactive }
    return try await query(operationId: operationId, url: url, requestText: requestText,
      subscriptionId: subscriptionId, profile: .outbox, timeoutMs: Int(timeoutMs), readAuthorized: { leases.isActive(token) })
  }

  func query(operationId: String, url: String, requestText: String, subscriptionId: String,
    profile: PublishedRelayWebSocketQuery.ResponseProfile = .standard, timeoutMs: Int = 10_000,
    timings: PublishedRelayWebSocketQuery.Timings? = nil,
    readAuthorized: @escaping @Sendable () -> Bool = { true }) async throws -> [String] {
    guard UUID(uuidString: operationId)?.uuidString.lowercased() == operationId else { throw Failure.invalidOperation }
    guard (1...10_000).contains(timeoutMs), Self.validRequest(requestText, subscriptionId: subscriptionId, count: profile == .count) else { throw Failure.invalidRequest }
    return try await withCheckedThrowingContinuation { continuation in
      lock.lock()
      guard foreground, pending.count < 4, NativeTransportTickets.shared.consume(operationId) else {
        lock.unlock()
        continuation.resume(throwing: Failure.busy)
        return
      }
      pending[operationId] = Pending(continuation: continuation, operation: nil)
      lock.unlock()
      Task {
        let active = await MainActor.run { UIApplication.shared.applicationState == .active }
        if active && readAuthorized() {
          self.startOperation(operationId: operationId, url: url, requestText: requestText,
            subscriptionId: subscriptionId, profile: profile, timeoutMs: timeoutMs, timings: timings, readAuthorized: readAuthorized)
        }
        else { self.complete(operationId: operationId, result: .failure(Failure.inactive)) }
      }
    }
  }

  func cancel(operationId: String) {
    guard UUID(uuidString: operationId)?.uuidString.lowercased() == operationId else { return }
    lock.lock()
    let current = pending.removeValue(forKey: operationId)
    if current == nil { NativeTransportTickets.shared.consume(operationId) }
    lock.unlock()
    current?.operation?.cancel()
    current?.continuation.resume(throwing: Failure.inactive)
  }

  func revokeAll() {
    lock.lock()
    let all = Array(pending.values)
    pending.removeAll()
    lock.unlock()
    for current in all {
      current.operation?.cancel()
      current.continuation.resume(throwing: Failure.inactive)
    }
  }

  private func setForeground(_ value: Bool) {
    lock.lock()
    foreground = value
    lock.unlock()
    if !value { revokeAll() }
  }

  private func startOperation(operationId: String, url: String, requestText: String, subscriptionId: String,
    profile: PublishedRelayWebSocketQuery.ResponseProfile, timeoutMs: Int, timings: PublishedRelayWebSocketQuery.Timings?,
    readAuthorized: @escaping @Sendable () -> Bool) {
    lock.lock()
    let allowed = foreground && pending[operationId] != nil
    lock.unlock()
    guard allowed else { return }
    do {
      let follows = profile != .count && subscriptionId.range(of: "^follow_[0-9a-f]{32}$", options: .regularExpression) != nil
      let operation = try PublishedRelayWebSocketQuery.query(url, subscription: requestText, profile: follows ? .follow : profile, timeoutMs: timeoutMs,
        timings: timings, readAuthorized: readAuthorized, classifyText: { text in
        PublishedRelayEnvelope.classify(text, subscriptionId: subscriptionId, count: profile == .count, follows: follows)
      }) { [weak self] result in
        self?.complete(operationId: operationId, result: readAuthorized() ? result : .failure(Failure.inactive))
      }
      lock.lock()
      if var current = pending[operationId] {
        current.operation = operation
        pending[operationId] = current
        lock.unlock()
      } else {
        lock.unlock()
        operation.cancel()
      }
    } catch { complete(operationId: operationId, result: .failure(error)) }
  }

  private func complete(operationId: String, result: Result<[String], Error>) {
    lock.lock()
    let isForeground = foreground
    let current = pending.removeValue(forKey: operationId)
    lock.unlock()
    guard let current else { return }
    guard isForeground else { current.continuation.resume(throwing: Failure.inactive); return }
    switch result {
    case .success(let envelopes): current.continuation.resume(returning: envelopes)
    case .failure(let error): current.continuation.resume(throwing: error)
    }
  }

  private static func validRequest(_ text: String, subscriptionId: String, count: Bool) -> Bool {
    guard !subscriptionId.isEmpty, subscriptionId.utf8.count <= 64,
          subscriptionId.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7e }),
          text.utf8.count <= PublishedRelayWebSocketClientFrames.maxTextBytes,
          let data = text.data(using: .utf8),
          let value = try? JSONSerialization.jsonObject(with: data), let message = value as? [Any],
          message.count >= 3, message[0] as? String == (count ? "COUNT" : "REQ"), message[1] as? String == subscriptionId else { return false }
    return message.dropFirst(2).allSatisfy { $0 is [String: Any] }
  }
}
