package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

internal object IdentityListAccess {
  data class Ticket(val owner: IdentityListAccessRegistry.Owner, val epoch: Long)
  fun replace(raw: String) {
    try {
      require(UploadJsonBounds.accepts(raw, 140000))
      val rows = JSONArray(raw)
      require(rows.length() <= 64)
      val owners = (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        require(row.keys().asSequence().toSet() - setOf("scope", "version", "card") == setOf("user", "publisher", "appId"))
        fun optional(name: String) = if (row.has(name)) row.get(name) as String else null
        IdentityListAccessRegistry.Owner(row.get("user") as String, row.get("publisher") as String, row.get("appId") as String,
          optional("scope"), optional("version"), optional("card"))
      }
      IdentityListAccessRegistry.INSTANCE.replace(owners)
    } catch (error: Exception) {IdentityListAccessRegistry.INSTANCE.clear(); throw error}
  }
  fun capture(snapshot: String): Ticket? {
    val data = UploadWire.objectValue(snapshot, CapabilityLeaseRegistry.MAX_BYTES)
    val request = UploadWire.objectValue(data.getString("request"), CapabilityLeaseRegistry.MAX_BYTES, maximumDepth = 40)
    require(request.optString("type") == "routing.call" || UploadJsonBounds.accepts(data.getString("request"), CapabilityLeaseRegistry.MAX_BYTES))
    val scope = when (request.optString("type")) {
      "identity.getMutes", "identity.getList" -> null
      "identity.getZaps" -> "zaps"
      "identity.getBlocked" -> "blocks"
      "relay.queryDirect" -> "relay-direct"
      "relay.subscribe" -> if (request.opt("direct") == true) "relay-direct" else return null
      else -> return null
    }
    val owner = data.getJSONObject("registration")
    val messages = scope == "relay-direct"
    return Ticket(IdentityListAccessRegistry.Owner(owner.getString("user"), owner.getString("publisher"), owner.getString("appId"), scope,
      if (messages) owner.getString("version") else null, if (messages) owner.getString("sessionId") else null),
      IdentityListAccessRegistry.INSTANCE.capture())
  }
  fun permits(ticket: Ticket?): Boolean = ticket == null || IdentityListAccessRegistry.INSTANCE.permits(ticket.owner, ticket.epoch)
}
