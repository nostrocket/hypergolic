package org.nostrocket.hypergolic.host

import org.json.JSONArray
import org.json.JSONObject

internal val PublishedArtifactRegistry.PublicationIdentity.wireField: String
  get() = if (rootPublisher == null) "snapshot" else "root"

internal fun PublishedArtifactRegistry.PublicationIdentity.toWire(): JSONObject =
  JSONObject().put("kind", if (rootPublisher == null) 5129 else 15129).put("eventId", eventId).put("title", title)
    .apply { rootPublisher?.let { put("publisher", it) } }

internal fun parseRootMetadata(fields: JSONObject): PublishedArtifactRegistry.Root? {
  if (fields.keys().asSequence().toSet() != setOf("kind", "publisher", "eventId", "title") || fields.opt("kind") != 15129) return null
  return PublishedArtifactRegistry.Root.create(fields.opt("publisher") as? String, fields.opt("eventId") as? String, fields.opt("title") as? String)
}

internal fun publicationIdentity(fields: JSONObject): PublishedArtifactRegistry.PublicationIdentity? = when {
  fields.has("root") -> {
    require(!fields.has("snapshot"))
    requireNotNull(parseRootMetadata(fields.getJSONObject("root")))
  }
  fields.has("snapshot") -> requireNotNull(parseSnapshotMetadata(fields.getJSONObject("snapshot")))
  else -> null
}

internal fun parseSnapshotMetadata(fields: JSONObject): PublishedArtifactRegistry.Snapshot? {
  if (fields.keys().asSequence().toSet() != setOf("kind", "eventId", "title") || fields.get("kind") != 5129) return null
  return PublishedArtifactRegistry.Snapshot.create(
    fields.get("eventId") as? String ?: return null, fields.get("title") as? String ?: return null)
}

internal fun signingRequester(registration: JSONObject): String {
  val publisher = registration.getString("publisher")
  val app = registration.getString("appId")
  val identity = publicationIdentity(registration)
  val label = if (identity != null) {
    require(identity.appKey() == app && (identity.rootPublisher == null || identity.rootPublisher == publisher))
    identity.requester(publisher)
  } else {
    require(!app.startsWith(" 5129:") && !app.startsWith(" 15129:"))
    "Napplet: ${LinkUrl.displayIdentity(app)}\nPublisher: $publisher"
  }
  return "$label\nVersion: ${registration.getString("version")}"
}

/** First immutable source/destination capture. This is correlation metadata, never user consent. */
internal class NativeApprovalSigningData private constructor(val source: String,val user: String,val template: String,
  val requester: String,val destinations: List<String>,val eventId: String, private val outbox: NativeOutboxPlan?) {
  fun conversationScope(): String? {
    val room = outbox?.conversationName() ?: return null
    val registration = JSONObject(source).getJSONObject("registration")
    val event = JSONObject(template)
    return conversationEventScope(registration, event, destinations.single(), room)
  }
  fun unsigned(): String=JSONObject(template).put("pubkey",user).toString()
  companion object {
    fun capture(source: String,raw: String,plan: Any?): NativeApprovalSigningData {
      require(UploadJsonBounds.accepts(raw,NativeApprovalAuthority.MAX_BYTES+4096))
      val original=JSONObject(source);val registration=original.getJSONObject("registration");val request=JSONObject(original.getString("request"))
      val user=registration.getString("user");require(user.matches(Regex("[0-9a-f]{64}")))
      val type = request.getString("type")
      val bookmarks = type == NativeOutboxPlan.BOOKMARK_PUBLISH
      val direct = type == NativeOutboxPlan.DIRECT_PUBLISH
      val common = type in NativeCommonPlan.operations
      val grant = when (type) {
        "relay.publish", NativeOutboxPlan.BOOKMARK_PUBLISH, NativeOutboxPlan.DIRECT_PUBLISH -> "relay"
        "outbox.publish" -> "outbox"
        else -> if (common) "common" else error("Invalid publication")
      }
      val domains = registration.getJSONArray("domains")
      require((0 until domains.length()).any { domains.getString(it) == grant })
      val snapshot=JSONObject(raw);require(snapshot.keys().asSequence().toSet()==setOf("event","selectedPubkey","destinations","hash"))
      require(snapshot.getString("selectedPubkey")==user)
      val event=snapshot.getJSONObject("event");val expectedEvent = if(common) {
        require(NativeCommonPlan.granted(registration) && plan is NativeCommonPlan);plan.template ?: error("No-op cannot sign")
      } else request.getJSONObject("event")
      val template=NativeOutboxPlan.signingTemplate(expectedEvent, bookmarks, direct)
      require(NativeOutboxPlan.signingTemplate(event, bookmarks, direct)==template)
      require(event.getInt("kind") !in setOf(22242, 24242, 27235))
      val eventId=NativeOutboxPlan.signingHash(event,user);require(snapshot.getString("hash")==eventId)
      val rows=snapshot.getJSONArray("destinations");require(rows.length() in 1..16)
      val destinations=(0 until rows.length()).map { rows.get(it) as? String ?: error("Invalid destination") }
      require(destinations.distinct().size==destinations.size)
      NativeOutboxPlan.validateDestinations(registration,request,destinations,template)
      if(common)require(plan is NativeCommonPlan && plan.matches(event,user,destinations,eventId))
      if(bookmarks || direct || type=="outbox.publish" || NativeAppDataPolicy.claims(request))require(plan is NativeOutboxPlan && plan.matchesSigning(event,user,destinations,eventId))
      val requester = signingRequester(registration) + "\nSession: ${registration.getString("sessionId")}\nEpoch: ${registration.getLong("epoch")}"
      return NativeApprovalSigningData(source,user,template,requester,destinations.toList(),eventId, if (type == "outbox.publish") plan as? NativeOutboxPlan else null)
    }
  }
}

internal fun conversationEventScope(registration: JSONObject, event: JSONObject, address: String, room: String): String? {
  val kind = event.getInt("kind")
  if (kind != 1 && kind != 9 || event.getString("content").toByteArray(Charsets.UTF_8).size !in 1..4096) return null
  val tags = event.getJSONArray("tags")
  if (tags.length() > 16) return null
  var group = ""
  var hasLabel = false
  for (i in 0 until tags.length()) {
    val tag = tags.optJSONArray(i) ?: return null
    if (tag.length() != 2) return null
    val value = tag.opt(1) as? String ?: return null
    when (tag.opt(0)) {
      "t" -> if (!value.matches(Regex("[A-Za-z0-9_-]{1,64}"))) return null
      "n" -> {
        if (hasLabel || value.length !in 1..64 || value.trim() != value || !value.all { it.code in 32..126 }) return null
        hasLabel = true
      }
      "h" -> {
        if (kind != 9 || group.isNotEmpty() || !value.matches(Regex("[A-Za-z0-9._:-]{1,128}"))) return null
        group = value
      }
      else -> return null
    }
  }
  if (kind == 9 && group.isEmpty()) return null
  return JSONArray(listOf(registration.getString("user"),registration.getString("publisher"),registration.getString("appId"),
    registration.getString("version"),address,room,kind,if (tags.length() == 0) "" else tags.toString())).toString()
}
