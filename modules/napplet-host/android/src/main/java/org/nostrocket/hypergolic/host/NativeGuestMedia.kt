package org.nostrocket.hypergolic.host

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.UUID

/** The renderer is the unit of output revocation, so it can register one owner at a time. */
internal class NativeGuestMedia(
  private val host: LinearLayout,
  private val generation: String,
  private val permit: () -> String?,
  private val eligible: () -> Boolean,
  private val setOutput: (Boolean) -> Unit,
) {
  private class Session(val details: NativeMediaMetadata, var actions: Set<String>, val push: (JSONObject) -> Unit) {
    val id = "media-" + UUID.randomUUID()
    var status = "paused"
    var output = false
    var focus: AudioFocusRequest? = null
    var focusRevision = 0
  }
  private val audio = host.context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val main = Handler(Looper.getMainLooper())
  private var session: Session? = null
  private var panel: LinearLayout? = null
  private var heading: TextView? = null
  private var toggle: Button? = null
  private var created = 0
  private var observingRoute = false
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) session?.let { pause(it, "focus-lost") }
    }
  }

  init { instances[generation] = WeakReference(this) }

  fun hasSession() = session != null
  fun ownsSession(id: String?) = id != null && session?.id == id

  fun receive(request: JSONObject, push: (JSONObject) -> Unit) {
    if (request.opt("type") == "media.session.create") { create(request, push); return }
    val row = session?.takeIf { it.id == request.opt("sessionId") } ?: return
    if (request.opt("type") == "media.session.destroy") { retire("destroyed"); return }
    val type = request.opt("type")
    if (!eligible() && type != "media.state") return
    when (type) {
      "media.session.update" -> row.details.merge(request.optJSONObject("metadata"))
      "media.capabilities" -> row.actions = actions(request.optJSONArray("actions"))
      "media.state" -> {
        val status = request.opt("status") as? String ?: return
        if (status !in setOf("playing", "buffering", "paused", "stopped")) return
        row.status = status
        if (status in setOf("playing", "buffering") && !row.output) return
      }
      else -> return
    }
    if (row.status in setOf("playing", "buffering") && "pause" !in row.actions) { retire("policy"); return }
    refresh(row)
  }

  private fun create(request: JSONObject, push: (JSONObject) -> Unit) {
    val id = (request.opt("id") as? String)?.takeIf { it.matches(Regex("[!-~]{1,128}")) } ?: return
    val result = JSONObject().put("type", "media.session.create.result").put("id", id)
    fun reject(text: String) = push(result.put("error", text))
    if (!eligible() || permit() == null) { reject("Napplet playback needs renewed Media access and an active card."); return }
    if (session != null || created >= 64) { reject("Close this napplet's current player first."); return }
    if (request.opt("owner") != "napplet" || request.keys().asSequence().any { it !in createFields }) {
      reject("Unsupported media request."); return
    }
    val row = Session(NativeMediaMetadata(request.optJSONObject("metadata")), actions(request.optJSONArray("capabilities")), push)
    if (!MediaPlaybackReservation.acquire(row)) { reject(MediaPlaybackReservation.hint()); return }
    if (!requestFocus(row) || !observeRoute()) {
      releaseFocus(row); MediaPlaybackReservation.release(row); reject("Audio focus is unavailable."); return
    }
    session = row
    created++
    show(row)
    row.output = true
    setOutput(true)
    push(result.put("sessionId", row.id).put("owner", "napplet"))
    push(JSONObject().put("type", "media.controls").put("sessionId", row.id).put("controls", JSONArray(controls)))
  }

  private fun requestFocus(row: Session): Boolean {
    val revision = ++row.focusRevision
    val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attributes)
      .setWillPauseWhenDucked(true).setOnAudioFocusChangeListener({ change ->
        if (session === row && row.focusRevision == revision && change < 0) pause(row, "focus-lost")
      }, main).build()
    if (runCatching { audio.requestAudioFocus(request) }.getOrNull() != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    row.focus = request
    return true
  }

  @Suppress("DEPRECATION")
  private fun observeRoute(): Boolean {
    val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    return runCatching {
      if (Build.VERSION.SDK_INT >= 33) host.context.registerReceiver(noisy, filter, Context.RECEIVER_NOT_EXPORTED)
      else host.context.registerReceiver(noisy, filter)
      observingRoute = true
    }.isSuccess
  }

  private fun releaseFocus(row: Session) {
    row.focusRevision++
    row.focus?.let(audio::abandonAudioFocusRequest)
    row.focus = null
  }

  private fun pause(row: Session, reason: String) {
    if (!row.output) return
    if ("pause" !in row.actions) { retire("policy"); return }
    row.output = false
    setOutput(false)
    releaseFocus(row)
    command(row, "pause", reason)
    refresh(row)
  }

  private fun command(row: Session, action: String, reason: String) {
    row.push(JSONObject().put("type", "media.command").put("sessionId", row.id).put("action", action).put("reason", reason))
  }

  private fun toggle(row: Session) {
    if (session !== row || !eligible() || permit() == null) return
    if (row.output && row.status in setOf("playing", "buffering")) pause(row, "user")
    else if ("play" in row.actions && "pause" in row.actions && (row.focus != null || requestFocus(row))) {
      row.output = true
      setOutput(true)
      command(row, "play", "user")
      refresh(row)
    }
  }

  private fun show(row: Session) {
    val controls = LinearLayout(host.context).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(context.getColor(R.color.hg_shell_surface))
    }
    heading = TextView(host.context).apply { maxLines = 3; setTextColor(context.getColor(R.color.hg_shell_text)) }
    val buttons = LinearLayout(host.context)
    toggle = Button(host.context).apply {
      isAllCaps = false; filterTouchesWhenObscured = true
      setOnClickListener { toggle(row) }
    }
    val close = Button(host.context).apply {
      text = "Close player"; isAllCaps = false; filterTouchesWhenObscured = true
      setOnClickListener { if (session === row) retire("user") }
    }
    buttons.addView(toggle, LinearLayout.LayoutParams(0, -2, 1f))
    buttons.addView(close, LinearLayout.LayoutParams(0, -2, 1f))
    controls.addView(heading); controls.addView(buttons)
    host.addView(controls, LinearLayout.LayoutParams(-1, -2))
    panel = controls
    refresh(row)
  }

  private fun refresh(row: Session) {
    val playing = row.output && row.status in setOf("playing", "buffering")
    val status = if (row.output) row.status.replaceFirstChar(Char::uppercase) else "Paused"
    heading?.text = listOf("Napplet playback · $status", row.details.displayText).filter(String::isNotEmpty).joinToString("\n")
    toggle?.text = if (playing) "Pause" else "Play"
    toggle?.isEnabled = if (playing) "pause" in row.actions else row.actions.containsAll(listOf("play", "pause"))
    layout()
  }

  fun layout() {
    val card = panel ?: return
    if (host.width <= 0 || host.height <= 0) return
    card.measure(View.MeasureSpec.makeMeasureSpec(host.width, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(host.height, View.MeasureSpec.AT_MOST))
    card.layout(0, host.height - card.measuredHeight, host.width, host.height)
  }

  fun focusChanged(visible: Boolean) {
    panel?.visibility = if (visible) View.VISIBLE else View.INVISIBLE
    if (!visible) session?.let { pause(it, "focus-lost") }
  }

  private fun retire(reason: String?) {
    val row = session ?: return
    session = null
    setOutput(false)
    releaseFocus(row)
    if (observingRoute) { host.context.unregisterReceiver(noisy); observingRoute = false }
    MediaPlaybackReservation.release(row)
    panel?.let(host::removeView); panel = null; heading = null; toggle = null
    if (reason != null) row.push(JSONObject().put("type", "media.session.ended").put("sessionId", row.id).put("reason", reason))
  }

  fun dispose() { retire(null); instances.remove(generation) }

  companion object {
    private val controls = listOf("play", "pause", "stop")
    private val createFields = setOf("type", "id", "owner", "metadata", "capabilities")
    private val instances = mutableMapOf<String, WeakReference<NativeGuestMedia>>()
    private fun actions(value: JSONArray?): Set<String> = if (value == null || value.length() > 7) emptySet()
      else (0 until value.length()).mapNotNull { value.opt(it) as? String }.filter { it in controls }.toSet()
    fun revokeGenerations(generations: Set<String>) { generations.forEach { instances[it]?.get()?.retire("policy") } }
  }
}
