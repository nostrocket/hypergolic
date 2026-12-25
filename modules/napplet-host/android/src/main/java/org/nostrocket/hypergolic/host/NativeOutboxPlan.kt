package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Immutable app-only review capture. App Schnorr verification is still mandatory. */
internal class NativeOutboxPlan private constructor(
  val requestId: String, private val template: String, private val identity: String,
  private val hash: String, val destinations: List<String>, private val neighbor: NeighborRoutes.Lease?, private val bookmarks: Boolean, private val direct: Boolean
) {
  internal fun conversationName(): String? = neighbor?.let(NeighborRoutes::conversationName)
  fun nearbyChoice(admission: Any, vault: String, revision: Long) = neighbor?.let {
    NearbySessionSigning.choice(it, JSONObject(template), admission, vault, revision)
  }
  fun disposition(): String = when {
    neighbor?.permit == null -> "once"
    NeighborRoutes.live(neighbor) -> "session"
    else -> "revoked"
  }
  fun acceptsReceipt(response: String?): Boolean = when (disposition()) {
    "once" -> true
    "revoked" -> false
    else -> runCatching {
      val receipt = JSONObject(requireNotNull(response))
      val keys = receipt.keys().asSequence().toSet()
      val relays = receipt.getJSONObject("relays")
      val fields = setOf("type", "id", "ok", "relays", "eventId")
      if (receipt.get("ok") == true) {
        neighbor?.acknowledged == true && keys == fields && receipt.get("eventId") == hash &&
          relays.length() == 1 && relays.get(destinations.single()) == true
      } else {
        keys.all { it in fields || it == "error" } && (!receipt.has("eventId") || receipt.get("eventId") == hash) &&
          (relays.length() == 0 || relays.length() == 1 && relays.get(destinations.single()) == false)
      }
    }.getOrDefault(false)
  }
  private val consumed = mutableSetOf<String>()
  private var primary: String? = null
  private var deadline: Long? = null
  fun reserve(group: String, wire: String, relay: String, now: Long): Send {
    require(relay in destinations && group == "primary")
    require(UploadJsonBounds.accepts(wire, NativeApprovalAuthority.MAX_BYTES))
    require(neighbor == null || NeighborRoutes.live(neighbor))
    val event = JSONObject(wire)
    val signed = signed(event, identity, bookmarks, direct)
    require(unsigned(event, bookmarks = bookmarks, direct = direct) == template && event.getString("id") == hash)
    require(primary == null || primary == signed)
    require(consumed.add(relay)) { "Publication destination already consumed" }
    primary = signed
    if (deadline == null) deadline = now + 15_000
    return Send(relay, hash, "[\"EVENT\",$signed]", deadline!!,neighbor)
  }
  internal fun matchesSigning(event: JSONObject,user: String,relays: List<String>,eventId: String): Boolean =
    identity==user && template==unsigned(event,true,bookmarks,direct) && destinations==relays && hash==eventId && (neighbor==null || NeighborRoutes.live(neighbor))
  class Send(val relay: String, val eventId: String, val frame: String, val deadline: Long,val neighbor:NeighborRoutes.Lease?) {
    @Volatile var attempted = false
  }
  companion object {
    const val BOOKMARK_PUBLISH = "lists.publishBookmarks"
    const val DIRECT_PUBLISH = "relay.publishDirect"
    fun validateDestinations(registration:JSONObject,request:JSONObject,destinations:List<String>,template:String): NeighborRoutes.Lease? {
      require(!Regex("neighborhood://[0-9a-f]{64}",RegexOption.IGNORE_CASE).containsMatchIn(template))
      val options=request.optJSONObject("options")
      val raw=options?.optJSONArray("relays")
      val requested=raw?.let(::strings) ?: emptyList()
      if ((destinations + requested).none { it.startsWith("neighborhood:",ignoreCase=true) }) {
        destinations.forEach { PublishedRelayWssQuery.parseUrl(transportUrl(it)) }
        return null
      }
      require(request.getString("type")=="outbox.publish" && request.keys().asSequence().toSet()==setOf("type","id","event","options"))
      val grants=strings(registration.getJSONArray("domains"))
      require(registration.optString("fixture")=="published" && "neighbor" in grants && "outbox" in grants)
      require(options!=null && options.get("toOutbox")==false)
      require(options.keys().asSequence().all { it in setOf("relays", "toOutbox", "toInboxes") })
      require(!options.has("toInboxes") || options.getJSONArray("toInboxes").length()==0)
      require(requested.size == 1 && destinations == requested)
      return NeighborRoutes.capture(registration, requested.single())
    }
    fun redelivery(raw: String, user: String, relays: List<String>, deadline: Long): Map<String, Send> {
      require(UploadJsonBounds.accepts(raw, PublishedRelayWebSocketClientFrames.MAX_TEXT_BYTES))
      require(!raw.contains("neighborhood:", ignoreCase = true) && relays.size in 1..16 && relays.toSet().size == relays.size)
      val event = JSONObject(raw)
      require(event.getInt("kind") !in setOf(22242, 24242, 27235))
      val frame = "[\"EVENT\"," + signed(event, user) + "]"
      require(frame.toByteArray(Charsets.UTF_8).size <= PublishedRelayWebSocketClientFrames.MAX_TEXT_BYTES)
      return relays.associateWith { relay ->
        PublishedRelayWssQuery.parseUrl(transportUrl(relay))
        Send(relay, event.getString("id"), frame, deadline, null)
      }
    }
    fun sharedUpdate(raw: String): JSONObject {
      require(UploadJsonBounds.accepts(raw, 32_000) && !raw.contains("neighborhood:", ignoreCase=true))
      val event = JSONObject(raw)
      val author = event.get("pubkey") as String
      require(author.matches(Regex("[0-9a-f]{64}")) && event.get("kind") == 35129)
      val captured = signed(event, author)
      require(!captured.contains("neighborhood:", ignoreCase=true))
      return JSONObject(captured)
    }
    internal fun signingTemplate(event: JSONObject, bookmarks: Boolean = false, direct: Boolean = false): String = unsigned(event,true,bookmarks,direct)
    internal fun signingHash(event: JSONObject,user: String): String = eventHash(event,user)
    fun transportUrl(relay: String): String = if (java.net.URI(relay).rawPath == "/") relay.dropLast(1) else relay
    fun capture(snapshot: String, raw: String): NativeOutboxPlan = captureCaptured(snapshot,raw,null)
    internal fun captureCommon(snapshot:String,raw:String,derived:JSONObject):NativeOutboxPlan = captureCaptured(snapshot,raw,derived)
    private fun captureCaptured(snapshot:String,raw:String,derived:JSONObject?):NativeOutboxPlan {
      require(UploadJsonBounds.accepts(raw, NativeApprovalAuthority.MAX_BYTES))
      val envelope = JSONObject(snapshot)
      val registration = envelope.getJSONObject("registration")
      val request = JSONObject(envelope.getString("request"))
      val identity = registration.getString("user")
      require(identity.matches(Regex("[0-9a-f]{64}")))
      val domains = strings(registration.getJSONArray("domains"))
      val type = request.getString("type")
      val bookmarks = derived == null && type == BOOKMARK_PUBLISH && domains.containsAll(listOf("identity", "lists", "relay"))
      val direct = derived == null && type == DIRECT_PUBLISH && "relay" in domains && registration.optString("fixture") == "published"
      require(if (derived == null) (bookmarks || direct || "outbox" in domains && type == "outbox.publish" || "relay" in domains && type == "relay.publish")
        else NativeCommonPlan.granted(registration) && type in NativeCommonPlan.operations)
      val plan = JSONObject(raw)
      fields(plan, setOf("requestId", "event", "destinations", "requiredInboxes", "ownSource", "ancillary"))
      require(plan.isNull("ancillary"))
      val event = plan.getJSONObject("event")
      fields(event, setOf("event", "selectedPubkey", "destinations", "hash"))
      require(plan.getString("requestId") == request.getString("id") && event.getString("selectedPubkey") == identity)
      val original = derived ?: request.getJSONObject("event")
      val template = unsigned(original, true, bookmarks, direct)
      require(unsigned(event.getJSONObject("event"), true, bookmarks, direct) == template)
      val kind = original.getInt("kind")
      require(kind != 22242 && kind != 24242 && kind != 27235)
      val hash = eventHash(event.getJSONObject("event"), identity)
      require(event.getString("hash") == hash)
      val dummy = JSONObject(template).put("id", hash).put("pubkey", identity).put("sig", "0".repeat(128))
      val frameLimit = if (derived != null && kind == 3 && type in setOf("common.follow", "common.unfollow"))
        PublishedRelayWebSocketClientFrames.MAX_FOLLOW_BYTES else PublishedRelayWebSocketClientFrames.MAX_TEXT_BYTES
      require(("[\"EVENT\"," + signed(dummy, identity, bookmarks, direct) + "]").toByteArray(Charsets.UTF_8).size <= frameLimit)
      val destinations = strings(event.getJSONArray("destinations"))
      require(destinations.size in 1..16 && destinations.toSet().size == destinations.size)
      val neighbor=validateDestinations(registration,request,destinations,template)
      if(neighbor!=null) require(derived==null && plan.getJSONArray("requiredInboxes").length()==0 && plan.getString("ownSource")=="skipped")
      val reviewed = plan.getJSONArray("destinations")
      require(reviewed.length() == destinations.size)
      for (index in destinations.indices) require(reviewed.getJSONObject(index).getString("relay") == destinations[index])
      require(strings(plan.getJSONArray("requiredInboxes")).all { it in destinations })
      if (type == "relay.publish" || bookmarks || direct) {
        fields(request, setOf("type", "id", "event"))
        require(plan.getJSONArray("requiredInboxes").length() == 0)
      }
      if (NativeAppDataPolicy.claims(request)) {
        NativeAppDataPolicy.validatePublication(registration, request, destinations)
      }
      val options = request.optJSONObject("options")
      val skipped = options?.opt("toOutbox") == false
      require(!skipped || plan.getString("ownSource") == "skipped")
      return NativeOutboxPlan(plan.getString("requestId"), template, identity, hash, destinations.toList(), neighbor, bookmarks, direct)
    }
    private fun fields(value: JSONObject, expected: Set<String>) { require(value.keys().asSequence().toSet() == expected) }
    private fun string(value: JSONObject, key: String): String = value.get(key) as? String ?: error("Invalid string")
    private fun integer(value: Any, max: Long): Long {
      require(value is Int || value is Long)
      return (value as Number).toLong().also { require(it in 0..max) }
    }
    private fun strings(value: JSONArray): List<String> = (0 until value.length()).map { value.get(it) as? String ?: error("Invalid string") }
    private fun tags(value: JSONArray): String = (0 until value.length()).joinToString(",", "[", "]") {
      val row = strings(value.getJSONArray(it)); require(row.isNotEmpty()); row.joinToString(",", "[", "]", transform = ::quote)
    }
    private val nip04Envelope = Regex("""[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]{22}==""")
    private val nip44Envelope = Regex("""A[g-v][A-Za-z0-9+/]*={0,2}""")
    private fun unsigned(value: JSONObject, strict: Boolean = false, bookmarks: Boolean = false, direct: Boolean = false): String {
      if (strict) fields(value, setOf("kind", "created_at", "tags", "content"))
      val kind = integer(value.get("kind"), 65535); val created = integer(value.get("created_at"), 9_007_199_254_740_991L)
      val content = string(value, "content")
      val legacy = nip04Envelope.matches(content)
      val encrypted = content.length >= 132 && content.length % 4 == 0 && nip44Envelope.matches(content)
      require(when {
        direct -> {
          val rows = value.getJSONArray("tags")
          require(rows.length() == 1)
          val recipient = strings(rows.getJSONArray(0))
          kind == 4L && content.length <= 23_000 && (encrypted || legacy) &&
            recipient.size == 2 && recipient[0] == "p" && recipient[1].matches(Regex("[0-9a-f]{64}"))
        }
        bookmarks -> (kind == 10003L && encrypted) ||
          (kind in setOf(10000L, 30000L, 39089L) && (content.isEmpty() || encrypted))
        else -> kind !in setOf(4L, 13L, 1059L) && !encrypted && !legacy
      })
      return "{\"kind\":$kind,\"content\":${quote(content)},\"tags\":${tags(value.getJSONArray("tags"))},\"created_at\":$created}"
    }
    private fun eventHash(value: JSONObject, identity: String): String {
      val canonical = "[0,${quote(identity)},${integer(value.get("created_at"), 9_007_199_254_740_991L)},${integer(value.get("kind"), 65535)},${tags(value.getJSONArray("tags"))},${quote(string(value, "content"))}]"
      return MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }
    }
    private fun signed(value: JSONObject, identity: String, bookmarks: Boolean = false, direct: Boolean = false): String {
      fields(value, setOf("id", "pubkey", "created_at", "kind", "tags", "content", "sig"))
      require(string(value, "pubkey") == identity && string(value, "sig").matches(Regex("[0-9a-f]{128}")))
      val hash = eventHash(value, identity); require(string(value, "id") == hash)
      val event = JSONObject(unsigned(value, bookmarks = bookmarks, direct = direct))
      return "{\"id\":${quote(hash)},\"pubkey\":${quote(identity)},\"created_at\":${event.getLong("created_at")},\"kind\":${event.getInt("kind")},\"tags\":${tags(event.getJSONArray("tags"))},\"content\":${quote(event.getString("content"))},\"sig\":${quote(string(value, "sig"))}}"
    }
    private fun quote(value: String): String = NativeCanonicalJSON.quote(value)
  }
}
