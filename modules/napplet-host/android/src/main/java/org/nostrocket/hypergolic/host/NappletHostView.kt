package org.nostrocket.hypergolic.host

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Insets
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Message
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager
import android.webkit.*
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebMessageCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import org.json.JSONArray
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.Collections
import java.util.WeakHashMap

/** Owns one trusted document. No arbitrary URL, HTML or privileged operation prop. */
@SuppressLint("SetJavaScriptEnabled")
class NappletHostView(context: Context, appContext: AppContext) : ExpoView(context, appContext), AndroidGamepads.Observer {
  private val onHostEvent by EventDispatcher()
  override val shouldUseAndroidLayout = true
  private var sessionId: String? = null
  @Volatile private var configuration: CapabilityConfiguration? = null
  private var published: PublishedClaims? = null
  private var publishedSource: String? = null
  private var publishedReader: PublishedArtifactReadOwner? = null
  private val generation = UUID.randomUUID().toString()
  @Volatile private var live = false
  @Volatile private var loaded = false
  @Volatile private var ready = false
  @Volatile private var disposed = false
  @Volatile private var active = false
  private var lastControllerSnapshot: String? = null
  private var gameControlsEnabled = false
  private var inputBlocked = false
  private var restoreEditorFocus = false
  private var expectedUrl: String? = null
  private var closeCheckId: String? = null
  private var closeCheckDeadline = 0L
  private val pendingNativeReplies = mutableMapOf<String, Long>()
  private val deferredMedia = linkedMapOf<Pair<String, String>, () -> Unit>()
  private var closeUnsafeUntil = 0L
  private var pickerFaultProof: String? = null
  private val webView = WebView(context)
  private val finiteVideo = NativeFiniteVideo(this, generation, { RoutingTransport.mediaRevision(generation) },
    { configuration?.mediaProfile in setOf("owners-progressive-audio-v1", "owners-background-audio-v1") },
    { RoutingTransport.backgroundMediaAllowed(generation) }, { acceptsControllerInput() }, { configuration }) {
    live && ready && loaded && !disposed && active && mediaForeground &&
      published != null && configuration?.grantedDomains?.contains("media") == true && webView.url == expectedUrl
  }
  init {
    finiteVideo.onAudio = { state ->
      configuration?.sessionId?.let { id ->
        onHostEvent(mapOf("type" to "shell-audio", "generation" to generation, "sessionId" to id, "audio" to state))
      }
    }
  }
  private val liveRadio = NativeLiveRadio(this, generation, { if (configuration?.mediaProfile != null) LiveMP3Owner.PROFILE else null }, { configuration?.snapshot },
    { RoutingTransport.liveMediaRevision(generation) }) {
    live && ready && loaded && !disposed && active && mediaForeground &&
      published != null && configuration?.grantedDomains?.contains("media") == true && webView.url == expectedUrl
  }
  init {
    liveRadio.onAudio = finiteVideo.onAudio
    liveRadio.inputFocused = { acceptsControllerInput() }
  }
  private var guestOutputAllowed = true
  private var guestOutputManaged = false
  private val guestMedia = NativeGuestMedia(this, generation, { RoutingTransport.mediaRevision(generation) }, {
    live && ready && loaded && !disposed && active && mediaForeground && published != null &&
      configuration?.mediaProfile in setOf("owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1") && webView.url == expectedUrl &&
      WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)
  }, ::setGuestMediaOutput)
  private val imeLocation = IntArray(2)
  private var imeMargin = 0
  private var playerMargin = 0
  private var arrangingPlayers = false
  private val playerLayoutChanged = OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
    // Metadata, text size and video dimensions can change outside the host layout pass.
    if (!arrangingPlayers && !disposed) fitGuestAbovePlayers()
  }
  private val assetLoader = WebViewAssetLoader.Builder()
    .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context)).build()

  init {
    synchronized(publishedViews) { publishedViews.add(this) }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(webView, true)
    webView.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    // The opaque shell surface supplies the active palette until the guest paints.
    webView.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    }
    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = false
      allowFileAccess = false
      allowContentAccess = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      mediaPlaybackRequiresUserGesture = true
      setGeolocationEnabled(false)
      cacheMode = WebSettings.LOAD_NO_CACHE
    }
    CookieManager.getInstance().setAcceptCookie(false)
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)
    webView.setDownloadListener { _, _, _, _, _ -> }
    webView.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) {
        callback?.invoke(origin, false, false)
      }
      override fun onShowFileChooser(view: WebView?, callback: ValueCallback<Array<Uri>>?, params: FileChooserParams?): Boolean {
        if (callback == null) return true
        val openMode = params?.mode
        val opensFiles = openMode == FileChooserParams.MODE_OPEN || openMode == FileChooserParams.MODE_OPEN_MULTIPLE
        if (view !== webView || !opensFiles || params?.isCaptureEnabled != false || !maySelectFile()) {
          callback.onReceiveValue(null); return true
        }
        SelectedFilePicker.choose(appContext.currentActivity, generation, { maySelectFile() }, callback)
        schedulePickerFaultProof()
        return true
      }
      override fun onCreateWindow(view: WebView?, dialog: Boolean, gesture: Boolean, result: Message?) = false
      override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
        result?.cancel(); return true
      }
      override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
        result?.cancel(); return true
      }
      override fun onJsPrompt(view: WebView?, url: String?, message: String?, value: String?, result: JsPromptResult?): Boolean {
        result?.cancel(); return true
      }
    }
    webView.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val uri = request.url
        val allowedOrigin = uri.scheme == "https" && uri.host == HOST && uri.port == -1 && uri.userInfo == null
        val allowedPath = (request.isForMainFrame && uri.toString() == expectedUrl) ||
          (!request.isForMainFrame && uri.path == "/assets/runtime/host.js" && uri.query == null && uri.fragment == null)
        if (!live || !allowedOrigin || !allowedPath || request.method != "GET") return blocked()
        return assetLoader.shouldInterceptRequest(uri)?.also {
          it.responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff")
        } ?: blocked()
      }
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (request.isForMainFrame || (configuration != null && ready)) fail("navigation-blocked")
        return true
      }
      override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        if (url != expectedUrl || loaded) { fail("navigation-blocked"); view.stopLoading() }
      }
      override fun onPageFinished(view: WebView, url: String?) {
        if (live && url == expectedUrl) { loaded = true; updateMediaPlayback() }
      }
      override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) { handler.cancel() }
      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) fail("host-load-failed")
      }
      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        if (view === webView) fail("renderer-stopped", if (detail.didCrash()) "crashed" else "terminated")
        return true
      }
    }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      // This all-frame policy exposes no Java object or callback.
      WebViewCompat.addDocumentStartJavaScript(webView, """
      if (window === window.top) Object.defineProperty(window, '__hypergolicNativeGamepad', {value:true});
      if (window.parent !== window.top) window.top.postMessage({type: 'hypergolic.nested-document'}, '*');
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport']) {
        Object.defineProperty(globalThis, name, {value: undefined, writable: false, configurable: false});
      }
      """.trimIndent(), setOf("*"))
    }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      WebViewCompat.addWebMessageListener(webView, "HypergolicHost", setOf(ORIGIN)) { view, message, origin, mainFrame, reply ->
        if (!live || view !== webView || !mainFrame || origin.toString() != ORIGIN || view.url != expectedUrl) return@addWebMessageListener
        if (message.type != WebMessageCompat.TYPE_STRING) {
          if (published != null) fail("artifact-message-invalid")
          return@addWebMessageListener
        }
        val text = message.data ?: run {
          if (published != null) fail("artifact-message-invalid")
          return@addWebMessageListener
        }
        if (text.toByteArray(Charsets.UTF_8).size > CapabilityLeaseRegistry.MAX_BYTES) {
          if (published != null) fail("artifact-message-invalid")
          return@addWebMessageListener
        }
        try {
          val data = JSONObject(text)
          if (data.optString("type") == "artifact.read" && published != null) {
            if (data.optString("sessionId") != generation) { fail("artifact-read-invalid"); return@addWebMessageListener }
            val chunk = receivePublishedRead(data) ?: run {
              fail("artifact-read-invalid"); return@addWebMessageListener
            }
            val claims = published ?: return@addWebMessageListener
            val result = JSONObject().put("type", "artifact.chunk").put("sessionId", generation)
              .put("sequence", chunk.sequence)
              .put("byteLength", chunk.byteLength).put("totalBytes", chunk.totalBytes)
              .put("publisher", claims.publisher).put("appId", claims.appId)
              .put("eventId", claims.eventId).put("version", claims.version)
              .put("htmlHash", claims.htmlHash).put("domains", JSONArray(configuration?.grantedDomains ?: listOf("theme")))
              .put("done", chunk.done)
            configuration?.cvmProfile?.let { result.put("cvmProfile", it) }
            claims.manifestFormat?.let { result.put("manifestFormat", it) }
            claims.identity?.let { result.put(it.wireField, it.toWire()) }
            configuration?.legacyReadOnly?.let { result.put("legacyReadOnly", JSONObject(it.metadata)) }
            configuration?.appData?.let { result.put("appData", JSONObject(it)) }
            reply.postMessage(result.toString() + "\n" + chunk.text)
            return@addWebMessageListener
          }
          if (data.optString("sessionId") != generation) return@addWebMessageListener
          if (data.optString("type") == "identity.retired" && data.length() == 2) {
            ShellUserIdentity.acknowledge(generation)
            return@addWebMessageListener
          }
          if (data.optString("type") == "gamepad.observe") {
            if (data.length() == 3 && data.opt("active") is Boolean) observeGamepad(data.getBoolean("active"))
            return@addWebMessageListener
          }
          if (data.optString("type") != "close-check.result" && !RoutingTransport.allowGuestWork(generation)) return@addWebMessageListener
          if (data.optString("type") == "keys.binding") {
            if (text.length <= 512) receiveKeyBinding(data)?.let { reply.postMessage(it) }
            return@addWebMessageListener
          }
          if (data.optString("type") == "routing-ack") {
            if (data.keys().asSequence().toSet() != setOf("type", "sessionId", "sequence", "delivery")) return@addWebMessageListener
            if (!ready || consumeTransportSequence(data) == null) return@addWebMessageListener
            val delivery = transportInteger(data.opt("delivery")) ?: return@addWebMessageListener
            RoutingTransport.acknowledge(generation, delivery)
            return@addWebMessageListener
          }
          if (data.optString("type") == "relay-stream-ack") {
            receiveStreamAck(data)
            return@addWebMessageListener
          }
          if (data.optString("type") == "relay-stream") {
            receiveSubscription(data) { envelope ->
              if (live && !disposed && view === webView && view.url == expectedUrl) reply.postMessage(envelope)
            }
            return@addWebMessageListener
          }
          if (data.optString("type") == "cvm") {
            val sequence = consumeMessageSequence(data) ?: return@addWebMessageListener
            if (published == null || configuration?.cvmProfile == null) return@addWebMessageListener
            val carrier = data.opt("message") as? String ?: return@addWebMessageListener
            val capturedSequence = sequence
            val token = CvmTransport.receive(generation, carrier, { response ->
              if (live && !disposed && view === webView && view.url == expectedUrl) reply.postMessage(
                JSONObject().put("type","cvm.response").put("sessionId",generation).put("sequence",capturedSequence).put("response",response ?: JSONObject.NULL).toString())
            }, { event ->
              if (live && !disposed && view === webView && view.url == expectedUrl) reply.postMessage(
                JSONObject().put("type","cvm.event").put("sessionId",generation).put("message",event).toString())
            })
            if (token != null && live && !disposed) onHostEvent(mapOf("type" to "capability", "lane" to "cvm", "sessionId" to (configuration?.sessionId ?: ""), "generation" to generation, "token" to token))
            return@addWebMessageListener
          }
          if (data.optString("type") == "media") {
            consumeMessageSequence(data) ?: return@addWebMessageListener
            if (published == null || configuration?.grantedDomains?.contains("media") != true) return@addWebMessageListener
            if (!UploadJsonBounds.accepts(text, 32 * 1024)) return@addWebMessageListener
            val request = data.optJSONObject("message") ?: return@addWebMessageListener
            val deliver: (JSONObject) -> Unit = { event ->
              val output = {
                if (live && !disposed && view === webView && view.url == expectedUrl) {
                  reply.postMessage(JSONObject().put("type", "media.event").put("sessionId", generation).put("message", event).toString())
                }
              }
              val type = event.optString("type")
              val id = event.optString("sessionId")
              if (!mediaForeground && id.isNotEmpty() && type in deferredMediaTypes) {
                val key = id to type
                deferredMedia.remove(key); deferredMedia[key] = output
              } else output()
            }
            val creating = request.opt("type") == "media.session.create"
            val radio = request.opt("live") == true
            val guestOwner = request.opt("owner") == "napplet"
            val target = request.opt("sessionId") as? String
            if (creating && ((guestOwner && (finiteVideo.hasSession() || liveRadio.hasSession())) ||
                (!guestOwner && guestMedia.hasSession()) || (radio && finiteVideo.hasSession()) ||
                (!radio && liveRadio.hasSession()))) {
              (request.opt("id") as? String)?.takeIf { it.matches(Regex("[!-~]{1,128}")) }?.let { id ->
                deliver(JSONObject().put("type", "media.session.create.result").put("id", id).put("error", "Close this napplet's current player before creating another."))
              }
            } else if (guestOwner || guestMedia.ownsSession(target)) guestMedia.receive(request, deliver)
            else if (radio || liveRadio.ownsSession(target)) liveRadio.receive(request, deliver)
            else finiteVideo.receive(request, deliver)
            return@addWebMessageListener
          }
          if (data.optString("type") == "capability") {
            val responseSequence = data.optLong("sequence")
            receiveCapability(data, { envelope ->
              if (live && !disposed && view === webView && view.url == expectedUrl) reply.postMessage(envelope)
            }) { response ->
              if (live && !disposed && view === webView && view.url == expectedUrl) {
                val result = JSONObject().put("type", "capability.result").put("sessionId", generation)
                  .put("sequence", responseSequence).put("response", response ?: JSONObject.NULL)
                reply.postMessage(result.toString())
              }
            }
            return@addWebMessageListener
          }
          if (text.toByteArray(Charsets.UTF_8).size > 2048) return@addWebMessageListener
          when (data.optString("type")) {
            "neighbor-busy" -> if (ready && data.length() == 2 && published != null &&
              configuration?.grantedDomains?.contains("neighbor") == true) emit("neighbor-busy")
            "close-check.result" -> receiveCloseCheck(data)
            "ready" -> if (data.length() == 2 && !ready) {
              ready = true
              RoutingTransport.ready(generation)
              configuration?.takeIf { "identity" in it.grantedDomains }?.let { config ->
                val pubkey = ShellUserIdentity.register(generation,config.user,config.epoch) { key ->
                  if (live && !disposed && view === webView && view.url == expectedUrl)
                    reply.postMessage(JSONObject().put("type","identity.retire").put("sessionId",generation).put("pubkey",key).toString())
                }
                reply.postMessage(JSONObject().put("type", "identity.snapshot").put("sessionId", generation)
                  .put("pubkey", pubkey).toString())
              }
              updateDrawing()
              emit("ready")
            }
            "error" -> if (data.length() == 3 && data.optString("code").matches(Regex("[a-z-]{1,80}"))) fail(data.getString("code"))
          }
        } catch (_: Exception) {
          if (published != null) fail("artifact-message-invalid")
        }
      }
    }
    addView(webView)
    webView.setOnFocusChangeListener { _, _ -> refreshImeViewport() }
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) restoreEditorFocus = false
    return super.dispatchTouchEvent(event)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_DOWN) restoreEditorFocus = false
    return super.dispatchKeyEvent(event)
  }

  override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
    val margin = dockedImeMargin(insets)
    setImeViewportMargin(margin)
    // Forward hide updates and preserve every inset other than the docked IME we handle here.
    val forwarded = if (margin > 0 && Build.VERSION.SDK_INT >= 30) {
      val type = WindowInsets.Type.ime()
      val ime = insets.getInsets(type)
      WindowInsets.Builder(insets).setInsets(type, Insets.of(ime.left, ime.top, ime.right, 0)).build()
    } else insets
    return super.onApplyWindowInsets(forwarded)
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (child !== webView) child.addOnLayoutChangeListener(playerLayoutChanged)
  }

  override fun onViewRemoved(child: View) {
    child.removeOnLayoutChangeListener(playerLayoutChanged)
    super.onViewRemoved(child)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    arrangingPlayers = true
    try {
      super.onLayout(changed, left, top, right, bottom)
      if (changed) refreshImeViewport()
      finiteVideo.layout(); liveRadio.layout(); guestMedia.layout()
    } finally {
      arrangingPlayers = false
    }
    fitGuestAbovePlayers()
  }

  private fun fitGuestAbovePlayers() {
    // Read final player positions after their own layout. A hidden player retains
    // its space through focus changes, and removal restores the full viewport.
    val base = height - paddingBottom
    var cardTop = base
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child !== webView && !finiteVideo.isApproval(child) && child.height > 0) cardTop = minOf(cardTop, child.top)
    }
    playerMargin = (base - cardTop).coerceAtLeast(0)
    setImeViewportMargin(imeMargin)
    // Expo posts a later measure for margin changes. Fit the WebView now as well
    // so a taller card never draws over the previous guest frame.
    val available = height - paddingTop - paddingBottom
    val target = MediaViewport.guestHeight(available, imeMargin, playerMargin)
    if (webView.width > 0 && webView.height != target) {
      webView.measure(MeasureSpec.makeMeasureSpec(webView.width, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(target, MeasureSpec.EXACTLY))
      webView.layout(webView.left, webView.top, webView.right, webView.top + target)
    }
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    refreshImeViewport()
    updateInputActivity()
    if (hasWindowFocus && restoreEditorFocus) webView.post { updateInputActivity() }
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    updateInputActivity(isVisible)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    refreshImeViewport()
    updateInputActivity()
  }

  override fun onDetachedFromWindow() {
    updateInputActivity(visible = false)
    super.onDetachedFromWindow()
    if (!disposed) setImeViewportMargin(0)
  }

  private fun refreshImeViewport() {
    if (Build.VERSION.SDK_INT >= 30 && isAttachedToWindow && !disposed &&
      setImeViewportMargin(dockedImeMargin(rootWindowInsets))) requestApplyInsets()
  }

  private fun dockedImeMargin(insets: WindowInsets?): Int {
    if (Build.VERSION.SDK_INT < 30 || !isAttachedToWindow || disposed || !active ||
      !hasWindowFocus() || !webView.hasFocus() || insets == null || !insets.isVisible(WindowInsets.Type.ime())) return 0
    val activity = appContext.currentActivity ?: return 0
    if (activity.window.decorView !== rootView) return 0
    getLocationInWindow(imeLocation)
    return DockedImeViewport.overlap(activity.windowManager.currentWindowMetrics.bounds.height(),
      insets.getInsets(WindowInsets.Type.ime()).bottom, imeLocation[1] + height - paddingBottom,
      height - paddingTop - paddingBottom)
  }

  private fun setImeViewportMargin(margin: Int): Boolean {
    val params = webView.layoutParams as? LayoutParams ?: return false
    imeMargin = margin
    val bottom = MediaViewport.bottomMargin(height - paddingTop - paddingBottom, imeMargin, playerMargin)
    if (params.bottomMargin == bottom) return false
    params.bottomMargin = bottom
    webView.layoutParams = params
    return true
  }

  fun setCloseCheck(raw: String) {
    closeCheckId = null
    if (!live || !ready || !loaded || disposed || !mediaForeground || raw.toByteArray(Charsets.UTF_8).size > 256 || webView.url != expectedUrl) return
    val value = runCatching { JSONObject(raw) }.getOrNull() ?: return
    if (value.keys().asSequence().toSet() != setOf("id", "generation") || value.optString("generation") != generation) return
    val id = value.opt("id") as? String ?: return
    if (!id.matches(Regex("[A-Za-z0-9_-]{1,80}"))) return
    closeCheckId = id
    if (id.startsWith("resume-") && (active || !RoutingTransport.armCheckpoint(generation, id))) return
    closeCheckDeadline = android.os.SystemClock.elapsedRealtime() + when {
      id.startsWith("resume-") -> 2000
      // A hidden page runs its timers up to a second late, so its 1.5 second fallback needs this long.
      id.startsWith("idle-") -> 5000
      id.startsWith("restore-") -> 16000
      else -> 500
    }
    webView.evaluateJavascript("if(location.href===${JSONObject.quote(expectedUrl)}){window.postMessage({type:'hypergolic.close-check.request',id:${JSONObject.quote(id)}},'*')}", null)
  }

  private fun receiveCloseCheck(data: JSONObject) {
    val now = android.os.SystemClock.elapsedRealtime()
    if (!ready || !mediaForeground || data.keys().asSequence().toSet() != setOf("type", "sessionId", "id", "state") ||
        data.opt("id") != closeCheckId || closeCheckId == null || now >= closeCheckDeadline) return
    val state = data.opt("state") as? String ?: return
    if (state !in listOf("clean", "dirty", "unknown")) return
    val id = closeCheckId!!
    closeCheckId = null
    pendingNativeReplies.entries.removeAll { it.value <= now }
    val pendingWork = pendingNativeReplies.isNotEmpty() || closeUnsafeUntil > now
    val guarded = when {
      // A background view is kept while the app still owes it work, whatever its guest says.
      id.startsWith("idle-") -> if (pendingWork || active || !RoutingTransport.finishIdle(generation, id)) "dirty" else state
      state != "clean" -> state
      id.startsWith("restore-") -> state
      pendingWork -> "dirty"
      id.startsWith("resume-") && (active || !RoutingTransport.finishCheckpoint(generation, id)) -> "unknown"
      else -> state
    }
    // Only a successful response to this view's shell-issued restore command may reclaim input.
    if (id.startsWith("restore-") && guarded == "clean" && published != null) {
      restoreEditorFocus = true
      updateInputActivity()
    }
    onHostEvent(mapOf("type" to "close-check", "sessionId" to (sessionId ?: ""), "generation" to generation, "id" to id, "state" to guarded))
  }

  fun setGameControls(enabled: Boolean) {
    gameControlsEnabled = enabled
    updateInputActivity()
  }

  fun setInputBlocked(blocked: Boolean) {
    if (disposed || inputBlocked == blocked) return
    inputBlocked = blocked
    if (blocked) {
      // A sheet that covers a focused napplet gives focus back when it closes.
      if (active && webView.hasFocus()) restoreEditorFocus = true
      val token = webView.windowToken
      webView.clearFocus()
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
        ?.hideSoftInputFromWindow(token, 0)
    }
    updateInputActivity()
  }
  private fun updateInputActivity(visible: Boolean = isShown && windowVisibility == View.VISIBLE) {
    if (!disposed && loaded) {
      finiteVideo.approvalFocusChanged(visible)
      liveRadio.approvalFocusChanged(visible)
      val allowed = active && !inputBlocked && mediaForeground
      if (allowed && restoreEditorFocus && ready && webView.hasWindowFocus() && !webView.hasFocus()) webView.requestFocus()
      val gamepadFocused = allowed && visible && hasWindowFocus()
      webView.evaluateJavascript("window.__hypergolicInputActive?.($allowed, $gameControlsEnabled, $gamepadFocused)", null)
      AndroidGamepads.focus(this, gamepadFocused)
    }
  }

  private fun observeGamepad(observe: Boolean) {
    lastControllerSnapshot = null
    if (!observe) { AndroidGamepads.remove(this); return }
    val window = appContext.currentActivity?.window
    val input = context.getSystemService(android.hardware.input.InputManager::class.java)
    if (window != null && input != null) AndroidGamepads.observe(this, window, input)
    else controllerState(JSONObject().put("available", false).put("reason", "unavailable").put("pads", JSONArray()))
  }

  override fun acceptsControllerInput(): Boolean = live && !disposed && active && !inputBlocked &&
    mediaForeground && isShown && windowVisibility == View.VISIBLE && hasWindowFocus()

  override fun controllerState(state: JSONObject) {
    if (!live || disposed || webView.url != expectedUrl) return
    val snapshot = state.toString()
    if (snapshot == lastControllerSnapshot) return
    lastControllerSnapshot = snapshot
    webView.evaluateJavascript("window.__hypergolicGamepadState?.($snapshot)", null)
  }

  private var covered = false

  // Alpha and off-screen transforms alone leave Chromium drawing invisible cards.
  // Keep initial boot and the live overview visible. Never pause process-wide timers.
  fun setCovered(value: Boolean) {
    covered = value
    updateDrawing()
  }

  private fun updateDrawing() {
    if (disposed || !ready) return
    webView.visibility = if (covered) View.INVISIBLE else View.VISIBLE
    updateWebViewLifecycle()
  }

  private var webViewPaused = false

  private fun updateWebViewLifecycle() {
    // INVISIBLE alone leaves Chromium polling for controllers. Pause only this
    // WebView, keeping boot, live overview cards and native media sessions intact.
    val pause = !mediaForeground || (ready && loaded && covered && !active &&
      !finiteVideo.hasSession() && !liveRadio.hasSession() && !guestMedia.hasSession())
    if (webViewPaused == pause) return
    webViewPaused = pause
    if (pause) webView.onPause() else webView.onResume()
  }

  fun setActive(active: Boolean) {
    if (disposed || this.active == active) return
    this.active = active
    if (!active) restoreEditorFocus = false
    refreshImeViewport()
    if (!active) SelectedFilePicker.revoke(generation)
    ApprovalTransport.focus(generation, active); CapabilityTransport.focus(generation, active)
    UploadTransport.focus(generation, active)
    RoutingTransport.focus(generation, active)
    LinkTransport.focus(generation, active)
    updateMediaPlayback()
    webView.importantForAccessibility = if (active) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
      else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    if (active || !webView.hasFocus()) return
    val token = webView.windowToken
    webView.clearFocus()
    (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
      ?.hideSoftInputFromWindow(token, 0)
  }

  private fun updateMediaPlayback() {
    if (disposed) return
    finiteVideo.focusChanged(); liveRadio.focusChanged()
    updateInputActivity()
    val playingAllowed = active && mediaForeground
    guestMedia.focusChanged(playingAllowed)
    applyGuestMediaOutput()
    if (loaded) webView.evaluateJavascript("window.__hypergolicMediaActive?.($playingAllowed)", null)
    updateWebViewLifecycle()
    if (mediaForeground) {
      val deliveries = deferredMedia.values.toList(); deferredMedia.clear()
      deliveries.forEach { it() }
    }
  }

  private fun setGuestMediaOutput(allowed: Boolean) {
    guestOutputAllowed = allowed; guestOutputManaged = true
    applyGuestMediaOutput()
  }

  private fun applyGuestMediaOutput() {
    val allowed = !disposed && active && mediaForeground && guestOutputAllowed
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(webView, !allowed)
    if (loaded && !disposed) webView.evaluateJavascript("window.__hypergolicGuestOutput?.($allowed,$guestOutputManaged)", null)
  }

  /** Compile-gated controlled fault; no guest operation or production behavior. */
  fun armPickerFaultProof(action: String) {
    if (!BuildConfig.UPLOAD_NETWORK_PROOF) return
    pickerFaultProof = action.takeIf { it in setOf("close", "replace", "identity", "renderer") }
  }
  private fun schedulePickerFaultProof() {
    if (!BuildConfig.UPLOAD_NETWORK_PROOF) return
    val action = pickerFaultProof ?: return
    pickerFaultProof = null
    scheduleHostFaultProof(action, 12_000)
  }
  /** Actual native revocation/renderer faults for an already dispatched isolated upload. */
  fun armUploadFaultProof(action: String) {
    if (!BuildConfig.UPLOAD_NETWORK_PROOF || action !in setOf("close", "replace", "identity", "renderer")) return
    scheduleHostFaultProof(action, 2_000)
  }
  private fun scheduleHostFaultProof(action: String, delay: Long) {
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
      if (disposed || !live) return@postDelayed
      when (action) {
        "close" -> fail("proof-close")
        "renderer" -> if (android.os.Build.VERSION.SDK_INT >= 29 && webView.webViewRenderProcess?.terminate() != true) fail("proof-renderer-unavailable")
        else -> {
          val value = JSONObject(configuration?.snapshot ?: return@postDelayed).apply {remove("generation")}
          if (action == "replace") value.put("epoch", value.getLong("epoch") + 1)
          else value.put("user", "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5")
          startConfiguredSession(value.toString())
        }
      }
    }, delay)
  }

  fun startConfiguredSession(raw: String) {
    if (disposed) return
    if (sessionId != null) {
      // A native generation is immutable, including repeated React prop updates.
      try {
        if (CapabilityConfiguration(raw, generation).snapshot == configuration?.snapshot) return
      } catch (_: Exception) { }
      fail("session-reuse-blocked"); return
    }
    try { configuration = CapabilityConfiguration(raw, generation) }
    catch (_: Exception) { fail("invalid-session"); return }
    startSession(configuration!!.sessionId)
  }

  private data class PublishedClaims(
    val sessionId: String, val publisher: String, val appId: String, val eventId: String,
    val version: String, val htmlHash: String, val handle: String, val manifestFormat: String?,
    val identity: PublishedArtifactRegistry.PublicationIdentity?, val configuration: CapabilityConfiguration?
  )

  fun startPublishedArtifact(raw: String) {
    if (disposed) return
    if (sessionId != null) {
      if (raw != publishedSource) fail("session-reuse-blocked")
      return
    }
    val claims = parsePublishedClaims(raw) ?: run { fail("invalid-session"); return }
    sessionId = claims.sessionId
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      fail("webview-update-required"); return
    }
    val claimed = PublishedArtifactTransfer.INSTANCE.claimForHost(
      claims.handle, claims.sessionId, claims.publisher, claims.appId, claims.eventId,
      claims.version, claims.htmlHash, claims.identity, generation)
      ?: run { fail("artifact-claim-failed"); return }
    val bytes = claimed.takeHtmlBytes() ?: run { fail("artifact-claim-failed"); return }
    publishedReader = PublishedArtifactReadOwner(bytes)
    val config = claims.configuration
    if (config != null) {
      if (!CapabilityTransport.leases.register(generation)) { fail("capability-unavailable"); return }
      if (!ApprovalTransport.register(generation)) { fail("approval-unavailable"); return }
      if (!RoutingTransport.register(generation, config)) { fail("routing-unavailable"); return }
      if (!LinkTransport.register(generation, config)) { fail("link-unavailable"); return }
      if (!UploadTransport.register(generation, config)) { fail("upload-unavailable"); return }
      if (!CvmTransport.register(generation, config)) { fail("cvm-unavailable"); return }
      configuration = config
      ApprovalTransport.focus(generation, active); CapabilityTransport.focus(generation, active)
    UploadTransport.focus(generation, active)
    RoutingTransport.focus(generation, active)
    LinkTransport.focus(generation, active)
    }
    published = claims.copy(identity = claimed.identity)
    publishedSource = raw
    live = true
    expectedUrl = "$ORIGIN/assets/runtime/index.html?sessionId=$generation&source=published"
    webView.loadUrl(expectedUrl!!)
    webView.postDelayed({ if (live && !ready) fail("readiness-timeout") }, 15000)
  }

  private fun parsePublishedClaims(raw: String): PublishedClaims? {
    if (raw.toByteArray(Charsets.UTF_8).size > 12 * 1024) return null
    return try {
      val data = JSONObject(raw)
      val required = setOf("sessionId", "publisher", "appId", "eventId", "version", "htmlHash", "handle")
      val names = data.keys().asSequence().toSet()
      if (!names.containsAll(required) || (names - required - setOf("configuration", "snapshot", "root", "manifestFormat")).isNotEmpty()) return null
      val values = listOf("sessionId", "publisher", "appId", "eventId", "version", "htmlHash", "handle")
        .map { data.get(it) as? String ?: return null }
      val session = values[0]
      val snapshot = publicationIdentity(data)
      if (snapshot?.rootPublisher != null && data.opt("manifestFormat") != "nip-5d") return null
      if (!session.matches(Regex("[A-Za-z0-9_-]{1,80}")) ||
          !PublishedArtifactRegistry.validClaims(values[1], values[2], values[3], values[4], values[5], snapshot) ||
          !values[6].matches(Regex("[0-9a-f]{64}"))) return null
      val config = if (names.contains("configuration")) {
        val rawConfig = data.get("configuration") as? String ?: return null
        val parsed = CapabilityConfiguration(rawConfig, generation, allowPublished = true, expectedSnapshot = snapshot?.takeIf { it.rootPublisher == null }?.toWire(),
          expectedRoot = snapshot?.takeIf { it.rootPublisher != null }?.toWire())
        if ("neighbor" in parsed.grantedDomains && !NeighborBlePairingWindow.supportsShell(context.packageName)) return null
        if (!PublishedCapabilityBinding.matches(parsed.fixture, parsed.sessionId,
            parsed.publisher, parsed.appId, parsed.version, session, values[1], values[2], values[4])) return null
        if (parsed.legacyReadOnly?.matches(values[3], values[5]) == false) return null
        parsed
      } else null
      if (snapshot != null && config == null) return null
      val manifestFormat = if ("manifestFormat" in names) {
        if (data.get("manifestFormat") != "nip-5d") return null
        "nip-5d"
      } else null
      PublishedClaims(session, values[1], values[2], values[3], values[4], values[5], values[6], manifestFormat, snapshot, config)
    } catch (_: Exception) { null }
  }

  private fun receivePublishedRead(data: JSONObject): PublishedArtifactReadOwner.Chunk? {
    if (data.keys().asSequence().toSet() != setOf("type", "sessionId", "sequence")) return null
    val number = data.get("sequence")
    if (number !is Int && number !is Long) return null
    val sequence = (number as Number).toLong()
    if (sequence < 0 || sequence > Int.MAX_VALUE) return null
    return publishedReader?.read(sequence.toInt())
  }

  private fun receiveStreamAck(data: JSONObject) {
    if (!ready || data.keys().asSequence().toSet() != setOf("type", "sessionId", "sequence", "streamSequence", "delivery")) return
    consumeTransportSequence(data) ?: return
    val stream = transportInteger(data.opt("streamSequence")) ?: return
    val delivery = transportInteger(data.opt("delivery")) ?: return
    RelaySubscriptionTransport.acknowledge(generation, stream, delivery)
  }
  private fun receiveSubscription(data: JSONObject, push: (String) -> Unit) {
    val config = configuration ?: return
    val sequence = consumeMessageSequence(data) ?: return
    val message = data.opt("message") as? String ?: return
    val request = runCatching { UploadWire.objectValue(message, CapabilityLeaseRegistry.MAX_BYTES) }.getOrNull() ?: return
    val subId = request.opt("subId") as? String ?: return
    val id = request.opt("id") as? String ?: return
    val type = request.optString("type")
    val outbox = type == "outbox.subscribe"
    val legacy = type == "legacy.subscribe" && published != null && config.legacyReadOnly?.allowsSubscribe(request) == true
    if ((!legacy && ((!outbox && type != "relay.subscribe") || !config.allowsRelayOperation(type))) ||
      subId.isEmpty() || subId.toByteArray(Charsets.UTF_8).size > 128 || subId.any { it.code < 32 || it.code == 127 } ||
      id.isEmpty() || id.toByteArray(Charsets.UTF_8).size > 128 || message.toByteArray(Charsets.UTF_8).size > 16 * 1024) return
    val token = RelaySubscriptionTransport.admit(generation, sequence, config.request(message), subId, push, outbox) ?: return
    onHostEvent(mapOf("type" to "capability", "lane" to (if (legacy) "legacy-subscription" else if (outbox) "outbox-subscription" else "subscription"), "sessionId" to config.sessionId, "generation" to generation, "token" to token))
  }

  private fun receiveKeyBinding(data: JSONObject): String? {
    if (configuration?.grantedDomains?.contains("keys") != true) return null
    val sequence = consumeMessageSequence(data) ?: return null
    val message = data.optJSONObject("message") ?: return null
    if (message.keys().asSequence().toSet() != setOf("key", "lease", "claim")) return null
    val key = (message.opt("key") as? String)?.takeIf { keyName.matches(it) } ?: return null
    val lease = (message.opt("lease") as? String)?.takeIf { keyLease.matches(it) } ?: return null
    val claim = message.opt("claim") as? Boolean ?: return null
    if (!claim) {
      KeyboardBindings.release(key, generation, lease)
      return null
    }
    val bound = KeyboardBindings.claim(key, generation, lease)
    val result = JSONObject().put("type", "keys.binding.result").put("id", lease).put("bound", bound)
    return JSONObject().put("type", "capability.result").put("sessionId", generation)
      .put("sequence", sequence).put("response", result.toString()).toString()
  }

  private fun consumeMessageSequence(data: JSONObject): Long? {
    if (!ready || data.keys().asSequence().toSet() != setOf("type", "sessionId", "sequence", "message")) return null
    return consumeTransportSequence(data)
  }
  private fun consumeTransportSequence(data: JSONObject): Long? =
    transportInteger(data.opt("sequence"))?.takeIf { CapabilityTransport.leases.consumeSequence(generation, it) }

  private fun transportInteger(value: Any?): Long? {
    if (value !is Int && value !is Long) return null
    return (value as Number).toLong().takeIf { it in 1..9_007_199_254_740_991L }
  }
  private fun mayDeferCapability(request: JSONObject?, config: CapabilityConfiguration): Boolean {
    if (request == null) return false
    val type = request.opt("type") as? String ?: return false
    val id = request.opt("id") as? String ?: return false
    if (id.isEmpty() || id.toByteArray(Charsets.UTF_8).size > 128) return false
    return when (type) {
      "identity.getPublicKey", "identity.getProfile", "identity.getRelays", "identity.getFollows", "identity.getBadges" ->
        "identity" in config.grantedDomains && request.length() == 2
      "common.getProfile" -> "common" in config.grantedDomains &&
        request.length() == 3 &&
        (request.opt("target") as? String)?.let { it.toByteArray(Charsets.UTF_8).size in 1..5000 } == true
      "common.follows" -> "common" in config.grantedDomains && request.length() == 2
      "count.query" -> "count" in config.grantedDomains
      "relay.query" -> config.allowsRelay
      "outbox.query", "outbox.getEvent", "outbox.resolveRelays" -> "outbox" in config.grantedDomains
      "storage.get", "storage.keys", "storage.set", "storage.remove" -> "storage" in config.grantedDomains
      else -> false
    }
  }

  private fun receiveCapability(data: JSONObject, push: (String) -> Unit, replyRaw: (String?) -> Unit) {
    val config = configuration ?: return
    val deferred = data.opt("deferred") == true
    val fields = setOf("type", "sessionId", "sequence", "message")
    if (!ready || data.keys().asSequence().toSet() != (if (deferred) fields + "deferred" else fields)) return
    val number = data.get("sequence")
    if (number !is Int && number !is Long) return
    val sequence = (number as Number).toLong()
    if (sequence !in 1..9_007_199_254_740_991L) return
    val message = data.opt("message") as? String ?: run { CapabilityTransport.leases.consumeSequence(generation, sequence); replyRaw(null); return }
    val operation = UUID.randomUUID().toString()
    val now = android.os.SystemClock.elapsedRealtime()
    pendingNativeReplies.entries.removeAll { it.value <= now }
    if (pendingNativeReplies.size < 64) pendingNativeReplies[operation] = now + 660000
    else closeUnsafeUntil = now + 660000
    val reply: (String?) -> Unit = { response -> pendingNativeReplies.remove(operation); replyRaw(response) }
    val request = runCatching { UploadWire.objectValue(message, CapabilityLeaseRegistry.MAX_BYTES, maximumDepth = 40) }.getOrNull()
    if (request?.optString("type")?.startsWith("legacy.") == true) {
      val image = config.legacyReadOnly?.allowsImage(request) == true
      if (deferred || published == null || (!image && config.legacyReadOnly?.allowsClose(request) != true)) { CapabilityTransport.leases.consumeSequence(generation, sequence); reply(null); return }
      val token = CapabilityTransport.admit(generation, sequence, config.request(message), reply) ?: run { reply(null); return }
      onHostEvent(mapOf("type" to "capability", "lane" to if(image) "legacy-image" else "legacy", "sessionId" to config.sessionId, "generation" to generation, "token" to token))
      return
    }
    if (config.legacyReadOnly != null) { CapabilityTransport.leases.consumeSequence(generation, sequence); reply(null); return }
    if (request?.optString("type") == "cvm.directory" &&
      (deferred || published == null || !config.allowsCvmDirectory(request) || message.toByteArray(Charsets.UTF_8).size > 16 * 1024)) {
      CapabilityTransport.leases.consumeSequence(generation, sequence)
      reply(null)
      return
    }
    if (deferred) {
      if (!mayDeferCapability(request, config) || !UploadJsonBounds.accepts(message, CapabilityLeaseRegistry.MAX_BYTES)) {
        CapabilityTransport.leases.consumeSequence(generation, sequence)
        reply(null)
        return
      }
      CapabilityTransport.enqueue(generation, sequence, config.request(message), reply) { token ->
        if (live && !disposed) onHostEvent(mapOf("type" to "capability", "sessionId" to config.sessionId, "generation" to generation, "token" to token))
      }
      return
    }
    if (request?.optString("type") == "routing.call") {
      val token = RoutingTransport.receive(generation, sequence, message, push, reply) ?: return
      val type = request.optJSONObject("message")?.optString("type")
      val lane = when {
        type == "link.open" -> "napplet-link"
        type?.startsWith("notify.") == true -> "presentation"
        type?.startsWith("config.") == true -> "configuration"
        else -> "routing"
      }
      onHostEvent(mapOf("type" to "capability", "lane" to lane, "sessionId" to config.sessionId, "generation" to generation, "token" to token))
      return
    }
    if (!UploadJsonBounds.accepts(message, CapabilityLeaseRegistry.MAX_BYTES)) { CapabilityTransport.leases.consumeSequence(generation, sequence); reply(null); return }
    if (request?.optString("type") == "link.open") {
      if (!CapabilityTransport.leases.consumeSequence(generation, sequence)) { reply(null); return }
      LinkTransport.receive(generation, config, message, appContext.currentActivity, reply)
      return
    }
    if (request?.optString("type")?.startsWith("upload.") == true) {
      if (!CapabilityTransport.leases.consumeSequence(generation, sequence) || !config.allowsUpload) { reply(null); return }
      UploadTransport.receive(generation, sequence, message, request, push, reply) { token ->
        if (live && !disposed) onHostEvent(mapOf("type" to "capability", "lane" to "upload", "sessionId" to config.sessionId, "generation" to generation, "token" to token))
      }
      return
    }
    if (request != null && (request.optString("type") in listOf("relay.publish", "outbox.publish", NativeOutboxPlan.BOOKMARK_PUBLISH, NativeOutboxPlan.DIRECT_PUBLISH) || config.allowsCommonSocial(request.optString("type")))) {
      if (!CapabilityTransport.leases.consumeSequence(generation, sequence)) { reply(null); return }
      val id = request.opt("id") as? String
      if (!(config.allowsRelayOperation(request.optString("type")) || config.allowsCommonSocial(request.optString("type"))) || id == null || id.isEmpty() || id.toByteArray(Charsets.UTF_8).size > 128) { reply(null); return }
      val approval = ApprovalTransport.admit(generation, config.request(message), id, reply)
      if (approval == null) { reply(null); return }
      onHostEvent(mapOf("type" to "capability", "lane" to "approval", "sessionId" to config.sessionId, "generation" to generation, "token" to approval))
      return
    }
    val pollType = request?.optString("type")
    val pollId = request?.opt("id") as? String
    val ordinaryReply = if ((pollType == "neighbor.poll" || pollType == "neighbor.outboxPoll") &&
      pollId != null && pollId.length in 1..128) {
      val leases = CapabilityTransport.leases
      val revision = leases.backgroundRevision()
      val document = generation
      val callback: (String?) -> Unit = { response ->
        if (response == null && leases.pollInterrupted(document, revision)) {
          // The individual lease expired. The next poll must acquire a fresh lease.
          reply(JSONObject().put("type", "$pollType.result").put("id", pollId).put("events", org.json.JSONArray()).toString())
        } else reply(response)
      }
      callback
    } else reply
    val token = if (request?.optString("type") == "fs.pickFile" && "fs" in config.grantedDomains)
      CapabilityTransport.admitUserSelection(generation, sequence, config.request(message), reply)
    else CapabilityTransport.admit(generation, sequence, config.request(message), ordinaryReply)
    if (token == null) { ordinaryReply(null); return }
    onHostEvent(mapOf("type" to "capability", "sessionId" to config.sessionId, "generation" to generation, "token" to token))
  }

  fun startSession(id: String) {
    if (disposed) return
    if (sessionId == id) return
    if (sessionId != null) { fail("session-reuse-blocked"); return }
    sessionId = id
    if (!id.matches(Regex("[A-Za-z0-9_-]{1,80}"))) { fail("invalid-session"); return }
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      fail("webview-update-required"); return
    }
    if (configuration != null && !CapabilityTransport.leases.register(generation)) { fail("capability-unavailable"); return }
    if (configuration != null && !ApprovalTransport.register(generation)) { fail("approval-unavailable"); return }
    ApprovalTransport.focus(generation, active); CapabilityTransport.focus(generation, active)
    UploadTransport.focus(generation, active)
    RoutingTransport.focus(generation, active)
    LinkTransport.focus(generation, active)
    if (configuration != null && !RoutingTransport.register(generation, configuration!!)) { fail("routing-unavailable"); return }
    if (configuration != null && !LinkTransport.register(generation, configuration!!)) { fail("link-unavailable"); return }
    configuration?.let { if (!UploadTransport.register(generation, it)) { fail("upload-unavailable"); return } }
    configuration?.let { if (!CvmTransport.register(generation, it)) { fail("cvm-unavailable"); return } }
    UploadTransport.focus(generation, active)
    RoutingTransport.focus(generation, active)
    LinkTransport.focus(generation, active)
    live = true
    expectedUrl = "$ORIGIN/assets/runtime/index.html?sessionId=$generation"
    configuration?.let { expectedUrl += "&fixture=" + it.fixture }
    webView.loadUrl(expectedUrl!!)
    webView.postDelayed({ if (live && !ready) fail("readiness-timeout") }, 15000)
  }

  private fun emit(type: String, code: String? = null, rendererExit: String? = null) {
    val payload = mutableMapOf<String, Any>("type" to type, "sessionId" to (sessionId ?: ""))
    if (type == "ready" || type == "neighbor-busy" || rendererExit != null) payload["generation"] = generation
    if (rendererExit != null) payload["rendererExit"] = rendererExit
    if (code != null) payload["code"] = code
    onHostEvent(payload)
  }
  private fun maySelectFile(): Boolean = live && loaded && ready && !disposed && active &&
    configuration?.allowsUpload == true && UploadTransport.leases.isRegistered(generation)

  private fun fail(code: String, rendererExit: String? = null) {
    ShellUserIdentity.remove(generation)
    if (disposed) return
    live = false
    publishedReader?.clear()
    SelectedFilePicker.revoke(generation)
    UploadTransport.revoke(generation)
    CvmTransport.revoke(generation)
    LinkTransport.revoke(generation)
    ApprovalTransport.revoke(generation)
    CapabilityTransport.leases.revoke(generation)
    emit("error", code, rendererExit)
    destroySession()
  }
  fun destroySession() {
    ShellUserIdentity.remove(generation)
    if (disposed) return
    disposed = true
    AndroidGamepads.remove(this)
    KeyboardBindings.retire(generation)
    restoreEditorFocus = false
    finiteVideo.retire(); liveRadio.dispose(); guestMedia.dispose()
    closeCheckId = null
    pendingNativeReplies.clear()
    deferredMedia.clear()
    live = false
    publishedReader?.clear()
    publishedReader = null
    synchronized(publishedViews) { publishedViews.remove(this) }
    SelectedFilePicker.revoke(generation)
    UploadTransport.revoke(generation)
    CvmTransport.revoke(generation)
    LinkTransport.revoke(generation)
    ApprovalTransport.revoke(generation)
    CapabilityTransport.revoke(generation)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      WebViewCompat.removeWebMessageListener(webView, "HypergolicHost")
    }
    webView.stopLoading()
    webView.onFocusChangeListener = null
    removeView(webView)
    webView.destroy()
  }
  private fun blocked() = WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(byteArrayOf()))
  companion object {
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://appassets.androidplatform.net"
    private val keyName = Regex("[A-Z0-9 ]|Arrow(?:Left|Right|Up|Down)")
    private val keyLease = Regex("[0-9a-f-]{36}")
    private var mediaForeground = true
    private val deferredMediaTypes = setOf("media.state", "media.capabilities", "media.experimental.snapshot", "media.session.ended")
    fun setMediaForeground(foreground: Boolean) {
      mediaForeground = foreground
      val views = synchronized(publishedViews) { publishedViews.toList() }
      views.forEach { if (!foreground) it.closeCheckId = null; it.updateMediaPlayback() }
    }
    fun readyViewCounts(): Pair<Int, Int> = synchronized(publishedViews) {
      val readyViews = publishedViews.filter { it.live && it.ready && !it.disposed }
      readyViews.size to readyViews.count { it.covered }
    }
    fun getMediaSessionCount(sessionId: String, generation: String): Int? {
      if (!CapabilityTransport.leases.sessionActive(generation)) return null
      val host = synchronized(publishedViews) {
        publishedViews.firstOrNull { it.generation == generation && it.configuration?.sessionId == sessionId }
      } ?: return null
      if (!host.live || !host.ready || host.disposed) return null
      return if (host.finiteVideo.hasSession() || host.liveRadio.hasSession() || host.guestMedia.hasSession()) 1 else 0
    }
    private val publishedViews = Collections.newSetFromMap(WeakHashMap<NappletHostView, Boolean>())
    fun revokePublishedOnBackground() {
      val views = synchronized(publishedViews) { publishedViews.toList() }
      views.forEach { if (it.published != null) it.fail("backgrounded") }
    }
  }
}
