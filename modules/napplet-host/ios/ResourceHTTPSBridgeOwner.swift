import Foundation
import UIKit

/// Four bounded native resource bodies at most; no resource bytes enter an oversized WebView envelope.
final class ResourceHTTPSBridgeOwner: @unchecked Sendable {
  static let shared = ResourceHTTPSBridgeOwner()
  enum Failure: Error { case policy, invalidRequest, quota, timeout }
  private struct Pending {
    let token: String
    let generation: String
    var continuation: CheckedContinuation<Int, Error>?
    var operation: PublishedPinnedHTTPS.Operation?
    var body: Data?
    var cursor = 0
    var source: String?
    var directory: String?
  }
  private let lock = NSLock()
  private var pending: [String: Pending] = [:]
  private var foreground = true
  private var lastFeed: (generation:String, url:String, base:String?, time:DispatchTime)?

  private static func directory(_ url: String) -> String? {
    guard url.utf8.count <= 1024, url.range(of: #"^https://[A-Za-z0-9.-]+(?::443)?/[A-Za-z0-9._/-]*$"#, options:.regularExpression) != nil,
      url.range(of: #"(?i)token|secret|private|member|patreon|premium|signed|auth|passkey|access.key|[a-f0-9]{24}|[a-z0-9_-]{35}"#, options:.regularExpression) == nil,
      let slash = url.lastIndex(of: "/") else { return nil }
    return String(url[...slash])
  }

  func takeFeedBase(_ generation: String, url: String) -> String? {
    lock.withLock {
      guard foreground, let item = lastFeed, item.generation == generation, item.url == url else { return nil }
      lastFeed = nil
      return DispatchTime.now() < item.time + .seconds(10) ? item.base : nil
    }
  }
  private var observers: [NSObjectProtocol] = []
  private let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "org.nostrocket.hypergolic.resource-lifetime"))

  init() {
    let center = NotificationCenter.default
    for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.setForeground(false) })
    }
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in self?.setForeground(true) })
    timer.schedule(deadline: .now(), repeating: .milliseconds(25))
    timer.setEventHandler { [weak self] in self?.prune() }
    timer.resume()
  }
  deinit { timer.cancel(); for value in observers { NotificationCenter.default.removeObserver(value) }; revokeAll() }

  static func admission(_ token: String, url: String) throws -> String {
    guard let snapshot = CapabilityTransport.leases.borrowedSnapshot(token),
      let raw = try JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as? [String: Any],
      let registration = raw["registration"] as? [String: Any],
      let domains = registration["domains"] as? [String],
      let generation = registration["generation"] as? String,
      let request = raw["request"] as? String,
      let message = try JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any],
      let type = message["type"] as? String,
      (domains.contains("resource") && ["resource.bytes", "resource.bytesMany"].contains(type)) || LegacyReadOnlyContext.permitsImage(snapshot, url: url),
      CapabilityTransport.leases.isActive(token)
    else { throw Failure.policy }
    return generation
  }
  func fetch(_ id: String, token: String, url: String) async throws -> Int {
    guard UUID(uuidString: id)?.uuidString.lowercased() == id, id.dropFirst(14).first == "4" else { throw Failure.invalidRequest }
    let generation = try Self.admission(token, url: url)
    return try await withCheckedThrowingContinuation { continuation in
      lock.lock()
      guard foreground, pending.count < 4,
            CapabilityTransport.leases.isActive(token), NativeTransportTickets.shared.consume(id) else {
        lock.unlock(); continuation.resume(throwing: Failure.quota); return
      }
      pending[id] = Pending(token: token, generation: generation, continuation: continuation)
      if Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev", Self.directory(url) != nil { pending[id]?.source = url }
      lock.unlock()
      Task { [weak self] in
        guard let self else { return }
        let active = await MainActor.run { UIApplication.shared.applicationState == .active }
        if !active { self.cancel(id); return }
        self.start(id, token: token, url: url)
      }
    }
  }
  private func start(_ id: String, token: String, url: String) {
    guard (try? Self.admission(token, url: url)) != nil, lock.withLock({ foreground && pending[id] != nil }) else { cancel(id); return }
    do {
      let operation = try PublishedPinnedHTTPS.fetchResource(url) { [weak self] result in self?.complete(id, result: result) }
      let retained = lock.withLock { () -> Bool in
        guard var current = pending[id], current.continuation != nil else { return false }
        current.operation = operation; pending[id] = current; return true
      }
      if !retained { operation.cancel() }
    } catch { complete(id, result: .failure(error)) }
  }
  private func complete(_ id: String, result: Result<PublishedHTTPResponse, Error>) {
    lock.lock()
    guard var current = pending[id], let continuation = current.continuation else { lock.unlock(); return }
    current.continuation = nil
    guard foreground, CapabilityTransport.leases.isActive(current.token) else {
      pending.removeValue(forKey: id); lock.unlock(); continuation.resume(throwing: Failure.timeout); return
    }
    switch result {
    case .success(let response):
      if current.source != nil, response.body.count <= 2 * 1024 * 1024,
         String(decoding: response.body.prefix(4096), as: UTF8.self).range(of: #"<(rss|feed)[ >\t\r\n]"#, options:.regularExpression) != nil {
        current.directory = response.resourceSource.flatMap(Self.directory)
      } else { current.source = nil }
      current.body = response.body; current.operation = nil; pending[id] = current
      lock.unlock(); continuation.resume(returning: response.body.count)
    case .failure(let error):
      pending.removeValue(forKey: id); lock.unlock(); continuation.resume(throwing: error)
    }
  }
  func read(_ id: String, token: String, offset: Int) throws -> String {
    try lock.withLock {
      guard foreground, var current = pending[id], current.token == token,
        CapabilityTransport.leases.isActive(token), let body = current.body else { throw Failure.policy }
      guard offset == current.cursor, offset >= 0, offset < body.count else { throw Failure.invalidRequest }
      let end = min(offset + 256 * 1024, body.count)
      let encoded = body.subdata(in: offset..<end).base64EncodedString()
      current.cursor = end
      if end == body.count {
        if let url = current.source { lastFeed = (current.generation, url, current.directory, .now()) }
        pending.removeValue(forKey: id)
      } else { pending[id] = current }
      return encoded
    }
  }
  func cancel(_ id: String) {
    guard UUID(uuidString: id)?.uuidString.lowercased() == id else { return }
    let current = lock.withLock { () -> Pending? in
      NativeTransportTickets.shared.consume(id)
      return pending.removeValue(forKey: id)
    }
    current?.operation?.cancel(); current?.continuation?.resume(throwing: Failure.timeout)
  }
  func revoke(_ generation: String) {
    lock.withLock { if lastFeed?.generation == generation { lastFeed = nil } }
    let ids = lock.withLock { pending.filter { $0.value.generation == generation }.map { $0.key } }
    for id in ids { cancel(id) }
  }
  func revokeAll() {
    let all = lock.withLock { let all = Array(pending.values); lastFeed = nil; pending.removeAll(); return all }
    for current in all { current.operation?.cancel(); current.continuation?.resume(throwing: Failure.timeout) }
  }
  private func prune() {
    let ids = lock.withLock { pending.filter { !CapabilityTransport.leases.isActive($0.value.token) }.map { $0.key } }
    for id in ids { cancel(id) }
  }
  private func setForeground(_ value: Bool) { lock.withLock { foreground = value }; if !value { revokeAll() } }
}
