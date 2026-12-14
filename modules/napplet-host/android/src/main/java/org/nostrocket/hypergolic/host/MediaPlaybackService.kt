package org.nostrocket.hypergolic.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaPlayer
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.IBinder

/** Main-thread player ownership shared by the native source card and Android's media service. */
internal class NativeSystemAudio private constructor(
  private val context: Context, val id: String, val command: (String, Long) -> Unit,
) {
  var player: MediaPlayer? = null
  var service: MediaPlaybackService? = null
  var state = State("Hypergolic audio", "buffering", 0, 0, false)
    private set
  data class State(val title: String, val status: String, val position: Long, val duration: Long, val seekable: Boolean, val speed: Float = 1f)

  // The foreground service owns the session. MediaPlayer owns the CPU lock
  // so Android drops it on pause, completion, errors and release.
  fun configurePlayback(player: MediaPlayer) {
    check(current === this && player === this.player)
    player.setWakeMode(context, android.os.PowerManager.PARTIAL_WAKE_LOCK)
  }

  fun update(state: State) {
    if (current !== this) return
    this.state = state
    service?.publish(this)
  }

  fun close() {
    if (current !== this) return
    current = null
    service?.clear(this)
    service = null
    context.stopService(Intent(context, MediaPlaybackService::class.java))
  }

  companion object {
    var current: NativeSystemAudio? = null
      private set

    fun start(context: Context, id: String, command: (String, Long) -> Unit): NativeSystemAudio? {
      if (current != null) return null
      val owner = NativeSystemAudio(context.applicationContext, id, command)
      current = owner
      val start = Intent(context, MediaPlaybackService::class.java).putExtra("owner", id)
      if (runCatching { context.startForegroundService(start) }.getOrNull() == null) {
        current = null; return null
      }
      return owner
    }
  }
}

/** The only Android background player. The reviewed card remains the session's endpoint. */
class MediaPlaybackService : Service() {
  private var owner: NativeSystemAudio? = null
  private var session: MediaSession? = null
  private var observingRoute = false
  private var lastMetadata: Pair<String, Long>? = null
  private var lastNotification: Pair<String, Boolean>? = null
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) owner?.command?.invoke("focus-lost", 0)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val next = NativeSystemAudio.current
    if (next == null || intent?.getStringExtra("owner") != next.id) {
      if (next == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    if (owner !== next) {
      owner?.let(::clear)
      owner = next; next.service = this
      val manager = getSystemService(NotificationManager::class.java)
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Media playback", NotificationManager.IMPORTANCE_LOW))
      val system = MediaSession(this, "Hypergolic")
      system.setCallback(object : MediaSession.Callback() {
        override fun onPlay() { if (owner === next) next.command("play", 0) }
        override fun onPause() { if (owner === next) next.command("pause", 0) }
        override fun onStop() { if (owner === next) next.command("stop", 0) }
        override fun onRewind() { if (owner === next) next.command("rewind", 0) }
        override fun onFastForward() { if (owner === next) next.command("forward", 0) }
        override fun onSeekTo(pos: Long) { if (owner === next) next.command("seek", pos) }
      })
      session = system
      try {
        observeRoute()
        val notification = notification(next, system)
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        else startForeground(NOTIFICATION, notification)
        system.isActive = true
        publish(next)
      } catch (_: RuntimeException) { next.command("backend-exited", 0); stopSelf(startId) }
    }
    when (val action = intent?.action) {
      "play", "pause", "stop" -> next.command(action, 0)
    }
    return START_NOT_STICKY
  }

  @Suppress("DEPRECATION")
  private fun observeRoute() {
    if (observingRoute) return
    val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, filter, Context.RECEIVER_NOT_EXPORTED)
    else registerReceiver(noisy, filter)
    observingRoute = true
  }

  internal fun publish(row: NativeSystemAudio) {
    val system = session ?: return
    if (owner !== row || NativeSystemAudio.current !== row) return
    val state = row.state
    val status = when (state.status) {
      "playing" -> PlaybackState.STATE_PLAYING
      "paused" -> PlaybackState.STATE_PAUSED
      "stopped" -> PlaybackState.STATE_STOPPED
      else -> PlaybackState.STATE_BUFFERING
    }
    var actions = PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_STOP
    if (state.seekable) actions = actions or PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_REWIND or PlaybackState.ACTION_FAST_FORWARD
    system.setPlaybackState(PlaybackState.Builder().setState(status, state.position, if (status == PlaybackState.STATE_PLAYING) state.speed else 0f)
      .setActions(actions).build())
    val metadata = state.title to state.duration
    if (lastMetadata != metadata) {
      lastMetadata = metadata
      system.setMetadata(MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, state.title)
        .putLong(MediaMetadata.METADATA_KEY_DURATION, state.duration).build())
    }
    val display = state.title to (status == PlaybackState.STATE_PLAYING || status == PlaybackState.STATE_BUFFERING)
    if (lastNotification != display) {
      lastNotification = display
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(row, system))
    }
  }

  private fun notification(row: NativeSystemAudio, system: MediaSession): Notification {
    val playing = row.state.status == "playing" || row.state.status == "buffering"
    return Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(row.state.title).setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(true)
      .addAction(action(row, if (playing) "pause" else "play", if (playing) "Pause" else "Play",
        if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play))
      .addAction(action(row, "stop", "Stop", android.R.drawable.ic_menu_close_clear_cancel))
      .setStyle(Notification.MediaStyle().setMediaSession(system.sessionToken).setShowActionsInCompactView(0, 1)).build()
  }

  private fun action(row: NativeSystemAudio, action: String, label: String, icon: Int): Notification.Action {
    val intent = Intent(this, MediaPlaybackService::class.java).setAction(action)
      .setData(Uri.parse("hypergolic-media://${row.id}/$action")).putExtra("owner", row.id)
    val pending = PendingIntent.getService(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return Notification.Action.Builder(Icon.createWithResource(this, icon), label, pending).build()
  }

  internal fun clear(row: NativeSystemAudio) {
    if (owner !== row) return
    owner = null; row.service = null; lastMetadata = null; lastNotification = null
    session?.isActive = false; session?.release(); session = null
    stopForeground(STOP_FOREGROUND_REMOVE)
  }

  override fun onDestroy() {
    val previous = owner
    if (previous != null) {
      clear(previous)
      if (NativeSystemAudio.current === previous) previous.command("backend-exited", 0)
    }
    if (observingRoute) unregisterReceiver(noisy)
    super.onDestroy()
  }

  private companion object {
    const val CHANNEL = "hypergolic-audio"
    const val NOTIFICATION = 4075
  }
}
