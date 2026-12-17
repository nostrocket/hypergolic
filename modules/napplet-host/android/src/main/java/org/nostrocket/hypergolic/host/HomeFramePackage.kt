package org.nostrocket.hypergolic.host

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewTreeObserver
import android.view.Window
import android.view.accessibility.AccessibilityManager
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class HomeFramePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> = listOf(
    object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        // Install before ReactInstance initializes its process-wide choreographer.
        HomeFrameScheduler.install()
      }
    }
  )

  override fun createReactActivityLifecycleListeners(context: Context): List<ReactActivityLifecycleListener> =
    listOf(HomeFrameActivity())
}

// Keep only identity tokens in process state. A late teardown of an old runtime or
// Activity must not clear a newer one's request. All state changes run on main.
internal class HomeFrameRequest {
  private var closed = false

  fun set(eligible: Boolean) {
    if (closed) return
    requested = if (eligible) this else null
    update()
  }

  fun close() {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      Handler(Looper.getMainLooper()).post { close() }
      return
    }
    if (requested === this) set(false)
    closed = true
  }

  companion object {
    private var requested: HomeFrameRequest? = null
    private var readyWindow: Any? = null

    fun setWindowReady(token: Any, ready: Boolean) {
      if (ready) readyWindow = token else if (readyWindow === token) readyWindow = null
      update()
    }

    private fun update() {
      HomeFrameScheduler.setEligible(requested != null && readyWindow != null)
    }
  }
}

private class HomeFrameActivity : ReactActivityLifecycleListener {
  private val token = Any()
  private var input: HomeFrameInput? = null
  private var resumed = false
  private var focused = false
  private var accessibility: AccessibilityManager? = null
  private val accessibilityChange = AccessibilityManager.AccessibilityStateChangeListener { update() }
  private val draw = ViewTreeObserver.OnDrawListener { HomeFrameScheduler.wake() }

  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    // Install once, beneath AndroidGamepads. Never re-wrap its hook on resume.
    val original = activity.window.callback ?: return
    input = HomeFrameInput(original) { hasFocus ->
      focused = hasFocus
      if (hasFocus) HomeFrameScheduler.wake()
      update()
    }.also { activity.window.callback = it }
  }

  override fun onResume(activity: Activity) {
    if (resumed) return
    resumed = true
    HomeFrameScheduler.wake()
    focused = activity.hasWindowFocus()
    accessibility = activity.getSystemService(AccessibilityManager::class.java)
    accessibility?.addAccessibilityStateChangeListener(accessibilityChange)
    activity.window.decorView.viewTreeObserver.addOnDrawListener(draw)
    update()
  }

  private fun update() {
    // Stay fast if accessibility state is unavailable.
    HomeFrameRequest.setWindowReady(token, resumed && focused && input != null && accessibility?.isEnabled == false)
  }

  override fun onPause(activity: Activity) {
    if (!resumed) return
    resumed = false
    accessibility?.removeAccessibilityStateChangeListener(accessibilityChange)
    accessibility = null
    activity.window.decorView.viewTreeObserver.removeOnDrawListener(draw)
    update()
  }

  override fun onDestroy(activity: Activity) {
    onPause(activity)
    input?.let { if (activity.window.callback === it) activity.window.callback = it.original }
    input = null
  }
}

private class HomeFrameInput(
  val original: Window.Callback,
  private val focus: (Boolean) -> Unit
) : Window.Callback by original {
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    focus(hasFocus)
    original.onWindowFocusChanged(hasFocus)
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    HomeFrameScheduler.wake()
    return original.dispatchTouchEvent(event)
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    HomeFrameScheduler.wake()
    return original.dispatchGenericMotionEvent(event)
  }

  override fun dispatchTrackballEvent(event: MotionEvent): Boolean {
    HomeFrameScheduler.wake()
    return original.dispatchTrackballEvent(event)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    HomeFrameScheduler.wake()
    return original.dispatchKeyEvent(event)
  }

  override fun dispatchKeyShortcutEvent(event: KeyEvent): Boolean {
    HomeFrameScheduler.wake()
    return original.dispatchKeyShortcutEvent(event)
  }
}
