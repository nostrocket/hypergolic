package org.nostrocket.hypergolic.host

import org.json.JSONObject

/** Permission comes only from the claimed native snapshot, never Expo arguments or a resource payload. */
internal object ResourceCapability {
  fun extendNeighbor(token: String, address: String, hash: String): Boolean {
    val snapshot = CapabilityTransport.leases.borrowedSnapshot(token) ?: return false
    if (!permitsNeighbor(snapshot, address, hash)) return false
    return CapabilityTransport.leases.extendNeighborResource(token, snapshot)
  }

  fun permitsNeighbor(snapshot: String, address: String, hash: String): Boolean = runCatching {
    val value = JSONObject(snapshot)
    val registration = value.getJSONObject("registration")
    val domains = registration.getJSONArray("domains")
    val grants = (0 until domains.length()).map { domains.getString(it) }
    if (registration.getString("fixture") != "published" || "resource" !in grants || "neighbor" !in grants) return false
    val request = JSONObject(value.getString("request"))
    fun matches(url: Any?) = url is String && NeighborResourceTarget.matches(url, address, hash)
    when (request.getString("type")) {
      "resource.bytes" -> matches(request.opt("url"))
      "resource.bytesMany" -> {
        val targets = request.optJSONArray("requests") ?: request.getJSONArray("urls")
        targets.length() in 1..8 && (0 until targets.length()).any {
          val item = targets.get(it)
          matches(if (item is JSONObject) item.opt("url") else item)
        }
      }
      else -> false
    }
  }.getOrDefault(false)

  fun admission(token: String, url: String): String? {
    val snapshot = CapabilityTransport.leases.borrowedSnapshot(token) ?: return null
    return try {
      val value = JSONObject(snapshot)
      val registration = value.getJSONObject("registration")
      val domains = registration.getJSONArray("domains")
      val request = JSONObject(value.getString("request"))
      val resource = (0 until domains.length()).any { domains.get(it) == "resource" } &&
        request.optString("type") in setOf("resource.bytes", "resource.bytesMany")
      if (!resource && !LegacyReadOnlyContext.permitsImage(snapshot, url)) return null
      registration.getString("generation").takeIf { CapabilityTransport.leases.isActive(token) }
    } catch (_: Exception) { null }
  }
}
