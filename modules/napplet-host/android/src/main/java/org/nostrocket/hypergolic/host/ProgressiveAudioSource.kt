package org.nostrocket.hypergolic.host

import android.media.MediaDataSource
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange
import java.io.IOException
import java.util.concurrent.Executor

/** The decoder sees only validated session windows and never an HTTPS URL. */
internal class ProgressiveAudioSource private constructor(
  private val windows: ProgressiveAudioWindows,
  private val length: Long,
  val chapters: AudioChapters,
) : MediaDataSource() {
  override fun getSize(): Long = length

  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int =
    windows.readAt(position, buffer, offset, size)

  fun playback(worker: Executor?) = windows.playback(worker)
  fun discardAhead() = windows.discardAhead()
  fun closeWhenDrained(onDrained: Runnable): Boolean = windows.close(onDrained)
  override fun close() = windows.close()

  companion object {
    fun open(url: String, format: String, cancelled: PublishedHttpsTransport.Cancellation,
             resolved: Boolean = false): ProgressiveAudioSource {
      val policy = PublishedHttpsRequestOwner.addressPolicy()
      val hint = MediaHttpsFile.requestHint(format, url)
      // An origin that serves only a prefix can still overlap an index-tail read.
      val abort = java.util.concurrent.atomic.AtomicBoolean()
      var tail: java.util.concurrent.FutureTask<MediaHttpRange.Response>? = null
      val start = try {
        if (hint != "m4a") {
          M4aStartupRanges.AudioStart(PublishedHttpsMediaReader.getMediaRange(
            url, policy, cancelled, MediaHttpRange.initial(hint), null, resolved), null)
        } else M4aStartupRanges.open(url, policy, cancelled, resolved) { prefix ->
          val active = PublishedHttpsTransport.Cancellation { abort.get() || cancelled.isCancelled }
          val range = MediaHttpRange(prefix.total() - 4L * MediaHttpRange.WINDOW, 4 * MediaHttpRange.WINDOW)
          val task = java.util.concurrent.FutureTask {
            PublishedHttpsMediaReader.getMediaRange(url, policy, active, range, prefix, true)
          }
          Thread(task, "hypergolic-index").start()
          tail = task
        }
      } catch (failure: Exception) {
        abort.set(true)
        runCatching { tail?.get() }
        throw failure
      }
      val initial = start.prefix()
      val end = start.tail() ?: try { tail?.get() } catch (failure: java.util.concurrent.ExecutionException) {
        throw IOException("M4A index transfer failed", failure.cause)
      }
      PublishedHttpsTransport.checkCancellation(cancelled)
      val kind = if (format == "detect") MediaHttpsFile.detectAudio(initial.bytes()) else format
      if (!MediaHttpsFile.validAudioPrefix(initial.bytes(), kind)) throw IOException("Unsupported finite audio format")
      val windows = ProgressiveAudioWindows(initial, cancelled) { range, active ->
        PublishedHttpsMediaReader.getMediaRange(url, policy, active, range, initial, true).bytes()
      }
      if (end != null) windows.installTail(end)
      if (kind == "m4a" && !FiniteMp4.acceptsAudio(initial.total(), windows) { PublishedHttpsTransport.checkCancellation(windows) }) {
        windows.close()
        throw IOException("M4A requires self-contained audio")
      }
      val chapters = if (kind == "mp3") AudioChapters.parse(initial.bytes()) else AudioChapters.EMPTY
      return ProgressiveAudioSource(windows, initial.total(), chapters)
    }
  }
}

/** The temporary file stays private, including while the transfer is incomplete. */
internal class StreamingMp3(private val file: GrowingAudioFile) : MediaDataSource() {
  override fun getSize() = file.size().toLong()
  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int) =
    file.readAt(position, buffer, offset, size)
  override fun close() = file.close()
}
