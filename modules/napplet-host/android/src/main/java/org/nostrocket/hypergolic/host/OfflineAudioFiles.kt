package org.nostrocket.hypergolic.host

import android.content.Context
import android.system.Os
import android.system.OsConstants
import java.io.File

internal object OfflineAudioFiles {
  fun target(context: Context, scope: CapabilityConfiguration, url: String): File {
    val name = OfflineSaveReceipt.digest(scope.user, scope.publisher, scope.appId, url).joinToString("") { "%02x".format(it) }
    return File(directory(context), name)
  }

  fun directory(context: Context) = File(context.noBackupFilesDir, "offline-media-v1")

  // The main thread serializes both ordinary and independent save commits.
  fun install(staged: File, target: File): Boolean = runCatching {
    val directory = checkNotNull(target.parentFile)
    if (!directory.exists()) check(directory.mkdir())
    check(OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode))
    val used = checkNotNull(directory.listFiles()).sumOf { it.length() }
    check(used + staged.length() <= 1024L * 1024 * 1024)
    !target.exists() && staged.renameTo(target)
  }.getOrDefault(false)
}
