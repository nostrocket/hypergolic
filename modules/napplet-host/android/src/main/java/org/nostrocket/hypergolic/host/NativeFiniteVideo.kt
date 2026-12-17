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
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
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
internal class MediaApproval(context: Context, hostName: String, kind: String, private val policy: String, canSave: Boolean, approve: () -> Unit, cancel: () -> Unit) : LinearLayout(context) {
  private val density = resources.displayMetrics.density
  private fun dp(value: Int) = (value * density + 0.5f).toInt()
  private val surface = context.getColor(R.color.hg_shell_surface)
  private val ink = context.getColor(R.color.hg_shell_text)
  private val tip = View(context)
  private val question = TextView(context)
  private val hidden = mutableMapOf<View, Int>()

  private fun containFocus() {
    if (!isShown) return
    var child: View = this
    while (true) {
      val parent = child.parent as? android.view.ViewGroup ?: break
      for (index in 0 until parent.childCount) {
        val sibling = parent.getChildAt(index)
        if (sibling === child || !sibling.isShown) continue
        hidden[sibling] = sibling.importantForAccessibility
        sibling.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      }
      child = parent
    }
    question.performAccessibilityAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
  }

  private fun releaseFocus() {
    for ((view, previous) in hidden) {
      if (view.importantForAccessibility == IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS) view.importantForAccessibility = previous
    }
    hidden.clear()
  }

  override fun onDetachedFromWindow() {
    releaseFocus()
    super.onDetachedFromWindow()
  }
  fun busy(message: String) {
    hint.text = "$policy\n$message"
  }
  val hint = TextView(context)
  val play = Button(context)
  val save = android.widget.CheckBox(context).apply {
    text = "Save offline"
    minHeight = dp(48)
    filterTouchesWhenObscured = true
    setTextColor(ink)
  }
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
    content.addView(question.apply {
      text = "Play from $hostName?"
      textDirection = TEXT_DIRECTION_LTR
      textSize = 16f
      setTextColor(ink)
      hyphenationFrequency = android.text.Layout.HYPHENATION_FREQUENCY_NONE
    })
    hint.text = policy
    hint.textSize = 13f
    hint.setTextColor(context.getColor(R.color.hg_shell_muted))
    hint.setPadding(0, dp(4), 0, dp(5))
    hint.accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    content.addView(hint)
    if (canSave) content.addView(save)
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
      contentDescription = "Play $kind"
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

  fun transferLabel(action: String) {
    question.text = if (action == "Remove") "Remove offline audio?" else "Save offline?"
    play.text = action
    play.contentDescription = action
  }

  fun setFocusedOffer(focused: Boolean, requestWebViewFocus: Boolean = true) {
    if (focused == (visibility == VISIBLE)) return
    visibility = if (focused) VISIBLE else INVISIBLE
    play.removeCallbacks(arm)
    play.isEnabled = false
    if (focused) {
      post { if (hidden.isEmpty() && isAttachedToWindow) containFocus() }
      play.postDelayed(arm, 700)
    } else {
      releaseFocus()
      if (!requestWebViewFocus) return
      (parent as? android.view.ViewGroup)?.getChildAt(0)?.let { target ->
        target.post {
          if (target.isShown && target.importantForAccessibility != IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS)
            target.performAccessibilityAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
        }
      }
    }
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
  private val inputFocused: () -> Boolean, private val config: () -> CapabilityConfiguration?, private val allowed: () -> Boolean) {
  private class Session(val id: String, var url: String, var hostName: String, var format: String?, var metadata: NativeMediaMetadata, val push: (JSONObject) -> Unit) {
    @Volatile var consent: String? = null
    var progressive: ProgressiveAudioSource? = null
    var growing: GrowingAudioFile? = null
    var seekable = true
    var buffering = false
    var offlineTarget: File? = null
    var saveOffline = false
    var saved = false
    var downloadPercent = -1
    var resumeMs = 0
    var observing = false
    var checkpoint: ListeningCheckpoint? = null
    var lastCheckpoint = -1L
    var lastMillis = -1
    var shellTimer = false
    var speed = 1f
    var chapters = AudioChapters.EMPTY
    var chapterEndMs = 0
    var sleepAt = 0L
    var sleepMode = "off"
    var timer: Runnable? = null
    var position = MediaPlaybackPosition()
    var plan: List<Entry> = emptyList()
    var revision = ""
    var index = 0
    var mode = "play"
    var independentSave = false
    var independentStarted = false
    var download: MediaDownloadService.Job? = null
    val transfer get() = mode != "play"
    var waiting = false
    var retries = 0
    var advancing = false
    val limitMs get() = if (format == null) 3_600_000 else 43_200_000
    val kind get() = if (format == null) "video" else "audio"
    var networkActive = false
    var restartAfterDrain = false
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
  private data class Entry(val url: String, val host: String, val details: NativeMediaMetadata, val offset: Int, val rate: Float)

  private fun plan(row: Session, raw: JSONObject): Boolean {
    if (!ListeningHost.supports(host.context.packageName) || row.format == null || !backgroundPermit()) return false
    row.mode = raw.optString("mode")
    row.revision = raw.optString("revision")
    if (raw.has("independent")) {
      val scope = config() ?: return false
      if (raw.opt("independent") != true || row.mode !in setOf("wifi", "save") ||
          !RoutingTransport.offlineSaveReviewAvailable(generation, scope) || !IndependentAudioSave.available(scope)) return false
      row.independentSave = true
    }
    val items = raw.optJSONArray("items") ?: return false
    if (!row.revision.matches(Regex("[a-f0-9]{32}")) || row.mode !in setOf("play","wifi","save","remove") ||
        items.length() !in 1..4 || row.mode == "remove" && items.length() != 1) return false
    row.plan = (0 until items.length()).map { idx ->
      val item = items.optJSONObject(idx) ?: return false
      val url = item.opt("url") as? String ?: return false
      val offset = item.optDouble("position")
      val rate = item.optDouble("rate")
      val target = runCatching { PublishedHttpsTransport.validateRequest(url, PublishedHttpsRequestOwner.addressPolicy()) }.getOrNull() ?: return false
      if (url.toByteArray().size > 4096 || target.path.endsWith(".m3u8", true) || offset !in 0.0..43200.0 ||
          rate !in listOf(1.0,1.25,1.5,2.0) || idx == 0 && url != row.url) return false
      Entry(url, target.host, NativeMediaMetadata(item), (offset * 1000).toInt(), rate.toFloat())
    }
    if (row.plan.distinctBy { it.url }.size != items.length()) return false
    row.observing = true
    row.speed = row.plan.first().rate
    if (row.mode == "play") row.resumeMs = row.plan.first().offset
    return true
  }

  private fun selectNext(row: Session) {
    row.lastCheckpoint = -1L
    row.index++
    val next = row.plan[row.index]
    row.url = next.url; row.hostName = next.host; row.format = "detect"; row.metadata = next.details
    row.position = MediaPlaybackPosition(); row.speed = next.rate; row.resumeMs = next.offset
    row.retries = 0; row.file = null; row.finished = false; row.saveOffline = row.transfer
    row.offlineTarget = null; row.saved = false; row.downloadPercent = -1
    locateDownload(row)
    capabilities(row)
    state(row, "buffering")
  }

  private fun continuePlan(row: Session): Boolean {
    if (row.index + 1 >= row.plan.size || row.systemAudio == null || !backgroundPermit()) return false
    row.advancing = true
    main.removeCallbacksAndMessages(row)
    releasePlayer(row)
    if (!row.saved) row.file?.delete()
    if (!row.networkActive) advanceAfterDrain(row)
    return true
  }

  private fun advanceAfterDrain(row: Session) {
    if (session !== row || !row.advancing) return
    row.advancing = false
    if (row.releaseUncertain || !backgroundPermit()) { retire("policy"); return }
    if (row.index + 1 >= row.plan.size || expireSleep(row)) return
    selectNext(row)
    startAudio(row, row.consent ?: return)
  }

  private fun wifi(): Network? {
    val manager = host.context.getSystemService(ConnectivityManager::class.java) ?: return null
    val network = manager.activeNetwork ?: return null
    val caps = manager.getNetworkCapabilities(network) ?: return null
    return network.takeIf { caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
      !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) }
  }

  private fun processTransfer(row: Session) {
    if (session !== row || !authorized(row) || (row.download == null && !allowed()) || !backgroundPermit()) { if (session === row) retire("policy"); return }
    val target = row.offlineTarget ?: return failed(row)
    if (row.mode == "remove") {
      if (target.exists() && !target.delete()) return failed(row)
      row.saved = false
    } else if (!row.saved) {
      val network = if (row.mode == "wifi") wifi() else null
      if (row.mode == "wifi" && network == null) {
        if (!row.waiting) { row.waiting = true; state(row, "buffering") }
        main.postAtTime({ processTransfer(row) }, row, SystemClock.uptimeMillis() + 3000)
        return
      }
      row.waiting = false
      val attempt = Fetch()
      row.fetching = attempt; row.networkActive = true
      state(row, "buffering")
      val directory = File(host.context.cacheDir, "hypergolic-finite-audio-file-v1")
      worker.execute {
        val cancelled = PublishedHttpsTransport.Cancellation { attempt.cancelled || !backgroundPermit() }
        val guard = if (network == null) cancelled else object : PublishedHttpsTransport.BoundTransfer {
          // DNS and sockets are pinned to this Network even between route checks.
          private var checkAt = 0L
          private var lost = false
          @Synchronized override fun isCancelled(): Boolean {
            if (cancelled.isCancelled || lost) return true
            val now = SystemClock.elapsedRealtime()
            if (now >= checkAt) {
              lost = wifi() != network
              checkAt = now + 250
            }
            return lost
          }
          override fun resolve(hostname: String) = network.getAllByName(hostname)
          override fun socket() = network.socketFactory.createSocket()
        }
        val staged = stage(row, attempt, directory, guard)
        main.post {
          row.networkActive = false; releaseReservation(row)
          if (session !== row || row.fetching !== attempt || !authorized(row) || (row.download == null && !allowed()) || !backgroundPermit()) {
            staged?.delete(); if (session === row) retire("policy"); return@post
          }
          row.fetching = null
          if (staged == null) {
            if (network != null && (wifi() != network || row.retries++ < 2)) {
              row.downloadPercent = -1
              main.postAtTime({ processTransfer(row) }, row, SystemClock.uptimeMillis() + 3000)
            } else failed(row)
            return@post
          }
          if (!OfflineAudioFiles.install(staged, target)) { staged.delete(); failed(row); return@post }
          row.saved = true; row.downloadPercent = -1
          processTransfer(row)
        }
      }
      return
    }
    state(row, "stopped", "user")
    if (row.index + 1 < row.plan.size) { selectNext(row); processTransfer(row) }
    else retire("ended")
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

  private fun checkpoint(revision: String): ListeningCheckpoint? {
    if (!ListeningHost.supports(host.context.packageName) || !backgroundPermit() ||
        !revision.matches(Regex("[a-f0-9]{32}"))) return null
    val scope = config() ?: return null
    return ListeningCheckpoint(host.context.noBackupFilesDir, scope.user, scope.publisher, scope.appId, scope.version, revision)
  }

  private var recoveryPending = false
  private fun recover(request: JSONObject, push: (JSONObject) -> Unit) {
    val id = request.opt("id") as? String ?: return
    val revision = request.opt("revision") as? String ?: return
    if (recoveryPending || !allowed() || request.length() != 3 || !requestId.matches(id)) return
    val grant = permit() ?: return
    val record = checkpoint(revision) ?: return
    recoveryPending = true
    disk.execute {
      val point = record.read(System.currentTimeMillis())
      main.post {
        recoveryPending = false
        if (allowed() && backgroundPermit() && grant == permit()) {
          if (point == null) {
            push(JSONObject().put("type", "media.experimental.unavailable").put("id", id))
            return@post
          }
          push(JSONObject().put("type", "media.experimental.recovered").put("id", id).put("revision", revision)
            .put("index", point.index()).put("position", point.millis() / 1000.0))
        }
      }
    }
  }

  private fun remember(row: Session, millis: Int, force: Boolean = false) {
    val record = row.checkpoint ?: return
    if (!backgroundPermit() || row.finished || millis !in 0..row.limitMs) return
    val now = SystemClock.elapsedRealtime()
    if (row.lastCheckpoint >= 0 && (row.lastMillis == millis || !force && now - row.lastCheckpoint < 3000)) return
    row.lastMillis = millis
    row.lastCheckpoint = now
    val index = row.index
    disk.execute { runCatching { record.save(index, millis, System.currentTimeMillis()) } }
  }

  private var saveStatusPending = false
  private fun saveStatus(request: JSONObject, cancel: Boolean, push: (JSONObject) -> Unit) {
    val id = request.opt("id") as? String ?: return
    val revision = request.opt("revision") as? String ?: return
    val grant = permit() ?: return
    val scope = config() ?: return
    if (saveStatusPending || !ListeningHost.supports(host.context.packageName) ||
        !allowed() || !RoutingTransport.offlineSaveReviewAvailable(generation, scope) ||
        request.length() != 3 || !requestId.matches(id) || !revision.matches(Regex("[a-f0-9]{32}"))) return
    fun reply(status: IndependentAudioSave.Status?) {
      RoutingTransport.withOfflineSaveReview(generation, scope) {
        if (!allowed() || grant != permit()) return@withOfflineSaveReview
        if (status == null) {
          push(JSONObject().put("type", "media.experimental.unavailable").put("id", id))
        } else {
          val state = status.terminal?.name?.lowercase(java.util.Locale.ROOT) ?: "working"
          push(JSONObject().put("type", "media.experimental.saveStatus.result").put("id", id).put("revision", revision)
            .put("state", state).put("completed", status.completed).put("index", status.index).apply {
              status.savedMask?.let { put("savedMask", it) }
            })
        }
      }
    }
    if (cancel) {
      val stopped = RoutingTransport.withOfflineSaveReview(generation, scope) {
        val review = session?.takeIf { it.independentSave && !it.independentStarted && it.revision == revision }
        if (review != null) {
          retire("user")
          IndependentAudioSave.Status(0, 0, 0, false, OfflineSaveReceipt.State.CANCELLED)
        } else IndependentAudioSave.cancelFromGuest(scope, revision)
      }
      if (stopped != null) { reply(stopped); return }
    }
    saveStatusPending = true
    IndependentAudioSave.fetchStatus(host.context, scope, revision) {
      saveStatusPending = false
      reply(it)
    }
  }

  fun hasSession() = session != null
  fun receive(request: JSONObject, push: (JSONObject) -> Unit) {
    if (request.opt("type") == "media.experimental.feedBase") {
      val id = request.opt("id") as? String ?: return
      val url = request.opt("url") as? String ?: return
      if (ListeningHost.supports(host.context.packageName) && request.length() == 3 &&
          requestId.matches(id) && allowed() && permit() != null && config()?.grantedDomains?.contains("resource") == true) {
        val base = ResourceHttpsRequestOwner.INSTANCE.takeFeedBase(generation, url)
        push(JSONObject().put("type", "media.experimental.feedDirectory").put("id", id).put("directory", base ?: ""))
      }
      return
    }
    when (request.opt("type")) {
      "media.experimental.recover" -> { recover(request, push); return }
      "media.experimental.saveStatus" -> { saveStatus(request, false, push); return }
      "media.experimental.cancelSave" -> { saveStatus(request, true, push); return }
    }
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
    if (request.opt("type") == "media.experimental.listening") {
      if (!ListeningHost.supports(host.context.packageName) || !allowed() || permit() == null ||
          row.format == null || !backgroundPermit() || fields != setOf("type", "sessionId", "action")) return
      val action = request.opt("action") as? String ?: return
      when (action) {
        "cancel-next" -> if (!row.transfer) {
          row.plan = row.plan.take(row.index + 1)
          if (row.advancing) retire("user")
        }
        "observe" -> { row.observing = true; listeningSnapshot(row) }
        "rate-1", "rate-1.25", "rate-1.5", "rate-2" -> if (row.observing) systemCommand(row, action, 0)
        "sleep-off", "sleep-15", "sleep-30", "sleep-60", "sleep-end" ->
          if (row.observing && !row.shellTimer) systemCommand(row, action, 0)
      }
      return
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
    if (request.has("format") && (format !in setOf("mp3", "m4a", "aac", "detect") || !allowProgressive())) {
      reject("Finite audio needs renewed Media access."); return
    }
    val url = (request.opt("url") as? String)?.takeIf { it.toByteArray(Charsets.UTF_8).size in 1..8192 }
    val target = try { url?.let { PublishedHttpsTransport.validateRequest(it, PublishedHttpsRequestOwner.addressPolicy()) } }
      catch (_: Exception) { null }
    if (request.opt("owner") != "shell" || request.keys().asSequence().toSet().minus(setOf("metadata", "format", "plan")) != createFields ||
        target == null || url == null ||
        target.path.endsWith(".m3u8", ignoreCase = true)) { reject("Unsupported media source."); return }
    val prior = active?.session
    if (active !== this && prior?.systemAudio != null && !prior.finished) {
      reject("Stop the current audio player before changing sources."); return
    }
    val row = Session("media-" + UUID.randomUUID(), url, target.host, format, NativeMediaMetadata(request.optJSONObject("metadata")), push)
    if (request.has("plan") && !plan(row, request.optJSONObject("plan") ?: return reject("Invalid plan."))) {
      reject("Unsupported listening plan."); return
    }
    if (row.transfer && prior != null && !prior.finished) { reject("Stop playback before managing downloads."); return }
    active?.retire("preempted")
    session = row; active = this; created++
    show(row)
    push(result.put("sessionId", row.id).put("owner", "shell"))
    state(row, "paused")
    capabilities(row)
    row.push(JSONObject().put("type", "media.controls").put("sessionId", row.id).put("controls", JSONArray(listOf("play", "pause", "stop"))))
  }

  private fun locateDownload(row: Session) {
    if (row.format != null && backgroundPermit()) {
      config()?.let { scope ->
        row.offlineTarget = OfflineAudioFiles.target(host.context, scope, row.url)
        row.saved = row.offlineTarget?.isFile == true
      }
    }
  }

  private fun requestWebViewFocus(row: Session): Boolean = !MediaApprovalFocus.usesGuestPlaybackControl(
    row.plan.isNotEmpty() && !row.transfer, row.format != null && backgroundPermit(), row.saveOffline,
  )

  private fun show(row: Session) {
    locateDownload(row)
    val summary = row.plan.mapIndexed { index, item -> (index+1).toString()+". "+item.host+"\n"+item.details.title.replace(Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]"), " ").take(60) }.joinToString("\n")
    val policy = when {
      row.transfer -> (when (row.mode) {
        "remove" -> "Remove saved audio"
        "wifi" -> "Save on Wi-Fi only · up to 256 MiB each"
        else -> "Save offline · up to 256 MiB each"
      }) + (when {
        row.mode == "remove" -> ""
        row.independentSave -> "\nContinues after closing this card for up to 30 minutes. Interrupted Wi-Fi copies may retry twice. Cancel from Home or the download notice."
        else -> "\nContinues in background while this card stays open"
      }) + "\n" + summary
      row.plan.size > 1 -> "Play in order, including while locked · up to 256 MiB each\n$summary"
      row.saved -> "Saved offline · Plays while locked"
      row.format == null -> "Downloads video · Up to 256 MiB"
      backgroundPermit() -> "Plays while locked · Up to 256 MiB"
      else -> "Foreground audio · Up to 256 MiB"
    }
    val approval = MediaApproval(host.context, row.hostName, row.kind, policy, row.offlineTarget != null && !row.saved && !row.transfer && row.plan.size <= 1,
      { trustedPlay(row) }, {
        if (session === row) retire("user", requestWebViewFocus = requestWebViewFocus(row))
      })
    if (row.transfer) approval.transferLabel(if (row.mode == "remove") "Remove" else "Save")
    panel = approval
    host.addView(approval, LinearLayout.LayoutParams(-2, -2))
    layout()
    approvalFocusChanged()
    onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "approval", "kind" to row.kind))
  }

  private fun showDock(row: Session) {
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

  fun isApproval(view: View) = view is MediaApproval

  fun approvalFocusChanged(visible: Boolean = true) {
    (panel as? MediaApproval)?.setFocusedOffer(visible && inputFocused() && allowed() && permit() != null)
  }

  fun layout() {
    val controls = panel ?: return
    if (host.width <= 0 || host.height <= 0) return
    if (controls is MediaApproval) {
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
    val approval = panel as? MediaApproval
    if (approval != null && (!approval.play.isEnabled || !inputFocused())) return
    if (row.started) {
      if (row.systemAudio == null) row.consent = null
      pause(row, "user"); return
    }
    if (row.fetching != null || row.independentStarted) return
    val receipt = permit() ?: return
    if (row.independentSave) {
      val scope = config() ?: return
      if (!RoutingTransport.offlineSaveReviewAvailable(generation, scope)) { retire("policy"); return }
      val sources = row.plan.mapIndexed { index, entry ->
        IndependentAudioSave.Source(entry.url, if (index == 0) row.format ?: return else "detect")
      }
      row.consent = receipt
      if (!backgroundPermit() || !IndependentAudioSave.start(host.context, generation, scope, row.revision, row.id,
          row.mode == "wifi", sources) { status -> reportIndependentSave(row, status) }) {
        row.consent = null
        approval?.busy("Another offline save or access change is in progress. Try again.")
        return
      }
      row.independentStarted = true
      removeCard()
      onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "retired"))
      state(row, "buffering")
      return
    }
    if (!MediaPlaybackReservation.acquire(row)) {
      val hint = MediaPlaybackReservation.hint()
      label?.text = hint
      approval?.busy(hint)
      return
    }
    row.reserved = true
    if (approval != null) row.saveOffline = approval.save.isChecked && row.offlineTarget != null
    row.consent = receipt
    if (row.transfer) {
      removeCard()
      onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "retired"))
      row.saveOffline = true
      if (row.mode == "remove") { processTransfer(row); return }
      val job = MediaDownloadService.Job(row.id, {
        if (session === row) processTransfer(row)
      }, { if (session === row) retire("user") })
      row.download = job
      if (!MediaDownloadService.start(host.context, job)) { failed(row); return }
      // A missing Wi-Fi route must not hold a foreground service forever.
      main.postAtTime({ if (session === row) retire("error") }, row, SystemClock.uptimeMillis() + 30 * 60_000L)
      return
    }
    if (approval != null && (row.format == null || !backgroundPermit())) {
      removeCard()
      onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "retired"))
      showDock(row)
    }
    if (row.format != null) {
      if (row.systemAudio == null && backgroundPermit()) {
        if (row.plan.isNotEmpty()) row.checkpoint = checkpoint(row.revision)
        row.systemAudio = NativeSystemAudio.start(host.context, row.id) { action, position -> systemCommand(row, action, position) }
        if (row.systemAudio == null) { failed(row); return }
        // The guest can move to its playback control when it receives the outcome.
        removeCard(requestWebViewFocus = approval == null || requestWebViewFocus(row))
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

  private fun reportIndependentSave(row: Session, status: IndependentAudioSave.Status) {
    if (session !== row) return
    val scope = config()
    if (scope == null || !RoutingTransport.offlineSaveEndpointAvailable(generation, scope)) { retire(); return }
    row.index = status.index
    row.saved = status.completed > status.index
    row.downloadPercent = if (row.saved || status.waiting) -1 else status.progress
    row.waiting = status.waiting
    when (status.terminal) {
      null -> state(row, if (row.saved) "stopped" else "buffering")
      OfflineSaveReceipt.State.COMPLETED -> { state(row, "stopped", "user"); retire("ended") }
      OfflineSaveReceipt.State.CANCELLED -> retire("user")
      OfflineSaveReceipt.State.INTERRUPTED -> failed(row)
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
    if (row.saved) {
      val file = row.offlineTarget
      if (file == null || !file.isFile) { failed(row); return }
      row.file = file
      prepare(row, null, file)
      return
    }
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
      val directory = File(host.context.cacheDir, "hypergolic-finite-audio-file-v1")
      val source = try {
        when {
          row.saveOffline -> {
            // When Play and Save are approved together, use one sequential MP3 response for both.
            staged = stage(row, attempt, directory, cancelled, playWhileSaving = format == "mp3" || format == "detect")
            null
          }
          MediaHttpsFile.requestHint(format, row.url) == "mp3" &&
            GrowingAudioFile.preRoll(row.resumeMs) < MediaHttpsFile.MAX_BYTES -> try {
            staged = stage(row, attempt, directory, cancelled, probeMp3 = true)
            null
          } catch (candidate: PublishedHttpsMediaReader.SeekableCandidate) {
            ProgressiveAudioSource.open(candidate.destination, format, cancelled, resolved = true)
          }
          else -> ProgressiveAudioSource.open(row.url, format, cancelled)
        }
      } catch (fallback: PublishedHttpsMediaReader.MediaHttpRange.Unavailable) {
        staged = stage(row, attempt, directory, cancelled, fallback.destination)
        null
      } catch (_: Exception) { null }
      main.post {
        row.networkActive = false; releaseReservation(row)
        if (session !== row || row.fetching !== attempt || !canOutput(row)) {
          source?.close(); staged?.delete()
          if (session === row && row.restartAfterDrain) {
            row.restartAfterDrain = false
            systemCommand(row, "play", 0)
          }
          return@post
        }
        row.fetching = null
        if (source == null && staged == null) { failed(row); return@post }
        if (row.saveOffline) {
          val file = staged
          val target = row.offlineTarget
          if (file == null || target == null || !OfflineAudioFiles.install(file, target)) {
            file?.delete(); failed(row); return@post
          }
          row.saved = true; row.downloadPercent = -1
          staged = target
        }
        if (row.growing != null) {
          row.file = staged
          // A sequential response becomes a seekable private file only after
          // exact EOF and format validation, including for temporary playback.
          if (row.prepared) {
            capabilities(row)
            state(row, status(row))
          }
          return@post
        }
        row.chapters = source?.chapters ?: AudioChapters.EMPTY
        row.progressive = source; row.file = staged; label?.text = row.hostName
        prepare(row, null, staged)
      }
    }
  }

  private fun stage(row: Session, fetch: Fetch, directory: File, cancelled: PublishedHttpsTransport.Cancellation,
                    fallback: String? = null, probeMp3: Boolean = false, playWhileSaving: Boolean = false): File? {
    val format = row.format
    var preRoll = if ((probeMp3 || fallback != null || playWhileSaving) && (format == "mp3" || format == "detect"))
      GrowingAudioFile.preRoll(row.resumeMs) else Long.MAX_VALUE
    var streaming: GrowingAudioFile? = null
    val destination = File(directory, if (format == null) "video.mp4" else "audio.$format")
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
      val request = when {
        fallback != null -> MediaHttpsFile.Request.RESOLVED
        probeMp3 -> MediaHttpsFile.Request.PROBE_MP3
        else -> MediaHttpsFile.Request.FULL
      }
      val requestedAt = SystemClock.elapsedRealtime()
      MediaHttpsFile.download(fallback ?: row.url, PublishedHttpsRequestOwner.addressPolicy(), cancelled,
        fetch.deadline, destination, request) { written, total ->
        if (streaming == null && GrowingAudioFile.ready(preRoll, written, total, SystemClock.elapsedRealtime() - requestedAt)) {
          if (format == "detect" && MediaHttpsFile.detectFileAudio(destination) != "mp3") {
            preRoll = Long.MAX_VALUE
            return@download
          }
          val chapters = AudioChapters.read(destination)
          val file = GrowingAudioFile(destination, total, cancelled)
          streaming = file
          main.post {
            if (session === row && row.fetching === fetch && canOutput(row)) {
              row.chapters = chapters
              row.growing = file
              prepare(row, null, null)
            } else runCatching { file.close() }
          }
        }
        streaming?.publish(written, false)
        val now = SystemClock.elapsedRealtime()
        if ((row.saveOffline || format == null || preRoll >= total) && now - lastProgress >= 500 &&
            fetch.progressPending.compareAndSet(false, true)) {
          lastProgress = now
          main.post {
            fetch.progressPending.set(false)
            if (session === row && row.fetching === fetch) {
              row.downloadPercent = (written * 100L / total).toInt()
              label?.text = "${row.hostName} · Downloading ${row.downloadPercent}%"
              if (row.saveOffline) state(row, if (row.prepared) status(row) else "buffering")
            }
          }
        }
      }
      check(if (format == null) FiniteMp4.accepts(destination, check) else MediaHttpsFile.acceptsAudio(destination, format, check))
      check.run()
      streaming?.let { it.publish(it.size(), true) }
      success = true
      destination
    } catch (candidate: PublishedHttpsMediaReader.SeekableCandidate) {
      throw candidate
    } catch (_: Exception) { null }
    finally {
      if (!success) {
        runCatching { streaming?.close() }
        if (ownsDirectory) destination.delete()
      }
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
    val prepareMs = if (row.progressive != null || row.growing != null) 45_000L else 10_000L
    main.postAtTime({
      if (session === row && row.player === player && !row.prepared) failed(row)
    }, row, android.os.SystemClock.uptimeMillis() + prepareMs)
    try {
      row.systemAudio?.configurePlayback(player)
      player.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
      // The platform decoder only sees private bytes, never the network URL.
      if (file != null) file.inputStream().use { player.setDataSource(it.fd) }
      else player.setDataSource(row.growing?.let(::StreamingMp3) ?: checkNotNull(row.progressive))
      if (file != null && row.systemAudio != null && (row.format == "mp3" || row.format == "detect")) {
        disk.execute {
          val chapters = AudioChapters.read(file)
          main.post {
            if (session === row && row.player === player) {
              row.chapters = chapters
              if (row.prepared) state(row, status(row))
            }
          }
        }
      }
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
      player.setOnSeekCompleteListener {
        if (session !== row || row.player !== player) return@setOnSeekCompleteListener
        if (row.prepared) {
          row.finished = false
          state(row, status(row))
        } else if (holder == null && row.decoderReady) {
          finishAudioPreparation(row)
        }
      }
      player.setOnCompletionListener {
        if (session === row && row.player === player) {
          // A truncated response cannot count as a completed item or start a successor.
          if (row.growing != null && row.file == null) { failed(row); return@setOnCompletionListener }
          row.progressive?.playback(null)
          row.checkpoint?.let { record -> disk.execute { record.clear(System.currentTimeMillis()) } }
          val wasPlaying = row.started
          row.started = false; row.finished = true; row.resumeMs = 0
          abandonAudioFocus(row)
          playButton?.text = "Play ${row.kind}"
          val sleeping = row.sleepMode == "end" || row.chapterEndMs > 0 || sleepDue(row)
          if (wasPlaying && !sleeping && continuePlan(row)) return@setOnCompletionListener
          cancelTimer(row)
          state(row, "stopped", if (sleeping) "user" else "ended")
        }
      }
      player.setOnErrorListener { _, _, _ -> if (session === row && row.player === player) failed(row); true }
      player.prepareAsync()
    } catch (_: Exception) { failed(row) }
  }

  private fun prepareAudio(row: Session, player: MediaPlayer) {
    if (player.duration !in 1..row.limitMs || player.videoWidth != 0 || player.videoHeight != 0) { failed(row); return }
    player.setVolume(row.volume, row.volume)
    // Keep the prepare deadline active until the initial seek completes.
    if (row.resumeMs > 0 && row.seekable) {
      player.seekTo(row.resumeMs.coerceAtMost(player.duration).toLong(), MediaPlayer.SEEK_CLOSEST)
    } else finishAudioPreparation(row)
  }

  private fun finishAudioPreparation(row: Session) {
    row.prepared = true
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
    if (expireSleep(row)) return
    player.start(); row.started = true
    // A paused player can retain its previous non-default PlaybackParams.
    if (row.systemAudio != null && (row.speed != 1f || runCatching { player.playbackParams.speed != 1f }.getOrDefault(false))) {
      applySpeed(row, row.speed)
    }
    row.progressive?.playback(worker)
    playButton?.isEnabled = true; playButton?.text = "Pause ${row.kind}"
    poll(row)
    capabilities(row)
  }
  private fun poll(row: Session) {
    main.removeCallbacksAndMessages(row)
    if (session !== row || !row.started || expireSleep(row)) return
    if (!canOutput(row)) {
      if (row.systemAudio != null) retire("policy")
      else { row.consent = null; pause(row, "focus-lost") }
      return
    }
    if (row.player?.duration?.let { it !in 1..row.limitMs } == true) { failed(row); return }
    state(row, status(row))
    main.postAtTime({ poll(row) }, row, android.os.SystemClock.uptimeMillis() + 500)
  }
  private fun pause(row: Session, reason: String?) {
    if (row.transfer || row.advancing) { retire("user"); return }
    row.progressive?.playback(null)
    row.restartAfterDrain = false
    val wasPlaying = row.started
    row.started = false
    if (wasPlaying && row.prepared) row.player?.let { remember(row, it.currentPosition, true) }
    main.removeCallbacksAndMessages(row)
    row.fetching?.cancelled = true; row.fetching = null
    row.downloadPercent = -1
    if (row.format != null && (row.systemAudio == null || row.growing != null && row.file == null)) {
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
  private fun canSeek(row: Session) = row.seekable && (row.format == null || row.progressive != null || row.file != null)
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
  private fun state(row: Session, reported: String, reason: String? = null) {
    val failed = reason == "error"
    val decoder = if (row.prepared && !failed) row.player else null
    val duration = decoder?.duration ?: -1
    val sample = decoder?.currentPosition
    val playingAudio = row.systemAudio != null && row.started && (reported == "playing" || reported == "buffering")
    val status = when (row.position.motion(playingAudio, sample, SystemClock.elapsedRealtime())) {
      MediaPlaybackPosition.Motion.WAITING -> "buffering"
      MediaPlaybackPosition.Motion.STALLED -> { pause(row, null); return }
      else -> reported
    }
    val value = JSONObject().put("type", "media.state").put("sessionId", row.id).put("status", status).put("volume", row.volume.toDouble())
    if (reason != null) value.put("reason", reason)
    row.position.seconds(sample, duration, row.limitMs, row.resumeMs, failed)?.let {
      value.put("position", it)
      if (status == "playing" || status == "paused" && row.lastCheckpoint >= 0)
        remember(row, (it * 1000).toInt(), status == "paused")
    }
    if (duration >= 0) value.put("duration", duration.coerceAtMost(row.limitMs) / 1000.0)
    row.systemAudio?.let { system ->
      onAudio?.invoke(mapOf("mediaId" to row.id, "host" to row.hostName, "title" to row.metadata.title,
        "artist" to row.metadata.artist, "status" to status,
        "saved" to row.saved, "download" to row.downloadPercent,
        "speed" to row.speed.toDouble(), "sleep" to (if (row.chapterEndMs > 0) "chapter" else row.sleepMode),
        "chapterAvailable" to (sample != null && row.chapters.endAt(sample, duration) > 0),
        "seekable" to (row.prepared && canSeek(row)), "position" to value.optDouble("position", 0.0),
        "duration" to value.optDouble("duration", 0.0)))
      val title = row.metadata.displayText.ifEmpty { row.hostName }
      system.update(NativeSystemAudio.State(title, status, (value.optDouble("position", 0.0) * 1000).toLong(),
        (value.optDouble("duration", 0.0) * 1000).toLong(), row.prepared && canSeek(row), row.speed))
    }
    listeningSnapshot(row)
    row.push(value)
  }

  private fun listeningSnapshot(row: Session) {
    if (!row.observing || row.consent == null || !backgroundPermit()) return
    row.push(JSONObject().put("type", "media.experimental.snapshot").put("sessionId", row.id)
      .put("ready", row.prepared && !row.finished).put("rate", row.speed.toDouble())
      .put("sleep", row.sleepMode).put("fast", row.prepared)
      .put("saved", row.saved).put("download", row.downloadPercent).apply {
        if (row.revision.isNotEmpty()) put("revision",row.revision).put("index",row.index).put("waiting",row.waiting)
      })
  }

  private fun applySpeed(row: Session, speed: Float) {
    val player = row.player ?: return
    // Setting PlaybackParams on a paused player can start it. Defer until Play.
    if (!row.started) { row.speed = speed; return }
    row.speed = runCatching {
      player.playbackParams = player.playbackParams.setSpeed(speed).setPitch(1f)
      player.playbackParams.speed
    }.getOrElse { runCatching { player.playbackParams.speed }.getOrDefault(1f) }
  }

  private fun cancelTimer(row: Session) {
    row.timer?.let { main.removeCallbacks(it) }
    row.chapterEndMs = 0
    row.timer = null; row.sleepAt = 0; row.sleepMode = "off"; row.shellTimer = false
  }

  private fun sleepDue(row: Session) =
    (row.sleepAt != 0L && SystemClock.elapsedRealtime() >= row.sleepAt) ||
      (row.chapterEndMs > 0 && row.prepared && (row.player?.currentPosition ?: 0) >= row.chapterEndMs)

  private fun expireSleep(row: Session): Boolean {
    if (session !== row || !sleepDue(row)) return false
    cancelTimer(row)
    pause(row, "user")
    return true
  }

  private fun setTimer(row: Session, mode: String) {
    cancelTimer(row)
    row.sleepMode = mode
    val minutes = mode.toLongOrNull() ?: return
    row.sleepAt = SystemClock.elapsedRealtime() + minutes * 60_000
    val task = Runnable { expireSleep(row) }
    row.timer = task
    main.postDelayed(task, minutes * 60_000)
  }

  private fun systemCommand(row: Session, action: String, position: Long) {
    if (session !== row || row.systemAudio == null) return
    if (!backgroundPermit()) { retire("policy"); return }
    when (action) {
      "play" -> if (!row.started) {
        if (row.prepared) resume(row)
        else if (row.fetching == null && !row.advancing && !row.releaseUncertain) {
          // A rapid Pause → Play can race the retiring sequential reader.
          // Remember only explicit system input. A later pause cancels it.
          if (row.networkActive) row.restartAfterDrain = true
          else row.consent?.let { startAudio(row, it) }
        }
      }
      "pause" -> pause(row, "user")
      "stop" -> retire("user")
      "focus-lost" -> pause(row, "focus-lost")
      "backend-exited" -> retire("backend-exited")
      "remove-offline" -> if (row.saved && row.offlineTarget?.delete() == true) {
        row.saved = false
        retire("user")
      }
      "rewind", "forward" -> if (row.prepared && canSeek(row)) row.player?.let {
        val offset = if (action == "rewind") -15_000L else 15_000L
        systemCommand(row, "seek", (it.currentPosition + offset).coerceAtLeast(0L))
      }
      "rate-1", "rate-1.25", "rate-1.5", "rate-2" -> if (row.prepared) {
        applySpeed(row, action.substringAfter('-').toFloat())
        state(row, status(row))
      }
      "sleep-chapter" -> if (row.prepared && !row.finished) row.player?.let {
        val end = row.chapters.endAt(it.currentPosition, it.duration)
        if (end > 0) {
          cancelTimer(row)
          row.chapterEndMs = end
          row.shellTimer = true
          state(row, status(row))
        }
      }
      "sleep-off", "sleep-15", "sleep-30", "sleep-60", "sleep-end" -> if (row.prepared && !row.finished) {
        setTimer(row, action.substringAfter('-'))
        state(row, status(row))
      }
      "seek" -> if (row.prepared && canSeek(row) && position >= 0) row.player?.let {
        row.progressive?.discardAhead()
        it.seekTo(position.coerceAtMost(it.duration.coerceAtLeast(0).toLong()), MediaPlayer.SEEK_CLOSEST)
      }
    }
  }

  fun focusChanged() {
    val row = session ?: return
    val focused = allowed()
    if (panel is MediaApproval) approvalFocusChanged()
    else panel?.visibility = if (focused) View.VISIBLE else View.INVISIBLE
    if (row.systemAudio != null || row.download != null) {
      if (!backgroundPermit()) retire("policy")
      return
    }
    if (!focused) {
      if (row.transfer) { retire("focus-lost"); return }
      row.consent = null
      pause(row, "focus-lost")
    }
  }
  private fun authorized(row: Session) = if (row.systemAudio != null || row.download != null) backgroundPermit() else row.consent?.let { permit() == it } == true
  private fun canOutput(row: Session) = authorized(row) && (row.systemAudio != null || allowed())
  private fun failed(row: Session) { state(row, "stopped", "error"); retire("error") }
  private fun releasePlayer(row: Session) {
    row.chapters = AudioChapters.EMPTY
    if (row.chapterEndMs > 0) cancelTimer(row)
    runCatching { row.growing?.close() }
    row.growing = null
    val source = row.progressive
    row.progressive = null
    if (source != null) {
      row.networkActive = source.closeWhenDrained {
        main.post { row.networkActive = false; releaseReservation(row); advanceAfterDrain(row) }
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
  fun retire(reason: String? = null, requestWebViewFocus: Boolean = true) {
    val row = session ?: return
    if (row.started && row.prepared && reason == "user") row.player?.let { remember(row, it.currentPosition, true) }
    if (reason == "policy") row.checkpoint?.let { record -> disk.execute { record.clear(System.currentTimeMillis()) } }
    session = null; row.retired = true; MediaPlaybackReservation.draining(row); if (active === this) active = null
    row.fetching?.cancelled = true; row.fetching = null
    main.removeCallbacksAndMessages(row)
    releasePlayer(row)
    cancelTimer(row)
    if (row.independentStarted) {
      IndependentAudioSave.detach(row.id)
      if (reason == "user") IndependentAudioSave.cancel(row.id)
    }
    row.download?.let { MediaDownloadService.finish(host.context, it) }; row.download = null
    row.systemAudio?.close(); row.systemAudio = null
    releaseReservation(row); if (!row.saved) row.file?.delete()
    removeCard(requestWebViewFocus)
    onAudio?.invoke(mapOf("mediaId" to row.id, "status" to "retired"))
    if (reason != null) row.push(JSONObject().put("type", "media.session.ended").put("sessionId", row.id).put("reason", reason))
  }
  private fun removeCard(requestWebViewFocus: Boolean = true) {
    (panel as? MediaApproval)?.setFocusedOffer(false, requestWebViewFocus)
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
    private val disk = Executors.newSingleThreadExecutor { Thread(it, "hypergolic-listening-position").apply { isDaemon = true } }
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "hypergolic-finite-video").apply { isDaemon = true } }
    private var active: NativeFiniteVideo? = null
    fun controlAudio(generation: String, mediaId: String, action: String) {
      val owner = active?.takeIf { it.generation == generation } ?: return
      val row = owner.session?.takeIf { it.id == mediaId && it.systemAudio != null } ?: return
      when (action) {
        "play", "pause", "stop", "remove-offline", "rewind", "forward", "sleep-chapter", "rate-1", "rate-1.25", "rate-1.5", "rate-2" ->
          owner.systemCommand(row, action, 0)
        "sleep-off", "sleep-15", "sleep-30", "sleep-60", "sleep-end" -> {
          owner.systemCommand(row, action, 0)
          row.shellTimer = row.sleepMode != "off"
        }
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
            listOf("audio.mp3", "audio.m4a", "audio.aac", "audio.detect").forEach { File(audio, it).delete() }
          }
        }
      }
    }
    fun revokeGenerations(generations: Set<String>) {
      active?.takeIf { it.generation in generations }?.retire("policy")
    }
  }
}
