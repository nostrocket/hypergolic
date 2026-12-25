import Foundation
import CryptoKit
import Darwin
import UIKit
import ExpoModulesCore

// Snapshot only the shell's footprint. WebKit manages its own content processes.
private func shellFootprintBytes() -> Double? {
  var info = task_vm_info_data_t()
  let capacity = MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size
  var count = mach_msg_type_number_t(capacity)
  let status = withUnsafeMutablePointer(to: &info) { pointer in
    pointer.withMemoryRebound(to: integer_t.self, capacity: capacity) {
      task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
    }
  }
  guard status == KERN_SUCCESS, info.phys_footprint > 0 else { return nil }
  return Double(info.phys_footprint)
}

private func shellClockMilliseconds(_ clock: clockid_t) -> Double? {
  var reading = timespec()
  guard clock_gettime(clock, &reading) == 0 else { return nil }
  return Double(reading.tv_sec) * 1_000 + Double(reading.tv_nsec) / 1_000_000
}

public final class NappletHostModule: Module {
  private let relayNetwork = RelayNetworkMonitor()
  private let publishedHTTPS = PublishedHTTPSBridgeOwner()
  private let publishedRelay = PublishedRelayBridgeOwner()
  private let relayStreams = RelayStreamBridgeOwner.shared
  deinit {
    UploadTransport.foreground(false)
    FixtureReleaseTransport.shared.cancel()
    publishedHTTPS.revokeAll()
    ResourceHTTPSBridgeOwner.shared.revokeAll()
    publishedRelay.revokeAll()
    relayStreams.setForeground(false)
    PublishedBodyStore.shared.clear()
    PublishedArtifactTransfer.shared.revokeAll()
  }

  public func definition() -> ModuleDefinition {
    let publishedBodyQueue = DispatchQueue(label: "hypergolic.published-body", qos: .userInitiated)
    let publishedHTTPS = self.publishedHTTPS
    let publishedRelay = self.publishedRelay
    let neighbor = NeighborLinks.shared
    let relayNetwork = self.relayNetwork
    let relayStreams = self.relayStreams
    // Matches Expo 57's EventEmitter adapter: this captured identity is used only by emit,
    // which schedules payload conversion and module lookup on Expo's JavaScriptActor.
    nonisolated(unsafe) weak let streamEmitter = self
    Name("HypergolicNappletHost")
    Events("onRelayStream", "onRelayLifecycle", "onRelayNetwork", "onUploadProgress", "onRoutingLifecycle", "onNeighborState", "onNeighborPacket", "onNeighborPublished", "onAuthorityChanged")
    AsyncFunction("ackNeighbor") { (session: String, wire: String, mode: String, id: String) async throws in
      try await neighbor.acknowledge(session, wireKey: wire, scope: mode, event: id)
    }
    Function("nearbySigningStatus") { () -> String? in ApprovalTransport.registry.nearbySigningStatus() }
    Function("stopNearbySigning") { ApprovalTransport.registry.stopNearbySigning() }
    Function("nearbySigningDisposition") { (token: String) -> String in
      ApprovalTransport.registry.nearbySigningDisposition(token)
    }
    Function("setNeighborRoutes") { (registration: String, rows: String) throws in
      try NativeNeighborRoutes.shared.replace(registration, rows: rows)
    }
    Function("removeNeighborRoute") { (registration: String, address: String) throws in
      try NativeNeighborRoutes.shared.remove(registration, address: address)
    }
    AsyncFunction("sendNeighborControl") { (session: String, payload: String) async throws in
      try await neighbor.control(session, payload: payload)
    }
    AsyncFunction("sendNeighborUpdate") { (session: String, wire: String, event: String) async throws -> Bool in
      try await neighbor.update(session, wire: wire, event: event)
    }
    AsyncFunction("sendNeighborEvent") { (session: String, wire: String, scope: String, event: String) async throws in
      try await neighbor.forward(session, wireKey: wire, scope: scope, event: event)
    }
    AsyncFunction("controlAudio") { (generation: String, mediaId: String, action: String) async in
      await NativeFiniteVideo.controlAudio(generation: generation, mediaId: mediaId, action: action)
    }
    Function("setOfflineSaveControlAvailable") { (available: Bool) in
      RoutingTransport.shared.setOfflineSaveControls(available && ListeningHost.supported)
      if !available { Task { @MainActor in OfflineAudioSave.shared.revokeIfInactive() } }
    }
    Function("setOfflineSaveGrantChanging") { (user: String, publisher: String, appId: String, applying: Bool) in
      guard ListeningHost.supported,
        NativeOutboxPlan.hex(user, 64), NativeOutboxPlan.hex(publisher, 64), (1...1024).contains(appId.utf8.count) else { return }
      RoutingTransport.shared.offlineSaveGrantChanging(
        OfflineAudioOwner(user: user, publisher: publisher, app: appId), applying: applying)
      if applying { Task { @MainActor in OfflineAudioSave.shared.revokeIfInactive() } }
    }
    AsyncFunction("offlineSaveStatus") { () async -> [String: Any]? in
      await OfflineAudioSave.shared.status()?.fields
    }
    AsyncFunction("cancelOfflineSave") { (id: String) async in
      await OfflineAudioSave.shared.cancel(id: id)
    }
    AsyncFunction("shellMemorySnapshot") { () async -> [String: Any] in
      let (views, covered) = await RestrictedNappletHost.readyViewCounts()
      var result: [String: Any] = ["views": views, "covered": covered, "appBytes": NSNull(), "rendererBytes": NSNull()]
      if let bytes = shellFootprintBytes() { result["appBytes"] = bytes }
      // Cumulative across shell threads. Only differences within this process are meaningful.
      result["cpuMs"] = shellClockMilliseconds(CLOCK_PROCESS_CPUTIME_ID).map { NSNumber(value: $0) } ?? NSNull()
      result["elapsedMs"] = shellClockMilliseconds(CLOCK_MONOTONIC).map { NSNumber(value: $0) } ?? NSNull()
      return result
    }
    AsyncFunction("getMediaSessionCount") { (sessionId: String, generation: String) async -> Int? in
      await MainActor.run { RestrictedNappletHost.getMediaSessionCount(sessionId, generation: generation) }
    }
    AsyncFunction("neighborStatus") { () -> [String:String] in neighbor.status() }
    AsyncFunction("joinNeighbor") { (invite: String, account: String) async throws in try await neighbor.join(invite, account: account) }
    AsyncFunction("deleteNeighborIdentity") { (account: String) async throws in try await neighbor.deleteIdentity(account) }
    AsyncFunction("neighborIdentityFingerprint") { (account: String) throws -> String in
      let key = try NeighborBleIdentity(account: account)
      return SHA256.hash(data: key.publicKey).map { String(format: "%02x", $0) }.joined()
    }
    Function("hasNeighborFips") { NeighborBluetooth.supportsFips }
    AsyncFunction("startFipsNeighbor") { (account: String) async throws in try await neighbor.startBluetooth(account: account, fips: true) }
    AsyncFunction("startBluetoothNeighbor") { (account: String) async throws in try await neighbor.startBluetooth(account: account) }
    AsyncFunction("approveNeighbor") { (session: String, code: String) async throws in try await neighbor.approve(session, code: code) }
    AsyncFunction("closeNeighborSession") { (session: String) async in await neighbor.closeSession(session) }
    AsyncFunction("closeNeighbor") { () in neighbor.close() }
    AsyncFunction("copyDiagnostics") { (text: String) async in
      await MainActor.run { UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true]) }
    }
    OnCreate {
      relayNetwork.start { snapshot in streamEmitter?.emit(event: "onRelayNetwork", payload: ["snapshot": snapshot]) }
      neighbor.observe { name, data in streamEmitter?.emit(event:name,payload:data) }
      OutboxPublicationOwner.shared.configureNearby(send: { route, id, frame, ack in
        neighbor.enqueue(route, event: id, frame: frame, acknowledged: ack)
      }, report: { route, frame in neighbor.reportPublished(route, frame: frame) })
      Task { @MainActor in RestrictedNappletHost.removeAbandonedRules() }
      UploadTransport.observeProgress { event in streamEmitter?.emit(event: "onUploadProgress", payload: ["token": event.token, "bytesSent": event.bytesSent, "bytesTotal": event.bytesTotal]) }
      AuthorityEvents.shared.observe { streamEmitter?.emit(event: "onAuthorityChanged", payload: ["changed": true]) }
      RoutingTransport.shared.observeLifecycle { snapshot in streamEmitter?.emit(event: "onRoutingLifecycle", payload: ["snapshot": snapshot]) }
      _ = CapabilityTransport.lifecycle
      RelaySubscriptionTransport.shared.observeLifecycle { snapshot in streamEmitter?.emit(event: "onRelayLifecycle", payload: ["snapshot": snapshot]) }
    }
    OnDestroy {
      relayNetwork.stop()
      RoutingTransport.shared.setOfflineSaveControls(false)
      Task { @MainActor in OfflineAudioSave.shared.revokeIfInactive() }
      neighbor.close(); neighbor.observe(nil)
      PublishedBodyStore.shared.clear()
      RoutingTransport.shared.observeLifecycle(nil)
      AuthorityEvents.shared.observe(nil)
      UploadTransport.observeProgress(nil)
      CapabilityTransport.foreground(false)
      CvmTransport.shared.foreground(false)
      RelaySubscriptionTransport.shared.observeLifecycle(nil)
    }
    Function("synchronizeLinkOwner") { (user: String, epoch: Double, available: Bool) throws in
      guard user.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
        epoch.isFinite, epoch >= 0, epoch <= 9_007_199_254_740_991, epoch.rounded(.towardZero) == epoch,
        LinkTransport.synchronizeOwner(user, epoch: UInt64(epoch), available: available) else {
        throw NSError(domain: "HypergolicLinkOwner", code: 1)
      }
      PublishedBodyStore.shared.synchronize(user, epoch: UInt64(epoch), available: available)
    }
    Function("relayNetwork") { relayNetwork.snapshot() }
    Function("relayLifecycle") { RelaySubscriptionTransport.shared.lifecycle() }
    Function("startRelayStream") { (id: String, token: String, url: String, request: String, subId: String) -> Bool in
      relayStreams.start(id, token: token, url: url, request: request, subId: subId) { event in streamEmitter?.emit(event: "onRelayStream", payload: event.payload) }
    }
    Function("acknowledgeRelayStream") { (id: String, sequence: UInt64) in relayStreams.acknowledge(id, sequence: sequence) }
    Function("cancelRelayStream") { (id: String) in relayStreams.cancel(id) }
    Function("synchronizeFixturePublisher") { (user: String, epoch: Double, available: Bool) throws in
      guard epoch.isFinite, epoch >= 0, epoch <= 9_007_199_254_740_991, epoch.rounded(.towardZero) == epoch else {throw UploadWire.Invalid.value}
      try FixtureReleaseTransport.shared.synchronize(user,epoch:UInt64(epoch),available:available)
    }
    Function("prepareFixtureUpload") { (fixture: String, server: String) throws -> String in try FixtureReleaseTransport.shared.prepare(fixture,server:server) }
    Function("approveFixtureUpload") { (token: String) -> Bool in FixtureReleaseTransport.shared.approveUpload(token) }
    Function("isFixtureUploadApproved") { (token: String) -> Bool in FixtureReleaseTransport.shared.uploadApproved(token) }
    Function("prepareFixtureManifest") { (token: String, relays: [String]) throws -> String in try FixtureReleaseTransport.shared.prepareManifest(token,relays:relays) }
    Function("approveFixtureManifest") { (token: String) -> String? in FixtureReleaseTransport.shared.approveManifest(token) }
    Function("isFixtureManifestApproved") { (token: String) -> Bool in FixtureReleaseTransport.shared.manifestApproved(token) }
    Function("cancelFixtureRelease") { FixtureReleaseTransport.shared.cancel() }
    AsyncFunction("putFixtureUpload") { (token: String, credential: String) async -> String in await FixtureReleaseTransport.shared.put(token,credential:credential) }
    Function("configureUploadProof") { (anchor: String) throws in try UploadTransport.configureProof(anchor) }
    Function("configureUploadServer") { (server: String?) throws in try UploadTransport.configure(server) }
    Function("listUploadRecovery") { () -> String in UploadTransport.listRecovery() }
    AsyncFunction("checkUploadRecovery") { (uploadId: String) async -> String in await UploadTransport.checkRecovery(uploadId) }
    Function("takeUpload") { (token: String) -> String? in UploadTransport.take(token) }
    Function("isUploadLive") { (token: String) -> Bool in UploadTransport.leases.isLive(token) }
    Function("mayReviewUpload") { (token: String) -> Bool in UploadTransport.leases.mayReview(token) }
    Function("readUploadPreview") { (token: String, offset: Int) -> String? in UploadTransport.leases.preview(token, offset: offset)?.base64EncodedString() }
    Function("approveUpload") { (token: String) -> Bool in UploadTransport.leases.approve(token) }
    Function("isUploadApproved") { (token: String) -> Bool in UploadTransport.leases.isApproved(token) }
    Function("neighborUploadProgress") { (token: String, sent: Int) in
      Task { @MainActor in UploadTransport.neighborProgress(token, sent: sent) }
    }
    Function("claimNeighborUpload") { (token: String) -> Bool in UploadTransport.leases.claimNeighbor(token) }
    Function("claimUploadSigning") { (token: String) -> Bool in UploadTransport.leases.claimSigning(token) }
    Function("wasUploadDispatched") { (token: String) -> Bool in UploadTransport.leases.wasDispatched(token) }
    Function("cancelUpload") { (token: String) in UploadTransport.cancel(token) }
    Function("finishUpload") { (token: String, result: String) in UploadTransport.finish(token, raw: result) }
    AsyncFunction("putUpload") { (token: String, credential: String) async -> String in await UploadTransport.put(token, credential: credential) }
    AsyncFunction("rasterizeResourceSvg") { (encoded: String) async -> String? in await ResourceSvg.render(encoded) }
    AsyncFunction("fetchResourceHttps") { (token: String, operationId: String, url: String) async -> String in
      var result: [String: Any]
      do {
        let length = try await ResourceHTTPSBridgeOwner.shared.fetch(operationId, token: token, url: url)
        result = ["ok": true, "length": length]
      } catch {
        let code: String
        switch error {
        case ResourceHTTPSBridgeOwner.Failure.policy: code = "blocked-by-policy"
        case ResourceHTTPSBridgeOwner.Failure.invalidRequest: code = "invalid-request"
        case ResourceHTTPSBridgeOwner.Failure.quota: code = "quota-exceeded"
        case ResourceHTTPSBridgeOwner.Failure.timeout: code = "timeout"
        case PublishedHTTPResponse.Failure.resourcePolicy: code = "blocked-by-policy"
        case PublishedHTTPResponse.Failure.tooLarge: code = "too-large"
        case PublishedHTTPResponse.Failure.resourceStatus(let status):
          code = status == 404 ? "not-found" : ((300...399).contains(status) || status == 401 || status == 403 ? "blocked-by-policy" : "network-error")
        case PublishedPinnedHTTPS.Failure.privateAddress, PublishedPinnedHTTPS.Failure.invalidURL: code = "blocked-by-policy"
        case PublishedPinnedHTTPS.Failure.cancelled: code = "timeout"
        default: code = "network-error"
        }
        result = ["ok": false, "error": code]
      }
      return String(decoding: (try? JSONSerialization.data(withJSONObject: result)) ?? Data(), as: UTF8.self)
    }
    Function("readResourceHttpsChunk") { (token: String, operationId: String, offset: Int) -> String? in
      try? ResourceHTTPSBridgeOwner.shared.read(operationId, token: token, offset: offset)
    }
    Function("cancelResourceHttps") { (operationId: String) in ResourceHTTPSBridgeOwner.shared.cancel(operationId) }
    AsyncFunction("fetchPublishedHttps") { (operationId: String, url: String) async throws -> String in
      try await publishedHTTPS.fetch(operationId: operationId, url: url)
    }
    AsyncFunction("fetchPublishedArtifactHttps") { (operationId: String, url: String) async throws -> Int in
      try await publishedHTTPS.fetchArtifact(operationId: operationId, url: url)
    }
    AsyncFunction("createPublishedBodyToken") { () throws -> String in
      try MainActor.assumeIsolated {
        guard UIApplication.shared.applicationState == .active else { throw PublishedBodyStore.Failure.unavailable }
        return try PublishedBodyStore.shared.issue()
      }
    }.runOnQueue(.main)
    AsyncFunction("readDevelopmentSnapshot") { (eventId: String) throws -> String? in
      guard Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev",
            let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
        throw DevelopmentSnapshot.Failure.unavailable
      }
      return try DevelopmentSnapshot.read(eventId, in: documents)
    }.runOnQueue(publishedBodyQueue)
    AsyncFunction("publishedBodyDatabase") { (token: String, user: String, length: Int) throws -> String in
      try PublishedBodyStore.shared.database(token, user: user, length: length)
    }.runOnQueue(publishedBodyQueue)
    AsyncFunction("retainDownloadedPublishedBody") { (operation: String, token: String, hash: String) throws -> Int in
      try PublishedBodyStore.shared.retainDownload(token, hash: hash, data: publishedHTTPS.takeArtifact(operationId: operation))
    }.runOnQueue(publishedBodyQueue)
    AsyncFunction("verifyCachedPublishedBody") { (token: String, hash: String) throws -> Int in
      try PublishedBodyStore.shared.verifyCached(token, hash: hash)
    }.runOnQueue(publishedBodyQueue)
    AsyncFunction("stagePublishedBody") { (token: String, claims: String) throws -> String? in
      try PublishedBodyStore.shared.stage(token, json: claims)
    }.runOnQueue(publishedBodyQueue)
    Function("releasePublishedBody") { (token: String) in PublishedBodyStore.shared.release(token) }
    Function("readPublishedArtifactHttpsChunk") { (operationId: String, offset: Int) -> String? in
      try? publishedHTTPS.readArtifactChunk(operationId: operationId, offset: offset)
    }
    Function("cancelPublishedHttps") { (operationId: String) in
      publishedHTTPS.cancel(operationId: operationId)
    }
    Function("revokeAllPublishedHttps") { publishedHTTPS.revokeAll() }
    AsyncFunction("queryPublishedRelay") { (operationId: String, url: String, requestText: String,
                                              subscriptionId: String) async throws -> [String] in
      do {
        return try await publishedRelay.query(operationId: operationId, url: url, requestText: requestText,
                                               subscriptionId: subscriptionId)
      } catch PublishedRelayWebSocketQuery.Failure.unreachable {
        throw Exception(name: "RelayTransportException", description: "Relay connection unavailable", code: "ERR_RELAY_TRANSPORT")
      }
    }
    AsyncFunction("queryPublishedRelayMeasured") { (operationId: String, url: String, requestText: String,
                                                      subscriptionId: String) async throws -> [String: Any] in
      do {
        let timings = PublishedRelayWebSocketQuery.Timings()
        let frames = try await publishedRelay.query(operationId: operationId, url: url, requestText: requestText,
                                                     subscriptionId: subscriptionId, timings: timings)
        var result: [String: Any] = timings.snapshot()
        result["frames"] = frames
        return result
      } catch PublishedRelayWebSocketQuery.Failure.unreachable {
        throw Exception(name: "RelayTransportException", description: "Relay connection unavailable", code: "ERR_RELAY_TRANSPORT")
      }
    }
    AsyncFunction("countRelay") { (token: String, operationId: String, url: String, wire: String, subscriptionId: String) async throws -> [String] in
      try await publishedRelay.count(token: token, operationId: operationId, url: url, wire: wire, subscriptionId: subscriptionId)
    }
    AsyncFunction("queryOutboxRelay") { (token: String, operationId: String, url: String, requestText: String,
                                         subscriptionId: String, timeoutMs: Double) async throws -> [String] in
      try await publishedRelay.queryOutbox(token: token, operationId: operationId, url: url,
                                            requestText: requestText, subscriptionId: subscriptionId, timeoutMs: timeoutMs)
    }
    Function("cancelPublishedRelay") { (operationId: String) in
      publishedRelay.cancel(operationId: operationId)
    }
    Function("revokeAllPublishedRelay") { publishedRelay.revokeAll() }
    Function("checkpointAvailable") { (generation: String, id: String, consume: Bool) -> Bool in
      RoutingTransport.shared.checkpointAvailable(generation, id: id, consume: consume)
    }
    Function("newInstanceId") { NativeTransportTickets.shared.issue() }
    Function("takeSubscription") { (token: String) -> String? in RelaySubscriptionTransport.shared.registry.take(token) }
    Function("acceptSubscription") { (token: String) -> Bool in RelaySubscriptionTransport.shared.registry.accept(token) }
    Function("mayDeliverSubscription") { (token: String) -> Bool in RelaySubscriptionTransport.shared.registry.mayDeliver(token) }
    Function("isSubscriptionActive") { (token: String) -> Bool in RelaySubscriptionTransport.shared.registry.isActive(token) }
    Function("subscriptionCapacity") { (token: String) -> Bool in RelaySubscriptionTransport.shared.hasCapacity(token) }
    Function("sendSubscription") { (token: String, response: String) -> Int in RelaySubscriptionTransport.shared.send(token, response: response) }
    Function("closeSubscription") { (token: String) in RelaySubscriptionTransport.shared.close(token) }
    AsyncFunction("synchronizeShellUser") { (user: String, epoch: Double, connected: Bool) async throws in
      guard user.utf8.count == 64, user.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
        let number = UInt64(exactly:epoch), number <= 9_007_199_254_740_991 else { throw NSError(domain:"HypergolicShellUser",code:1) }
      OutboxPublicationOwner.shared.synchronizeRedelivery(user: user, epoch: number, connected: connected)
      await ShellUserIdentity.shared.synchronize(user,epoch:number,connected:connected)
    }
    Function("synchronizeRoutingOwner") { (user: String, epoch: Double, available: Bool) throws in
      guard epoch.isFinite, epoch >= 0, epoch <= 9_007_199_254_740_991, epoch.rounded(.towardZero) == epoch,
        RoutingTransport.shared.synchronizeOwner(user, epoch: UInt64(epoch), available: available) else { throw NSError(domain: "HypergolicRoutingOwner", code: 1) }
      CvmTransport.shared.account(user: user, epoch: Int64(epoch), available: available)
    }
    Function("synchronizeCvmRelays") { (relays: [String]) throws in try CvmTransport.shared.configure(relays: relays) }
    Function("takeCvmRequest") { (token: String) -> String? in CvmTransport.shared.take(token) }
    Function("isCvmSourceCurrent") { (generation: String, revision: String) -> Bool in CvmTransport.shared.current(generation,revision:revision) }
    Function("approveCvmRequest") { (token: String) -> String? in CvmTransport.shared.approve(token) }
    Function("rejectCvmRequest") { (token: String) in CvmTransport.shared.reject(token) }
    Function("finishCvmRequest") { (token: String, response: String?) in CvmTransport.shared.finish(token, response: response) }
    Function("sendCvmEvent") { (generation: String, revision: String, requestToken: String, response: String) -> Bool in CvmTransport.shared.send(generation,revision:revision,requestToken:requestToken,response:response) }
    Function("setReviewGeneration") { (generation: String?) in RoutingTransport.shared.setReviewGeneration(generation) }
    Function("routingState") { RoutingTransport.shared.state() }
    Function("mayReviewRouting") { (generation: String, revision: UInt64) -> Bool in RoutingTransport.shared.mayReview(generation, revision: revision) }
    Function("routingReviewRevision") { (generation: String, revision: UInt64) -> Int64 in RoutingTransport.shared.reviewRevision(generation, revision: revision) }
    Function("mayDeliverRouting") { (generation: String, revision: UInt64, domain: String) -> Bool in RoutingTransport.shared.mayDeliver(generation, revision: revision, domain: domain) }
    Function("sendRouting") { (generation: String, revision: UInt64, response: String) -> Bool in RoutingTransport.shared.send(generation, revision: revision, raw: response) }
    Function("extendNeighborResource") { (token: String, address: String, hash: String) -> Bool in
      CapabilityTransport.leases.extendNeighborResource(token, address: address, hash: hash)
    }
    Function("takeCapability") { (token: String) -> String? in CapabilityTransport.leases.take(token) }
    AsyncFunction("pickDeviceFile") { (token: String) async -> [String:String] in
      await DeviceDocumentPicker.choose(token)
    }
    Function("isCapabilityActive") { (token: String) -> Bool in CapabilityTransport.leases.isActive(token) }
    Function("replaceIdentityListAccess") { (raw: String) throws in try IdentityListAccess.shared.replaceJSON(raw) }
    Function("finishCapability") { (token: String, response: String?) in CapabilityTransport.finish(token, response: response) }
    Function("takeApproval") { (token: String) -> String? in ApprovalTransport.take(token) }
    Function("prepareApprovalSigning") { (token: String, snapshot: String) -> Bool in
      ApprovalTransport.registry.prepareSigning(token, raw: snapshot)
    }
    Function("prepareCommonApproval") { (token:String,plan:String)->Bool in ApprovalTransport.registry.prepareCommon(token,raw:plan) }
    Function("completeCommonNoop") { (token:String,plan:String)->Bool in ApprovalTransport.registry.completeCommonNoop(token,raw:plan) }
    Function("failCommonApproval") { (token:String,error:String) in ApprovalTransport.registry.failCommon(token,error:error) }
    Function("prepareOutboxApproval") { (token: String, plan: String) -> Bool in ApprovalTransport.registry.prepareOutbox(token, raw: plan) }
    Function("failOutboxApproval") { (token: String, error: String) in ApprovalTransport.registry.failOutbox(token, error: error) }
    Function("beginOutboxRedelivery") { (token: String, user: String, epoch: Double, event: String, relays: String) throws -> Bool in
      guard let exactEpoch = UInt64(exactly: epoch) else { return false }
      return try OutboxPublicationOwner.shared.beginRedelivery(token: token, user: user, epoch: exactEpoch, event: event, relays: relays)
    }
    Function("cancelOutboxRedelivery") { (token: String) in OutboxPublicationOwner.shared.cancelRedelivery(token) }
    AsyncFunction("publishOutboxRedelivery") { (token: String, relay: String) async throws -> String in
      try await OutboxPublicationOwner.shared.publishRedelivery(token: token, relay: relay)
    }
    AsyncFunction("publishOutboxApproval") { (token: String, group: String, event: String, relay: String) async throws -> String in
      try await OutboxPublicationOwner.shared.publish(token: token, group: group, event: event, relay: relay)
    }
    Function("isApprovalLive") { (token: String) -> Bool in ApprovalTransport.isLive(token) }
    Function("mayReviewApproval") { (token: String) -> Bool in ApprovalTransport.mayReview(token) }
    Function("approveApproval") { (token: String) -> Bool in ApprovalTransport.approve(token) }
    Function("isApprovalApproved") { (token: String) -> Bool in ApprovalTransport.isApproved(token) }
    Function("cancelApproval") { (token: String) in ApprovalTransport.cancel(token) }
    Function("dismissApproval") { (token: String) in ApprovalTransport.dismiss(token) }
    Function("finishApproval") { (token: String, response: String?) in ApprovalTransport.finish(token, response: response) }
    Function("resumeApprovals") { ApprovalTransport.resume() }
    Function("registerPublishedSession") { (sessionId: String) -> Bool in
      PublishedArtifactTransfer.shared.registerPublishedSession(sessionId)
    }
    Function("beginPublishedArtifact") { (sessionId: String, publisher: String, identifier: String,
                                          eventId: String, aggregateHash: String, htmlHash: String,
                                          byteLength: Int) -> String? in
      PublishedArtifactTransfer.shared.beginPublishedArtifact(
        sessionId: sessionId, publisher: publisher, identifier: identifier, eventId: eventId,
        aggregateHash: aggregateHash, htmlHash: htmlHash, byteLength: byteLength)
    }
    Function("beginPublishedSnapshot") { (sessionId: String, publisher: String, eventId: String,
                                          verifiedTitle: String, aggregateHash: String, htmlHash: String,
                                          byteLength: Int) -> String? in
      PublishedArtifactTransfer.shared.beginPublishedSnapshot(
        sessionId: sessionId, publisher: publisher, eventId: eventId, verifiedTitle: verifiedTitle,
        aggregateHash: aggregateHash, htmlHash: htmlHash, byteLength: byteLength)
    }
    Function("beginPublishedRoot") { (sessionId: String, publisher: String, eventId: String,
                                          verifiedTitle: String, aggregateHash: String, htmlHash: String,
                                          byteLength: Int) -> String? in
      PublishedArtifactTransfer.shared.beginPublishedRoot(
        sessionId: sessionId, publisher: publisher, eventId: eventId, verifiedTitle: verifiedTitle,
        aggregateHash: aggregateHash, htmlHash: htmlHash, byteLength: byteLength)
    }
    Function("appendPublishedArtifact") { (uploadId: String, sequence: Int, base64Chunk: String) -> Bool in
      PublishedArtifactTransfer.shared.appendPublishedArtifact(uploadId, sequence: sequence, base64Chunk: base64Chunk)
    }
    Function("finishPublishedArtifact") { (uploadId: String) -> String? in
      PublishedArtifactTransfer.shared.finishPublishedArtifact(uploadId)
    }
    Function("cancelPublishedArtifact") { (uploadId: String) in
      PublishedArtifactTransfer.shared.cancelPublishedArtifact(uploadId)
    }
    Function("revokePublishedSession") { (sessionId: String) in
      PublishedArtifactTransfer.shared.revokePublishedSession(sessionId)
    }
    Function("revokeAllPublishedArtifacts") { PublishedBodyStore.shared.clear(); PublishedArtifactTransfer.shared.revokeAll() }
    View(NappletHostView.self) {
      Events("onHostEvent")
      Prop("zoomReset") { (view: NappletHostView, raw: String) in view.setZoomReset(raw) }
      Prop("pickerFaultProof") { (view: NappletHostView, action: String) in view.armPickerFaultProof(action) }
      Prop("uploadFaultProof") { (view: NappletHostView, action: String) in view.armUploadFaultProof(action) }
      Prop("closeCheck") { (view: NappletHostView, raw: String) in view.setCloseCheck(raw) }
      Prop("gameControls") { (view: NappletHostView, enabled: Bool) in view.setGameControls(enabled) }
      Prop("covered") { (view: NappletHostView, covered: Bool) in view.setCovered(covered) }
      Prop("inputBlocked") { (view: NappletHostView, blocked: Bool) in view.setInputBlocked(blocked) }
      Prop("active") { (view: NappletHostView, active: Bool) in
        view.setActive(active)
      }
      Prop("configuration") { (view: NappletHostView, raw: String) in
        view.startConfiguredSession(raw)
      }
      Prop("publishedArtifact") { (view: NappletHostView, raw: String) in
        view.startPublishedArtifact(raw)
      }
      Prop("sessionId") { (view: NappletHostView, id: String) in
        view.startSession(id)
      }
    }
  }
}

// Trusted app transport only. The published loader still verifies the signed event and HTML.
private enum DevelopmentSnapshot {
  enum Failure: Error { case invalid, unavailable }
  static func read(_ eventId: String, in documents: URL) throws -> String? {
    guard eventId.utf8.count == 64, eventId.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      throw Failure.invalid
    }
    let directory = Darwin.open(documents.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard directory >= 0 else { throw Failure.unavailable }
    defer { _ = Darwin.close(directory) }
    let fd = Darwin.openat(directory, eventId + ".napplet.json", O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else {
      if errno == ENOENT { return nil }
      throw Failure.unavailable
    }
    defer { _ = Darwin.close(fd) }
    let limit = 1024 * 1024
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
          info.st_size > 0, info.st_size <= limit else { throw Failure.invalid }
    var bytes = Data(), buffer = [UInt8](repeating: 0, count: 8192)
    while true {
      let count = Darwin.read(fd, &buffer, buffer.count)
      if count < 0 { if errno == EINTR { continue }; throw Failure.unavailable }
      if count == 0 { break }
      guard bytes.count + count <= info.st_size else { throw Failure.invalid }
      bytes.append(contentsOf: buffer.prefix(count))
    }
    guard bytes.count == info.st_size, !bytes.contains(0), let text = String(data: bytes, encoding: .utf8),
          let object = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
          object["event"] is [String: Any], object["html"] is String else { throw Failure.invalid }
    return text
  }
}
