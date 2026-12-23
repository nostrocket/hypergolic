import Foundation
import CoreFoundation

#if canImport(UIKit)
import UIKit

/// Native notifications revoke authority synchronously, before React Native lifecycle delivery.
final class CapabilityLifecycle: @unchecked Sendable {
  private var observers: [NSObjectProtocol] = []
  init() {
    let center = NotificationCenter.default
    for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: nil) { notification in
        let token = notification.name == UIApplication.willResignActiveNotification ? NativeSigningSourceFacade.promptingToken(kind: "upload") : nil
        CapabilityTransport.foreground(false, retainingUpload: token); CvmTransport.shared.foreground(false)
      })
    }
    observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in CapabilityTransport.foreground(true); CvmTransport.shared.foreground(true) })
    Task { @MainActor in let active = UIApplication.shared.applicationState == .active; CapabilityTransport.foreground(active); CvmTransport.shared.foreground(active) }
  }
  deinit { for observer in observers { NotificationCenter.default.removeObserver(observer) } }
}

#endif

/// React Native owns this immutable configuration. Requests cannot supply namespace fields.
struct CapabilityConfiguration {
  let snapshot: String
  let user: String
  let epoch: UInt64
  let sessionId: String
  let fixture: String
  let domains: Set<String>
  let appData:String?
  let mediaProfile:String?
  let commonProfile:String?
  private let reviewedData: Bool
  let cvmProfile:String?
  let legacyReadOnly:LegacyReadOnlyContext?
  let publisher: String
  let appId: String
  let version: String
  init(_ raw: String, generation: String, expectedSnapshot: [String: Any]? = nil, expectedRoot: [String: Any]? = nil) throws {
    enum Invalid: Error { case configuration }
    guard raw.utf8.count <= 8192, let bytes = raw.data(using: .utf8),
      var value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
      Set(value.keys).subtracting(["dataAccessProfile","fsProfile","commonProfile","cvmProfile","mediaProfile","resourceProfile","appData","legacyReadOnly","snapshot","root"]) == Set(["sessionId", "epoch", "user", "publisher", "appId", "version", "instanceId", "fixture", "domains"])
      else { throw Invalid.configuration }
    for name in ["sessionId", "instanceId", "fixture"] {
      guard let text = value[name] as? String, text.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else { throw Invalid.configuration }
    }
    for name in ["user", "publisher", "version"] {
      guard let text = value[name] as? String, text.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { throw Invalid.configuration }
    }
    guard let publisher = value["publisher"] as? String,
      let version = value["version"] as? String,
      let appId = value["appId"] as? String, (1...1024).contains(appId.utf8.count),
      let epoch = value["epoch"] as? NSNumber, CFGetTypeID(epoch) != CFBooleanGetTypeID(),
      epoch.doubleValue.isFinite, epoch.doubleValue >= 0, epoch.doubleValue <= 9_007_199_254_740_991,
      epoch.doubleValue.rounded(.towardZero) == epoch.doubleValue,
      let domains = value["domains"] as? [String], domains.count == Set(domains).count,
      let fixture = value["fixture"] as? String, let sessionId = value["sessionId"] as? String else { throw Invalid.configuration }
    guard appId.hasPrefix(" 15129:") == (expectedRoot != nil) else { throw Invalid.configuration }
    if let expectedRoot {
      guard expectedSnapshot == nil, fixture == "published", value["appData"] == nil, value["legacyReadOnly"] == nil,
        appId == " 15129:" + publisher, expectedRoot["publisher"] as? String == publisher,
        Set(expectedRoot.keys) == ["kind","publisher","eventId","title"], expectedRoot["kind"] as? Int == 15129,
        let supplied = value["root"] as? [String:Any],
        try JSONSerialization.data(withJSONObject: supplied, options: .sortedKeys)
          == JSONSerialization.data(withJSONObject: expectedRoot, options: .sortedKeys) else { throw Invalid.configuration }
      value["root"] = expectedRoot
    } else if value["root"] != nil { throw Invalid.configuration }
    guard appId.hasPrefix(" 5129:") == (expectedSnapshot != nil) else { throw Invalid.configuration }
    if let expectedSnapshot {
      guard fixture == "published", value["appData"] == nil, value["legacyReadOnly"] == nil,
        let supplied = value["snapshot"] as? [String: Any],
        try JSONSerialization.data(withJSONObject: supplied, options: .sortedKeys)
          == JSONSerialization.data(withJSONObject: expectedSnapshot, options: .sortedKeys)
        else { throw Invalid.configuration }
      value["snapshot"] = expectedSnapshot
    } else if value["snapshot"] != nil { throw Invalid.configuration }
    let expected: Set<String>
    switch fixture {
    case "keyboard-lab": expected = ["keys"]
    case "catalog-lab": expected = ["catalog", "intent"]
    case "ux-lab", "close-lab": expected = ["theme"]
    case "napplet-discovery": expected = ["relay", "resource", "theme", "link", "lists"]
    case "state-lab", "state-lab-peer", "state-lab-v1", "state-lab-peer-v1": expected = ["identity", "storage", "theme"]
    case "approval-lab", "approval-lab-v1", "approval-lab-v2", "approval-lab-v3": expected = ["identity", "relay", "theme"]
    case "upload-lab", "upload-queue-lab": expected = ["upload", "theme"]
    case "resource-lab", "resource-lab-v1": expected = ["resource", "link", "theme"]
    case "system-lab": expected = ["storage", "system"]
    case "nap-support": expected = ["link", "theme"]
    case "routing-lab", "routing-lab-peer", "routing-lab-v1", "routing-lab-peer-v1": expected = ["intent", "inc", "notify", "config", "theme"]
    case "feed-lab-v1", "feed-lab-v2": expected = ["identity", "outbox", "relay", "theme"]
    case "feed-lab": expected = Set(domains).contains("outbox") ? ["identity", "outbox", "relay", "theme"] : ["identity", "relay", "theme"]
    case "published":
      expected = Set(domains)
      var supported: Set<String> = ["identity", "storage", "theme", "relay", "resource", "upload", "link", "intent", "inc", "notify", "config", "outbox", "keys", "media", "common", "cvm", "lists", "fs", "gamepad", "count", "catalog", "system"]
      if ["space.hypergolic", "org.nostrocket.hypergolic.dev"].contains(Bundle.main.bundleIdentifier ?? "") { supported.insert("neighbor") }
      guard domains.count <= supported.count, expected.isSubset(of: supported),
            !expected.contains("lists") || expected.contains("relay") else {
        throw Invalid.configuration
      }
    default: throw Invalid.configuration
    }
    if fixture != "published" && Set(domains) != expected { throw Invalid.configuration }
    let reviewedData = value["dataAccessProfile"]
    if let reviewedData {
      guard reviewedData as? String == "reviewed-data-v1", fixture == "published",
        !expected.isDisjoint(with: ["identity", "lists", "outbox", "relay"]) else { throw Invalid.configuration }
    }
    self.reviewedData = reviewedData != nil
    if let profile = value["fsProfile"] {
      guard profile as? String == "documents-tree-v1", fixture == "published", domains.contains("fs") else { throw Invalid.configuration }
    }
    if let profile = value["resourceProfile"] {
      guard profile as? String == "hashtree-read-v1", ["published", "resource-lab"].contains(fixture), domains.contains("resource") else { throw Invalid.configuration }
    }
    if let profile = value["mediaProfile"] {
      guard let profile = profile as? String, ["finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1"].contains(profile), fixture == "published", expected.contains("media") else { throw Invalid.configuration }
    }
    self.mediaProfile = value["mediaProfile"] as? String
    value["generation"] = generation
    self.snapshot = String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    self.user = value["user"] as! String
    self.epoch = epoch.uint64Value
    self.sessionId = sessionId
    self.fixture = fixture
    if let profile=value["commonProfile"]{
      guard profile as? String=="social-v1",fixture=="published",expected.contains("common"),expected.contains("identity"),!expected.isDisjoint(with:["relay","outbox"]) else{throw Invalid.configuration}
      self.commonProfile="social-v1"
    }else{self.commonProfile=nil}
    if let rawProfile = value["cvmProfile"] {
      guard let profile = rawProfile as? String, ["free-foreground-v1", "directory-free-v2"].contains(profile),
        fixture == "published", expected.contains("cvm") else { throw Invalid.configuration }
      self.cvmProfile = profile
    } else { self.cvmProfile = nil }
    if let profile = value["legacyReadOnly"] {
      guard let fields = profile as? [String: Any] else { throw Invalid.configuration }
      self.legacyReadOnly = try LegacyReadOnlyContext(fields, publisher: publisher, appId: appId, version: version, fixture: fixture, domains: expected)
    } else { self.legacyReadOnly = nil }
    self.domains = expected
    self.publisher = publisher
    self.appId = appId
    self.version = version
    self.appData = try value["appData"].map { try NativeAppDataPolicy.capture($0,publisher:publisher,appId:appId,fixture:fixture,domains:expected) }
  }

  func matchesPublishedClaims(sessionId claimSession: String, publisher claimPublisher: String,
                              appId claimAppId: String, version claimVersion: String) -> Bool {
    fixture == "published" && sessionId == claimSession && publisher == claimPublisher
      && appId == claimAppId && version == claimVersion
  }
  func allowsCvmDirectory(_ request: [String: Any]) -> Bool {
    guard cvmProfile == "directory-free-v2", request["type"] as? String == "cvm.directory", Set(request.keys) == Set(["type", "id", "operation", "timeoutMs"]),
      let operation = request["operation"] as? [String: Any], let type = operation["type"] as? String else { return false }
    return ["cvm.discover", "cvm.registry.list", "cvm.registry.describe", "cvm.registry.has"].contains(type)
  }

  func request(_ message: String) throws -> String {
    let value = ["registration": try JSONSerialization.jsonObject(with: Data(snapshot.utf8)), "request": message] as [String: Any]
    return String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
  }
  func allowsCommonSocial(_ type:String)->Bool{commonProfile=="social-v1" && ["common.follow","common.unfollow","common.react","common.report"].contains(type)}
  func allowsRelayOperation(_ type: String) -> Bool {
    switch type {
    case "relay.subscribe", "relay.publish": domains.contains("relay")
    case "outbox.subscribe", "outbox.publish": domains.contains("outbox")
    case NativeOutboxPlan.directPublish: reviewedData && domains.contains("relay")
    case NativeOutboxPlan.bookmarkPublish: reviewedData && domains.isSuperset(of: ["identity", "lists", "relay"])
    default: false
    }
  }
  /// Recognition is deliberately narrow. Event validation and signing remain outside this transport.
  func approvalWireId(_ message: String) -> (recognized: Bool, wireId: String?) {
    guard let data = message.data(using: .utf8),
      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let type = value["type"] as? String,
      type == "relay.publish" || type == "outbox.publish" || [NativeOutboxPlan.bookmarkPublish, NativeOutboxPlan.directPublish].contains(type) || allowsCommonSocial(type) else { return (false, nil) }
    guard allowsRelayOperation(type) || allowsCommonSocial(type), let id = value["id"] as? String, (1...128).contains(id.utf8.count) else { return (true, nil) }
    return (true, id)
  }
}

/// Lease queries are synchronous across threads; WebKit reply closures remain main-actor isolated.
@MainActor
enum CapabilityTransport {
  nonisolated static let leases = CapabilityLeaseRegistry()
  nonisolated static func outboxAdmitted(_ token: String, leases: CapabilityLeaseRegistry) -> Bool {
    guard let snapshot = leases.borrowedSnapshot(token),
      let row = try? JSONSerialization.jsonObject(with: Data(snapshot.utf8)) as? [String: Any],
      let registration = row["registration"] as? [String: Any],
      let domains = registration["domains"] as? [String], domains.contains("outbox"),
      let raw = row["request"] as? String,
      let request = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
      let type = request["type"] as? String,
      ["outbox.query", "outbox.getEvent"].contains(type) || type == "common.getProfile" && domains.contains("common")
    else { return false }
    return leases.isActive(token)
  }

  // UIKit lifecycle and app-owned services are exercised by native app tests.
  #if canImport(UIKit)
  nonisolated static let lifecycle = CapabilityLifecycle()
  nonisolated static func foreground(_ value: Bool, retainingUpload: String? = nil) {
    OutboxPublicationOwner.shared.redeliveryForeground(value)
    RoutingTransport.shared.foreground(value)
    LinkTransport.foreground(value)
    UploadTransport.foreground(value, retaining: retainingUpload)
    let revoked = leases.setForeground(value)
    AuthorityEvents.shared.changed()
    Task { @MainActor in
      for token in revoked { pending.removeValue(forKey: token)?.reply(nil) }
    }
  }
  private struct Pending {
    let generation: String
    let access: IdentityListAccess.Ticket?
    let reply: @MainActor @Sendable (String?) -> Void
    var dispatch: (@MainActor @Sendable (String) -> Void)? = nil
  }
  private static var pending: [String: Pending] = [:]
  static func enqueue(_ generation: String, sequence: UInt64, snapshot: String,
                      reply: @escaping @MainActor @Sendable (String?) -> Void,
                      dispatch: @escaping @MainActor @Sendable (String) -> Void) {
    guard let token = leases.enqueue(generation, sequence: sequence, snapshot: snapshot) else { reply(nil); return }
    remember(token, Pending(generation: generation, access: nil, reply: reply, dispatch: dispatch), lifetime: 25)
    drain()
  }
  /// The focused napplet keeps reserved capacity, and its waiting requests start first.
  static func focus(_ generation: String, active: Bool) {
    leases.focus(generation, active: active)
    drain()
  }
  private static func drain() {
    for token in leases.promote() {
      guard let dispatch = pending[token]?.dispatch else { continue }
      pending[token]?.dispatch = nil
      if leases.retained(token) { dispatch(token) }
    }
  }
  static func admit(_ generation: String, sequence: UInt64, snapshot: String, userSelection: Bool = false,
                    reply: @escaping @MainActor @Sendable (String?) -> Void) -> String? {
    guard let token = leases.admit(generation, sequence: sequence, snapshot: snapshot, userSelection: userSelection) else { return nil }
    let access: IdentityListAccess.Ticket?
    do {access = try IdentityListAccess.shared.captureJSON(snapshot)} catch {_ = leases.finish(token); drain(); return nil}
    remember(token, Pending(generation: generation, access: access, reply: reply), lifetime: userSelection ? 120 : 25)
    return token
  }
  private static func remember(_ token: String, _ request: Pending, lifetime: Double) {
    pending[token] = request
    DispatchQueue.main.asyncAfter(deadline: .now() + lifetime) {
      // ContinuousClock in the registry, not this cleanup timer, controls expiry during sleep.
      if !leases.retained(token) { expire(token) }
      else if let remaining = leases.remaining(token), remaining > .zero {
        Task { @MainActor in
          try? await Task.sleep(for: remaining)
          if !leases.retained(token) { expire(token) }
          drain()
        }
      }
      drain()
    }
  }
  private static func expire(_ token: String) {
    guard let request = pending.removeValue(forKey: token) else { return }
    request.reply(nil)
    AuthorityEvents.shared.changed()
  }
  nonisolated static func finish(_ token: String, response: String?) {
    let bounded = response.flatMap { $0.utf8.count <= CapabilityLeaseRegistry.maxBytes ? $0 : nil }
    Task { @MainActor in
      let admitted = leases.finish(token)
      if let request = pending.removeValue(forKey: token) {
        request.reply(admitted && leases.sessionActive(request.generation) && IdentityListAccess.shared.permits(request.access) ? bounded : nil)
      }
      drain()
    }
  }
  static func revoke(_ generation: String) {
    RoutingTransport.shared.revoke(generation)
    leases.revoke(generation)
    ResourceHTTPSBridgeOwner.shared.revoke(generation)
    RelaySubscriptionTransport.shared.revoke(generation)
    AuthorityEvents.shared.changed()
    for token in pending.filter({ $0.value.generation == generation }).keys {
      pending.removeValue(forKey: token)?.reply(nil)
    }
    drain()
  }
  #endif
}

/// Tells JavaScript to check native authority again. The event carries no token and grants nothing.
final class AuthorityEvents: @unchecked Sendable {
  static let shared = AuthorityEvents()
  private let lock = NSLock()
  private var queued = false
  private(set) var at = 0.0
  private var sink: (@Sendable () -> Void)?
  func observe(_ value: (@Sendable () -> Void)?) { lock.withLock { sink = value } }
  /// Changes made in the same main-thread turn share one event. Safe to call while holding another lock.
  func changed() {
    let first = lock.withLock { () -> Bool in
      guard sink != nil, !queued else { return false }
      queued = true
      at = Date().timeIntervalSince1970 * 1000
      return true
    }
    guard first else { return }
    DispatchQueue.main.async {
      let current = self.lock.withLock { () -> (@Sendable () -> Void)? in
        self.queued = false
        return self.sink
      }
      current?()
    }
  }
}
