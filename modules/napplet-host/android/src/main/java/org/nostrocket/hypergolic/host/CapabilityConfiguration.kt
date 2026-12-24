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
    require(raw.toByteArray(Charsets.UTF_8).size <= CapabilityDefinition.CONFIGURATION_BYTES)
    val value = JSONObject(raw)
    val names = setOf("sessionId", "epoch", "user", "publisher", "appId", "version", "instanceId", "fixture", "domains")
    val profiles = CapabilityDefinition.PROFILES.keys.filter { value.has(it) }
    val data=value.has("appData")
    val legacy=value.has("legacyReadOnly")
    val identityFields = setOfNotNull("snapshot".takeIf { expectedSnapshot != null }, "root".takeIf { expectedRoot != null })
    require(value.keys().asSequence().toSet() - profiles.toSet() - setOf("legacyReadOnly", "appData") == names + identityFields)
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
    if (fixture == "published") {
      require(allowPublished)
      require(PublishedCapabilityBinding.validDomains(granted))
    } else require(granted.toSet() == CapabilityDefinition.FIXTURES[fixture])
    user = string("user")
    this.epoch = (epoch as Number).toLong()
    allowsUpload = "upload" in granted
    allowsRelay = "relay" in granted
    grantedDomains = granted.sorted()
    for (name in profiles) require(PublishedCapabilityBinding.validProfile(name, string(name), fixture, granted))
    require(PublishedCapabilityBinding.hasRequiredProfiles(granted, profiles))
    fun profile(name: String): String? = if (name in profiles) string(name) else null
    reviewedData = "dataAccessProfile" in profiles
    mediaProfile = profile("mediaProfile")
    commonProfile = profile("commonProfile")
    cvmProfile = profile("cvmProfile")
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
