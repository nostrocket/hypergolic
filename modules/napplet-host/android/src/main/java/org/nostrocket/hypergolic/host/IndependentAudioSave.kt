package org.nostrocket.hypergolic.host

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import org.nostrocket.hypergolic.host.OfflineSaveReceipt.State

/** One reviewed foreground-service job with its own lifetime and private staging directory. */
internal object IndependentAudioSave {
  data class Source(val url: String, val format: String)
  data class Status(val index: Int, val completed: Int, val progress: Int, val waiting: Boolean,
    val terminal: State? = null, val savedMask: Int? = null)
  private data class Latest(val key: List<String>, val state: State, val targets: List<String>)
  private data class Grant(val user: String, val publisher: String, val app: String)
  private class Job(val context: Context, val scope: CapabilityConfiguration, val revision: String,
    val id: String, val wifiOnly: Boolean, val sources: List<Source>, var deliver: ((Status) -> Unit)?) {
    val key = key(scope, revision)
    val grant = Grant(scope.user, scope.publisher, scope.appId)
    val deadline = SystemClock.elapsedRealtime() + JOB_MS
    val receipt = receipt(context, scope, revision)
    val targets = sources.map { OfflineAudioFiles.target(context, scope, it.url).name }
    val digest = OfflineSaveReceipt.digest(*buildList {
      add(if (wifiOnly) "wifi" else "save")
      for (source in sources) { add(source.url); add(source.format) }
    }.toTypedArray())
    lateinit var foreground: MediaDownloadService.Job
    @Volatile var aborted: State? = null
    @Volatile var initialized = false
    @Volatile var status = Status(0, 0, 0, wifiOnly)
    var retries = 0
  }

  private const val JOB_MS = 30 * 60_000L
  private const val WIFI_POLL_MS = 3_000L
  private val main = Handler(Looper.getMainLooper())
  private val transfers = Executors.newSingleThreadExecutor { Thread(it, "hypergolic-offline-audio-save").apply { isDaemon = true } }
  private val receipts = Executors.newSingleThreadExecutor { Thread(it, "hypergolic-offline-save-receipt").apply { isDaemon = true } }
  private var controls = false
  private val changing = mutableMapOf<Grant, Int>()
  private var current: Job? = null
  private var latest: Latest? = null
  private var swept = false

  @Synchronized fun setControls(available: Boolean) {
    controls = available
    if (!available) current?.let { revoke(it, State.INTERRUPTED) }
  }

  @Synchronized fun setGrantChanging(user: String, publisher: String, app: String, applying: Boolean) {
    val grant = Grant(user, publisher, app)
    val depth = changing[grant] ?: 0
    if (applying) {
      changing[grant] = depth + 1
      current?.takeIf { it.grant == grant }?.let { revoke(it, State.INTERRUPTED) }
    } else if (depth > 1) {
      changing[grant] = depth - 1
    } else changing.remove(grant)
  }

  @Synchronized fun ownerChanged(user: String, epoch: Long, available: Boolean) {
    current?.takeIf { !available || it.scope.user != user || it.scope.epoch != epoch }?.let { revoke(it, State.INTERRUPTED) }
  }

  @Synchronized fun changing(scope: CapabilityConfiguration): Boolean =
    Grant(scope.user, scope.publisher, scope.appId) in changing

  @Synchronized fun available(scope: CapabilityConfiguration): Boolean =
    controls && current == null && !changing(scope)

  // Demand a fresh, foreground native review before admitting exactly this list.
  fun start(context: Context, generation: String, scope: CapabilityConfiguration, revision: String, id: String,
    wifiOnly: Boolean, sources: List<Source>, deliver: (Status) -> Unit): Boolean {
    check(Looper.myLooper() == Looper.getMainLooper())
    if (context.packageName != "org.nostrocket.hypergolic.dev" || sources.size !in 1..4) return false
    val job = RoutingTransport.withOfflineSaveReview(generation, scope) {
      synchronized(this) {
        if (!available(scope)) return@synchronized null
        Job(context.applicationContext, scope, revision, id, wifiOnly, sources.toList(), deliver).also { current = it }
      }
    } ?: return false
    job.foreground = MediaDownloadService.Job(id, { begin(job) }, {
      synchronized(this) { if (current === job) revoke(job, State.CANCELLED) }
    })
    if (!MediaDownloadService.start(job.context, job.foreground)) {
      synchronized(this) { if (current === job) current = null }
      return false
    }
    main.postAtTime({ finish(job, State.INTERRUPTED) }, job, SystemClock.uptimeMillis() + JOB_MS)
    return true
  }

  fun status(): Map<String, Any>? {
    val job = synchronized(this) { current } ?: return null
    return withAuthority(job) {
      val status = job.status
      mapOf("id" to job.id, "state" to if (status.waiting) "waiting" else "downloading",
        "index" to status.index, "total" to job.sources.size, "progress" to status.progress)
    }
  }

  fun cancel(id: String) {
    val job = synchronized(this) { current?.takeIf { it.id == id } } ?: return
    withAuthority(job) { revoke(job, State.CANCELLED) }
  }

  fun detach(id: String) {
    // A departed view discards its event observer while the reviewed job continues.
    synchronized(this) { current?.takeIf { it.id == id }?.deliver = null }
  }

  fun cancelFromGuest(scope: CapabilityConfiguration, revision: String): Status? {
    val job = matching(scope, revision) ?: return null
    return withAuthority(job) {
      revoke(job, State.CANCELLED)
      reconcile(job.context, OfflineSaveReceipt.Prior(job.digest, State.CANCELLED, job.targets))
    }
  }

  fun fetchStatus(context: Context, scope: CapabilityConfiguration, revision: String, reply: (Status?) -> Unit) {
    statusInProcess(context, scope, revision)?.let { reply(it); return }
    val file = receipt(context, scope, revision)
    receipts.execute {
      val saved = file.read(System.currentTimeMillis())?.let { reconcile(context, it) }
      main.post { reply(statusInProcess(context, scope, revision) ?: saved) }
    }
  }

  private fun reconcile(context: Context, prior: OfflineSaveReceipt.Prior): Status {
    val directory = OfflineAudioFiles.directory(context)
    val value = OfflineSaveReceipt.reconcile(prior) { File(directory, it).isFile }
    return Status(value.index(), value.completed(), 0, false, value.state(), value.savedMask())
  }

  private fun statusInProcess(context: Context, scope: CapabilityConfiguration, revision: String): Status? {
    val job = matching(scope, revision)
    if (job != null) {
      return withAuthority(job) { job.status } ?: job.aborted?.let {
        reconcile(context, OfflineSaveReceipt.Prior(job.digest, it, job.targets))
      }
    }
    val end = synchronized(this) { latest?.takeIf { it.key == key(scope, revision) } } ?: return null
    return reconcile(context, OfflineSaveReceipt.Prior(byteArrayOf(), end.state, end.targets))
  }

  private fun key(scope: CapabilityConfiguration, revision: String) =
    listOf(scope.user, scope.publisher, scope.appId, scope.version, revision)

  @Synchronized private fun matching(scope: CapabilityConfiguration, revision: String): Job? =
    current?.takeIf { it.scope.user == scope.user && it.scope.epoch == scope.epoch && it.scope.publisher == scope.publisher &&
      it.scope.appId == scope.appId && it.scope.version == scope.version && it.revision == revision }

  private fun receipt(context: Context, scope: CapabilityConfiguration, revision: String) =
    OfflineSaveReceipt(context.noBackupFilesDir, scope.user, scope.publisher, scope.appId, scope.version, revision)

  private fun <T> withAuthority(job: Job, action: () -> T): T? =
    RoutingTransport.withOfflineSaveOwner(job.scope.user, job.scope.epoch) {
      synchronized(this) {
        if (current !== job || !controls || job.grant in changing || job.aborted != null ||
            SystemClock.elapsedRealtime() >= job.deadline) null
        else action()
      }
    }

  // Revoke synchronously so cancellation and grant mutations fence the final rename.
  private fun revoke(job: Job, state: State) {
    if (job.aborted != null) return
    job.aborted = state
    main.post { finish(job, state) }
  }

  private fun begin(job: Job) {
    transfers.execute {
      val admitted = runCatching {
        check(withAuthority(job) { true } == true)
        val old = job.receipt.read(System.currentTimeMillis())
        check(old == null || MessageDigest.isEqual(old.plan(), job.digest))
        check(withAuthority(job) { job.initialized = true; true } == true)
        persist(job, State.INTERRUPTED)
      }.isSuccess
      main.post {
        if (admitted) process(job)
        else finish(job, State.INTERRUPTED)
      }
    }
  }

  private fun wifi(context: Context): Network? {
    val manager = context.getSystemService(ConnectivityManager::class.java) ?: return null
    val network = manager.activeNetwork ?: return null
    val caps = manager.getNetworkCapabilities(network) ?: return null
    return network.takeIf { caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
      !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) }
  }

  private fun process(job: Job) {
    if (withAuthority(job) { true } != true) { finish(job, State.INTERRUPTED); return }
    val index = job.status.index
    val source = job.sources[index]
    val target = File(OfflineAudioFiles.directory(job.context), job.targets[index])
    if (target.isFile) { saved(job); return }
    val network = if (job.wifiOnly) wifi(job.context) else null
    if (job.wifiOnly && network == null) {
      update(job, job.status.copy(progress = 0, waiting = true))
      main.postAtTime({ process(job) }, job, SystemClock.uptimeMillis() + WIFI_POLL_MS)
      return
    }
    update(job, job.status.copy(progress = 0, waiting = false))
    transfers.execute {
      val staged = download(job, source, network)
      main.post {
        val disposition = withAuthority(job) {
          if (network != null && wifi(job.context) != network) "wait"
          else if (staged == null) "failed"
          else if (target.isFile || OfflineAudioFiles.install(staged, target)) "saved"
          else "quota"
        }
        staged?.delete()
        when {
          disposition == "saved" -> saved(job)
          disposition == "wait" && job.retries++ < 2 ->
            main.postAtTime({ process(job) }, job, SystemClock.uptimeMillis() + WIFI_POLL_MS)
          else -> finish(job, State.INTERRUPTED)
        }
      }
    }
  }

  private fun download(job: Job, source: Source, network: Network?): File? {
    val owner = PublishedHttpsTransport.Cancellation { withAuthority(job) { true } != true }
    val guard = if (network == null) owner else object : PublishedHttpsTransport.BoundTransfer {
      private var checkAt = 0L
      private var lost = false
      @Synchronized override fun isCancelled(): Boolean {
        if (owner.isCancelled || lost) return true
        val now = SystemClock.elapsedRealtime()
        if (now >= checkAt) { lost = wifi(job.context) != network; checkAt = now + 250 }
        return lost
      }
      override fun resolve(hostname: String) = network.getAllByName(hostname)
      override fun socket() = network.socketFactory.createSocket()
    }
    val remaining = (job.deadline - SystemClock.elapsedRealtime()).coerceIn(0, MediaHttpsFile.TOTAL_MS.toLong())
    val deadline = PublishedHttpsTransport.Deadline.afterMillis(remaining)
    val directory = File(job.context.cacheDir, "hypergolic-independent-audio-v1")
    val part = File(directory, job.id + ".part")
    var ownsDirectory = false
    var completed = false
    return try {
      PublishedHttpsTransport.checkCancellation(guard)
      if (!directory.exists()) check(directory.mkdir())
      check(OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode))
      ownsDirectory = true
      check(!part.exists())
      var lastUpdate = 0L
      MediaHttpsFile.download(source.url, PublishedHttpsRequestOwner.addressPolicy(), guard, deadline, part,
        MediaHttpsFile.Request.FULL) { received, total ->
        val now = SystemClock.elapsedRealtime()
        if (now - lastUpdate >= 500) {
          lastUpdate = now
          val progress = (received * 100L / total).toInt()
          main.post { if (withAuthority(job) { true } == true) update(job, job.status.copy(progress = progress)) }
        }
      }
      check(MediaHttpsFile.acceptsAudio(part, source.format) {
        PublishedHttpsTransport.checkCancellation(guard)
        deadline.timeoutMs(MediaHttpsFile.TOTAL_MS)
      })
      PublishedHttpsTransport.checkCancellation(guard)
      completed = true
      part
    } catch (_: Exception) { null }
    finally { if (ownsDirectory && !completed) part.delete() }
  }

  private fun saved(job: Job) {
    if (withAuthority(job) { true } != true) { finish(job, State.INTERRUPTED); return }
    val item = job.status.copy(completed = job.status.index + 1, progress = 100)
    update(job, item)
    if (item.completed == job.sources.size) { finish(job, State.COMPLETED); return }
    val next = item.copy(index = item.completed, progress = 0)
    job.retries = 0
    update(job, next)
    process(job)
  }

  private fun persist(job: Job, state: State) {
    job.receipt.write(job.digest, state, job.targets, System.currentTimeMillis())
  }

  private fun update(job: Job, status: Status) {
    job.status = status
    runCatching { job.deliver?.invoke(status) }
  }

  private fun finish(job: Job, state: State) {
    val entry = synchronized(this) {
      if (current !== job) return
      val result = job.aborted ?: state
      job.aborted = result
      val end = Latest(job.key, result, job.targets)
      if (job.initialized) latest = end
      current = null
      end
    }
    main.removeCallbacksAndMessages(job)
    MediaDownloadService.finish(job.context, job.foreground)
    transfers.execute {
      if (job.initialized && runCatching { persist(job, entry.state) }.isSuccess) {
        synchronized(this) { if (latest === entry) latest = null }
      }
    }
    update(job, job.status.copy(terminal = entry.state, waiting = false))
    job.deliver = null
  }

  @Synchronized fun removeAbandonedFile(cache: File) {
    if (swept) return
    swept = true
    transfers.execute {
      val pattern = Regex("media-[a-f0-9-]{36}[.]part")
      val directory = File(cache, "hypergolic-independent-audio-v1")
      runCatching {
        if (OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode)) {
          directory.listFiles()?.filter { pattern.matches(it.name) }?.forEach { it.delete() }
        }
      }
    }
  }
}
