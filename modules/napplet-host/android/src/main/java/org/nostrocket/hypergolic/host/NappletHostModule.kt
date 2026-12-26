package org.nostrocket.hypergolic.host

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import expo.modules.kotlin.exception.CodedException
import com.facebook.react.common.LifecycleState
import android.util.Base64
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

class NappletHostModule : Module() {
  private val homeFrameRequest = HomeFrameRequest()
  private val relayNetwork = RelayNetworkMonitor()
  private val neighbor = NeighborLinks
  private var workspaceFullscreen = false
  private val publishedBodyIO = Dispatchers.IO.limitedParallelism(2)

  private fun updateWorkspaceBars() {
    val window = appContext.currentActivity?.window ?: return
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    val bars = WindowInsetsCompat.Type.systemBars()
    if (workspaceFullscreen) {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(bars)
    } else {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
      controller.show(bars)
    }
  }

  private fun ModuleDefinitionBuilder.registerNeighborFunctions() {
    AsyncFunction("neighborIdentityFingerprint") { account: String -> NeighborBleAccountKey.open(account).fingerprint }
    AsyncFunction("ackNeighbor") { session: String, wireKey: String, scope: String, id: String -> neighbor.acknowledge(session,wireKey,scope,id) }
    AsyncFunction("closeNeighborSession") { session: String -> neighbor.closeSession(session) }
    AsyncFunction("deleteNeighborIdentity") { account: String -> neighbor.eraseAccount(account) }
    Function("nearbySigningStatus") { NearbySessionSigning.status() }
    Function("stopNearbySigning") { NearbySessionSigning.stop() }
    Function("nearbySigningDisposition") { token: String -> ApprovalTransport.disposition(token) }
    Function("setNeighborRoutes") { registration: String, routes: String -> NeighborRoutes.replace(registration,routes) }
    Function("removeNeighborRoute") { registration: String, address: String -> NeighborRoutes.remove(registration,address) }
    AsyncFunction("sendNeighborUpdate") Coroutine { session: String, wireKey: String, event: String ->
      withContext(Dispatchers.IO) { neighbor.update(session,wireKey,event).get(8,java.util.concurrent.TimeUnit.SECONDS) }
    }
    AsyncFunction("sendNeighborControl") { session: String, packet: String -> neighbor.control(session,packet) }
    AsyncFunction("sendNeighborEvent") { session: String, wireKey: String, scope: String, event: String -> neighbor.forward(session,wireKey,scope,event) }
    Function("hasNeighborBluetoothLE") {
      appContext.reactContext?.packageManager?.hasSystemFeature(android.content.pm.PackageManager.FEATURE_BLUETOOTH_LE) == true
    }
    Function("hasNeighborFips") { appContext.reactContext?.let(FipsBleRadio::available) == true }
    AsyncFunction("startFipsNeighbor") { account: String -> neighbor.startBluetooth(requireNotNull(appContext.reactContext), account, true) }
    AsyncFunction("neighborStatus") { neighbor.status() }
    AsyncFunction("startBluetoothNeighbor") { account: String -> neighbor.startBluetooth(requireNotNull(appContext.reactContext), account) }
    AsyncFunction("hostNeighbor") { account: String -> neighbor.host(requireNotNull(appContext.reactContext), account) }
    AsyncFunction("approveNeighbor") { session: String, code: String -> neighbor.approve(session, code) }
    AsyncFunction("closeNeighbor") { neighbor.close() }
  }

  private fun ModuleDefinitionBuilder.registerPublishedArtifactFunctions() {
    Function("registerPublishedSession") { sessionId: String ->
      PublishedArtifactTransfer.INSTANCE.registerPublishedSession(sessionId)
    }
    Function("beginPublishedArtifact") { sessionId: String, publisher: String, identifier: String,
      eventId: String, aggregateHash: String, htmlHash: String, byteLength: Int ->
      PublishedArtifactTransfer.INSTANCE.beginPublishedArtifact(
        sessionId, publisher, identifier, eventId, aggregateHash, htmlHash, byteLength)
    }
    Function("beginPublishedSnapshot") { sessionId: String, publisher: String, eventId: String,
      verifiedTitle: String, aggregateHash: String, htmlHash: String, byteLength: Int ->
      PublishedArtifactTransfer.INSTANCE.beginPublishedSnapshot(
        sessionId, publisher, eventId, verifiedTitle, aggregateHash, htmlHash, byteLength)
    }
    Function("beginPublishedRoot") { sessionId: String, publisher: String, eventId: String,
      verifiedTitle: String, aggregateHash: String, htmlHash: String, byteLength: Int ->
      PublishedArtifactTransfer.INSTANCE.beginPublishedRoot(
        sessionId, publisher, eventId, verifiedTitle, aggregateHash, htmlHash, byteLength)
    }
    Function("appendPublishedArtifact") { uploadId: String, sequence: Int, base64Chunk: String ->
      PublishedArtifactTransfer.INSTANCE.appendPublishedArtifact(uploadId, sequence, base64Chunk)
    }
    Function("finishPublishedArtifact") { uploadId: String ->
      PublishedArtifactTransfer.INSTANCE.finishPublishedArtifact(uploadId)
    }
    Function("cancelPublishedArtifact") { uploadId: String ->
      PublishedArtifactTransfer.INSTANCE.cancelPublishedArtifact(uploadId)
    }
    Function("revokePublishedSession") { sessionId: String ->
      PublishedArtifactTransfer.INSTANCE.revokePublishedSession(sessionId)
    }
    Function("revokeAllPublishedArtifacts") {
      PublishedBodyStore.clear()
      PublishedArtifactTransfer.INSTANCE.revokeAllPublishedArtifacts()
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HypergolicNappletHost")
    Events("onRelayStream", "onRelayLifecycle", "onRelayNetwork", "onUploadProgress", "onRoutingLifecycle", "onNeighborState", "onNeighborPacket", "onNeighborPublished", "onAuthorityChanged")
    registerNeighborFunctions()
    AsyncFunction("readDevelopmentSnapshot") Coroutine { eventId: String ->
      DevelopmentSnapshot.read(requireNotNull(appContext.reactContext), eventId)
    }
    AsyncFunction("setHomeIdleEligible") { eligible: Boolean ->
      homeFrameRequest.set(eligible)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("copyDiagnostics") { text: String ->
      val activity = requireNotNull(appContext.currentActivity)
      val clipboard = activity.getSystemService(android.content.ClipboardManager::class.java)
      clipboard.setPrimaryClip(android.content.ClipData.newPlainText("Napplet diagnostics", text))
    }.runOnQueue(Queues.MAIN)
    OnCreate {
      appContext.runtime.reactContext?.let { context ->
        relayNetwork.start(context) { snapshot -> sendEvent("onRelayNetwork", mapOf("snapshot" to snapshot)) }
      }
      neighbor.observe { name, data -> sendEvent(name,data) }
      NeighborRoutes.currentPeer = neighbor::connectedPeer
      OutboxPublicationOwner.enqueueNearby = neighbor::enqueue
      OutboxPublicationOwner.onNeighborPublished = { event -> sendEvent("onNeighborPublished",event) }
      appContext.runtime.reactContext?.cacheDir?.let(PublishedBodyStore::configure)
      appContext.runtime.reactContext?.cacheDir?.let(NativeFiniteVideo::removeAbandonedDownload)
      appContext.runtime.reactContext?.cacheDir?.let(IndependentAudioSave::removeAbandonedFile)
      AuthorityEvents.observe { sendEvent("onAuthorityChanged", mapOf("changed" to true)) }
      RoutingTransport.observeLifecycle { snapshot -> sendEvent("onRoutingLifecycle", mapOf("snapshot" to snapshot)) }
      UploadTransport.configureRecovery(appContext.runtime.reactContext?.noBackupFilesDir)
      UploadTransport.observeProgress { event -> sendEvent("onUploadProgress", event) }
      RelaySubscriptionTransport.observeLifecycle { snapshot -> sendEvent("onRelayLifecycle", mapOf("snapshot" to snapshot)) }
      val foreground = appContext.runtime.reactContext?.lifecycleState == LifecycleState.RESUMED
      neighbor.foreground(foreground)
      SelectedFilePicker.foreground(foreground)
      UploadTransport.foreground(foreground)
      CvmTransport.foreground(foreground)
      FixtureReleaseTransport.foreground(foreground)
      CapabilityTransport.foreground(foreground)
      NappletHostView.setMediaForeground(foreground)
      ApprovalTransport.foreground(foreground)
      RelaySubscriptionTransport.foreground(foreground)
      PublishedBodyStore.foreground(foreground)
      PublishedHttpsRequestOwner.INSTANCE.setForeground(foreground)
      ResourceHttpsRequestOwner.INSTANCE.setForeground(foreground)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(foreground)
    }
    Function("setOfflineSaveControlAvailable") { available: Boolean ->
      RoutingTransport.setOfflineSaveControls(available)
    }
    Function("setOfflineSaveGrantChanging") { user: String, publisher: String, appId: String, applying: Boolean ->
      RoutingTransport.setOfflineSaveGrantChanging(user, publisher, appId, applying)
    }
    AsyncFunction("offlineSaveStatus") { IndependentAudioSave.status() }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelOfflineSave") { id: String -> IndependentAudioSave.cancel(id) }.runOnQueue(Queues.MAIN)
    AsyncFunction("controlAudio") { generation: String, mediaId: String, action: String ->
      NativeFiniteVideo.controlAudio(generation, mediaId, action)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("shellMemorySnapshot") Coroutine { ->
      // Only our own process. Chromium's isolated renderer is not included in this PSS.
      val appBytes = withContext(Dispatchers.IO) {
        android.os.Debug.getPss().takeIf { it > 0 }?.times(1024L)
      }
      val (views, covered) = withContext(Dispatchers.Main.immediate) { NappletHostView.readyViewCounts() }
      // Cumulative across shell threads. Only differences within this process are meaningful.
      val cpuMs = android.os.Process.getElapsedCpuTime().takeIf { it >= 0 }
      val elapsedMs = android.os.SystemClock.elapsedRealtime()
      mapOf<String, Any?>("appBytes" to appBytes, "rendererBytes" to null, "views" to views, "covered" to covered,
        "cpuMs" to cpuMs, "elapsedMs" to elapsedMs)
    }
    AsyncFunction("getMediaSessionCount") { sessionId: String, generation: String ->
      NappletHostView.getMediaSessionCount(sessionId, generation)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setWorkspaceFullscreen") { fullscreen: Boolean ->
      workspaceFullscreen = fullscreen
      updateWorkspaceBars()
    }.runOnQueue(Queues.MAIN)
    OnActivityEntersForeground {
      if (workspaceFullscreen) updateWorkspaceBars()
      neighbor.foreground(true)
      SelectedFilePicker.foreground(true)
      UploadTransport.foreground(true)
      CvmTransport.foreground(true)
      FixtureReleaseTransport.foreground(true)
      CapabilityTransport.foreground(true)
      NappletHostView.setMediaForeground(true)
      ApprovalTransport.foreground(true)
      RelaySubscriptionTransport.foreground(true)
      PublishedBodyStore.foreground(true)
      PublishedHttpsRequestOwner.INSTANCE.setForeground(true)
      ResourceHttpsRequestOwner.INSTANCE.setForeground(true)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(true)
    }
    OnActivityEntersBackground {
      NativeTransportTickets.revokeAll()
      neighbor.foreground(false)
      SelectedFilePicker.foreground(false)
      UploadTransport.foreground(false)
      CvmTransport.foreground(false)
      FixtureReleaseTransport.foreground(false)
      CapabilityTransport.foreground(false)
      NappletHostView.setMediaForeground(false)
      ApprovalTransport.foreground(false)
      RelaySubscriptionTransport.foreground(false)
      PublishedBodyStore.foreground(false)
      PublishedHttpsRequestOwner.INSTANCE.setForeground(false)
      ResourceHttpsRequestOwner.INSTANCE.setForeground(false)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(false)
      PublishedArtifactTransfer.INSTANCE.revokeAllPublishedArtifacts()
      // Verified loaded read views retain their generation; pending transfers are revoked above.
    }
    OnActivityResult { activity, result -> SelectedFilePicker.result(activity, result.requestCode, result.resultCode, result.data) }
    OnActivityDestroys {
      NativeTransportTickets.revokeAll()
      SelectedFilePicker.cancel()
      neighbor.destroy()
      SelectedFilePicker.foreground(false)
      UploadTransport.foreground(false)
      CvmTransport.foreground(false)
      FixtureReleaseTransport.foreground(false)
      CapabilityTransport.foreground(false)
      NappletHostView.setMediaForeground(false)
      ApprovalTransport.foreground(false)
      RelaySubscriptionTransport.foreground(false)
      PublishedBodyStore.foreground(false)
      PublishedHttpsRequestOwner.INSTANCE.setForeground(false)
      ResourceHttpsRequestOwner.INSTANCE.setForeground(false)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(false)
      PublishedArtifactTransfer.INSTANCE.revokeAllPublishedArtifacts()
      NappletHostView.revokePublishedOnBackground()
    }
    OnUserLeavesActivity {
      SelectedFilePicker.cancel()
      neighbor.foreground(false)
      SelectedFilePicker.foreground(false)
      UploadTransport.foreground(false)
      CvmTransport.foreground(false)
      FixtureReleaseTransport.foreground(false)
      CapabilityTransport.foreground(false)
      NappletHostView.setMediaForeground(false)
      RelaySubscriptionTransport.foreground(false)
      PublishedBodyStore.foreground(false)
      PublishedHttpsRequestOwner.INSTANCE.setForeground(false)
      ResourceHttpsRequestOwner.INSTANCE.setForeground(false)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(false)
    }
    OnDestroy {
      homeFrameRequest.close()
      relayNetwork.stop()
      RoutingTransport.setOfflineSaveControls(false)
      OutboxPublicationOwner.onNeighborPublished = null
      neighbor.observe(null)
      PublishedBodyStore.foreground(false)
      SelectedFilePicker.cancel()
      RoutingTransport.observeLifecycle(null)
      AuthorityEvents.observe(null)
      UploadTransport.observeProgress(null)
      neighbor.destroy()
      SelectedFilePicker.foreground(false)
      UploadTransport.foreground(false)
      CvmTransport.foreground(false)
      FixtureReleaseTransport.foreground(false)
      CapabilityTransport.foreground(false)
      RelaySubscriptionTransport.foreground(false)
      RelaySubscriptionTransport.revokeAll()
      RelaySubscriptionTransport.observeLifecycle(null)
      PublishedRelayWssRequestOwner.INSTANCE.setForeground(false)
      PublishedHttpsRequestOwner.INSTANCE.revokeAll()
      ResourceHttpsRequestOwner.INSTANCE.revokeAll()
      PublishedRelayWssRequestOwner.INSTANCE.revokeAll()
    }
    Function("synchronizeFixturePublisher") { user: String, epoch: Long, available: Boolean -> FixtureReleaseTransport.synchronize(user,epoch,available) }
    Function("prepareFixtureUpload") { fixture: String, server: String ->
      FixtureReleaseTransport.prepare(requireNotNull(appContext.runtime.reactContext),fixture,server) }
    Function("approveFixtureUpload") { token: String -> FixtureReleaseTransport.approveUpload(token) }
    Function("isFixtureUploadApproved") { token: String -> FixtureReleaseTransport.uploadApproved(token) }
    Function("prepareFixtureManifest") { token: String, relays: List<String> -> FixtureReleaseTransport.prepareManifest(token,relays) }
    Function("approveFixtureManifest") { token: String -> FixtureReleaseTransport.approveManifest(token) }
    Function("isFixtureManifestApproved") { token: String -> FixtureReleaseTransport.manifestApproved(token) }
    Function("cancelFixtureRelease") { FixtureReleaseTransport.cancel() }
    AsyncFunction("putFixtureUpload") Coroutine { token: String, credential: String ->
      try { withContext(Dispatchers.IO) { FixtureReleaseTransport.put(token,credential) } }
      catch(error: kotlinx.coroutines.CancellationException) { FixtureReleaseTransport.cancel();throw error }
    }
    Function("configureUploadProof") { anchor: String -> UploadTransport.configureProof(anchor) }
    Function("configureUploadServer") { server: String? -> UploadTransport.configure(server) }
    Function("listUploadRecovery") { UploadTransport.listRecovery() }
    AsyncFunction("checkUploadRecovery") Coroutine { uploadId: String -> withContext(Dispatchers.IO) { UploadTransport.checkRecovery(uploadId) } }
    Function("takeUpload") { token: String -> UploadTransport.take(token) }
    Function("isUploadLive") { token: String -> UploadTransport.leases.isLive(token) }
    Function("mayReviewUpload") { token: String -> UploadTransport.leases.mayReview(token) }
    Function("readUploadPreview") { token: String, offset: Int -> UploadTransport.leases.preview(token, offset)?.let { Base64.encodeToString(it, Base64.NO_WRAP) } }
    Function("approveUpload") { token: String -> UploadTransport.leases.approve(token) }
    Function("isUploadApproved") { token: String -> UploadTransport.leases.isApproved(token) }
    Function("claimNeighborUpload") { token: String -> UploadTransport.claimNeighbor(token) }
    Function("neighborUploadProgress") { token: String, sent: Int -> UploadTransport.neighborProgress(token,sent) }
    Function("claimUploadSigning") { token: String -> UploadTransport.leases.claimSigning(token) }
    Function("wasUploadDispatched") { token: String -> UploadTransport.leases.wasDispatched(token) }
    Function("cancelUpload") { token: String -> UploadTransport.cancel(token) }
    Function("finishUpload") { token: String, result: String -> UploadTransport.finish(token, result) }
    AsyncFunction("putUpload") Coroutine { token: String, credential: String ->
      try { withContext(Dispatchers.IO) { UploadTransport.put(token, credential) } }
      catch (error: kotlinx.coroutines.CancellationException) { UploadTransport.cancel(token); throw error }
    }
    AsyncFunction("rasterizeResourceSvg") Coroutine { encoded: String ->
      appContext.reactContext?.let { ResourceSvg.render(it, encoded) }
    }
    AsyncFunction("fetchResourceHttps") Coroutine { token: String, operationId: String, url: String ->
      val generation = ResourceCapability.admission(token, url)
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        val result = org.json.JSONObject()
        if (generation == null) result.put("ok", false).put("error", "blocked-by-policy")
        else try {
          val length = ResourceHttpsRequestOwner.INSTANCE.fetch(operationId, token, generation, url,
            { CapabilityTransport.leases.isActive(token) }, { job?.isActive == true })
          result.put("ok", true).put("length", length)
        } catch (error: ResourceHttpsRequestOwner.Failure) { result.put("ok", false).put("error", error.code) }
        catch (_: Exception) { result.put("ok", false).put("error", "network-error") }
        result.toString()
      }
    }
    Function("readResourceHttpsChunk") { token: String, operationId: String, offset: Int ->
      try { Base64.encodeToString(ResourceHttpsRequestOwner.INSTANCE.read(operationId, token, offset), Base64.NO_WRAP) }
      catch (_: Exception) { null }
    }
    Function("cancelResourceHttps") { operationId: String -> ResourceHttpsRequestOwner.INSTANCE.cancel(operationId) }
    AsyncFunction("fetchPublishedHttps") Coroutine { operationId: String, url: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        val bytes = PublishedHttpsRequestOwner.INSTANCE.fetch(operationId, url) { job?.isActive == true }
        Base64.encodeToString(bytes, Base64.NO_WRAP)
      }
    }
    AsyncFunction("fetchPublishedArtifactHttps") Coroutine { operationId: String, url: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        PublishedHttpsRequestOwner.INSTANCE.fetchArtifact(operationId, url) { job?.isActive == true }
      }
    }
    Function("createPublishedBodyToken") {
      PublishedBodyStore.configure(requireNotNull(appContext.runtime.reactContext).cacheDir)
      PublishedBodyStore.issue()
    }
    AsyncFunction("publishedBodyDatabase") Coroutine { token: String, user: String, length: Int ->
      withContext(publishedBodyIO) { PublishedBodyStore.database(token, user, length) }
    }
    AsyncFunction("retainDownloadedPublishedBody") Coroutine { operation: String, token: String, hash: String ->
      withContext(publishedBodyIO) { PublishedBodyStore.retainDownload(token, hash, PublishedHttpsRequestOwner.INSTANCE.takeArtifact(operation)) }
    }
    AsyncFunction("verifyCachedPublishedBody") Coroutine { token: String, hash: String ->
      withContext(publishedBodyIO) { PublishedBodyStore.verifyCached(token, hash) }
    }
    AsyncFunction("stagePublishedBody") Coroutine { token: String, claims: String ->
      withContext(publishedBodyIO) { PublishedBodyStore.stage(token, claims) }
    }
    Function("releasePublishedBody") { token: String -> PublishedBodyStore.release(token) }
    Function("readPublishedArtifactHttpsChunk") { operationId: String, offset: Int ->
      try { Base64.encodeToString(PublishedHttpsRequestOwner.INSTANCE.readArtifactChunk(operationId, offset), Base64.NO_WRAP) }
      catch (_: java.io.IOException) { null }
    }
    Function("cancelPublishedHttps") { operationId: String ->
      PublishedHttpsRequestOwner.INSTANCE.cancel(operationId)
    }
    Function("revokeAllPublishedHttps") { PublishedHttpsRequestOwner.INSTANCE.revokeAll()
      ResourceHttpsRequestOwner.INSTANCE.revokeAll() }
    AsyncFunction("queryPublishedRelay") Coroutine { operationId: String, url: String, requestText: String,
      subscriptionId: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        try {
          PublishedRelayWssRequestOwner.INSTANCE.query(operationId, url, requestText, subscriptionId) { job?.isActive == true }
        } catch (failure: PublishedRelayWssQuery.TransportFailure) {
          throw CodedException("ERR_RELAY_TRANSPORT", "Relay connection unavailable", failure)
        }
      }
    }
    AsyncFunction("queryPublishedRelayMeasured") Coroutine { operationId: String, url: String, requestText: String,
      subscriptionId: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        try {
          PublishedRelayWssRequestOwner.INSTANCE.queryMeasured(operationId, url, requestText, subscriptionId) { job?.isActive == true }
        } catch (failure: PublishedRelayWssQuery.TransportFailure) {
          throw CodedException("ERR_RELAY_TRANSPORT", "Relay connection unavailable", failure)
        }
      }
    }
    AsyncFunction("countRelay") Coroutine { token: String, operationId: String, url: String, wire: String, subscription: String ->
      val leases = CapabilityTransport.leases
      val snapshot = leases.borrowedSnapshot(token) ?: throw java.io.IOException("Inactive count query")
      val row = org.json.JSONObject(snapshot)
      val request = org.json.JSONObject(row.getString("request"))
      val domains = row.getJSONObject("registration").getJSONArray("domains")
      if ((0 until domains.length()).none { domains.optString(it) == "count" } || request.optString("type") != "count.query") {
        throw java.io.IOException("Count access unavailable")
      }
      val filters = request.getJSONArray("filters")
      val actual = org.json.JSONArray(wire)
      if (actual.length() != filters.length() + 2 || (0 until filters.length()).any {
          actual.getJSONObject(it + 2).toString() != filters.getJSONObject(it).toString()
        }) throw java.io.IOException("Count filters differ from the admitted request")
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        PublishedRelayWssRequestOwner.INSTANCE.count(operationId, url, wire, subscription) { job?.isActive == true && leases.isActive(token) }
      }
    }
    AsyncFunction("queryOutboxRelay") Coroutine { token: String, operationId: String, url: String,
      requestText: String, subscriptionId: String, timeoutMs: Double ->
      if (!timeoutMs.isFinite() || timeoutMs < 1 || timeoutMs > PublishedRelayWssQuery.TOTAL_TIMEOUT_MS ||
        timeoutMs % 1.0 != 0.0) throw java.io.IOException("Invalid relay deadline")
      val leases = CapabilityTransport.leases
      if (!OutboxQueryCapability.admits(leases, token)) throw java.io.IOException("Inactive Outbox query")
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) {
        PublishedRelayWssRequestOwner.INSTANCE.queryOutbox(operationId, url, requestText, subscriptionId, timeoutMs.toInt()) {
          job?.isActive == true && leases.isActive(token)
        }
      }
    }
    Function("cancelPublishedRelay") { operationId: String ->
      PublishedRelayWssRequestOwner.INSTANCE.cancel(operationId)
    }
    Function("revokeAllPublishedRelay") { PublishedRelayWssRequestOwner.INSTANCE.revokeAll() }
    registerPublishedArtifactFunctions()
    Function("takeApproval") { token: String -> ApprovalTransport.leases.take(token) }
    Function("prepareApprovalSigning") { token: String, snapshot: String -> NativeSigningSourceFacade.prepareApproval(token,snapshot) }
    Function("prepareCommonApproval") { token:String,plan:String -> ApprovalTransport.prepareCommon(token,plan) }
    Function("completeCommonNoop") { token:String,plan:String -> ApprovalTransport.completeCommonNoop(token,plan) }
    Function("failCommonApproval") { token:String,error:String -> ApprovalTransport.failCommon(token,error) }
    Function("prepareOutboxApproval") { token: String, plan: String -> ApprovalTransport.prepareOutbox(token, plan) }
    Function("failOutboxApproval") { token: String, error: String -> ApprovalTransport.failOutbox(token, error) }
    Function("beginOutboxRedelivery") { token: String, user: String, epoch: Long, event: String, relays: String ->
      OutboxPublicationOwner.beginRedelivery(token, user, epoch, event, relays)
    }
    Function("cancelOutboxRedelivery") { token: String -> OutboxPublicationOwner.cancelRedelivery(token) }
    AsyncFunction("publishOutboxRedelivery") Coroutine { token: String, relay: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) { OutboxPublicationOwner.publishRedelivery(token, relay) { job?.isActive == true } }
    }
    AsyncFunction("publishOutboxApproval") Coroutine { token: String, group: String, event: String, relay: String ->
      val job = currentCoroutineContext()[Job]
      withContext(Dispatchers.IO) { OutboxPublicationOwner.publish(token, group, event, relay) { job?.isActive == true } }
    }
    Function("isApprovalLive") { token: String -> ApprovalTransport.leases.isLive(token) }
    Function("mayReviewApproval") { token: String -> ApprovalTransport.leases.mayReview(token) }
    Function("approveApproval") { token: String -> ApprovalTransport.leases.approve(token) }
    Function("isApprovalApproved") { token: String -> ApprovalTransport.leases.isApproved(token) }
    Function("dismissApproval") { token: String -> ApprovalTransport.dismiss(token) }
    Function("cancelApproval") { token: String -> ApprovalTransport.cancel(token) }
    Function("finishApproval") { token: String, response: String? -> ApprovalTransport.finish(token, response) }
    Function("resumeApprovals") { ApprovalTransport.resume() }
    Function("checkpointAvailable") { generation: String, id: String, consume: Boolean ->
      RoutingTransport.checkpointAvailable(generation, id, consume)
    }
    Function("newInstanceId") { NativeTransportTickets.issue() }
    Function("synchronizeLinkOwner") { user: String, epoch: Double, available: Boolean ->
      require(user.matches(Regex("[0-9a-f]{64}")) && epoch.isFinite() && epoch >= 0 && epoch <= 9_007_199_254_740_991.0 && epoch % 1.0 == 0.0)
      check(LinkTransport.synchronizeOwner(user, epoch.toLong(), available)) { "Stale link owner" }
      PublishedBodyStore.synchronize(user, epoch.toLong(), available)
    }
    Function("relayNetwork") { relayNetwork.snapshot() }
    Function("relayLifecycle") { RelaySubscriptionTransport.lifecycle() }
    Function("startRelayStream") { id: String, token: String, url: String, request: String, subId: String ->
      RelayStreamWssOwner.start(id, token, url, request, subId) { event -> sendEvent("onRelayStream", event) }
    }
    Function("acknowledgeRelayStream") { id: String, sequence: Long -> RelayStreamWssOwner.acknowledge(id, sequence) }
    Function("cancelRelayStream") { id: String -> RelayStreamWssOwner.cancel(id) }
    Function("takeSubscription") { token: String -> RelaySubscriptionTransport.registry.take(token) }
    Function("acceptSubscription") { token: String -> RelaySubscriptionTransport.registry.accept(token) }
    Function("mayDeliverSubscription") { token: String -> RelaySubscriptionTransport.registry.mayDeliver(token) }
    Function("isSubscriptionActive") { token: String -> RelaySubscriptionTransport.registry.isActive(token) }
    Function("subscriptionCapacity") { token: String -> RelaySubscriptionTransport.hasCapacity(token) }
    Function("sendSubscription") { token: String, response: String -> RelaySubscriptionTransport.send(token, response) }
    Function("closeSubscription") { token: String -> RelaySubscriptionTransport.close(token) }
    AsyncFunction("synchronizeShellUser") Coroutine { user: String, epoch: Long, connected: Boolean ->
      withContext(Dispatchers.Main.immediate) {
        OutboxPublicationOwner.synchronizeRedelivery(user,epoch,connected)
        ShellUserIdentity.synchronize(user,epoch,connected)
      }
    }
    Function("synchronizeRoutingOwner") { user: String, epoch: Long, available: Boolean ->
      require(RoutingTransport.synchronizeOwner(user, epoch, available)) { "Routing owner unavailable" }
      CvmTransport.synchronizeOwner(user, epoch, available)
    }
    Function("synchronizeCvmRelays") { relays: List<String> -> CvmTransport.synchronizeRelays(relays) }
    Function("isCvmSourceCurrent") { generation: String, sourceRevision: String -> CvmTransport.current(generation,sourceRevision) }
    Function("takeCvmRequest") { token: String -> CvmTransport.take(token) }
    Function("approveCvmRequest") { token: String -> CvmTransport.approve(token) }
    Function("rejectCvmRequest") { token: String -> CvmTransport.reject(token) }
    Function("finishCvmRequest") { token: String, response: String? -> CvmTransport.finish(token,response) }
    Function("sendCvmEvent") { generation: String, sourceRevision: String, requestToken: String, response: String -> CvmTransport.send(generation,sourceRevision,requestToken,response) }
    Function("routingState") { RoutingTransport.state() }
    Function("mayReviewRouting") { generation: String, revision: Long -> RoutingTransport.mayReview(generation, revision) }
    Function("routingReviewRevision") { generation: String, revision: Long -> RoutingTransport.reviewRevision(generation, revision) }
    Function("mayDeliverRouting") { generation: String, revision: Long, domain: String -> RoutingTransport.mayDeliver(generation, revision, domain) }
    Function("sendRouting") { generation: String, revision: Long, response: String -> RoutingTransport.send(generation, revision, response) }
    Function("extendNeighborResource") { token: String, address: String, hash: String ->
      ResourceCapability.extendNeighbor(token, address, hash)
    }
    Function("takeCapability") { token: String -> CapabilityTransport.leases.take(token) }
    AsyncFunction("pickDeviceFile") { token: String, promise: expo.modules.kotlin.Promise ->
      SelectedFilePicker.document(appContext.currentActivity, token) { result -> promise.resolve(result) }
    }.runOnQueue(Queues.MAIN)
    Function("isCapabilityActive") { token: String -> CapabilityTransport.leases.isActive(token) }
    Function("replaceIdentityListAccess") { raw: String -> IdentityListAccess.replace(raw) }
    Function("finishCapability") { token: String, response: String? -> CapabilityTransport.finish(token, response) }
    View(NappletHostView::class) {
      Events("onHostEvent")
      Prop("pickerFaultProof") { view: NappletHostView, action: String -> view.armPickerFaultProof(action) }
      Prop("uploadFaultProof") { view: NappletHostView, action: String -> view.armUploadFaultProof(action) }
      Prop("configuration") { view: NappletHostView, raw: String -> view.startConfiguredSession(raw) }
      Prop("publishedArtifact") { view: NappletHostView, raw: String -> view.startPublishedArtifact(raw) }
      Prop("sessionId") { view: NappletHostView, id: String -> view.startSession(id) }
      Prop("closeCheck") { view: NappletHostView, raw: String -> view.setCloseCheck(raw) }
      Prop("covered") { view: NappletHostView, covered: Boolean -> view.setCovered(covered) }
      Prop("active") { view: NappletHostView, active: Boolean -> view.setActive(active) }
      Prop("gameControls") { view: NappletHostView, enabled: Boolean -> view.setGameControls(enabled) }
      Prop("inputBlocked") { view: NappletHostView, blocked: Boolean -> view.setInputBlocked(blocked) }
      OnViewDestroys { view: NappletHostView -> view.destroySession() }
    }
    View(KeyboardBoundaryView::class) {
      Name("KeyboardBoundary")
      Events("onOverlapChange")
    }
    View(ShellGestureRegionView::class) {
      Name("ShellGestureRegion")
      Prop("active") { view: ShellGestureRegionView, active: Boolean -> view.setHandleActive(active) }
      OnViewDestroys { view: ShellGestureRegionView -> view.setHandleActive(false) }
    }
  }
}
