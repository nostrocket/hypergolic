package org.nostrocket.hypergolic.host

import android.os.SystemClock
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Semaphore
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.net.Socket

/** App-only native sender. No guest URL, event or read-query token grants publication. */
internal object OutboxPublicationOwner {
  @Volatile var enqueueNearby: ((NeighborRoutes.Lease,String,String)->java.util.concurrent.CompletableFuture<Boolean>)? = null
  @Volatile var onNeighborPublished: ((Map<String,String>) -> Unit)? = null
  private val slots = Semaphore(4)
  private val deadlineCloser = ScheduledThreadPoolExecutor(1) { work -> Thread(work, "outbox-write-deadline").apply { isDaemon = true } }.apply { removeOnCancelPolicy = true }
  fun publish(token: String, group: String, wire: String, relay: String, job: () -> Boolean): String {
    require(UploadJsonBounds.accepts(wire, NativeApprovalAuthority.MAX_BYTES))
    var send: NativeOutboxPlan.Send? = null
    ApprovalTransport.leases.performApproved(token) {
      val captured = ApprovalTransport.leases.prepared(token)
      val plan = (captured as? NativeOutboxPlan) ?: (captured as? NativeCommonPlan)?.publication ?: throw IOException("Missing reviewed plan")
      send = plan.reserve(group, wire, relay, SystemClock.elapsedRealtime())
    }
    val operation = send!!
    var status = "cancelled-before-send"
    var reason = "publication capacity unavailable"
    if (operation.neighbor != null) {
      var ack: java.util.concurrent.CompletableFuture<Boolean>? = null
      try {
        ApprovalTransport.leases.performApproved(token) {
          check(job() && SystemClock.elapsedRealtime() < operation.deadline)
          val enqueue=checkNotNull(enqueueNearby)
          ack=enqueue(operation.neighbor,operation.eventId,operation.frame)
          operation.attempted=true
          ApprovalTransport.markDispatched(token)
        }
        val remaining=(operation.deadline-SystemClock.elapsedRealtime()).coerceIn(1,7000)
        if (ack?.get(remaining,TimeUnit.MILLISECONDS)==true) {
          status="accepted"
          reason="paired phone accepted the event"
          val route = operation.neighbor
          val peer = route.peer
          runCatching { onNeighborPublished?.invoke(mapOf("session" to peer.session, "peerKey" to peer.peerKey,
            "user" to peer.user, "wireKey" to route.wireKey, "scope" to route.scope, "event" to wire)) }
        }
        else { status="unknown"; reason="peer acknowledgement unavailable" }
      } catch (_:Exception) {
        status=if(operation.attempted) "unknown" else "cancelled-before-send"
        reason=if(operation.attempted) "peer acknowledgement unavailable" else "paired link closed before send"
      } finally { ack?.complete(false) }
      return JSONObject().put("relay",relay).put("eventId",operation.eventId).put("status",status).put("reason",reason).toString()
    }
    val acknowledgement = OutboxAcknowledgement(operation.eventId)
    if (slots.tryAcquire()) {
      var closeDeadline: ScheduledFuture<*>? = null
      val hardStop = minOf(operation.deadline, SystemClock.elapsedRealtime() + PublishedRelayWssQuery.TOTAL_TIMEOUT_MS)
      try {
        val control = object : PublishedRelayWssQuery.PublicationControl {
          override fun isCancelled(): Boolean = !job() || SystemClock.elapsedRealtime() >= operation.deadline || !ApprovalTransport.leases.isApproved(token)
          override fun attach(socket: Socket) {
            closeDeadline = deadlineCloser.schedule({ runCatching { socket.close() } }, maxOf(0, hardStop - SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS)
          }
          override fun send(action: PublishedRelayWssQuery.SendAction) {
            ApprovalTransport.leases.performApproved(token) {
              if (isCancelled) throw IOException("Publication revoked or timed out")
              // Commit this one-use dispatch while the lease is live.
              ApprovalTransport.markDispatched(token)
              operation.attempted = true
            }
            // TLS writes can block. Revocation can now complete while the write unwinds.
            if (isCancelled) throw IOException("Publication stopped")
            action.run()
          }
        }
        PublishedRelayWssQuery.publish(NativeOutboxPlan.transportUrl(relay), operation.frame, control, acknowledgement::classify)
        status = "unknown"; reason = "relay acknowledgement unavailable"
      } catch (_: Exception) {
        status = if (operation.attempted) "unknown" else "cancelled-before-send"
        reason = if (operation.attempted) "relay acknowledgement unavailable" else "publication stopped before send"
      } finally { closeDeadline?.cancel(false); slots.release() }
    }
    acknowledgement.result?.let { status = if (it.accepted) "accepted" else "rejected"; reason = it.reason }
    return JSONObject().put("relay", relay).put("eventId", operation.eventId).put("status", status).put("reason", reason).toString()
  }
}
