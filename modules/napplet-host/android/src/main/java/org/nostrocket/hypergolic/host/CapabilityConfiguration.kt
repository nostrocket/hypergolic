package org.nostrocket.hypergolic.host

import org.json.JSONObject

/** Trusted React Native configuration. No field is accepted from a napplet request. */
internal class CapabilityConfiguration(
  raw: String, generation: String, allowPublished: Boolean = false, expectedSnapshot: JSONObject? = null, expectedRoot: JSONObject? = null
) {
  val snapshot: String
  val sessionId: String
  val fixture: String
  val allowsUpload: Boolean
  val user: String
  val epoch: Long
  val allowsRelay: Boolean
  val publisher: String
  val appId: String
  val version: String
  val grantedDomains: List<String>
  val appData: String?
  val mediaProfile: String?
  val commonProfile: String?
  private val reviewedData: Boolean
  val cvmProfile: String?
  val legacyReadOnly: LegacyReadOnlyContext?
  init {
    require(raw.toByteArray(Charsets.UTF_8).size <= 8192)
    val value = JSONObject(raw)
    val optionalProfiles = setOf("dataAccessProfile", "fsProfile", "legacyReadOnly", "commonProfile", "cvmProfile", "resourceProfile", "mediaProfile", "appData")
    val names = setOf("sessionId", "epoch", "user", "publisher", "appId", "version", "instanceId", "fixture", "domains")
    val common = value.has("commonProfile")
    val cvm = value.has("cvmProfile")
    val tree = value.has("fsProfile")
    val hashtree=value.has("resourceProfile")
    val media=value.has("mediaProfile")
    val data=value.has("appData")
    val legacy=value.has("legacyReadOnly")
    val identityFields = setOfNotNull("snapshot".takeIf { expectedSnapshot != null }, "root".takeIf { expectedRoot != null })
    require(value.keys().asSequence().toSet() - optionalProfiles == names + identityFields)
    fun string(name: String): String = (value.get(name) as? String) ?: error("Invalid configuration")
    for (name in listOf("sessionId", "instanceId", "fixture")) require(string(name).matches(Regex("[A-Za-z0-9_-]{1,80}")))
    for (name in listOf("user", "publisher", "version")) require(string(name).matches(Regex("[0-9a-f]{64}")))
    require(string("appId").toByteArray(Charsets.UTF_8).size in 1..1024)
    val epoch = value.get("epoch")
    require((epoch is Int || epoch is Long) && (epoch as Number).toLong() in 0..9_007_199_254_740_991L)
    val domains = value.getJSONArray("domains")
    val granted = (0 until domains.length()).map { domains.get(it) as? String ?: error("Invalid domain") }
    require(granted.size == granted.toSet().size)
    fixture = string("fixture")
    val expected = when (fixture) {
      "keyboard-lab" -> setOf("keys")
      "catalog-lab" -> setOf("catalog", "intent")
      "ux-lab", "close-lab" -> setOf("theme")
      "napplet-discovery" -> setOf("relay", "resource", "theme", "link", "lists")
      "state-lab", "state-lab-peer", "state-lab-v1", "state-lab-peer-v1" -> setOf("identity", "storage", "theme")
      "approval-lab", "approval-lab-v1", "approval-lab-v2", "approval-lab-v3" -> setOf("identity", "relay", "theme")
      "upload-lab", "upload-queue-lab" -> setOf("upload", "theme")
      "resource-lab", "resource-lab-v1" -> setOf("resource", "link", "theme")
      "system-lab" -> setOf("storage", "system")
      "nap-support" -> setOf("link", "theme")
      "routing-lab", "routing-lab-peer", "routing-lab-v1", "routing-lab-peer-v1" -> setOf("intent", "inc", "notify", "config", "theme")
      "feed-lab-v1", "feed-lab-v2" -> setOf("identity", "outbox", "relay", "theme")
      "feed-lab" -> if ("outbox" in granted) setOf("identity", "outbox", "relay", "theme") else setOf("identity", "relay", "theme")
      "published" -> {
        require(allowPublished)
        require(PublishedCapabilityBinding.validDomains(granted))
        granted.toSet()
      }
      else -> error("Unknown bundled fixture")
    }
    if (fixture != "published") require(granted.toSet() == expected)
    user = string("user")
    this.epoch = (epoch as Number).toLong()
    allowsUpload = "upload" in granted
    allowsRelay = "relay" in granted
    grantedDomains = granted.sorted()
    reviewedData = value.has("dataAccessProfile")
    if (reviewedData) require(string("dataAccessProfile") == "reviewed-data-v1" && fixture == "published" &&
      granted.any { it in setOf("identity", "lists", "outbox", "relay") })
    if (tree) require(string("fsProfile") == "documents-tree-v1" && fixture == "published" && "fs" in granted)
    if (hashtree) require(string("resourceProfile") == "hashtree-read-v1" && fixture in setOf("published", "resource-lab") && "resource" in granted)
    mediaProfile = if(media) string("mediaProfile").also { require(it in setOf("finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1")&&fixture=="published"&&"media" in granted) } else null
    commonProfile = if(common) string("commonProfile").also { require(it=="social-v1"&&fixture=="published"&&granted.containsAll(listOf("common","identity"))&&granted.any { domain->domain=="relay"||domain=="outbox" }) } else null
    cvmProfile = if(cvm) string("cvmProfile").also { require((it == "free-foreground-v1" || it == "directory-free-v2") && fixture=="published"&&"cvm" in granted) } else null
    require(("cvm" in granted) == (cvmProfile != null))
    sessionId = string("sessionId")
    publisher = string("publisher")
    appId = string("appId")
    require(appId.startsWith(" 15129:") == (expectedRoot != null))
    if (expectedRoot != null) {
      require(expectedSnapshot == null && allowPublished && fixture == "published" && !data && !legacy)
      require(appId == " 15129:" + publisher && expectedRoot.opt("publisher") == publisher && expectedRoot.opt("kind") == 15129)
      val fields = setOf("kind", "publisher", "eventId", "title")
      val supplied = value.getJSONObject("root")
      require(expectedRoot.keys().asSequence().toSet() == fields && supplied.keys().asSequence().toSet() == fields &&
        fields.all { supplied.get(it) == expectedRoot.get(it) })
      value.put("root", expectedRoot)
    }
    require(appId.startsWith(" 5129:") == (expectedSnapshot != null))
    if (expectedSnapshot != null) {
      require(allowPublished && fixture == "published" && !data && !legacy)
      val supplied = value.getJSONObject("snapshot")
      val keys = expectedSnapshot.keys().asSequence().toSet()
      require(supplied.keys().asSequence().toSet() == keys && keys.all { supplied.get(it) == expectedSnapshot.get(it) })
      value.put("snapshot", expectedSnapshot)
    }
    version = string("version")
    legacyReadOnly = if(legacy) LegacyReadOnlyContext(value.getJSONObject("legacyReadOnly"), publisher, appId, version, fixture, grantedDomains) else null
    appData = if(data) NativeAppDataPolicy.capture(value.get("appData"),publisher,appId,fixture,grantedDomains) else null
    value.put("generation", generation)
    snapshot = value.toString()
  }
  fun allowsCommonSocial(type:String):Boolean=commonProfile=="social-v1"&&type in setOf("common.follow","common.unfollow","common.react","common.report")
  fun allowsRelayOperation(type: String): Boolean = when (type) {
    "relay.subscribe", "relay.publish" -> "relay" in grantedDomains
    "outbox.subscribe", "outbox.publish" -> "outbox" in grantedDomains
    NativeOutboxPlan.DIRECT_PUBLISH -> reviewedData && "relay" in grantedDomains
    NativeOutboxPlan.BOOKMARK_PUBLISH -> reviewedData && grantedDomains.containsAll(listOf("identity", "lists", "relay"))
    else -> false
  }

  fun allowsCvmDirectory(request: JSONObject): Boolean {
    val operation = request.optJSONObject("operation") ?: return false
    return cvmProfile == "directory-free-v2" && request.optString("type") == "cvm.directory" && request.keys().asSequence().toSet() == setOf("type", "id", "operation", "timeoutMs") &&
      operation.optString("type") in listOf("cvm.discover", "cvm.registry.list", "cvm.registry.describe", "cvm.registry.has")
  }

  fun request(message: String): String = JSONObject().put("registration", JSONObject(snapshot))
    .put("request", message).toString()
}
