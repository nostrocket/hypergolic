package org.nostrocket.hypergolic.identityowner

import android.app.Activity
import android.app.AlertDialog
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Native password entry for an encrypted backup. Neither the password nor the key crosses Expo. */
internal class NativeBackupPasswordPanel {
  private val main = Handler(Looper.getMainLooper())

  private class Entry(activity: Activity, name: String) : EditText(activity) {
    init {
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
      imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or EditorInfo.IME_FLAG_NO_EXTRACT_UI
      hint = name
      isSaveEnabled = false
      importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
      importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
      if (Build.VERSION.SDK_INT >= 29) importantForContentCapture = IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
      filters = arrayOf(android.text.InputFilter.LengthFilter(NativeBackupPassword.MAX_CHARACTERS))
    }
  }

  /** Returns null when the person cancels. The caller's lease ends the wait when it expires or is revoked. */
  suspend fun show(activity: Activity, valid: () -> Boolean, encrypt: suspend (ByteArray) -> String): String? =
    withContext(Dispatchers.Main.immediate) {
      if (activity.isFinishing || activity.isDestroyed || !valid()) throw DeletionAuthority.Denied()
      val scale = activity.resources.displayMetrics.density
      val first = Entry(activity, "Password")
      val second = Entry(activity, "Repeat password")
      val status = TextView(activity).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
      val layout = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        val side = (24 * scale).toInt()
        setPadding(side, (8 * scale).toInt(), side, 0)
        addView(TextView(activity).apply { text = NativeBackupPassword.EXPLANATION; textSize = 16f })
        for (view in listOf(first, second, status)) addView(view)
      }
      val choice = CompletableDeferred<ByteArray?>()
      val dialog = AlertDialog.Builder(activity).setTitle("Choose a backup password")
        .setView(ScrollView(activity).apply { addView(layout) })
        .setPositiveButton("Encrypt backup", null).setNegativeButton("Cancel", null).create()
      dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      dialog.setCanceledOnTouchOutside(false)
      dialog.setOnDismissListener { choice.complete(null) }
      val poll = object : Runnable {
        override fun run() { if (valid()) main.postDelayed(this, 200) else dialog.dismiss() }
      }
      var password: ByteArray? = null
      try {
        dialog.show()
        val positive = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        positive.filterTouchesWhenObscured = true
        positive.setOnClickListener {
          val problem = NativeBackupPassword.problem(first.text, second.text)
          if (problem != null) status.text = problem
          else {
            status.text = "Encrypting…"
            for (view in listOf(first, second, positive)) view.isEnabled = false
            val bytes = NativeBackupPassword.bytes(first.text)
            if (!choice.complete(bytes)) bytes.fill(0)
          }
        }
        main.post(poll)
        password = choice.await()
        password?.let { chosen ->
          encrypt(chosen).also { if (!valid()) throw DeletionAuthority.Denied() }
        } ?: if (valid()) null else throw DeletionAuthority.Denied()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } finally {
        password?.fill(0)
        main.removeCallbacks(poll)
        for (view in listOf(first, second)) view.text?.let(::clear)
        dialog.setOnDismissListener(null)
        dialog.dismiss()
      }
    }

  private fun clear(text: Editable) {
    for (index in 0 until text.length) text.replace(index, index + 1, "0")
    text.clear()
  }
}
