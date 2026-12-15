package org.nostrocket.hypergolic.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.IBinder

/** One user-approved save. No source or credential crosses the service boundary. */
class MediaDownloadService : Service() {
  private var owner: Job? = null
  internal class Job(val id: String, val begin: () -> Unit, val cancel: () -> Unit)
  companion object {
    private const val CHANNEL = "media-download"
    private const val NOTICE = 3549
    private var current: Job? = null

    internal fun start(context: Context, job: Job): Boolean {
      if (current != null || context.packageName != "org.nostrocket.hypergolic.dev") return false
      current = job
      val intent = Intent(context, MediaDownloadService::class.java).putExtra("owner", job.id)
      if (runCatching { context.startForegroundService(intent) }.getOrNull() != null) return true
      current = null
      return false
    }

    internal fun finish(context: Context, job: Job) {
      if (current !== job) return
      current = null
      context.stopService(Intent(context, MediaDownloadService::class.java))
    }
  }
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val job = current
    if (job == null) { stopSelf(startId); return START_NOT_STICKY }
    if (job.id != intent?.getStringExtra("owner")) return START_NOT_STICKY
    if (intent.action == "cancel") {
      job.cancel()
      return START_NOT_STICKY
    }
    if (owner === job) return START_NOT_STICKY
    owner = job
    try {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "Offline audio", NotificationManager.IMPORTANCE_LOW))
      val cancel = Intent(this, MediaDownloadService::class.java).setAction("cancel")
        .setData(Uri.fromParts("hypergolic-download", job.id, null)).putExtra("owner", job.id)
      val pending = PendingIntent.getService(this, 0, cancel, PendingIntent.FLAG_IMMUTABLE)
      val action = Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
        "Cancel", pending).build()
      val notice = Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle("Saving audio offline").setOnlyAlertOnce(true).setOngoing(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE).addAction(action).build()
      if (Build.VERSION.SDK_INT >= 29) startForeground(NOTICE, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else startForeground(NOTICE, notice)
    } catch (_: RuntimeException) {
      job.cancel()
      return START_NOT_STICKY
    }
    job.begin()
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    if (current === owner) owner?.cancel()
    stopSelf(startId)
  }
  override fun onDestroy() {
    if (current === owner) owner?.cancel()
    owner = null
    super.onDestroy()
  }
}
