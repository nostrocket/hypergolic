package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

/** Host-side policy and transport proof. The callback substitutes only the protected key operation. */
object NearbySessionSigningProof {
  private val signing = NearbySessionSigning
  private val routes = NeighborRoutes
  private val user = "a".repeat(64)
  private val address = "neighborhood://" + "b".repeat(64)
  private val peer = NeighborRoutes.Peer(user, "c".repeat(64), "link")
  private val registration = JSONObject().put("fixture", "published").put("domains", JSONArray(listOf("outbox","neighbor")))
    .put("epoch", 2).put("user", user).put("publisher", "d".repeat(64)).put("version", "e".repeat(64))
    .put("generation", "document").put("appId", "test").put("instanceId", "instance").put("sessionId", "app")
  private val topic = "game.v1_room-2"
  private fun event(text: String = "move", label: String = topic) = JSONObject().put("kind", 1).put("created_at", 1)
    .put("content", text).put("tags", JSONArray().put(JSONArray(listOf("t", label))))
  private fun project(direct: Boolean = true, multiple: Boolean = false, owner: JSONObject = registration) {
    fun endpoint(session: String) = JSONObject().put("peerKey", peer.peerKey).put("session", session)
    val peers = JSONArray().put(endpoint(peer.session))
    if (multiple) peers.put(endpoint("other"))
    val route = JSONObject().put("address", address).put("wireKey", "nearby").put("peers", peers)
    if (direct) route.put("peerKey", peer.peerKey)
    routes.replace(owner.toString(), JSONArray().put(route).toString())
  }
  private fun plan(event: JSONObject = event(), fanout: Boolean = false): NativeOutboxPlan {
    val relays = JSONArray().put(address)
    val options = JSONObject().put("toOutbox", fanout).put("relays", relays)
    val request = JSONObject().put("type", "outbox.publish").put("id", "one").put("event", event).put("options", options)
    val source = JSONObject().put("registration", registration).put("request", request.toString())
    val input = JSONObject().put("event", event).put("selectedPubkey", user).put("destinations", relays)
      .put("hash", NativeOutboxPlan.signingHash(event, user))
    val raw = JSONObject().put("requestId", "one").put("event", input).put("requiredInboxes", JSONArray())
      .put("destinations", JSONArray().put(JSONObject().put("relay", address))).put("ownSource", "skipped").put("ancillary", JSONObject.NULL)
    return NativeOutboxPlan.capture(source.toString(), raw.toString())
  }
  private fun option(plan: NativeOutboxPlan = plan(), vault: String = "vault", revision: Long = 2) =
    plan.nearbyChoice(signing.admission(), vault, revision)
  private fun count() = JSONObject(checkNotNull(signing.status())).getInt("count")
  private fun restrictions() {
    project(direct = false)
    check(option() == null) // A one-member group cannot receive the permit.
    project(multiple = true)
    check(option() == null)
    project()
    check(runCatching { plan(fanout = true) }.isFailure)
    for (unsupported in listOf(event(""), event("é".repeat(2049)), event(label = "a".repeat(65)), event(label = "a b"),
      event().put("kind", 9), event().put("tags", JSONArray()), event().put("tags", JSONArray("""[["t","x","more"]]""")),
      event().put("tags", JSONArray("""[["t","x"],["p","y"]]""")))) check(option(plan(unsupported)) == null)
    check(option(plan(event("é".repeat(2048)))) != null)
  }
  private fun authorizeAndStop() {
    val first = plan()
    val offer = checkNotNull(option(first))
    check(!offer.automatic && offer.active() && signing.status() == null && first.disposition() == "once")
    check(runCatching { offer.sign { error("key unavailable") } }.isFailure && signing.status() == null)
    check(offer.sign { "signed" } == "signed" && first.disposition() == "session" && count() == 1)
    check(runCatching { offer.sign { "duplicate" } }.isFailure)
    val hash = NativeOutboxPlan.signingHash(event(), user)
    val response = JSONObject().put("type", "outbox.publish.result").put("id", "one").put("ok", true)
      .put("eventId", hash).put("relays", JSONObject().put(address, true))
    check(!first.acceptsReceipt(response.toString()))
    val signed = event().put("pubkey", user).put("sig","0".repeat(128)).put("id",hash)
    val sent = checkNotNull(first.reserve("primary", signed.toString(), address, 0).neighbor)
    check(routes.live(sent) && !first.acceptsReceipt(response.toString()))
    check(routes.confirm(sent) {})
    check(first.acceptsReceipt(response.toString()))
    check(!first.acceptsReceipt(response.put("event", event()).toString()))
    response.remove("event")
    project()
    signing.focus("other", false)
    check(option(plan(event("new text")))!!.automatic)
    check(!option(plan(event(label = "other")))!!.automatic)
    check(!option(vault = "new")!!.automatic && !option(revision = 3)!!.automatic)
    val pending = option()!!
    val queued = signing.admission()
    signing.stop()
    check(!routes.live(sent) && !pending.active() && first.disposition() == "revoked" && !first.acceptsReceipt(response.toString()))
    var signedAfterStop = false
    check(runCatching { pending.sign { signedAfterStop = true; "bad" } }.isFailure && !signedAfterStop)
    check(runCatching { plan().nearbyChoice(queued, "vault", 2) }.isFailure)
  }
  private fun limitsAndRevocations() {
    repeat(120) { index ->
      val next = option()!!
      check(next.automatic == (index > 0))
      next.sign { "ok" }
    }
    check(count() == 120 && !option()!!.automatic)
    option()!!.sign { "reviewed" }
    check(count() == 1)
    val stale = option()!!
    routes.remove(registration.toString(), address)
    project()
    check(!stale.active() && !option()!!.automatic)
    option()!!.sign { "ok" }
    signing.focus("document", false)
    signing.focus("document", true)
    check(!option()!!.automatic)
    option()!!.sign { "ok" }
    routes.currentPeer = { peer.copy(session = "reconnected") }
    check(signing.status() == null)
    routes.currentPeer = { peer }
    option()!!.sign { "ok" }
    project(owner = JSONObject(registration.toString()).put("version","f".repeat(64)))
    project()
    check(!option()!!.automatic)
    option()!!.sign { "ok" }
    check(runCatching { project(owner = JSONObject(registration.toString()).put("domains",JSONArray().put("neighbor"))) }.isFailure)
    project()
    check(signing.status() == null && !option()!!.automatic)
  }
  @JvmStatic fun main(args: Array<String>) {
    routes.currentPeer = { peer }
    signing.focus("document", true)
    try {
      restrictions()
      authorizeAndStop()
      limitsAndRevocations()
      println("Nearby Android session policy proof passed")
    } finally {
      signing.focus("document", false)
      routes.currentPeer = { null }
      routes.clear()
    }
  }
}
