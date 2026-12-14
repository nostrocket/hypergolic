package org.nostrocket.hypergolic.host

import android.media.MediaDataSource
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange
import java.io.IOException
import java.util.concurrent.Executor

/** The decoder sees only validated session windows and never an HTTPS URL. */
internal class ProgressiveAudioSource private constructor(
  private val windows: ProgressiveAudioWindows,
  private val length: Long,
) : MediaDataSource() {
  override fun getSize(): Long = length

  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int =
    windows.readAt(position, buffer, offset, size)

  fun playback(worker: Executor?) = windows.playback(worker)
  fun discardAhead() = windows.discardAhead()
  fun closeWhenDrained(onDrained: Runnable): Boolean = windows.close(onDrained)
  override fun close() = windows.close()

  companion object {
    fun open(url: String, format: String, cancelled: PublishedHttpsTransport.Cancellation): ProgressiveAudioSource {
      val policy = PublishedHttpsRequestOwner.addressPolicy()
      val initial = PublishedHttpsMediaReader.getMediaRange(url, policy, cancelled, MediaHttpRange.initial(format), null)
      val kind = if (format == "detect") MediaHttpsFile.detectAudio(initial.bytes()) else format
      if (!MediaHttpsFile.validAudioPrefix(initial.bytes(), kind)) throw IOException("Unsupported finite audio format")
      val windows = ProgressiveAudioWindows(initial, cancelled) { range, active ->
        PublishedHttpsMediaReader.getMediaRange(url, policy, active, range, initial).bytes()
      }
      if (kind == "m4a" && !FiniteMp4.acceptsAudio(initial.total(), windows) { PublishedHttpsTransport.checkCancellation(windows) }) {
        windows.close()
        throw IOException("M4A requires self-contained audio")
      }
      return ProgressiveAudioSource(windows, initial.total())
    }
  }
}
