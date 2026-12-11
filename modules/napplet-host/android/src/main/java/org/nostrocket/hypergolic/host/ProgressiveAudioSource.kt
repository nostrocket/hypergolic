package org.nostrocket.hypergolic.host

import android.media.MediaDataSource
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.MediaHttpRange
import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException

/** Gives the decoder at most two bounded windows at a time and never exposes an HTTPS URL. */
internal class ProgressiveAudioSource private constructor(
  private val url: String,
  private val cancelled: PublishedHttpsTransport.Cancellation,
  private val initial: MediaHttpRange.Response,
) : MediaDataSource() {
  @Volatile private var closed = false
  private var windowOffset = 0L
  private var window = initial.bytes()
  private var charged = window.size.toLong()

  override fun getSize(): Long = initial.total()

  @Synchronized override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
    if (closed || cancelled.isCancelled) throw IOException("Media cancelled")
    if (position < 0 || offset < 0 || size < 0 || size > buffer.size - offset) throw IOException("Invalid Media decoder read")
    if (size == 0) return 0
    if (position >= initial.total()) return -1
    if (position < windowOffset || position >= windowOffset + window.size) {
      val start = position / MediaHttpRange.WINDOW * MediaHttpRange.WINDOW
      if (start == 0L) {
        window = initial.bytes()
      } else {
        val range = MediaHttpRange(start)
        window = try {
          readWindow(range)
        } catch (_: SocketTimeoutException) {
          readWindow(range)
        } catch (_: SocketException) {
          readWindow(range)
        }
      }
      windowOffset = start
    }
    if (closed || cancelled.isCancelled) throw IOException("Media cancelled")
    val start = (position - windowOffset).toInt()
    val length = minOf(size, window.size - start)
    window.copyInto(buffer, offset, start, start + length)
    return length
  }

  private fun readWindow(range: MediaHttpRange): ByteArray {
    if (closed || cancelled.isCancelled) throw IOException("Media cancelled")
    charged += minOf(MediaHttpRange.WINDOW.toLong(), initial.total() - range.start)
    if (charged > MediaHttpRange.MAX_TRANSFER) throw IOException("Media transfer limit reached")
    return PublishedHttpsTransport.getMediaRange(url, PublishedHttpsRequestOwner.addressPolicy(),
      { closed || cancelled.isCancelled }, range, initial).bytes()
  }

  override fun close() { closed = true }

  companion object {
    fun open(url: String, format: String, cancelled: PublishedHttpsTransport.Cancellation): ProgressiveAudioSource {
      val initial = PublishedHttpsTransport.getMediaRange(url, PublishedHttpsRequestOwner.addressPolicy(),
        cancelled, MediaHttpRange(0), null)
      val bytes = initial.bytes()
      if (!validAudioPrefix(bytes, format)) throw IOException("Unsupported finite audio format")
      val source = ProgressiveAudioSource(url, cancelled, initial)
      if (format == "m4a" && !FiniteMp4.acceptsAudio(initial.total(), { position, buffer, length ->
        var copied = 0
        while (copied < length) {
          val count = source.readAt(position.toLong() + copied, buffer, copied, length - copied)
          if (count <= 0) throw IOException("Truncated M4A")
          copied += count
        }
      }, { PublishedHttpsTransport.checkCancellation(cancelled) })) {
        source.close(); throw IOException("M4A requires self-contained audio")
      }
      return source
    }

    private fun validAudioPrefix(bytes: ByteArray, format: String): Boolean {
      if (bytes.size < 16) return false
      val first = bytes[0].toInt() and 255
      val second = bytes[1].toInt() and 255
      return when (format) {
        "mp3" -> bytes[0] == 'I'.code.toByte() && bytes[1] == 'D'.code.toByte() && bytes[2] == '3'.code.toByte() ||
          first == 255 && second and 224 == 224 && second and 6 != 0
        "m4a" -> bytes.copyOfRange(4, 8).contentEquals("ftyp".toByteArray(Charsets.US_ASCII))
        "aac" -> first == 255 && second and 246 == 240
        else -> false
      }
    }
  }
}
