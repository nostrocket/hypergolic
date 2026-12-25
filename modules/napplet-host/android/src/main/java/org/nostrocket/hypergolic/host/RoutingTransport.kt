package org.nostrocket.hypergolic.host

import android.os.Handler
import android.os.Looper
import org.json.JSONObject

/** Native-attested endpoint registration, revision fencing and bounded captured-recipient pushes. */
internal object RoutingTransport {
  private val endpoints = RoutingEndpointRegistry()
  private val main = Handler(Looper.getMainLooper())
  private data class Row(val config: CapabilityConfiguration, var push: ((String) -> Unit)? = null,
    var checkpoint: String? = null, var idle: String? = null, var suspended: Boolean = false,
    var delivery: Long = 0, val credits: RoutingPushCredits = RoutingPushCredits(),
    var offlineSaveUsable: Boolean = true)
  private val rows = mutableMapOf<String, Row>()
  private var sink: ((String) -> Unit)? = null
  @Synchronized fun observeLifecycle(value: ((String) -> Unit)?) { sink = value }
  @Synchronized fun state(): String = JSONObject().put("user", endpoints.user()).put("epoch", endpoints.epoch())
    .put("revision", endpoints.revision()).put("available", endpoints.available()).put("ownerAvailable", endpoints.ownerAvailable()).put("foreground", endpoints.foreground()).toString()
  @Synchronized fun synchronizeOwner(user: String, epoch: Long, available: Boolean): Boolean {
    val before = endpoints.revision()
    val replaced = user != endpoints.user() || epoch != endpoints.epoch()
    if (!endpoints.synchronizeOwner(user, epoch, available)) return false
    if (before != endpoints.revision()) {
      rows.values.forEach { it.checkpoint = null; it.idle = null }
      if (replaced || !available) {
        rows.values.forEach { it.offlineSaveUsable = false }
        IndependentAudioSave.ownerChanged(user, epoch, available)
        val generations = rows.keys.toSet()
        main.post { NativeFiniteVideo.revokeGenerations(generations); NativeLiveRadio.revokeGenerations(generations); NativeGuestMedia.revokeGenerations(generations) }
      }
      if (replaced) rows.values.forEach { it.credits.clear() }
      else resumeIntents()
      sink?.invoke(state())
    }
    return true
  }
  @Synchronized fun foreground(value: Boolean) {
    val before = endpoints.revision(); endpoints.foreground(value)
    if (before != endpoints.revision()) {
      rows.values.forEach { it.checkpoint = null; it.idle = null }
      resumeIntents(); sink?.invoke(state())
    }
  }
  @Synchronized fun register(generation: String, config: CapabilityConfiguration): Boolean {
    val trackPublished = config.fixture == "published"
    if (!trackPublished && config.grantedDomains.none { it == "intent" || it == "inc" || it == "notify" || it == "config" || it == "link" }) return true
    if (!endpoints.register(generation, config.user, config.epoch, config.grantedDomains.contains("intent"), config.grantedDomains.contains("inc"),
      config.grantedDomains.contains("notify"), config.grantedDomains.contains("config"), trackPublished, config.grantedDomains.contains("link"))) return false
    rows[generation] = Row(config, offlineSaveUsable = !IndependentAudioSave.changing(config)); return true
  }
  @Synchronized fun ready(generation: String) { endpoints.ready(generation) }
  @Synchronized fun focus(generation: String, value: Boolean) { if (endpoints.focus(generation, value)) {
    rows[generation]?.let { it.checkpoint = null; it.idle = null }
    sink?.invoke(state())
  } }
  // The same lock admits incoming deliveries and the final one-shot suspension.
  @Synchronized fun armCheckpoint(generation: String, id: String): Boolean {
    val row = rows[generation] ?: return false
    if (row.suspended || !row.credits.isIdle || !endpoints.available()) return false
    row.checkpoint = "pending:$id"
    return true
  }
  @Synchronized fun finishCheckpoint(generation: String, id: String): Boolean {
    val row = rows[generation] ?: return false
    if (row.checkpoint != "pending:$id") return false
    row.checkpoint = id
    return true
  }
  /** Records an answer to a background check. Focus or a new delivery makes it out of date. */
  @Synchronized fun finishIdle(generation: String, id: String): Boolean {
    val row = rows[generation] ?: return true
    if (row.suspended || !row.credits.isIdle || !endpoints.available()) return false
    row.idle = id
    return true
  }
  @Synchronized fun allowGuestWork(generation: String): Boolean {
    val row = rows[generation] ?: return true
    if (row.checkpoint?.startsWith("resume-") == true) row.checkpoint = null
    return !row.suspended
  }
  @Synchronized fun checkpointAvailable(generation: String, id: String, consume: Boolean): Boolean {
    // A view without routing has no row, so no delivery can be waiting for it.
    val row = rows[generation] ?: return id.startsWith("idle-") && CapabilityTransport.leases.sessionActive(generation)
    val current = if (id.startsWith("idle-")) row.idle else if (id.startsWith("resume-")) row.checkpoint else null
    if (current != id || row.suspended || !endpoints.available()) return false
    if (consume) {row.suspended = true; row.checkpoint = null; row.idle = null}
    return true
  }
  @Synchronized fun revoke(generation: String) { endpoints.revoke(generation); rows.remove(generation) }
  @Synchronized fun mediaRevision(generation: String): String? {
    val config = rows[generation]?.config ?: return null
    val revision = endpoints.revision()
    if (config.fixture != "published" || "media" !in config.grantedDomains || !mayReview(generation, revision)) return null
    return "$revision:${endpoints.reviewRevision(generation)}"
  }
  @Synchronized fun liveMediaRevision(generation: String): String? {
    if (rows[generation]?.config?.mediaProfile !in setOf("finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1")) return null
    return mediaRevision(generation)?.let { "$it:finite-live-mp3-v1" }
  }
  @Synchronized fun offlineSaveEndpointAvailable(generation: String, scope: CapabilityConfiguration): Boolean {
    val row = rows[generation] ?: return false
    return row.offlineSaveUsable && row.config === scope && backgroundMediaAllowed(generation)
  }
  @Synchronized fun offlineSaveReviewAvailable(generation: String, scope: CapabilityConfiguration): Boolean =
    offlineSaveEndpointAvailable(generation, scope) && mediaRevision(generation) != null
  @Synchronized fun <T> withOfflineSaveReview(generation: String, scope: CapabilityConfiguration, action: () -> T): T? =
    if (offlineSaveReviewAvailable(generation, scope)) action() else null
  @Synchronized fun setOfflineSaveControls(available: Boolean) {
    if (!available) rows.values.forEach { it.offlineSaveUsable = false }
    IndependentAudioSave.setControls(available)
  }
  @Synchronized fun setOfflineSaveGrantChanging(user: String, publisher: String, app: String, applying: Boolean) {
    if (applying) rows.values.filter { it.config.user == user && it.config.publisher == publisher && it.config.appId == app }
      .forEach { it.offlineSaveUsable = false }
    IndependentAudioSave.setGrantChanging(user, publisher, app, applying)
  }
  @Synchronized fun <T> withOfflineSaveOwner(user: String, epoch: Long, action: () -> T): T? {
    if (!endpoints.ownerAvailable() || endpoints.user() != user || endpoints.epoch() != epoch ||
        endpoints.revision() >= 9_007_199_254_740_991L) return null
    return action()
  }
  @Synchronized fun backgroundMediaAllowed(generation: String): Boolean {
    val row = rows[generation] ?: return false
    return !row.suspended && row.config.mediaProfile == "owners-background-audio-v1" &&
      endpoints.retainsMediaEndpoint(generation) &&
      CapabilityTransport.leases.sessionActive(generation)
  }
  @Synchronized fun mayReview(generation: String, revision: Long): Boolean = endpoints.matchesRevision(revision) && endpoints.mayReview(generation) && CapabilityTransport.leases.sessionActive(generation)
  @Synchronized fun reviewRevision(generation: String, revision: Long): Long = if (endpoints.matchesRevision(revision)) endpoints.reviewRevision(generation) else -1
  @Synchronized fun mayDeliver(generation: String, revision: Long, domain: String): Boolean =
    endpoints.matchesRevision(revision) && endpoints.mayDeliver(generation, domain) && CapabilityTransport.leases.sessionActive(generation)
  @Synchronized fun receive(generation: String, sequence: Long, raw: String, push: (String) -> Unit, reply: (String?) -> Unit): String? {
    val wrapper = runCatching { UploadWire.objectValue(raw, 36 * 1024, maximumDepth = 40) }.getOrNull()
    val row = rows[generation]
    val id = wrapper?.opt("id") as? String
    val message = wrapper?.opt("message") as? JSONObject
    val type = message?.opt("type") as? String
    val link = type == "link.open" && (message?.opt("url") as? String)?.startsWith("nostr:naddr1") == true
    val domain = if (type == "notify.__register") "notify" else if (type == "routing.__register") row?.config?.grantedDomains?.firstOrNull { it == "intent" || it == "inc" || it == "notify" || it == "config" } else type?.substringBefore('.')
    val revision = endpoints.revision()
    val focusRevision = if (link) reviewRevision(generation, revision) else -1
    val valid = row != null && wrapper != null && wrapper.keys().asSequence().toSet() == setOf("type", "id", "message") &&
      wrapper.opt("type") == "routing.call" && id != null && id.matches(Regex("[A-Za-z0-9_-]{1,128}")) && domain != null && mayDeliver(generation, revision, domain) &&
      (domain != "link" || (link && focusRevision >= 0 && mayReview(generation, revision))) &&
      ((type != "routing.__register" && type != "notify.__register") || message!!.keys().asSequence().toSet() == setOf("type"))
    if (!valid) { CapabilityTransport.leases.consumeSequence(generation, sequence); reply(null); return null }
    row!!.push = push
    wrapper!!.put("revision", revision)
    if (link) wrapper.put("focusRevision", focusRevision)
    val snapshot = row.config.request(wrapper.toString())
    val respond: (String?) -> Unit = { response ->
      synchronized(this) { reply(if (mayDeliver(generation, revision, domain!!)) response else null) }
    }
    return (if (link) CapabilityTransport.admitUserSelection(generation, sequence, snapshot, respond)
      else CapabilityTransport.admit(generation, sequence, snapshot, respond)).also { if (it == null) reply(null) }
  }
  private fun resumeIntents() {
    for ((generation, row) in rows) {
      row.credits.pause()
      if (endpoints.available()) row.credits.parkedIds().forEach { scheduleIntent(generation, row, it) }
    }
  }
  private fun scheduleIntent(generation: String, row: Row, delivery: Long) {
    main.post { synchronized(this) {
      if (rows[generation] !== row || !mayDeliver(generation, endpoints.revision(), "intent")) return@synchronized
      val push = row.push ?: return@synchronized
      row.credits.takeParked(delivery)?.let(push)
    } }
  }
  @Synchronized fun send(generation: String, revision: Long, raw: String): Boolean {
    val row = rows[generation] ?: return false
    val message = runCatching { UploadWire.objectValue(raw, 36 * 1024, maximumDepth = 40) }.getOrNull() ?: return false
    val type = message.opt("type") as? String ?: return false
    val domain = type.substringBefore('.')
    if (type !in setOf("intent.changed", "intent.deliver", "inc.event", "inc.channel.opened", "inc.channel.event", "inc.channel.closed", "notify.action", "notify.clicked", "notify.dismissed", "notify.controls", "config.values", "config.schemaError") ||
      row.suspended || !mayDeliver(generation, revision, domain) || row.push == null || row.delivery >= 9_007_199_254_740_991L) return false
    val delivery = row.delivery + 1
    val retained = type == "intent.deliver"
    val envelope = JSONObject().put("type", "routing.event").put("sessionId", generation).put("delivery", delivery).put("response", raw).toString()
    if (!row.credits.reserve(delivery, if (retained) envelope else null)) return false
    row.checkpoint = null
    row.idle = null
    row.delivery = delivery
    if (retained) {
      scheduleIntent(generation, row, delivery)
      return true
    }
    main.post { synchronized(this) {
      if (rows[generation] === row && row.credits.contains(delivery) && mayDeliver(generation, revision, domain)) row.push?.invoke(envelope)
      else row.credits.release(delivery)
    } }
    main.postDelayed({ synchronized(this) { row.credits.expire(delivery) } }, 25_000)
    return true
  }
  @Synchronized fun acknowledge(generation: String, delivery: Long) {
    val row = rows[generation] ?: return
    row.credits.acknowledge(delivery)
  }
}
