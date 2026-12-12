package org.nostrocket.hypergolic.host

import android.content.Context
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.JsonReader
import android.util.JsonToken
import java.io.File
import java.io.IOException
import java.util.concurrent.Semaphore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Shell-only import. The published loader still verifies the signed event and HTML. */
internal object DevelopmentSnapshot {
  private const val maxBytes = 1024 * 1024
  private val eventIdPattern = Regex("[0-9a-f]{64}")
  private val worker = Dispatchers.IO.limitedParallelism(1)
  private val slots = Semaphore(2) // One active read and at most one waiting.

  suspend fun read(context: Context, eventId: String): String? {
    check(context.packageName == "org.nostrocket.hypergolic.dev") { "Development snapshots are unavailable." }
    require(eventIdPattern.matches(eventId)) { "Invalid snapshot identifier." }
    check(slots.tryAcquire()) { "Snapshot reader is busy." }
    try {
      return withContext(worker) {
        try {
          val root = checkNotNull(context.getExternalFilesDir(null))
          check(OsConstants.S_ISDIR(Os.lstat(root.path).st_mode))
          readFile(File(root, "$eventId.napplet.json"))?.also(::validateEnvelope)
        } catch (_: Exception) {
          throw IOException("Cannot read development snapshot.")
        }
      }
    } finally {
      slots.release()
    }
  }

  private fun readFile(file: File): String? {
    val entry = try {
      Os.lstat(file.path)
    } catch (failure: ErrnoException) {
      if (failure.errno == OsConstants.ENOENT) return null
      throw failure
    }
    require(OsConstants.S_ISREG(entry.st_mode))
    val flags = OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC or OsConstants.O_NONBLOCK
    val fd = Os.open(file.path, flags, 0)
    try {
      val info = Os.fstat(fd)
      require(OsConstants.S_ISREG(info.st_mode) && info.st_nlink == 1L)
      require(info.st_dev == entry.st_dev && info.st_ino == entry.st_ino && info.st_size in 1L..maxBytes.toLong())
      val bytes = ByteArray(info.st_size.toInt())
      var offset = 0
      while (offset < bytes.size) {
        val count = Os.read(fd, bytes, offset, bytes.size - offset)
        require(count > 0)
        offset += count
      }
      require(Os.read(fd, bytes, 0, 1) == 0)
      return bytes.decodeToString(throwOnInvalidSequence = true)
    } finally {
      Os.close(fd)
    }
  }

  private fun validateEnvelope(text: String) {
    JsonReader(text.reader()).use { reader ->
      reader.beginObject()
      val fields = mutableSetOf<String>()
      while (reader.hasNext()) {
        val name = reader.nextName()
        require(fields.add(name))
        require(when (name) {
          "event" -> reader.peek() == JsonToken.BEGIN_OBJECT
          "html" -> reader.peek() == JsonToken.STRING
          else -> false
        })
        reader.skipValue()
      }
      reader.endObject()
      require(fields.size == 2 && reader.peek() == JsonToken.END_DOCUMENT)
    }
  }
}
