import Foundation

/// Native routing ownership and captured WebKit recipients; no guest can select a generation.
final class RoutingTransportRegistry: @unchecked Sendable {
  typealias Push = @MainActor @Sendable (String) -> Void
  private struct Row {
    let config: CapabilityConfiguration
    var push: Push?
    var checkpoint: String?
    var idle: String?
    var suspended = false
    var offlineSaveUsable: Bool
    var delivery: UInt64 = 0
    var credits = RoutingPushCredits()
  }
  private let endpoints = RoutingEndpointRegistry()
  private let lock = NSRecursiveLock()
  private var rows: [String: Row] = [:]
  func setReviewGeneration(_ generation: String?) { endpoints.setReviewGeneration(generation) }
  func coversInput(_ generation: String, blocked: Bool) -> Bool { endpoints.coversInput(generation, blocked: blocked) }
  private var sink: (@Sendable (String) -> Void)?
  func observeLifecycle(_ value: (@Sendable (String) -> Void)?) { lock.withLock { sink = value } }
  func state() -> String { lock.withLock {
    let state = endpoints.state()
    let value: [String: Any] = ["user": state.user, "epoch": state.epoch as Any? ?? NSNull(), "revision": state.revision, "available": state.available, "ownerAvailable": state.ownerAvailable, "foreground": state.foreground]
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return "" }
    return String(decoding: data, as: UTF8.self)
  } }
  func synchronizeOwner(_ user: String, epoch: UInt64, available: Bool) -> Bool { lock.withLock {
    let before = endpoints.state()
    guard endpoints.synchronizeOwner(user, epoch: epoch, available: available) else { return false }
    if before.revision != endpoints.state().revision {
      for generation in Array(rows.keys) { rows[generation]?.checkpoint = nil; rows[generation]?.idle = nil }
      if before.user != user || before.epoch != epoch || !available {
        OfflineAudioSaveAuthority.shared.revokeAccount()
        let generations = Set(rows.keys)
        for generation in generations { rows[generation]?.offlineSaveUsable = false }
        Task { @MainActor in
          OfflineAudioSave.shared.revokeIfInactive()
          NativeFiniteVideo.revokeGenerations(generations)
          NativeLiveRadio.revokeGenerations(generations)
          NativeGuestMedia.revokeGenerations(generations)
        }
      }
      if before.user != user || before.epoch != epoch {
        for generation in Array(rows.keys) { rows[generation]?.credits.clear() }
      } else { resumeIntents() }
      sink?(state())
    }
    return true
  } }
  func foreground(_ value: Bool) { lock.withLock {
    let before = endpoints.state().revision; endpoints.setForeground(value)
    if before != endpoints.state().revision {
      for generation in Array(rows.keys) { rows[generation]?.checkpoint = nil; rows[generation]?.idle = nil }
      resumeIntents(); sink?(state())
    }
  } }
  private func resumeIntents() {
    let available = endpoints.state().available
    for generation in Array(rows.keys) {
      guard let row = rows[generation] else { continue }
      rows[generation]?.credits.pause()
      if available { for delivery in row.credits.parkedIds() { scheduleIntent(generation, delivery: delivery) } }
    }
  }
  private func scheduleIntent(_ generation: String, delivery: UInt64) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.lock.withLock {
        guard self.mayDeliver(generation, revision: self.endpoints.state().revision, domain: "intent"),
          let push = self.rows[generation]?.push,
          let envelope = self.rows[generation]?.credits.takeParked(delivery) else { return }
        push(envelope)
      }
    }
  }
  func register(_ generation: String, config: CapabilityConfiguration) -> Bool { lock.withLock {
    let trackPublished = config.fixture == "published"
    guard trackPublished || config.domains.contains("intent") || config.domains.contains("inc") ||
      config.domains.contains("notify") || config.domains.contains("config") || config.domains.contains("link") else { return true }
    guard endpoints.register(generation, user: config.user, epoch: config.epoch, intent: config.domains.contains("intent"),
      inc: config.domains.contains("inc"), notify: config.domains.contains("notify"), config: config.domains.contains("config"),
      trackPublished: trackPublished, link: config.domains.contains("link")) else { return false }
    let owner = OfflineAudioOwner(user: config.user, publisher: config.publisher, app: config.appId)
    rows[generation] = Row(config: config, offlineSaveUsable: OfflineAudioSaveAuthority.shared.stableGrant(owner)); return true
  } }
  func ready(_ generation: String) { lock.withLock { endpoints.ready(generation) } }
  func focus(_ generation: String, _ value: Bool) { lock.withLock { if endpoints.focus(generation, value) { rows[generation]?.checkpoint = nil; rows[generation]?.idle = nil; sink?(state()) } } }
  // The same lock admits incoming deliveries and the final one-shot suspension.
  func armCheckpoint(_ generation: String, id: String) -> Bool { lock.withLock {
    guard let row = rows[generation], !row.suspended, row.credits.isIdle, endpoints.state().available else { return false }
    rows[generation]?.checkpoint = "pending:" + id
    return true
  } }
  func finishCheckpoint(_ generation: String, id: String) -> Bool { lock.withLock {
    guard rows[generation]?.checkpoint == "pending:" + id else { return false }
    rows[generation]?.checkpoint = id
    return true
  } }
  /// Records an answer to a background check. Focus or a new delivery makes it out of date.
  func finishIdle(_ generation: String, id: String) -> Bool { lock.withLock {
    guard let row = rows[generation] else { return true }
    guard !row.suspended, row.credits.isIdle, endpoints.state().available else { return false }
    rows[generation]?.idle = id
    return true
  } }
  func allowGuestWork(_ generation: String) -> Bool { lock.withLock {
    guard let row = rows[generation] else { return true }
    if row.checkpoint?.hasPrefix("resume-") == true { rows[generation]?.checkpoint = nil }
    return !row.suspended
  } }
  func checkpointAvailable(_ generation: String, id: String, consume: Bool) -> Bool { lock.withLock {
    let idle = id.hasPrefix("idle-")
    // A view without routing has no row, so no delivery can be waiting for it.
    guard let row = rows[generation] else { return idle && CapabilityTransport.leases.sessionActive(generation) }
    guard idle || id.hasPrefix("resume-"), (idle ? row.idle : row.checkpoint) == id, !row.suspended, endpoints.state().available else { return false }
    if consume { rows[generation]?.suspended = true; rows[generation]?.checkpoint = nil; rows[generation]?.idle = nil }
    return true
  } }
  func revoke(_ generation: String) { lock.withLock { endpoints.revoke(generation); _ = rows.removeValue(forKey: generation) } }
  func mediaRevision(_ generation: String) -> String? { lock.withLock {
    let revision = endpoints.state().revision
    guard let row = rows[generation], row.config.fixture == "published", row.config.domains.contains("media"),
      mayReview(generation, revision: revision) else { return nil }
    return "\(revision):\(endpoints.reviewRevision(generation))"
  } }
  func liveMediaRevision(_ generation: String) -> String? { lock.withLock {
    guard let profile = rows[generation]?.config.mediaProfile, ["finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1"].contains(profile), let revision = mediaRevision(generation) else { return nil }
    return "\(revision):finite-live-mp3-v1"
  } }
  func backgroundMediaAllowed(_ generation: String) -> Bool { lock.withLock {
    guard let row = rows[generation], !row.suspended, row.config.mediaProfile == "owners-background-audio-v1" else { return false }
    return endpoints.retainsMediaEndpoint(generation) && CapabilityTransport.leases.sessionActive(generation)
  } }
  func setOfflineSaveControls(_ available: Bool) { lock.withLock {
    OfflineAudioSaveAuthority.shared.setControls(available)
    if !available {
      for generation in Array(rows.keys) { rows[generation]?.offlineSaveUsable = false }
    }
  } }
  func offlineSaveGrantChanging(_ owner: OfflineAudioOwner, applying: Bool) { lock.withLock {
    OfflineAudioSaveAuthority.shared.grantChanging(owner, applying)
    if applying {
      for generation in Array(rows.keys) {
        guard let config = rows[generation]?.config, config.user == owner.user,
              config.publisher == owner.publisher, config.appId == owner.app else { continue }
        // Ending the transaction does not renew a previous review or generation.
        rows[generation]?.offlineSaveUsable = false
      }
    }
  } }
  private func offlineSaveScope(_ generation: String) -> OfflineAudioScope? {
    guard let row = rows[generation], row.offlineSaveUsable, backgroundMediaAllowed(generation) else { return nil }
    let config = row.config
    return OfflineAudioScope(owner: OfflineAudioOwner(user: config.user, publisher: config.publisher, app: config.appId),
      version: config.version, epoch: config.epoch)
  }
  func offlineSaveScope(_ generation: String, approval: String) -> OfflineAudioScope? { lock.withLock {
    mediaRevision(generation) == approval ? offlineSaveScope(generation) : nil
  } }
  @discardableResult
  func deliverOfflineSave(_ generation: String, scope: OfflineAudioScope, approval: String? = nil,
                          _ deliver: () -> Void) -> Bool { lock.withLock {
    guard offlineSaveScope(generation) == scope,
          approval.map({ mediaRevision(generation) == $0 }) ?? true else { return false }
    deliver()
    return true
  } }
  func acquireOfflineSave(_ generation: String, approval: String, scope: OfflineAudioScope, id: String) -> Bool { lock.withLock {
    guard offlineSaveScope(generation, approval: approval) == scope else { return false }
    return OfflineAudioSaveAuthority.shared.accept(id, owner: scope.owner)
  } }
  func mayReview(_ generation: String, revision: UInt64) -> Bool { lock.withLock { endpoints.matchesRevision(revision) && endpoints.mayReview(generation) && CapabilityTransport.leases.sessionActive(generation) } }
  func reviewRevision(_ generation: String, revision: UInt64) -> Int64 { lock.withLock { endpoints.matchesRevision(revision) ? endpoints.reviewRevision(generation) : -1 } }
  func mayDeliver(_ generation: String, revision: UInt64, domain: String) -> Bool { lock.withLock {
    endpoints.matchesRevision(revision) && endpoints.mayDeliver(generation, domain: domain) && CapabilityTransport.leases.sessionActive(generation)
  } }
  @MainActor func receive(_ generation: String, sequence: UInt64, raw: String, push: @escaping Push,
      reply: @escaping @MainActor @Sendable (String?) -> Void) -> String? {
    lock.lock(); defer { lock.unlock() }
    let revision = endpoints.state().revision
    guard var wrapper = try? UploadWire.object(raw, limit: 36 * 1024, maximumDepth: 40), let row = rows[generation],
      Set(wrapper.keys) == ["type", "id", "message"], wrapper["type"] as? String == "routing.call",
      let id = wrapper["id"] as? String, id.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil,
      let message = wrapper["message"] as? [String: Any], let type = message["type"] as? String,
      let domain = type == "notify.__register" ? "notify" : type == "routing.__register" ? row.config.domains.sorted().first(where: {$0 == "intent" || $0 == "inc"}) : type.split(separator: ".").first.map(String.init),
      domain != "link" || (type == "link.open" && (message["url"] as? String)?.hasPrefix("nostr:naddr1") == true && mayReview(generation, revision: revision)),
      mayDeliver(generation, revision: revision, domain: domain),
      (type != "routing.__register" && type != "notify.__register") || Set(message.keys) == ["type"] else {
      _ = CapabilityTransport.leases.consumeSequence(generation, sequence: sequence); reply(nil); return nil
    }
    rows[generation]?.push = push; wrapper["revision"] = revision
    let nappletLink = type == "link.open"
    if nappletLink { wrapper["focusRevision"] = reviewRevision(generation, revision: revision) }
    guard let bytes = try? JSONSerialization.data(withJSONObject: wrapper), let snapshot = try? row.config.request(String(decoding: bytes, as: UTF8.self)),
      let token = CapabilityTransport.admit(generation, sequence: sequence, snapshot: snapshot, userSelection: nappletLink, reply: { [weak self] response in
        reply(self?.mayDeliver(generation, revision: revision, domain: domain) == true ? response : nil)
      }) else { reply(nil); return nil }
    return token
  }
  func send(_ generation: String, revision: UInt64, raw: String) -> Bool { lock.withLock {
    guard var row = rows[generation], let message = try? UploadWire.object(raw, limit: 36 * 1024, maximumDepth: 40),
      let type = message["type"] as? String, ["intent.changed", "intent.deliver", "inc.event", "inc.channel.opened", "inc.channel.event", "inc.channel.closed", "notify.action", "notify.clicked", "notify.dismissed", "notify.controls", "config.values", "config.schemaError"].contains(type),
      let domain = type.split(separator: ".").first.map(String.init), mayDeliver(generation, revision: revision, domain: domain),
      !row.suspended, row.push != nil, row.delivery < 9_007_199_254_740_991 else { return false }
    let delivery = row.delivery + 1, retained = type == "intent.deliver"
    let value: [String: Any] = ["type": "routing.event", "sessionId": generation, "delivery": delivery, "response": raw]
    guard let bytes = try? JSONSerialization.data(withJSONObject: value) else { return false }
    let envelope = String(decoding: bytes, as: UTF8.self)
    guard row.credits.reserve(delivery, envelope: retained ? envelope : nil) else { return false }
    row.checkpoint = nil
    row.idle = nil
    row.delivery = delivery
    rows[generation] = row
    if retained {
      scheduleIntent(generation, delivery: delivery)
      return true
    }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.lock.withLock {
        guard let current = self.rows[generation], current.credits.contains(delivery), self.mayDeliver(generation, revision: revision, domain: domain) else { self.rows[generation]?.credits.release(delivery); return }
        current.push?(envelope)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in self?.lock.withLock { self?.rows[generation]?.credits.expire(delivery) } }
    return true
  } }
  func acknowledge(_ generation: String, delivery: UInt64) { lock.withLock {
    guard var row = rows[generation] else { return }
    row.credits.acknowledge(delivery)
    rows[generation] = row
  } }

}
enum RoutingTransport { static let shared = RoutingTransportRegistry() }
