package org.nostrocket.hypergolic.host

import android.content.Context
import android.graphics.Path
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.ShapeDrawable
import android.graphics.drawable.shapes.PathShape
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import android.view.Gravity
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Only the validated network origin and shell-owned copy appear in this consent surface. */
private class AudioApproval(context: Context, hostName: String, approve: () -> Unit, cancel: () -> Unit) : LinearLayout(context) {
  private val density = resources.displayMetrics.density
  private fun dp(value: Int) = (value * density + 0.5f).toInt()
  private val surface = context.getColor(R.color.hg_shell_surface)
  private val ink = context.getColor(R.color.hg_shell_text)
  private val tip = View(context)
  val hint = TextView(context)
  val play = Button(context)
  private val arm = Runnable { if (isShown) play.isEnabled = true }

  init {
    orientation = VERTICAL
    visibility = INVISIBLE
    // Absorb taps on the margins, arrow and disabled action instead of passing them to the WebView.
    isClickable = true
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    clipChildren = false
    tip.background = ShapeDrawable(PathShape(Path().apply {
      moveTo(0f, 12f); lineTo(11f, 0f); lineTo(22f, 12f); close()
    }, 22f, 12f)).apply { paint.color = surface }
    addView(tip, LayoutParams(dp(22), dp(12)))
    val content = LinearLayout(context).apply {
      orientation = VERTICAL
      setPadding(dp(14), dp(11), dp(14), dp(6))
    }
    content.addView(TextView(context).apply {
      text = "Play from $hostName?"
      textDirection = TEXT_DIRECTION_LTR
      textSize = 16f
      setTextColor(ink)
      hyphenationFrequency = android.text.Layout.HYPHENATION_FREQUENCY_NONE
    })
    hint.text = "Plays while locked · Up to 256 MiB"
    hint.textSize = 13f
    hint.setTextColor(context.getColor(R.color.hg_shell_muted))
    hint.setPadding(0, dp(4), 0, dp(5))
    hint.accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    content.addView(hint)
    val dismiss = Button(context).apply {
      text = "Cancel"
      contentDescription = "Cancel"
      isAllCaps = false
      setTextColor(ink)
      background = null
      filterTouchesWhenObscured = true
      setOnClickListener { cancel() }
    }
    play.apply {
      text = "▶︎  Play"
      contentDescription = "Play audio"
      isAllCaps = false
      isEnabled = false
      setTextColor(context.getColor(R.color.hg_shell_on_accent))
      background = GradientDrawable().apply {
        cornerRadius = dp(28).toFloat()
        setColor(context.getColor(R.color.hg_shell_accent))
      }
      filterTouchesWhenObscured = true
      setOnClickListener { approve() }
    }
    val actions = LinearLayout(context)
    val stacked = resources.configuration.fontScale > 1.25f || resources.configuration.screenWidthDp < 260
    actions.orientation = if (stacked) VERTICAL else HORIZONTAL
    for (button in listOf(dismiss, play)) {
      button.minHeight = dp(48)
      button.textSize = 15f
      button.setPadding(dp(4), dp(4), dp(4), dp(4))
      actions.addView(button, if (stacked) LayoutParams(-1, -2) else LayoutParams(0, -2, 1f))
    }
    content.addView(actions)
    // A long host or enlarged text can scroll without eliding the origin or clipping the actions.
    addView(ScrollView(context).apply {
      background = GradientDrawable().apply { cornerRadius = dp(18).toFloat(); setColor(surface) }
      elevation = dp(8).toFloat()
      clipToOutline = true
      addView(content)
    }, LayoutParams(-1, -2))
  }

  fun setFocusedOffer(focused: Boolean) {
    if (focused == (visibility == VISIBLE)) return
    visibility = if (focused) VISIBLE else INVISIBLE
    play.removeCallbacks(arm)
    play.isEnabled = false
    if (focused) play.postDelayed(arm, 700)
  }

  fun place(host: View) {
    val inset = dp(8)
    val width = minOf(dp(256), host.width - 2 * inset).coerceAtLeast(1)
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(host.height, MeasureSpec.AT_MOST))
    val right = host.width - inset
    layout(right - width, 0, right, measuredHeight)
    val location = IntArray(2)
    host.getLocationInWindow(location)
    val speaker = host.rootView.width - dp(80) - location[0] - left
    val margin = minOf(dp(30), width / 2)
    tip.x = (speaker.coerceIn(margin, width - margin) - tip.width / 2).toFloat()
  }
}

/** Main-thread player owner. A publisher can request a card; only the card can start its fetch. */
internal class NativeFiniteVideo(private val host: LinearLayout, private val generation: String,
  private val permit: () -> String?, private val allowProgressive: () -> Boolean, private val backgroundPermit: () -> Boolean,
  private val inputFocused: () -> Boolean, private val allowed: () -> Boolean) {
  private class Session(val id: String, val url: String, val hostName: String, val format: String?, val metadata: NativeMediaMetadata, val push: (JSONObject) -> Unit) {
    @Volatile var consent: String? = null
    var progressive: ProgressiveAudioSource? = null
    var seekable = true
    var buffering = false
    var resumeMs = 0
    val position = MediaPlaybackPosition()
    val limitMs get() = if (format == null) 3_600_000 else 43_200_000
    val kind get() = if (format == null) "video" else "audio"
    var networkActive = false
    var retired = false
    var reserved = false
    var releaseUncertain = false
    var started = false
    var volume = 1f
    var file: File? = null
    var view: SurfaceView? = null
    var videoSize: FiniteVideoSize? = null
    var prepared = false
    var decoderReady = false
    var finished = false
    var systemAudio: NativeSystemAudio? = null
    private var foregroundPlayer: MediaPlayer? = null
    var player: MediaPlayer?
      get() = systemAudio?.player ?: foregroundPlayer
      set(value) {
        val system = systemAudio
        if (system == null) foregroundPlayer = value else system.player = value
      }
    var fetching: Fetch? = null
    var focus: AudioManager.OnAudioFocusChangeListener? = null
    var focusRevision = 0
  }
  private class Fetch {
    val deadline = PublishedHttpsTransport.Deadline.afterMillis(MediaHttpsFile.TOTAL_MS.toLong())
    val progressPending = AtomicBoolean()
    @Volatile var cancelled = false
  }
  private var session: Session? = null
  private var created = 0
  var onAudio: ((Map<String, Any>) -> Unit)? = null
  private var panel: LinearLayout? = null
  private var label: TextView? = null
  private var mediaTitle: TextView? = null
  private var playButton: Button? = null
  private var stopButton: Button? = null
  private val main = Handler(Looper.getMainLooper())
  private val audio = host.context.getSystemService(Context.AUDIO_SERVICE) as AudioManager


  init { removeAbandonedDownload(host.context.cacheDir) }

  fun hasSession() = session != null
  fun receive(request: JSONObject, push: (JSONObject) -> Unit) {
    if (request.opt("type") == "media.session.create") { create(request, push); return }
    val row = session ?: return
    if (request.opt("sessionId") != row.id) return
    if (request.opt("type") == "media.session.update" && permit() != null) {
      row.metadata.merge(request.optJSONObject("metadata")); mediaTitle?.text = row.metadata.displayText
      mediaTitle?.visibility = if (row.metadata.displayText.isEmpty()) View.GONE else View.VISIBLE
      if (row.systemAudio != null) state(row, status(row))
      layout(); return
    }
    val fields = request.keys().asSequence().toSet()
    if (request.opt("type") == "media.session.destroy" && fields == setOf("type", "sessionId")) {
      retire("destroyed"); return
    }
    if (!allowed() || permit() == null || request.opt("type") != "media.command" || fields.any { it !in commandFields }) return
    val action = request.opt("action") as? String ?: return
    val value = (request.opt("value") as? Number)?.toDouble()?.takeIf { it.isFinite() }
    if (request.has("value") != (action == "seek" || action == "volume")) return
    when (action) {
      "play" -> if (authorized(row) && row.prepared) resume(row)
      "pause" -> pause(row, "user")
      "stop" -> retire("user")
      "seek" -> if (value != null && value in 0.0..(row.limitMs / 1000.0)) row.player?.let {
        if (row.prepared && authorized(row) && canSeek(row)) {
          row.progressive?.discardAhead()
          it.seekTo((value * 1000).toLong().coerceAtMost(it.duration.coerceAtLeast(0).toLong()), MediaPlayer.SEEK_CLOSEST)
        }
      }
      "volume" -> if (value != null && value in 0.0..1.0) {
        row.volume = value.toFloat(); if (row.prepared) row.player?.setVolume(row.volume, row.volume)
        state(row, status(row))
      }
    }
  }

  private fun create(request: JSONObject, push: (JSONObject) -> Unit) {
    val id = (request.opt("id") as? String)?.takeIf { it.matches(requestId) } ?: return
    val result = JSONObject().put("type", "media.session.create.result").put("id", id)
    fun reject(reason: String) = push(result.put("error", reason))
    if (!allowed() || permit() == null || created >= 64) { reject("Media unavailable."); return }
    val format = request.opt("format") as? String
    if (request.has("format") && (format !in setOf("mp3", "m4a", "aac") || !allowProgressive())) {
      reject("Finite audio needs renewed Media access."); return
    }
    val url = (request.opt("url") as? String)?.takeIf { it.toByteArray(Charsets.UTF_8).size in 1..8192 }
    val target = try { url?.let { PublishedHttpsTransport.validateRequest(it, PublishedHttpsRequestOwner.addressPolicy()) } }
      catch (_: Exception) { null }
    if (request.opt("owner") != "shell" || request.keys().asSequence().toSet().minus(setOf("metadata", "format")) != createFields ||
        target == null || url == null ||
        target.path.endsWith(".m3u8", ignoreCase = true)) { reject("Unsupported media source."); return }
    val prior = active?.session
    if (active !== this && prior?.systemAudio != null && !prior.finished) {
      reject("Stop the current audio player before changing sources."); return
    }
    active?.retire("preempted")
    val row = Session("media-" + UUID.randomUUID(), url, target.host, format, NativeMediaMetadata(request.optJSONObject("metadata")), push)
    session = row; active = this; created++
    show(row)
    push(result.put("sessionId", row.id).put("owner", "shell"))
    state(row, "paused")
    capabilities(row)
    row.push(JSONObject().put("type", "media.controls").put("sessionId", row.id).put("controls", JSONArray(listOf("play", "pause", "stop"))))
  }

  private fun show(row: Session) {
    if (row.format != null && backgroundPermit()) {
      val approval = AudioApproval(host.context, row.hostName,
        { trustedPlay(row) }, { if (session === row) retire("user") })
      panel = approval
      host.addView(approval, LinearLayout.LayoutParams(-2, -2))
      layout()
      approvalFocusChanged()
      onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "approval"))
      return
    }
    val controls = LinearLayout(host.context).apply { orientation = LinearLayout.VERTICAL; background = android.graphics.drawable.GradientDrawable().apply { cornerRadius = 16 * resources.displayMetrics.density; setColor(context.getColor(R.color.hg_shell_surface)) } }
    val heading = TextView(host.context).apply { text = offer(row); setTextColor(context.getColor(R.color.hg_shell_text)); maxLines = 3 }
    val actions = LinearLayout(host.context).apply { orientation = if (resources.configuration.fontScale > 1.25f) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL }
    val play = Button(host.context).apply { text = "Play ${row.kind}"; filterTouchesWhenObscured = true; setOnClickListener { trustedPlay(row) } }
    val stop = Button(host.context).apply { text = closeTitle(row); filterTouchesWhenObscured = true; setOnClickListener { if (session === row) retire("user") } }
    play.isAllCaps = false
    play.backgroundTintList = android.content.res.ColorStateList.valueOf(host.context.getColor(R.color.hg_shell_accent))
    play.setTextColor(host.context.getColor(R.color.hg_shell_on_accent))
    stop.isAllCaps = false
    actions.addView(play); actions.addView(stop)
    val title = TextView(host.context).apply {
      text = row.metadata.displayText
      setTextColor(context.getColor(R.color.hg_shell_text)); maxLines = 2
      visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
    }
    controls.addView(heading); controls.addView(title); controls.addView(actions)
    mediaTitle = title
    host.addView(controls, LinearLayout.LayoutParams(-1, -2))
    panel = controls; label = heading; playButton = play; stopButton = stop
    layout()
  }

  fun isApproval(view: View) = view is AudioApproval

  fun approvalFocusChanged(visible: Boolean = true) {
    (panel as? AudioApproval)?.setFocusedOffer(visible && inputFocused() && allowed() && backgroundPermit())
  }

  fun layout() {
    val controls = panel ?: return
    if (host.width <= 0 || host.height <= 0) return
    if (controls is AudioApproval) {
      controls.place(host)
      return
    }
    session?.let { row ->
      val size = row.videoSize?.fit(host.width, (host.height * 55L / 100).toInt()) ?: FiniteVideoSize(1, 1)
      row.view?.let { video ->
        val params = video.layoutParams
        if (params.width != size.width || params.height != size.height) {
          params.width = size.width; params.height = size.height
          video.layoutParams = params
        }
      }
    }
    controls.measure(View.MeasureSpec.makeMeasureSpec(host.width, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(host.height, View.MeasureSpec.AT_MOST))
    controls.layout(0, host.height - controls.measuredHeight, host.width, host.height)
  }

  private fun trustedPlay(row: Session) {
    if (session !== row || !allowed() || panel?.isShown != true) return
    val approval = panel as? AudioApproval
    if (approval != null && (!approval.play.isEnabled || !inputFocused() || !backgroundPermit())) return
    if (row.started) {
      if (row.systemAudio == null) row.consent = null
      pause(row, "user"); return
    }
    if (row.fetching != null) return
    val receipt = permit() ?: return
    if (!MediaPlaybackReservation.acquire(row)) {
      val hint = MediaPlaybackReservation.hint()
      label?.text = hint
      approval?.hint?.text = hint
      return
    }
    row.reserved = true
    row.consent = receipt
    if (row.format != null) {
      if (row.systemAudio == null && backgroundPermit()) {
        row.systemAudio = NativeSystemAudio.start(host.context, row.id) { action, position -> systemCommand(row, action, position) }
        if (row.systemAudio == null) { failed(row); return }
        removeCard()
      }
      startAudio(row, receipt); return
    }
    row.file?.let { file ->
      if (row.prepared) resume(row)
      else row.view?.holder?.takeIf { it.surface.isValid }?.let { prepare(row, it, file) }
      return
    }
    if (downloading) { label?.text = "Previous video is stopping. Try Play again."; return }
    val fetch = Fetch()
    row.fetching = fetch; downloading = true; row.networkActive = true
    val directory = File(host.context.cacheDir, "hypergolic-finite-media-file-v1")
    state(row, "buffering")
    label?.text = "${row.hostName} · Connecting"
    playButton?.isEnabled = false; stopButton?.text = "Cancel download"
    worker.execute {
      val cancelled = PublishedHttpsTransport.Cancellation { fetch.cancelled || permit() != receipt }
      val file = stage(row, fetch, directory, cancelled)
      main.post { row.networkActive = false; releaseReservation(row); complete(row, fetch, file) }
    }
  }

  private fun closeTitle(row: Session) = if (row.format != null && backgroundPermit()) "Stop audio" else "Close ${row.kind}"

  private fun offer(row: Session) = when {
    row.format == null -> "${row.hostName} · Play downloads up to 256 MiB"
    backgroundPermit() -> "${row.hostName}\nPlays while locked · Up to 256 MiB"
    else -> "${row.hostName} · Play streams finite audio up to 256 MiB"
  }

  private fun startAudio(row: Session, receipt: String) {
    val format = row.format ?: return
    if (row.prepared) { resume(row); return }
    row.file?.let { prepare(row, null, it); return }
    if (row.networkActive) return
    val attempt = Fetch()
    row.fetching = attempt; row.networkActive = true
    playButton?.isEnabled = false; label?.text = "${row.hostName} · Connecting"
    state(row, "buffering")
    val retained = row.systemAudio != null
    worker.execute {
      val cancelled = PublishedHttpsTransport.Cancellation {
        attempt.cancelled || if (retained) !backgroundPermit() else row.consent != receipt || permit() != receipt
      }
      var staged: File? = null
      val source = try {
        ProgressiveAudioSource.open(row.url, format, cancelled)
      } catch (_: PublishedHttpsMediaReader.MediaHttpRange.Unavailable) {
        val directory = File(host.context.cacheDir, "hypergolic-finite-audio-file-v1")
        staged = stage(row, attempt, directory, cancelled)
        null
      } catch (_: Exception) { null }
      main.post {
        row.networkActive = false; releaseReservation(row)
        if (session !== row || row.fetching !== attempt || !canOutput(row)) {
          source?.close(); staged?.delete(); return@post
        }
        row.fetching = null
        if (source == null && staged == null) { failed(row); return@post }
        row.progressive = source; row.file = staged; label?.text = row.hostName
        prepare(row, null, staged)
      }
    }
  }

  private fun stage(row: Session, fetch: Fetch, directory: File, cancelled: PublishedHttpsTransport.Cancellation): File? {
    val destination = File(directory, if (row.format == null) "video.mp4" else "audio.${row.format}")
    var ownsDirectory = false
    var success = false
    val check = MediaHttpsFile.Check {
      PublishedHttpsTransport.checkCancellation(cancelled)
      fetch.deadline.timeoutMs(MediaHttpsFile.TOTAL_MS)
    }
    return try {
      check.run()
      if (!directory.isDirectory) directory.mkdir()
      check(OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode))
      ownsDirectory = true
      check(destination.delete() || !destination.exists())
      var lastProgress = 0L
      MediaHttpsFile.download(row.url, PublishedHttpsRequestOwner.addressPolicy(), cancelled,
        fetch.deadline, destination) { written, total ->
        val now = SystemClock.elapsedRealtime()
        if (now - lastProgress >= 500 && fetch.progressPending.compareAndSet(false, true)) {
          lastProgress = now
          main.post {
            fetch.progressPending.set(false)
            if (session === row && row.fetching === fetch) {
              label?.text = "${row.hostName} · Downloading ${written * 100L / total}%"
            }
          }
        }
      }
      check(if (row.format == null) FiniteMp4.accepts(destination, check) else MediaHttpsFile.acceptsAudio(destination, row.format, check))
      check.run()
      success = true
      destination
    } catch (_: Exception) { null }
    finally {
      if (!success && ownsDirectory) destination.delete()
    }
  }

  private fun complete(row: Session, fetch: Fetch, file: File?) {
    downloading = false
    if (session !== row || row.fetching !== fetch || fetch.cancelled || !allowed() || !authorized(row)) { file?.delete(); return }
    row.fetching = null; stopButton?.text = closeTitle(row); label?.text = row.hostName
    if (file == null) { failed(row); return }
    row.file = file
    val video = SurfaceView(host.context)
    video.holder.addCallback(object : SurfaceHolder.Callback {
      override fun surfaceCreated(holder: SurfaceHolder) { prepare(row, holder, file) }
      override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
      override fun surfaceDestroyed(holder: SurfaceHolder) {
        if (session === row) {
          releasePlayer(row)
          row.consent = null
          row.started = false
          playButton?.isEnabled = true; playButton?.text = "Play ${row.kind}"
          capabilities(row)
        }
      }
    })
    row.view = video
    panel?.addView(video, 1, LinearLayout.LayoutParams(1, 1).apply { gravity = Gravity.CENTER_HORIZONTAL })
    layout()
  }

  private fun prepare(row: Session, holder: SurfaceHolder?, file: File?) {
    if (session !== row || row.file !== file || row.player != null || !canOutput(row)) return
    val player = MediaPlayer()
    row.player = player
    // A remote movie index can span several independently bounded range reads.
    val prepareMs = if (row.progressive != null) 45_000L else 10_000L
    main.postAtTime({
      if (session === row && row.player === player && !row.prepared) failed(row)
    }, row, android.os.SystemClock.uptimeMillis() + prepareMs)
    try {
      player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
      // Only the opened private file descriptor enters the platform player.
      if (file != null) file.inputStream().use { player.setDataSource(it.fd) }
      else player.setDataSource(checkNotNull(row.progressive))
      player.setOnPreparedListener {
        if (session === row && row.player === player) {
          row.decoderReady = true
          if (holder == null) prepareAudio(row, player)
          else checkPlayer(row, holder, player, player.videoWidth, player.videoHeight)
        }
      }
      player.setOnVideoSizeChangedListener { _, width, height ->
        if (holder != null) checkPlayer(row, holder, player, width, height)
        else if (session === row && row.player === player && (width != 0 || height != 0)) failed(row)
      }
      player.setOnInfoListener { _, what, _ ->
        if (session === row && row.player === player) {
          when (what) {
            MediaPlayer.MEDIA_INFO_NOT_SEEKABLE -> { row.seekable = false; capabilities(row) }
            MediaPlayer.MEDIA_INFO_BUFFERING_START -> row.buffering = true
            MediaPlayer.MEDIA_INFO_BUFFERING_END -> row.buffering = false
          }
        }
        false
      }
      player.setOnCompletionListener {
        if (session === row && row.player === player) {
          row.progressive?.playback(null)
          row.started = false; row.finished = true; row.resumeMs = 0
          abandonAudioFocus(row)
          playButton?.text = "Play ${row.kind}"
          state(row, "stopped", "ended")
        }
      }
      player.setOnErrorListener { _, _, _ -> if (session === row && row.player === player) failed(row); true }
      player.prepareAsync()
    } catch (_: Exception) { failed(row) }
  }

  private fun prepareAudio(row: Session, player: MediaPlayer) {
    if (player.duration !in 1..row.limitMs || player.videoWidth != 0 || player.videoHeight != 0) { failed(row); return }
    row.prepared = true
    player.setVolume(row.volume, row.volume)
    if (row.resumeMs > 0 && row.seekable) player.seekTo(row.resumeMs.coerceAtMost(player.duration).toLong(), MediaPlayer.SEEK_CLOSEST)
    playButton?.isEnabled = true
    if (canOutput(row)) resume(row) else capabilities(row)
  }

  private fun checkPlayer(row: Session, holder: SurfaceHolder, player: MediaPlayer, width: Int, height: Int) {
    if (session !== row || row.player !== player || width == 0 && height == 0) return
    if (!FiniteMp4.validDimensions(width, height)) { failed(row); return }
    if (row.videoSize?.width != width || row.videoSize?.height != height) {
      row.videoSize = FiniteVideoSize(width, height)
      layout()
    }
    if (!row.decoderReady || row.prepared) return
    if (player.duration !in 1..3600000 || !holder.surface.isValid) { failed(row); return }
    try {
      player.setDisplay(holder)
      row.prepared = true
      player.setVolume(row.volume, row.volume)
      playButton?.isEnabled = true
      if (canOutput(row)) resume(row) else capabilities(row)
    } catch (_: Exception) { failed(row) }
  }

  @Suppress("DEPRECATION")
  private fun requestAudioFocus(row: Session): Boolean {
    if (row.focus != null) return true
    val revision = ++row.focusRevision
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (change < 0) main.post {
        if (session === row && row.focus != null && row.focusRevision == revision) {
          if (row.systemAudio == null) row.consent = null
          pause(row, "focus-lost")
        }
      }
    }
    if (audio.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    row.focus = listener
    return true
  }
  @Suppress("DEPRECATION")
  private fun abandonAudioFocus(row: Session) {
    val listener = row.focus ?: return
    row.focus = null
    audio.abandonAudioFocus(listener)
  }

  private fun resume(row: Session) {
    if (session !== row || !canOutput(row) || !row.prepared) return
    val player = row.player ?: return
    if (!requestAudioFocus(row)) {
      if (row.systemAudio == null) row.consent = null
      pause(row, "focus-lost"); return
    }
    if (row.finished) { row.finished = false; player.seekTo(0) }
    player.start(); row.started = true
    row.progressive?.playback(worker)
    playButton?.isEnabled = true; playButton?.text = "Pause ${row.kind}"
    poll(row)
    capabilities(row)
  }
  private fun poll(row: Session) {
    main.removeCallbacksAndMessages(row)
    if (session !== row || !row.started) return
    if (!canOutput(row)) {
      if (row.systemAudio != null) retire("policy")
      else { row.consent = null; pause(row, "focus-lost") }
      return
    }
    if (row.player?.duration?.let { it !in 1..row.limitMs } == true) { failed(row); return }
    state(row, status(row))
    main.postAtTime({ poll(row) }, row, android.os.SystemClock.uptimeMillis() + 500)
  }
  private fun pause(row: Session, reason: String) {
    row.progressive?.playback(null)
    row.started = false
    main.removeCallbacksAndMessages(row)
    row.fetching?.cancelled = true; row.fetching = null
    if (row.format != null && row.systemAudio == null) {
      if (row.prepared) row.resumeMs = row.player?.currentPosition?.coerceIn(0, row.limitMs) ?: row.resumeMs
      releasePlayer(row)
    } else if (row.prepared) {
      row.player?.pause()
      abandonAudioFocus(row)
    } else {
      releasePlayer(row)
    }
    playButton?.isEnabled = true; playButton?.text = "Play ${row.kind}"
    stopButton?.text = closeTitle(row); label?.text = if (row.file == null) offer(row) else row.hostName
    state(row, "paused", reason)
    capabilities(row)
  }
  private fun canSeek(row: Session) = row.seekable && (row.format == null || row.progressive != null)
  private fun capabilities(row: Session) {
    val actions = if (!row.prepared || !authorized(row)) listOf("pause", "stop", "volume") else listOf("play", "pause", "stop", "volume") + if (canSeek(row)) listOf("seek") else emptyList()
    row.push(JSONObject().put("type", "media.capabilities").put("sessionId", row.id).put("actions", JSONArray(actions)))
  }
  private fun status(row: Session) = when {
    row.finished -> "stopped"
    row.started && row.buffering -> "buffering"
    row.prepared && row.player?.isPlaying == true -> "playing"
    row.fetching != null || row.started -> "buffering"
    else -> "paused"
  }
  private fun state(row: Session, status: String, reason: String? = null) {
    val value = JSONObject().put("type", "media.state").put("sessionId", row.id).put("status", status).put("volume", row.volume.toDouble())
    if (reason != null) value.put("reason", reason)
    val failed = reason == "error"
    val decoder = if (row.prepared && !failed) row.player else null
    val duration = decoder?.duration ?: -1
    row.position.seconds(decoder?.currentPosition, duration, row.limitMs, row.resumeMs, failed)?.let {
      value.put("position", it)
    }
    if (duration >= 0) value.put("duration", duration.coerceAtMost(row.limitMs) / 1000.0)
    row.systemAudio?.let { system ->
      onAudio?.invoke(mapOf("mediaId" to row.id, "host" to row.hostName, "title" to row.metadata.title,
        "artist" to row.metadata.artist, "status" to status, "position" to value.optDouble("position", 0.0),
        "duration" to value.optDouble("duration", 0.0)))
      val title = row.metadata.displayText.ifEmpty { row.hostName }
      system.update(NativeSystemAudio.State(title, status, (value.optDouble("position", 0.0) * 1000).toLong(),
        (value.optDouble("duration", 0.0) * 1000).toLong(), row.prepared && canSeek(row)))
    }
    row.push(value)
  }

  private fun systemCommand(row: Session, action: String, position: Long) {
    if (session !== row || row.systemAudio == null) return
    if (!backgroundPermit()) { retire("policy"); return }
    when (action) {
      "play" -> if (!row.started) {
        if (row.prepared) resume(row)
        else if (row.fetching == null && !row.networkActive) row.consent?.let { startAudio(row, it) }
      }
      "pause" -> pause(row, "user")
      "stop" -> retire("user")
      "focus-lost" -> pause(row, "focus-lost")
      "backend-exited" -> retire("backend-exited")
      "seek" -> if (row.prepared && canSeek(row) && position >= 0) row.player?.let {
        row.progressive?.discardAhead()
        it.seekTo(position.coerceAtMost(it.duration.coerceAtLeast(0).toLong()), MediaPlayer.SEEK_CLOSEST)
      }
    }
  }

  fun focusChanged() {
    val row = session ?: return
    val focused = allowed()
    if (panel is AudioApproval) approvalFocusChanged()
    else panel?.visibility = if (focused) View.VISIBLE else View.INVISIBLE
    if (row.systemAudio != null) {
      if (!backgroundPermit()) retire("policy")
      return
    }
    if (!focused) {
      row.consent = null
      pause(row, "focus-lost")
    }
  }
  private fun authorized(row: Session) = if (row.systemAudio != null) backgroundPermit() else row.consent?.let { permit() == it } == true
  private fun canOutput(row: Session) = authorized(row) && (row.systemAudio != null || allowed())
  private fun failed(row: Session) { state(row, "stopped", "error"); retire("error") }
  private fun releasePlayer(row: Session) {
    val source = row.progressive
    row.progressive = null
    if (source != null) {
      row.networkActive = source.closeWhenDrained {
        main.post { row.networkActive = false; releaseReservation(row) }
      }
    }
    row.buffering = false; row.seekable = true
    val player = row.player
    row.prepared = false; row.decoderReady = false
    runCatching { player?.setVolume(0f, 0f) }
    val released = runCatching { player?.release() }.isSuccess
    if (released) row.player = null else row.releaseUncertain = true
    if (runCatching { abandonAudioFocus(row) }.isFailure) row.releaseUncertain = true
    if (row.releaseUncertain) MediaPlaybackReservation.uncertain(row)
  }
  fun retire(reason: String? = null) {
    val row = session ?: return
    session = null; row.retired = true; MediaPlaybackReservation.draining(row); if (active === this) active = null
    row.fetching?.cancelled = true; row.fetching = null
    main.removeCallbacksAndMessages(row)
    releasePlayer(row)
    row.systemAudio?.close(); row.systemAudio = null
    releaseReservation(row); row.file?.delete()
    removeCard()
    if (row.format != null) onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "retired"))
    if (reason != null) row.push(JSONObject().put("type", "media.session.ended").put("sessionId", row.id).put("reason", reason))
  }
  private fun removeCard() {
    (panel as? AudioApproval)?.setFocusedOffer(false)
    panel?.let(host::removeView)
    panel = null; label = null; mediaTitle = null; playButton = null; stopButton = null
    host.requestLayout()
  }
  private fun releaseReservation(row: Session) {
    if (row.reserved && row.retired && !row.networkActive && row.player == null && !row.releaseUncertain) {
      row.reserved = false; MediaPlaybackReservation.release(row)
    }
  }
  companion object {
    private val requestId = Regex("[!-~]{1,128}")
    private val createFields = setOf("type", "id", "owner", "url")
    private val commandFields = setOf("type", "sessionId", "action", "value", "reason")
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "hypergolic-finite-video").apply { isDaemon = true } }
    private var active: NativeFiniteVideo? = null
    fun controlAudio(generation: String, mediaId: String, action: String) {
      val owner = active?.takeIf { it.generation == generation } ?: return
      val row = owner.session?.takeIf { it.id == mediaId && it.systemAudio != null } ?: return
      when (action) {
        "play", "pause", "stop" -> owner.systemCommand(row, action, 0)
      }
    }
    private var downloading = false
    private val swept = AtomicBoolean()
    fun removeAbandonedDownload(cache: File) {
      if (!swept.compareAndSet(false, true)) return
      worker.execute {
        val video = File(cache, "hypergolic-finite-media-file-v1")
        val audio = File(cache, "hypergolic-finite-audio-file-v1")
        runCatching { if (OsConstants.S_ISDIR(Os.lstat(video.path).st_mode)) File(video, "video.mp4").delete() }
        runCatching {
          if (OsConstants.S_ISDIR(Os.lstat(audio.path).st_mode)) {
            listOf("audio.mp3", "audio.m4a", "audio.aac").forEach { File(audio, it).delete() }
          }
        }
      }
    }
    fun revokeGenerations(generations: Set<String>) {
      active?.takeIf { it.generation in generations }?.retire("policy")
    }
  }
}
