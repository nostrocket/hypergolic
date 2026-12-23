package org.nostrocket.hypergolic.identityowner

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import android.os.SystemClock
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Android 8 to 10 confirm the screen lock on a separate system page, which pauses the app and ends every
 * native action. So the check runs before the action starts, and leaves a short-lived ticket for it.
 */
class DeviceCredentialConfirmation {
  private val ticket = DeviceConfirmationTicket(SystemClock::elapsedRealtime)
  private var pending: CompletableDeferred<Boolean>? = null // Main thread only.

  fun applies() = Build.VERSION.SDK_INT < 30

  fun available(activity: Activity): Boolean = applies() && !activity.isFinishing && !activity.isDestroyed &&
    activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

  suspend fun request(activity: Activity, backup: Boolean): Boolean = withContext(Dispatchers.Main.immediate) {
    ticket.clear()
    if (!available(activity) || pending != null) return@withContext false
    @Suppress("DEPRECATION")
    val intent = activity.getSystemService(KeyguardManager::class.java).createConfirmDeviceCredentialIntent(
      if (backup) "Back up identity" else "Remove identity key",
      if (backup) "Confirm your screen lock to back up this identity’s private key"
      else "Confirm your screen lock to remove this identity’s private key from this phone",
    ) ?: return@withContext false
    val answer = CompletableDeferred<Boolean>().also { pending = it }
    try {
      @Suppress("DEPRECATION") activity.startActivityForResult(intent, REQUEST)
      answer.await().also { accepted ->
        if (accepted) ticket.grant(if (backup) DeviceConfirmationTicket.Purpose.BACKUP else DeviceConfirmationTicket.Purpose.REMOVAL)
      }
    } finally { pending = null }
  }

  fun result(requestCode: Int, resultCode: Int) {
    if (requestCode == REQUEST) pending?.complete(resultCode == Activity.RESULT_OK)
  }

  /** The app left again before using the ticket. The system page itself opens before any ticket exists. */
  fun background() = ticket.clear()

  internal fun spend(backup: Boolean): Boolean =
    ticket.spend(if (backup) DeviceConfirmationTicket.Purpose.BACKUP else DeviceConfirmationTicket.Purpose.REMOVAL)

  private companion object { const val REQUEST = 0x4b31 }
}
