package org.nostrocket.hypergolic.host

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject

/** Native admission is independent of React Native delivery and timers. Replies remain on the main thread. */
internal object ApprovalTransport {
  val leases = ApprovalLeaseRegistry(SystemClock::elapsedRealtime)
  private val main = Handler(Looper.getMainLooper())
  private data class Pending(val generation: String, val id: String, val resultType: String, val appData: Boolean, val reply: (String?) -> Unit) {
    val admission = NearbySessionSigning.admission()
    @Volatile var dispatched = false
  }
  private val pending = java.util.concurrent.ConcurrentHashMap<String, Pending>()
  fun admission(token: String) = pending[token]?.admission
  fun disposition(token: String): String = synchronized(leases) {
    if (!leases.isApproved(token)) "revoked" else (leases.prepared(token) as? NativeOutboxPlan)?.disposition() ?: "once"
  }
  fun markDispatched(token: String) {
    pending[token]?.dispatched = true
  }

  fun register(generation: String): Boolean = leases.register(generation)
  fun foreground(active: Boolean) {
    if (!active) NearbySessionSigning.stop()
    leases.foreground(active)
    main.post { sweep() }
  }
  fun focus(generation: String, active: Boolean) {
    NearbySessionSigning.focus(generation, active)
    leases.focus(generation, active)
    main.post { sweep() }
  }
  fun resume() { leases.resume(); main.post { sweep() } }

  fun admit(generation: String, snapshot: String, id: String, reply: (String?) -> Unit): String? {
    check(Looper.myLooper() == Looper.getMainLooper())
    sweep()
    val request = runCatching { JSONObject(JSONObject(snapshot).getString("request")) }.getOrNull()
    val type = request?.optString("type").orEmpty()
    val outbox = type == "outbox.publish"
    val privatePublication = type == NativeOutboxPlan.BOOKMARK_PUBLISH || type == NativeOutboxPlan.DIRECT_PUBLISH
    val common = type in NativeCommonPlan.operations
    val appData = request?.let { NativeAppDataPolicy.claims(it) } ?: false
    val token = leases.admit(generation, snapshot, request == null || outbox || common || appData || privatePublication) ?: return null
    pending[token] = Pending(generation, id, if (common || outbox || privatePublication) "$type.result" else "relay.publish.result", appData, reply)
    main.postDelayed({ sweep() }, NativeApprovalAuthority.LIFETIME_MS)
    return token
  }
  fun prepareCommon(token:String,raw:String):Boolean=runCatching {
    synchronized(leases){val snapshot=leases.claimedSnapshot(token)?:return false
      val plan=NativeCommonPlan.capture(snapshot,raw);require(plan.publication!=null);leases.prepare(token,plan)}
  }.getOrDefault(false)
  fun completeCommonNoop(token:String,raw:String):Boolean=runCatching {
    synchronized(leases){val snapshot=leases.claimedSnapshot(token)?:return false
      val plan=NativeCommonPlan.capture(snapshot,raw);require(plan.publication==null)
      val request=JSONObject(JSONObject(snapshot).getString("request"))
      val response=JSONObject().put("type",request.getString("type")+".result").put("id",request.getString("id")).put("ok",true).toString()
      leases.cancel(token);main.post { deliver(token,response) };true}
  }.getOrDefault(false)
  fun failCommon(token:String,error:String){
    val captured=error.takeIf { it.toByteArray().size in 1..4096 }?:"user-denied"
    leases.cancel(token);main.post { val row=pending[token]
      if(row?.resultType in NativeCommonPlan.operations.map { "$it.result" })deliver(token,JSONObject().put("type",row!!.resultType).put("id",row.id).put("ok",false).put("error",captured).toString())
      else deliver(token,null) }
  }
  fun prepareOutbox(token: String, raw: String): Boolean = runCatching {
    synchronized(leases) {
      val snapshot = leases.claimedSnapshot(token) ?: return false
      leases.prepare(token, NativeOutboxPlan.capture(snapshot, raw))
    }
  }.getOrDefault(false)
  fun failOutbox(token: String, error: String) {
    val captured = error.takeIf { it.toByteArray(Charsets.UTF_8).size in 1..4096 } ?: "approval denied"
    leases.cancel(token)
    main.post {
      val row = pending[token]
      if (row != null && (row.resultType == "outbox.publish.result" || row.resultType == NativeOutboxPlan.BOOKMARK_PUBLISH + ".result" ||
        row.resultType == NativeOutboxPlan.DIRECT_PUBLISH + ".result" || row.appData)) deliver(token, JSONObject().put("type", row.resultType)
        .put("id", row.id).put("ok", false).put("error", captured).toString())
      else deliver(token, null)
    }
  }
  fun dismiss(token: String) {
    leases.dismiss(token)
    leases.cancel(token) // Even a stale dismiss is terminal for its exact token.
    main.post { deliver(token, null) }
  }
  fun cancel(token: String) {
    leases.cancel(token) // Revoke authority before queueing any UI/effect cleanup.
    main.post { deliver(token, null) }
  }
  fun finish(token: String, response: String?) {
    val bounded = response?.takeIf { it.toByteArray(Charsets.UTF_8).size <= NativeApprovalAuthority.MAX_BYTES }
    main.post {
      val plan = leases.prepared(token) as? NativeOutboxPlan
      val approved = leases.finish(token)
      deliver(token, if (approved && plan?.acceptsReceipt(bounded) != false) bounded else null)
      sweep()
    }
  }
  fun revoke(generation: String) {
    NearbySessionSigning.focus(generation, false)
    leases.revoke(generation)
    if (Looper.myLooper() == Looper.getMainLooper()) sweep() else main.post { sweep() }
  }
  private fun sweep() {
    check(Looper.myLooper() == Looper.getMainLooper())
    for (token in leases.drainInvalid()) deliver(token, null)
  }
  private fun deliver(token: String, response: String?) {
    val request = pending.remove(token) ?: return
    AuthorityEvents.changed()
    if (!CapabilityTransport.leases.sessionActive(request.generation)) { request.reply(null); return }
    val exact = runCatching {
      val parsed = JSONObject(response ?: error("Denied"))
      require(parsed.optString("type") == request.resultType && parsed.optString("id") == request.id)
      require(parsed.get("ok") is Boolean)
      response
    }.getOrNull()
    request.reply(exact ?: JSONObject().put("type", request.resultType).put("id", request.id)
      .put("ok", false).put("error", when {
        request.dispatched && request.appData -> "app-data-publication-unknown"
        request.dispatched && request.resultType.startsWith("common.") -> "publication-result-unknown"
        request.dispatched -> "publication result unknown"
        request.resultType.startsWith("common.") -> "user-denied"
        else -> "approval denied"
      }).toString())
  }
}
