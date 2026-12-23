package org.nostrocket.hypergolic.signercore

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Holds one finished encrypted backup until the person saves, shares or copies it. The text needs its password
 * to be useful, so it may outlive the pause while the system file picker or share sheet is open. JavaScript only
 * learns whether a delivery happened.
 */
internal class EncryptedBackupDelivery {
  private class Backup(val text: String, val name: String)
  private val main = Handler(Looper.getMainLooper())
  private var backup: Backup? = null // Main thread only, like the fields below.
  private var saving: CompletableDeferred<Intent?>? = null
  private var sharing: CompletableDeferred<Unit>? = null

  fun hold(text: String, pubkey: String) { backup = Backup(text, "hypergolic-backup-${pubkey.take(8)}.txt") }

  fun discard() {
    backup = null
    saving?.complete(null)
    sharing?.complete(Unit)
  }

  suspend fun deliver(activity: Activity, method: String): Boolean = withContext(Dispatchers.Main.immediate) {
    val current = backup
    if (current == null || saving != null || sharing != null) throw NativeVault.Error("AUTHORIZATION_DENIED")
    when (method) {
      "save" -> save(activity, current)
      "share" -> share(activity, current)
      "copy" -> copy(activity, current)
      else -> throw NativeVault.Error("AUTHORIZATION_DENIED")
    }
  }

  fun result(requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode == SAVE) saving?.complete(data.takeIf { resultCode == Activity.RESULT_OK })
    // The chooser reports its choice in a broadcast, which can arrive just after it closes.
    if (requestCode == SHARE) main.postDelayed({ sharing?.complete(Unit) }, 500)
  }

  private suspend fun save(activity: Activity, current: Backup): Boolean {
    val answer = CompletableDeferred<Intent?>().also { saving = it }
    try {
      activity.startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "text/plain"
        putExtra(Intent.EXTRA_TITLE, current.name)
      }, SAVE)
      val target = answer.await()?.data ?: return false
      withContext(Dispatchers.IO) {
        val bytes = current.text.toByteArray(Charsets.US_ASCII)
        val resolver = activity.applicationContext.contentResolver
        (resolver.openOutputStream(target, "w") ?: throw NativeVault.Error("STORAGE_FAILURE")).use { it.write(bytes) }
        // Read it back: a backup that was not written is worse than none.
        val saved = resolver.openInputStream(target)?.use { it.readBytes() }
        if (saved == null || !saved.contentEquals(bytes)) throw NativeVault.Error("READBACK_FAILED")
      }
      return true
    } finally { saving = null }
  }

  private suspend fun share(activity: Activity, current: Backup): Boolean {
    val done = CompletableDeferred<Unit>().also { sharing = it }
    val context = activity.applicationContext
    val action = "${context.packageName}.ENCRYPTED_BACKUP_SHARED"
    var chosen = false
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) { chosen = true }
    }
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, IntentFilter(action), Context.RECEIVER_NOT_EXPORTED)
    else @Suppress("UnspecifiedRegisterReceiverFlag") context.registerReceiver(receiver, IntentFilter(action))
    try {
      val callback = PendingIntent.getBroadcast(context, SHARE, Intent(action).setPackage(context.packageName),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, current.text)
      activity.startActivityForResult(Intent.createChooser(send, "Share encrypted backup", callback.intentSender), SHARE)
      done.await()
      return chosen
    } finally {
      sharing = null
      context.unregisterReceiver(receiver)
    }
  }

  private fun copy(activity: Activity, current: Backup): Boolean {
    val clip = ClipData.newPlainText("Encrypted backup", current.text)
    clip.description.extras = PersistableBundle().apply {
      putBoolean(if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE", true)
    }
    activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    return true
  }

  private companion object {
    const val SAVE = 0x4b32
    const val SHARE = 0x4b33
  }
}
