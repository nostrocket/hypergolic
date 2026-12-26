package org.nostrocket.hypergolic.host

import org.json.JSONObject

/** One in-memory permit. The route monitor serializes Stop, route changes and local signing.
 * Never acquire the carrier or approval locks from here while holding that monitor. */
internal object NearbySessionSigning {
  private const val LIMIT = 120
  private val topicPattern = Regex("[A-Za-z0-9._-]{1,64}")
  private data class Scope(val entry: NeighborRoutes.Entry, val peer: NeighborRoutes.Peer,
    val topic: String, val vault: String, val revision: Long)
  private class Permit(val scope: Scope, var count: Int = 0)
  private var current: Permit? = null
  private var focused: String? = null
  private var epoch = Any()

  fun admission() = synchronized(NeighborRoutes) { epoch }

  fun stop() = synchronized(NeighborRoutes) {
    current = null
    epoch = Any()
  }

  fun focus(generation: String, active: Boolean) = synchronized(NeighborRoutes) {
    if (active && focused != generation || !active && focused == generation) {
      focused = if (active) generation else null
      stop()
    }
  }

  fun routesChanged(owner: NeighborRoutes.Scope) = synchronized(NeighborRoutes) {
    val scope = current?.scope ?: return
    if (scope.entry.owner == owner && !NeighborRoutes.mapped(scope.entry)) stop()
  }

  // Every carrier re-checks its original Lease when dequeuing an EVENT and accepting its ACK.
  fun allowed(lease: NeighborRoutes.Lease): Boolean = synchronized(NeighborRoutes) {
    lease.permit == null || lease.permit === current
  }

  fun status(): String? {
    val peer = NeighborRoutes.currentPeer()
    return synchronized(NeighborRoutes) {
      val permit = current ?: return null
      val scope = permit.scope
      if (peer != scope.peer || !NeighborRoutes.mapped(scope.entry)) { stop(); return null }
      val owner = scope.entry.owner
      JSONObject().put("sessionId", owner.sessionId).put("generation", owner.generation)
        .put("linkSession", peer.session).put("topic", scope.topic).put("count", permit.count).toString()
    }
  }

  class Choice(val automatic: Boolean, val prompt: String, val active: () -> Boolean, val sign: (() -> String) -> String)

  /** Input is the strictly validated, canonical template of a single explicit Outbox send. */
  fun choice(lease: NeighborRoutes.Lease, event: JSONObject, admission: Any, vault: String, revision: Long): Choice? {
    val path = lease.entry.path
    if (lease.peer.encounterOnly || path.peerKey != lease.peer.peerKey || path.peers.size != 1) return null
    if (event.get("kind") != 1 || event.getString("content").toByteArray().size !in 1..4096) return null
    val tags = event.getJSONArray("tags")
    if (tags.length() != 1) return null
    val tag = tags.getJSONArray(0)
    if (tag.length() != 2 || tag.get(0) != "t") return null
    val topic = (tag.get(1) as? String)?.takeIf(topicPattern::matches) ?: return null
    val scope = Scope(lease.entry, lease.peer, topic, vault, revision)
    val previous = synchronized(NeighborRoutes) {
      require(admission === epoch && focused == scope.entry.owner.generation)
      current
    }
    val automatic = previous?.takeIf { it.scope == scope && it.count < LIMIT }
    val permit = automatic ?: Permit(scope)
    fun live(peer: NeighborRoutes.Peer?) = synchronized(NeighborRoutes) {
      NeighborRoutes.live(lease, peer) && admission === epoch && if (lease.permit != null) lease.permit === permit
        else current === previous && permit.count < LIMIT
    }
    require(live(NeighborRoutes.currentPeer()))
    val prompt = "Allow up to $LIMIT signed messages to one paired phone (…${lease.peer.peerKey.takeLast(12)}) " +
      "on topic $topic. This includes any text, up to 4,096 bytes each. The recipient can save or repost it. " +
      "Signing stops when you leave this napplet or disconnect."
    return Choice(automatic != null, prompt, { live(NeighborRoutes.currentPeer()) }) { sign ->
      val peer = NeighborRoutes.currentPeer()
      synchronized(NeighborRoutes) {
        require(lease.permit == null && live(peer))
        val signed = sign()
        permit.count++
        current = permit
        lease.permit = permit
        signed
      }
    }
  }
}
