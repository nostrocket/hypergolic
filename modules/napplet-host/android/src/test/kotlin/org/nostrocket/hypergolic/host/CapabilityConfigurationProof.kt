package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

object CapabilityConfigurationProof {
  private var assertions = 0
  private fun checkProof(value: Boolean) {
    assertions++
    check(value) { "Capability configuration proof assertion $assertions failed" }
  }
  private fun raw(fixture: String, domains: List<String>, extra: String? = null): String {
    val value = JSONObject()
      .put("sessionId", "session-A").put("epoch", 1)
      .put("user", "1".repeat(64)).put("publisher", "2".repeat(64))
      .put("appId", "test.napplet").put("version", "3".repeat(64))
      .put("instanceId", "instance-A").put("fixture", fixture)
      .put("domains", JSONArray(domains))
    if (extra != null) value.put(extra, true)
    return value.toString()
  }
  private fun denied(raw: String, published: Boolean = true) {
    checkProof(runCatching { CapabilityConfiguration(raw, "view-generation", published) }.isFailure)
  }

  private fun outboxQueryAuthority() {
    var elapsed = 1L
    var sequence = 0L
    val generation = "outbox-generation"
    val leases = CapabilityLeaseRegistry { elapsed }
    checkProof(leases.register(generation))
    fun issue(type: String, domains: List<String>): String {
      val snapshot = JSONObject()
        .put("registration", JSONObject().put("domains", JSONArray(domains)))
        .put("request", JSONObject().put("type", type).toString())
      return checkNotNull(leases.admit(generation, ++sequence, snapshot.toString()))
    }
    fun admitted(token: String) = OutboxQueryCapability.admits(leases, token)
    for ((type, domains) in listOf("relay.query" to listOf("outbox", "relay"),
        "outbox.delivery" to listOf("outbox"), "outbox.resolveRelays" to listOf("outbox"), "outbox.query" to listOf("relay"),
        "common.getProfile" to listOf("common"), "common.getProfile" to listOf("outbox"),
        "common.follows" to listOf("common", "outbox"))) {
      val token = issue(type, domains)
      checkProof(leases.take(token) != null && !admitted(token))
      checkProof(leases.finish(token))
    }
    val query = issue("outbox.query", listOf("outbox"))
    checkProof(!admitted(query) && leases.take(query) != null && admitted(query))
    checkProof(leases.take(query) == null)
    checkProof(leases.finish(query) && !admitted(query))
    val common = issue("common.getProfile", listOf("common", "outbox"))
    checkProof(!admitted(common) && leases.take(common) != null && admitted(common))
    checkProof(leases.finish(common) && !admitted(common))
    val event = issue("outbox.getEvent", listOf("outbox"))
    checkProof(leases.take(event) != null && admitted(event))
    elapsed += 25_000
    checkProof(!admitted(event))
    val old = issue("outbox.query", listOf("outbox"))
    checkProof(leases.take(old) != null && admitted(old))
    leases.setForeground(false)
    leases.setForeground(true)
    checkProof(!admitted(old))
    val revoked = issue("outbox.query", listOf("outbox"))
    checkProof(leases.take(revoked) != null && admitted(revoked))
    leases.revoke(generation)
    checkProof(leases.register(generation) && !admitted(revoked))
  }

  private fun snapshotConfiguration() {
    denied(JSONObject(raw("published", listOf("link"))).put("publishedOpen", true).toString())
    val event = "b".repeat(64)
    val metadata = JSONObject().put("kind", 5129).put("eventId", event).put("title", "Verified café")
    val expectedKey = " 5129:$event"
    val body = JSONObject(raw("published", listOf("inc", "resource")))
      .put("appId", expectedKey).put("snapshot", metadata)
    val rawConfig = body.toString()
    val config = CapabilityConfiguration(rawConfig, "snapshot-generation", true, metadata)
    val registration = JSONObject(config.snapshot)
    checkProof(registration.getString("generation") == "snapshot-generation")
    checkProof(registration.getString("appId") == expectedKey)
    checkProof(registration.getJSONObject("snapshot").getString("title") == "Verified café")
    checkProof(config.grantedDomains == listOf("inc", "resource"))
    denied(rawConfig)
    denied(JSONObject(rawConfig).apply { remove("snapshot") }.toString())
    for (name in listOf("appData", "legacyReadOnly", "publishedOpen")) {
      val attempted = JSONObject(rawConfig).put(name, true)
      checkProof(runCatching { CapabilityConfiguration(attempted.toString(), "view", true, metadata) }.isFailure)
    }
    for ((name, replacement) in listOf("title" to "Verified cafe\u0301", "eventId" to "c".repeat(64), "kind" to "5129", "extra" to true)) {
      val attempted = JSONObject(rawConfig)
      attempted.getJSONObject("snapshot").put(name, replacement)
      checkProof(runCatching { CapabilityConfiguration(attempted.toString(), "view", true, metadata) }.isFailure)
    }
    val disguised = JSONObject(rawConfig).put("appId", expectedKey.trim())
    checkProof(runCatching { CapabilityConfiguration(disguised.toString(), "view", true, metadata) }.isFailure)
  }

  @JvmStatic fun main(args: Array<String>) {
    snapshotConfiguration()
    outboxQueryAuthority()
    val old = CapabilityConfiguration(raw("ux-lab", listOf("theme")), "old-generation")
    checkProof(old.fixture == "ux-lab" && old.grantedDomains == listOf("theme"))
    checkProof(old.snapshot.contains("old-generation"))
    checkProof(CapabilityConfiguration(raw("feed-lab", listOf("identity", "relay", "theme")), "feed-generation").grantedDomains.size == 3)
    checkProof(CapabilityConfiguration(raw("feed-lab", listOf("identity", "outbox", "relay", "theme")), "outbox-generation").grantedDomains.size == 4)
    checkProof(CapabilityConfiguration(raw("nap-support", listOf("link", "theme")), "support-generation").grantedDomains == listOf("link", "theme"))
    val archive = CapabilityConfiguration(raw("approval-lab-v1", listOf("identity", "relay", "theme")), "archive-generation")
    checkProof(archive.fixture == "approval-lab-v1" && archive.allowsRelay)
    checkProof(archive.grantedDomains == listOf("identity", "relay", "theme"))
    denied(raw("approval-lab-v1", listOf("identity", "theme")))
    denied(raw("approval-lab-v1", listOf("identity", "relay", "theme", "storage")))
    denied(raw("approval-lab-v1", listOf("identity", "relay", "theme", "relay")))
    val archive2 = CapabilityConfiguration(raw("approval-lab-v2", listOf("identity", "relay", "theme")), "archive2-generation")
    checkProof(archive2.fixture == "approval-lab-v2" && archive2.allowsRelay)
    checkProof(archive2.grantedDomains == listOf("identity", "relay", "theme"))
    denied(raw("approval-lab-v2", listOf("identity", "theme")))
    denied(raw("approval-lab-v2", listOf("identity", "relay", "theme", "storage")))
    denied(raw("approval-lab-v2", listOf("identity", "relay", "theme", "relay")))
    for (fixture in listOf("routing-lab-v1", "routing-lab-peer-v1")) {
      val domains = listOf("intent", "inc", "notify", "config", "theme")
      val restored = CapabilityConfiguration(raw(fixture, domains), "generation")
      checkProof(restored.fixture == fixture)
      denied(raw(fixture, domains + "relay"))
    }
    for (fixture in listOf("feed-lab-v1", "feed-lab-v2")) {
      val domains = listOf("identity", "outbox", "relay", "theme")
      val archivedFeed = CapabilityConfiguration(raw(fixture, domains), "feed-archive-generation")
      checkProof(archivedFeed.fixture == fixture && archivedFeed.grantedDomains == domains)
      denied(raw(fixture, domains - "outbox"))
      denied(raw(fixture, domains + "storage"))
      denied(raw(fixture, domains + "relay"))
    }
    denied(raw("feed-lab-v3", listOf("identity", "outbox", "relay", "theme")))
    val archive3 = CapabilityConfiguration(raw("approval-lab-v3", listOf("identity", "relay", "theme")), "archive3-generation")
    checkProof(archive3.fixture == "approval-lab-v3" && archive3.allowsRelay)
    checkProof(archive3.grantedDomains == listOf("identity", "relay", "theme"))
    denied(raw("approval-lab-v3", listOf("identity", "theme")))
    denied(raw("approval-lab-v3", listOf("identity", "relay", "theme", "storage")))
    denied(raw("approval-lab-v3", listOf("identity", "relay", "theme", "relay")))
    denied(raw("approval-lab-v4", listOf("identity", "relay", "theme")))
    denied(raw("nap-support", listOf("link", "theme", "fs")))
    denied(raw("feed-lab", listOf("identity", "outbox", "theme")))
    val outbox = CapabilityConfiguration(raw("published", listOf("outbox", "relay")), "outbox-generation", true)
    checkProof(outbox.grantedDomains == listOf("outbox", "relay") && outbox.allowsRelay)
    checkProof(outbox.snapshot.contains("outbox-generation"))
    val noRelay = CapabilityConfiguration(raw("published", listOf("outbox")), "outbox-only", true)
    checkProof(!noRelay.allowsRelay && noRelay.grantedDomains == listOf("outbox"))
    val mixed = listOf("intent", "keys", "media", "outbox")
    val mixedConfig = CapabilityConfiguration(raw("published", mixed), "mixed-generation", true)
    checkProof(!mixedConfig.allowsRelay && mixedConfig.grantedDomains == mixed)
    val gamepad = CapabilityConfiguration(raw("published", listOf("gamepad")), "gamepad-only", true)
    val rootPublisher = "2".repeat(64)
    val root = JSONObject().put("kind",15129).put("publisher",rootPublisher).put("eventId","a".repeat(64)).put("title","Root")
    val rootInput = JSONObject(raw("published", listOf("theme"))).put("appId"," 15129:" + rootPublisher).put("root",root)
    checkProof(CapabilityConfiguration(rootInput.toString(), "root-view", true, expectedRoot = root).publisher == rootPublisher)
    denied(rootInput.toString())
    val changedRoot = JSONObject(root.toString()).put("eventId","b".repeat(64))
    checkProof(runCatching { CapabilityConfiguration(rootInput.toString(), "root-view", true, expectedRoot = changedRoot) }.isFailure)
    checkProof(gamepad.grantedDomains == listOf("gamepad") && !gamepad.allowsRelay)
    val games = CapabilityConfiguration(raw("published", mixed + "gamepad"), "mixed-gamepad", true)
    checkProof(games.grantedDomains == (mixed + "gamepad").sorted())
    denied(raw("published", listOf("gamepad", "gamepad")))
    denied(raw("published", listOf("outbox", "outbox", "relay")))
    denied(raw("published", listOf("outbox", "relay")), published = false)
    val published = CapabilityConfiguration(raw("published", listOf("identity", "storage", "theme", "relay")),
      "published-generation", allowPublished = true)
    checkProof(published.fixture == "published" && published.grantedDomains.size == 4)
    checkProof(published.grantedDomains == listOf("identity", "relay", "storage", "theme"))
    checkProof(published.sessionId == "session-A" && published.publisher == "2".repeat(64))
    checkProof(published.appId == "test.napplet" && published.version == "3".repeat(64))
    checkProof(published.allowsRelay && published.snapshot.contains("published-generation"))
    checkProof(CapabilityConfiguration(raw("published", emptyList()), "empty-domains", true).grantedDomains.isEmpty())
    checkProof(CapabilityConfiguration(raw("published", listOf("theme")), "theme-only", true).grantedDomains == listOf("theme"))

    val uploads = CapabilityConfiguration(raw("published", listOf("resource", "upload")), "upload-generation", true)
    checkProof(uploads.grantedDomains == listOf("resource", "upload") && uploads.allowsUpload)
    checkProof(CapabilityConfiguration(raw("published", listOf("identity", "storage", "theme", "relay", "resource", "upload")), "all-domains", true).grantedDomains.size == 6)
    denied(raw("published", listOf("upload", "upload")))
    denied(raw("published", listOf("theme")), published = false)
    denied(raw("published", listOf("theme", "theme")))
    denied(raw("published", listOf("unknown")))
    denied(raw("published", listOf("identity", "storage", "theme", "relay", "identity")))
    denied(raw("ux-lab", listOf("identity", "theme")))
    denied(raw("published", listOf("theme"), extra = "untrusted"))
    denied("{" + " ".repeat(8200) + "}")
    val finiteMedia = CapabilityConfiguration(raw("published", listOf("media")), "finite-generation", true)
    checkProof(finiteMedia.mediaProfile == null)
    val liveRaw = JSONObject(raw("published", listOf("media"))).put("mediaProfile", "finite-live-mp3-v1").toString()
    val live = CapabilityConfiguration(liveRaw, "live-generation", true)
    checkProof(live.mediaProfile == "finite-live-mp3-v1")
    checkProof(JSONObject(live.snapshot).get("mediaProfile") == "finite-live-mp3-v1")
    for (invalid in listOf(true, 1, "finite-video-v1", JSONObject.NULL, JSONArray())) {
      denied(JSONObject(raw("published", listOf("media"))).put("mediaProfile", invalid).toString())
    }
    denied(JSONObject(raw("published", listOf("theme"))).put("mediaProfile", "finite-live-mp3-v1").toString())
    denied(JSONObject(raw("ux-lab", listOf("theme"))).put("mediaProfile", "finite-live-mp3-v1").toString())
    val combinedRaw = JSONObject(raw("published", listOf("common", "identity", "outbox", "cvm", "media")))
      .put("commonProfile", "social-v1").put("cvmProfile", "free-foreground-v1").put("mediaProfile", "finite-live-mp3-v1")
    val combined = CapabilityConfiguration(combinedRaw.toString(), "combined-generation", true)
    checkProof(combined.commonProfile == "social-v1" && combined.cvmProfile == "free-foreground-v1" && combined.mediaProfile == "finite-live-mp3-v1")
    val combinedSnapshot = JSONObject(combined.snapshot)
    checkProof(listOf("commonProfile", "cvmProfile", "mediaProfile").all { combinedSnapshot.getString(it) == combinedRaw.getString(it) })
    val directory = JSONObject(combinedRaw.toString()).put("cvmProfile", "directory-free-v2")
    val directoryConfig = CapabilityConfiguration(directory.toString(), "directory-generation", true)
    checkProof(directoryConfig.cvmProfile == "directory-free-v2")
    val read = JSONObject().put("type", "cvm.directory").put("id", "carrier").put("timeoutMs", 100)
      .put("operation", JSONObject().put("type", "cvm.discover"))
    checkProof(directoryConfig.allowsCvmDirectory(read))
    checkProof(!combined.allowsCvmDirectory(read))
    read.getJSONObject("operation").put("type", "cvm.registry.call")
    checkProof(!directoryConfig.allowsCvmDirectory(read))
    denied(JSONObject(raw("published", listOf("theme"))).put("cvmProfile", "directory-free-v2").toString())
    combinedRaw.remove("mediaProfile")
    val oldCombined = CapabilityConfiguration(combinedRaw.toString(), "old-combined-generation", true)
    checkProof(oldCombined.mediaProfile == null && oldCombined.commonProfile == "social-v1" && oldCombined.cvmProfile == "free-foreground-v1")
    println("{\"status\":\"passed\",\"assertions\":$assertions}")
  }
}
