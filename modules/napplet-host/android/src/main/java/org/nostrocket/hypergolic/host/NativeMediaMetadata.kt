package org.nostrocket.hypergolic.host

import org.json.JSONObject

/** Text supplied by the napplet. Source approval and playback use separate trusted fields. */
internal class NativeMediaMetadata(initial: JSONObject?) {
  private val fields = mutableMapOf<String, String>()

  init { merge(initial) }

  fun merge(update: JSONObject?) {
    for (key in listOf("title", "artist", "album")) {
      val value = update?.opt(key) as? String ?: continue
      if (value.toByteArray(Charsets.UTF_8).size <= 256 && value.none(Char::isISOControl)) fields[key] = value
    }
  }

  val title get() = fields["title"].orEmpty()
  val artist get() = (fields["artist"] ?: fields["album"]).orEmpty()

  val displayText: String
    get() = listOf("title", "artist", "album").mapNotNull(fields::get).filter(String::isNotBlank).joinToString(" · ")
}
