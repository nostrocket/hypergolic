package org.nostrocket.hypergolic.identityowner

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** The only secret-bearing UI is a native Canvas; no text, accessibility or bridge value carries it. */
private fun panelColor(context: Context, attribute: Int, fallback: Int): Int {
  val value = TypedValue()
  if (!context.theme.resolveAttribute(attribute, value, true)) return fallback
  return if (value.resourceId != 0) context.getColor(value.resourceId) else value.data
}

internal class NativeBackupPanel {
  private val main = Handler(Looper.getMainLooper())
  private class Pending(val valid: () -> Boolean, val close: () -> Unit)
  private var pending: Pending? = null // Main thread only.

  private class SecretView(context: Context, private val secret: CharArray, private val valid: () -> Boolean,
    private val shown: () -> Unit) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = panelColor(context, android.R.attr.colorForeground, Color.WHITE); typeface = Typeface.MONOSPACE }
    init {
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
      if (Build.VERSION.SDK_INT >= 30) importantForContentCapture = IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
      isSaveEnabled = false
      isLongClickable = false
      filterTouchesWhenObscured = true
      setBackgroundColor(panelColor(context, android.R.attr.colorBackground, Color.BLACK))
    }
    fun clear() { secret.fill('\u0000'); invalidate() }
    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      if (!valid() || !hasWindowFocus()) return
      shown()
      val scale = resources.displayMetrics.density
      // Fixed 21-character lines keep the exact 63-character nsec legible without selectable text.
      paint.textSize = minOf(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 18f, resources.displayMetrics), (width - 32 * scale) / 13f)
      for (line in 0..2) canvas.drawText(secret, line * 21, 21, 16 * scale, (28 + line * 30) * scale, paint)
    }
  }

  suspend fun show(activity: Activity, secret: CharArray, authority: DeletionAuthority, lease: DeletionAuthority.BackupLease) {
    try {
      withContext(Dispatchers.Main.immediate) {
        if (pending != null || activity.isFinishing || activity.isDestroyed || secret.size != 63 || !authority.canReveal(lease)) throw DeletionAuthority.Denied()
        suspendCancellableCoroutine { continuation ->
          var failure: Exception? = null
          lateinit var request: Pending
          lateinit var tick: Runnable
          val view = SecretView(activity, secret, { authority.canReveal(lease) }) { authority.shown(lease) }
          val dialog = object : Dialog(activity) {
            override fun onWindowFocusChanged(hasFocus: Boolean) {
              super.onWindowFocusChanged(hasFocus)
              if (!hasFocus) request.close() else view.invalidate()
            }
            override fun onStop() { view.clear(); super.onStop() }
          }
          request = Pending({ authority.canReveal(lease) }) {
            if (pending === request) {
              pending = null
              authority.closeBackup(lease)
              view.clear()
              main.removeCallbacks(tick)
              dialog.setOnDismissListener(null)
              dialog.dismiss()
              if (continuation.isActive) {
                if (failure != null) continuation.resumeWithException(DeletionAuthority.Denied()) else continuation.resume(Unit)
              }
            }
          }
          val time = TextView(activity)
          val keep = Button(activity)
          tick = Runnable {
            if (pending === request) {
              if (!request.valid()) request.close() else {
                val seconds = (authority.remaining(lease) + 999) / 1000
                time.text = if (seconds >= 60) "Hides in %d:%02d".format(seconds / 60, seconds % 60) else "Hides in $seconds seconds"
                keep.isEnabled = authority.canExtend(lease)
                main.postDelayed(tick, 200)
              }
            }
          }
          pending = request
          continuation.invokeOnCancellation { main.post { request.close() } }
          try {
            val scale = activity.resources.displayMetrics.density
            val layout = LinearLayout(activity).apply {
              orientation = LinearLayout.VERTICAL
              setPadding((20 * scale).toInt(), (20 * scale).toInt(), (20 * scale).toInt(), (12 * scale).toInt())
              setBackgroundColor(panelColor(activity, android.R.attr.colorBackground, Color.BLACK))
              filterTouchesWhenObscured = true
            }
            fun label(value: String, size: Float) = TextView(activity).apply { text = value; textSize = size; setTextColor(panelColor(activity, android.R.attr.colorForeground, Color.WHITE)) }
            layout.addView(label("Write down your private key", 22f))
            layout.addView(label("Anyone with this key controls your identity. Keep it private. You can keep it on screen for up to five minutes.", 16f))
            layout.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (112 * scale).toInt()))
            layout.addView(time.apply { textSize = 16f; setTextColor(panelColor(activity, android.R.attr.colorForeground, Color.WHITE)) })
            layout.addView(keep.apply {
              text = "Keep showing"
              filterTouchesWhenObscured = true
              setOnClickListener { authority.extend(lease); main.removeCallbacks(tick); tick.run() }
            })
            layout.addView(Button(activity).apply {
              text = "Hide private key"
              filterTouchesWhenObscured = true
              setOnClickListener { request.close() }
            })
            dialog.setContentView(layout)
            dialog.setCanceledOnTouchOutside(false)
            dialog.setOnDismissListener { request.close() }
            val window = dialog.window ?: throw DeletionAuthority.Denied()
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            if (!continuation.isActive || !request.valid()) request.close()
            else {
              dialog.show()
              window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
              main.post(tick)
            }
          } catch (error: Exception) { failure = error; request.close() }
        }
      }
    } finally { secret.fill('\u0000'); authority.closeBackup(lease) }
  }

  /** Revocation precedes this cleanup; native lifecycle callers clear synchronously on the UI thread. */
  fun cancel() {
    val cleanup = Runnable { val request = pending; if (request != null && !request.valid()) request.close() }
    if (Looper.myLooper() == Looper.getMainLooper()) cleanup.run() else main.post(cleanup)
  }
}
