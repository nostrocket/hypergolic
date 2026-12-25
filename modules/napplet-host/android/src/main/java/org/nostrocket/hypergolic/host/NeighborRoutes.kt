package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

/** Trusted-shell projection of the app-scoped neighborhood catalog. Each reviewed
 * send holds the actual mapping entry and the verified peer that it was resolved for. */
internal object NeighborRoutes {
  data class Peer(val user: String, val peerKey: String, val session: String, val encounterOnly: Boolean = false)
  data class Endpoint(val peerKey: String, val session: String)
  data class Scope(val user: String, val epoch: Long, val publisher: String, val appId: String,
    val version: String, val instanceId: String, val sessionId: String, val generation: String)
  data class Path(val wireKey: String, val peerKey: String?, val peers: Set<Endpoint>, val conversationName: String? = null)
  class Entry(val owner: Scope, val address: String, val path: Path)
  class Lease(val entry: Entry, val peer: Peer) {
    @Volatile var permit: Any? = null // Set once by the native session signer, under the route lock.
    @Volatile var acknowledged = false
    val wireKey get() = entry.path.wireKey
    val scope get() = if (entry.path.peerKey == null) "neighborhood" else "peer"
  }
  private val hex = Regex("[0-9a-f]{64}")
  private val id = Regex("[A-Za-z0-9_-]{1,80}")
  private val address = Regex("neighborhood://[0-9a-f]{64}")
  private val tables = mutableMapOf<Scope, MutableMap<String, Entry>>()
  @Volatile var currentPeer: () -> Peer? = { null }

  fun wireKey(value: String): Boolean = value == "nearby" || hex.matches(value)
  fun deliveryScope(value: String): Boolean = value == "neighborhood" || value == "peer"
  private fun checked(row: JSONObject, key: String, pattern: Regex): String =
    (row.get(key) as String).also { require(pattern.matches(it)) }

  private fun owner(row: JSONObject): Scope {
    require(row.get("fixture") == "published")
    val grants = row.getJSONArray("domains")
    require((0 until grants.length()).any { grants.get(it) == "neighbor" })
    val epoch = row.get("epoch")
    require((epoch is Int || epoch is Long) && (epoch as Number).toLong() in 0..9_007_199_254_740_991L)
    val app = row.get("appId") as String
    require(app.toByteArray(Charsets.UTF_8).size in 1..1024)
    return Scope(checked(row, "user", hex), (epoch as Number).toLong(), checked(row, "publisher", hex), app,
      checked(row, "version", hex), checked(row, "instanceId", id), checked(row, "sessionId", id), checked(row, "generation", id))
  }

  private fun path(row: JSONObject): Path {
    val optional = setOf("peerKey", "conversationName").filter(row::has)
    require(row.keys().asSequence().toSet() == setOf("address","wireKey","peers") + optional)
    val channel = (row.get("wireKey") as String).also { require(wireKey(it)) }
    val target = if (row.has("peerKey")) checked(row, "peerKey", hex) else null
    val peers = row.getJSONArray("peers")
    require(peers.length() <= 64)
    val endpoints = (0 until peers.length()).map { i ->
      val peer = peers.getJSONObject(i)
      require(peer.keys().asSequence().toSet() == setOf("peerKey", "session"))
      Endpoint(checked(peer, "peerKey", hex), checked(peer, "session", id))
    }.toSet()
    require(endpoints.size == peers.length() && (target == null || endpoints.all { it.peerKey == target }))
    val name = if (row.has("conversationName")) row.getString("conversationName").also {
      require(target == null && channel != "nearby" && it.isNotBlank() && it.length <= 128 && it.none(Char::isISOControl))
    } else null
    return Path(channel, target, endpoints, name)
  }

  @Synchronized fun replace(registration: String, routes: String) {
    require(registration.toByteArray().size in 1..32768)
    val row = JSONObject(registration)
    val generation = checked(row, "generation", id)
    // A document generation has a single immutable source and grant set.
    val scope = try {
      val grants = row.getJSONArray("domains")
      require((0 until grants.length()).any { grants.get(it) == "outbox" })
      owner(row)
    } catch (error: Exception) {
      discardOtherSources(generation, null)
      throw error
    }
    discardOtherSources(generation, scope)
    try { replace(scope, routes) } catch (error: Exception) { tables.remove(scope); throw error }
    finally { NearbySessionSigning.routesChanged(scope) }
  }
  private fun discardOtherSources(generation: String, keep: Scope?) {
    for (stale in tables.keys.filter { it.generation == generation && it != keep }) {
      tables.remove(stale)
      NearbySessionSigning.routesChanged(stale)
    }
  }
  @Synchronized fun remove(registration: String, destination: String) {
    require(registration.toByteArray().size in 1..32768 && address.matches(destination))
    val scope = owner(JSONObject(registration))
    val entries = tables[scope] ?: return
    entries.remove(destination)
    if (entries.isEmpty()) tables.remove(scope)
    NearbySessionSigning.routesChanged(scope)
  }
  private fun replace(scope: Scope, routes: String) {
    require(routes.toByteArray().size in 2..262144)
    val rows = JSONArray(routes)
    require(rows.length() <= 256)
    if (rows.length() == 0) { tables.remove(scope); return }
    require(tables.containsKey(scope) || tables.size < 64)
    val previous = tables[scope].orEmpty()
    val next = mutableMapOf<String, Entry>()
    for (i in 0 until rows.length()) {
      val raw = rows.getJSONObject(i)
      val destination = checked(raw, "address", address)
      val path = path(raw)
      require(destination !in next)
      next[destination] = previous[destination]?.takeIf { it.path == path } ?: Entry(scope, destination, path)
    }
    tables[scope] = next
  }

  private fun eligible(entry: Entry, peer: Peer): Boolean =
    peer.user == entry.owner.user && Endpoint(peer.peerKey,peer.session) in entry.path.peers &&
      (!peer.encounterOnly || entry.path.wireKey == "nearby" && entry.path.peerKey == null)

  fun capture(registration: JSONObject, destination: String): Lease {
    val peer = checkNotNull(currentPeer())
    return synchronized(this) {
      val entry = checkNotNull(tables[owner(registration)]?.get(destination))
      require(eligible(entry,peer))
      Lease(entry,peer)
    }
  }
  fun conversationName(lease: Lease): String? = lease.entry.path.conversationName?.takeIf { live(lease) }

  @Synchronized fun mapped(entry: Entry): Boolean = tables[entry.owner]?.get(entry.address) === entry
  fun live(lease: Lease): Boolean = live(lease, currentPeer())
  @Synchronized fun live(lease: Lease, current: Peer?): Boolean =
    current == lease.peer && mapped(lease.entry) && NearbySessionSigning.allowed(lease)

  fun confirm(lease: Lease, accepted: () -> Unit): Boolean {
    // Carrier reads can take the link lock. Capture the peer before taking the route lock.
    val peer = currentPeer()
    return synchronized(this) {
      if (!live(lease, peer)) return@synchronized false
      accepted()
      lease.acknowledged = true
      true
    }
  }

  @Synchronized fun allowsForward(wireKey: String, peer: Peer): Boolean =
    !peer.encounterOnly && tables.values.any { entries -> entries.values.any {
      it.path.wireKey == wireKey && it.path.peerKey == null && eligible(it,peer)
    } }
  @Synchronized fun clear() { tables.clear(); NearbySessionSigning.stop() }
}
