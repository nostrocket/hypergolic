package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

internal data class NeighborDelivery(val channel: String, val scope: String, val id: String) {
  init {
    require(NeighborRoutes.wireKey(channel) && NeighborRoutes.deliveryScope(scope) && id.matches(Regex("[0-9a-f]{64}")))
  }
  fun frame(type: String, payload: Any): String = JSONArray().put(type).put(channel).put(scope).put(payload).toString()
}

internal object NeighborBlePackets {
  private val requestId = Regex("[0-9a-f]{64}")
  private val inviteUri = Regex("""hypergolic:nearby/1#[0-9a-f]{64}\.[0-9a-f]{64}\.[1-9][0-9]{0,10}\.[A-Za-z0-9_-]+""")
  private val catalogControls = setOf("channels", "invite", "decision", "receipt", "content")

  fun control(raw: JSONObject): String {
    when (val type = raw.opt("type")) {
      "encounterClaim", "encounterResult" -> {
        val request = raw.opt("request")
        require(raw.length() == 3 && request is String && requestId.matches(request))
        if (type == "encounterClaim") {
          val invite = raw.opt("invite")
          require(invite is String && invite.length <= 1024 && inviteUri.matches(invite))
        } else {
          require(raw.opt("accepted") is Boolean)
        }
      }
      else -> require(type in catalogControls)
    }
    val frame = JSONArray().put("CONTROL").put(raw).toString()
    require(frame.toByteArray(Charsets.UTF_8).size <= 16384)
    return frame
  }
}

/** Only acknowledged inbound events can be forwarded. Always return the bytes captured
 * from the authenticated peer; the caller-supplied event cannot introduce new content. */
internal class NeighborVerifiedEvents {
  private data class Seen(val source: NeighborRoutes.Peer, val event: String, val expires: Long, val delivered: MutableSet<String>)
  private val seen = LinkedHashMap<NeighborDelivery, Seen>()
  fun remember(delivery: NeighborDelivery, source: NeighborRoutes.Peer, event: String, now: Long) {
    if (delivery.scope != "neighborhood" || source.encounterOnly) return
    val prior = seen[delivery]
    if (prior != null && prior.source.user == source.user && now < prior.expires) {
      if (prior.delivered.size < 64) prior.delivered.add(source.peerKey)
      return
    }
    if (seen.size >= 64 && delivery !in seen) seen.remove(seen.keys.first())
    seen[delivery] = Seen(source,event,now + 120_000, mutableSetOf(source.peerKey))
  }
  fun forPeer(delivery: NeighborDelivery, target: NeighborRoutes.Peer, provided: JSONObject, now: Long): JSONObject {
    val record = checkNotNull(seen[delivery])
    require(record.source.user == target.user && record.source.peerKey != target.peerKey && record.expires > now)
    val event = JSONObject(record.event)
    require(provided.get("id") == delivery.id && event.get("id") == delivery.id && provided.get("sig") == event.get("sig"))
    require(record.delivered.size < 64 && record.delivered.add(target.peerKey))
    return event
  }
  fun clear() = seen.clear()
}
