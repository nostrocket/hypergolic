package org.nostrocket.hypergolic.host

import android.os.SystemClock
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Semaphore
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.net.Socket

/** App-only native sender. No guest URL, event or read-query token grants publication. */
internal object OutboxPublicationOwner {
  @Volatile var enqueueNearby: ((NeighborRoutes.Lease,String,String)->CompletableFuture<Boolean>)? = null
  @Volatile var onNeighborPublished: ((Map<String,String>) -> Unit)? = null
  private val slots = Semaphore(4)
  private val deadlineCloser = ScheduledThreadPoolExecutor(1) { work -> Thread(work, "outbox-write-deadline").apply { isDaemon = true } }.apply { removeOnCancelPolicy = true }
  private val deliveryLock = Any()
  private var deliveryForeground = false
  private var deliveryOwner: Pair<String, Long>? = null
  private class Delivery(val remaining: MutableMap<String, NativeOutboxPlan.Send>, val deadline: Long)
  private val deliveries = mutableMapOf<String, Delivery>()
  fun redeliveryForeground(value: Boolean) { synchronized(deliveryLock) {
    deliveryForeground = value
    if (!value) deliveries.clear()
  } }
  fun synchronizeRedelivery(user: String, epoch: Long, connected: Boolean) { synchronized(deliveryLock) {
    val selected = if (connected) user to epoch else null
    if (deliveryOwner != selected) deliveries.clear()
    deliveryOwner = selected
  } }
  fun beginRedelivery(token: String, user: String, epoch: Long, event: String, rawRelays: String): Boolean = synchronized(deliveryLock) {
    require(token.length == 36 && java.util.UUID.fromString(token).toString() == token)
    require(UploadJsonBounds.accepts(rawRelays, 32768))
    val relays = org.json.JSONArray(rawRelays)
    val now = SystemClock.elapsedRealtime()
    deliveries.entries.removeIf { it.value.deadline <= now }
    if (!deliveryForeground || deliveryOwner != (user to epoch) || deliveries.size >= 4 || token in deliveries) return false
    val deadline = now + 30_000
    val destinations = (0 until relays.length()).map { relays.get(it) as String }
    deliveries[token] = Delivery(NativeOutboxPlan.redelivery(event, user, destinations, deadline).toMutableMap(), deadline)
    true
  }
  fun cancelRedelivery(token: String) { synchronized(deliveryLock) { deliveries.remove(token) } }
  fun publishRedelivery(token: String, relay: String, job: () -> Boolean): String {
    val (delivery, operation) = synchronized(deliveryLock) {
      val current = deliveries[token] ?: throw IOException("Delivery unavailable")
      val send = current.remaining.remove(relay) ?: throw IOException("Delivery destination unavailable")
      current to send
    }
    val maySend = { synchronized(deliveryLock) { deliveries[token] === delivery && deliveryForeground } }
    return publishPublic(operation, job, maySend) { mark ->
      synchronized(deliveryLock) {
        if (!maySend()) throw IOException("Delivery revoked")
        mark()
      }
    }
  }
  fun publish(token: String, group: String, wire: String, relay: String, job: () -> Boolean): String {
    require(UploadJsonBounds.accepts(wire, NativeApprovalAuthority.MAX_BYTES))
    var send: NativeOutboxPlan.Send? = null
    ApprovalTransport.leases.performApproved(token) {
      val captured = ApprovalTransport.leases.prepared(token)
      val plan = (captured as? NativeOutboxPlan) ?: (captured as? NativeCommonPlan)?.publication ?: throw IOException("Missing reviewed plan")
      send = plan.reserve(group, wire, relay, SystemClock.elapsedRealtime())
    }
    val operation = send!!
    val route = operation.neighbor
    if (route != null) return publishNearby(token, operation, route, wire, job)
    return publishPublic(operation, job, { ApprovalTransport.leases.isApproved(token) }) { mark ->
      ApprovalTransport.leases.performApproved(token) {
        mark()
        ApprovalTransport.markDispatched(token)
      }
    }
  }

  private fun publishNearby(token: String, operation: NativeOutboxPlan.Send, route: NeighborRoutes.Lease,
                            wire: String, job: () -> Boolean): String {
    val leases = ApprovalTransport.leases
    var ack: CompletableFuture<Boolean>? = null
    var accepted = false
    val onTime = { SystemClock.elapsedRealtime() < operation.deadline }
    val live = { job() && leases.isApproved(token) && NeighborRoutes.live(route) }
    try {
      leases.performApproved(token) {
        check(job() && onTime() && NeighborRoutes.live(route))
        ack = checkNotNull(enqueueNearby)(route, operation.eventId, operation.frame)
        operation.attempted = true
        ApprovalTransport.markDispatched(token)
      }
      val remaining = (operation.deadline - SystemClock.elapsedRealtime()).coerceAtMost(7000)
      if (remaining > 0 && ack?.get(remaining, TimeUnit.MILLISECONDS) == true) {
        leases.performApproved(token) {
          accepted = NeighborRoutes.confirm(route) {
            check(job() && onTime())
            val peer = route.peer
            runCatching { onNeighborPublished?.invoke(mapOf("session" to peer.session, "peerKey" to peer.peerKey,
              "user" to peer.user, "wireKey" to route.wireKey, "scope" to route.scope, "event" to wire)) }
          }
        }
      }
    } catch (_: Exception) {
      // Once handed to the carrier, an unavailable receipt cannot establish non-delivery.
    } finally {
      ack?.complete(false)
    }
    val (status, reason) = when {
      accepted -> "accepted" to "paired phone accepted the event"
      operation.attempted -> "unknown" to if (live()) "peer acknowledgement unavailable" else "revoked"
      else -> "cancelled-before-send" to if (live()) "paired link closed before send" else "revoked"
    }
    return JSONObject().put("relay", operation.relay).put("eventId", operation.eventId)
      .put("status", status).put("reason", reason).toString()
  }

  private fun publishPublic(operation: NativeOutboxPlan.Send, job: () -> Boolean, maySend: () -> Boolean,
                            authorize: (() -> Unit) -> Unit): String {
    var status = "cancelled-before-send"
    var reason = "publication capacity unavailable"
    val acknowledgement = OutboxAcknowledgement(operation.eventId)
    if (slots.tryAcquire()) {
      var closeDeadline: ScheduledFuture<*>? = null
      val hardStop = minOf(operation.deadline, SystemClock.elapsedRealtime() + PublishedRelayWssQuery.TOTAL_TIMEOUT_MS)
      try {
        val control = object : PublishedRelayWssQuery.PublicationControl {
          override fun isCancelled(): Boolean = !job() || SystemClock.elapsedRealtime() >= operation.deadline || !maySend()
          override fun attach(socket: Socket) {
            closeDeadline = deadlineCloser.schedule({ runCatching { socket.close() } }, maxOf(0, hardStop - SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS)
          }
          override fun send(action: PublishedRelayWssQuery.SendAction) {
            authorize {
              if (isCancelled) throw IOException("Publication revoked or timed out")
              operation.attempted = true
            }
            // TLS writes can block. Revocation can now complete while the write unwinds.
            if (isCancelled) throw IOException("Publication stopped")
            action.run()
          }
        }
        PublishedRelayWssQuery.publish(NativeOutboxPlan.transportUrl(operation.relay), operation.frame, control, acknowledgement::classify)
        status = "unknown"; reason = "relay acknowledgement unavailable"
      } catch (_: Exception) {
        status = if (operation.attempted) "unknown" else "cancelled-before-send"
        reason = if (operation.attempted) "relay acknowledgement unavailable" else "publication stopped before send"
      } finally { closeDeadline?.cancel(false); slots.release() }
    }
    acknowledgement.result?.let { status = if (it.accepted) "accepted" else "rejected"; reason = it.reason }
    return JSONObject().put("relay", operation.relay).put("eventId", operation.eventId).put("status", status).put("reason", reason).toString()
  }
}
