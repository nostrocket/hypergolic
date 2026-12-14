import Foundation
import Network
import UIKit

/// Runs an explicitly reviewed finite save independently of the guest view.
@MainActor
final class OfflineAudioSave {
  static let shared = OfflineAudioSave()
  private static let staging = FileManager.default.temporaryDirectory.appendingPathComponent("hypergolic-offline-job-v1", isDirectory: true)

  private init() {
    // No worker exists at process start. Remove only this owner's staged audio.
    for name in ["audio.detect", "audio.mp3", "audio.aac", "audio.m4a"] {
      try? FileManager.default.removeItem(at: Self.staging.appendingPathComponent(name))
    }
  }

  struct Update {
    let index: Int
    let progress: Int
    let waiting: Bool
    let state: OfflineAudioSaveRecord.State
  }

  struct Status: Sendable {
    let id: String
    let waiting: Bool
    let index, total, progress: Int

    var fields: [String: Any] {
      ["id": id, "state": waiting ? "waiting" : "downloading", "index": index, "total": total, "progress": progress]
    }
  }

  @MainActor private final class Job {
    let id: String
    let scope: OfflineAudioScope
    let urls: [String]
    let keys: [URL]
    let path: URL
    var record: OfflineAudioSaveRecord
    let observe: (Update) -> Void
    let deadline = DispatchTime.now() + .seconds(30 * 60)
    var completed = 0
    var progress = -1
    var retries = 0
    var waiting = false
    var monitor: NWPathMonitor?
    var operation: PublishedPinnedHTTPS.Operation?
    var attempt: Attempt?
    var expiry: Task<Void, Never>?
    var retry: Task<Void, Never>?
    var background: UIBackgroundTaskIdentifier = .invalid
    var index: Int { min(completed, keys.count - 1) }
    var live: Bool { record.state == .working }

    init(id: String, scope: OfflineAudioScope, urls: [String], keys: [URL], path: URL, record: OfflineAudioSaveRecord,
         observe: @escaping (Update) -> Void) {
      self.id = id; self.scope = scope; self.urls = urls; self.keys = keys; self.path = path; self.record = record
      self.observe = observe
    }

    func valid() -> Bool {
      DispatchTime.now() < deadline && OfflineAudioSaveAuthority.shared.active(id)
    }

    func publish() {
      observe(Update(index: index, progress: progress, waiting: waiting, state: record.state))
    }
  }

  private final class Attempt: @unchecked Sendable {
    private let lock = NSLock()
    private var stopped = false
    private var nextProgress = DispatchTime.now()
    var active: Bool { lock.withLock { !stopped } }
    func cancel() { lock.withLock { stopped = true } }
    func reportProgress() -> Bool {
      lock.withLock {
        let now = DispatchTime.now()
        guard !stopped, now >= nextProgress else { return false }
        nextProgress = now + .milliseconds(500)
        return true
      }
    }
  }

  private var job: Job?

  func start(generation: String, approval: String, scope: OfflineAudioScope, revision: String, urls: [String], wifi: Bool,
             observe: @escaping (Update) -> Void) -> Bool {
    guard job == nil, Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev",
          (1...4).contains(urls.count), Set(urls).count == urls.count, let path = receiptPath() else { return false }
    let keys = urls.compactMap { OfflineAudioFiles.key(scope.owner, $0) }
    guard keys.count == urls.count else { return false }
    let id = UUID().uuidString.lowercased()
    let now = ListeningCheckpoint.nowMillis
    let record = OfflineAudioSaveRecord(scope: OfflineAudioSaveRecord.scopeKey(scope, revision: revision),
      keys: keys.map(\.lastPathComponent), wifi: wifi, created: now, state: .working)
    if let old = OfflineAudioSaveRecord.read(at: path, now: now), old.scope == record.scope,
       old.keys != record.keys || old.wifi != record.wifi { return false }
    guard RoutingTransport.shared.acquireOfflineSave(generation, approval: approval, scope: scope, id: id) else { return false }

    let work = Job(id: id, scope: scope, urls: urls, keys: keys, path: path, record: record, observe: observe)
    do {
      guard try OfflineAudioSaveAuthority.shared.withJob(id, { try record.save(at: path); return true }) == true else {
        OfflineAudioSaveAuthority.shared.release(id)
        return false
      }
    } catch { OfflineAudioSaveAuthority.shared.release(id); return false }

    job = work
    work.background = UIApplication.shared.beginBackgroundTask(withName: "Offline audio save") { [weak self, weak work] in
      guard let self, let work else { return }
      self.finish(work, state: .interrupted)
    }
    guard work.background != .invalid else { finish(work, state: .interrupted); return true }
    work.expiry = Task { @MainActor [weak self, weak work] in
      do { try await Task.sleep(for: .seconds(30 * 60)) } catch { return }
      if let work { self?.finish(work, state: .interrupted) }
    }
    if wifi {
      // The pinned socket also sets a required Wi-Fi interface. The default
      // path check avoids starting system DNS when the app sees a cell route.
      let monitor = NWPathMonitor()
      work.monitor = monitor
      monitor.pathUpdateHandler = { [weak self, weak work] path in
        let available = Self.wifiPath(path)
        Task { @MainActor in
          guard let self, let work, self.job === work, work.live else { return }
          if !available {
            work.waiting = true
            work.progress = -1
            work.attempt?.cancel()
            work.operation?.cancel()
            work.publish()
          } else { self.advance(work) }
        }
      }
      monitor.start(queue: .main)
    }
    advance(work)
    return true
  }

  func cancel(id: String) {
    guard let job, job.id == id, job.valid() else { return }
    finish(job, state: .cancelled)
  }

  func cancel(scope: OfflineAudioScope, revision: String) {
    guard let job, job.scope == scope, job.record.scope == OfflineAudioSaveRecord.scopeKey(scope, revision: revision) else { return }
    cancel(id: job.id)
  }

  func revokeIfInactive() {
    if let job, !job.valid() { finish(job, state: .interrupted) }
  }

  func status() -> Status? {
    guard let job, job.live, job.valid() else { return nil }
    return Status(id: job.id, waiting: job.waiting, index: job.index, total: job.urls.count, progress: max(0, job.progress))
  }

  func receipt(scope: OfflineAudioScope, revision: String) -> (state: OfflineAudioSaveRecord.State, completed: Int, index: Int)? {
    let scopeKey = OfflineAudioSaveRecord.scopeKey(scope, revision: revision)
    if let job, job.scope == scope, job.record.scope == scopeKey, job.live, job.valid() {
      return (.working, job.completed, job.index)
    }
    guard let path = receiptPath(), let base = OfflineAudioFiles.base,
          let record = OfflineAudioSaveRecord.read(at: path, now: ListeningCheckpoint.nowMillis), record.scope == scopeKey else { return nil }
    let directory = base.appendingPathComponent("offline-media-v1", isDirectory: true)
    let completed = record.keys.prefix { OfflineAudioFiles.saved(directory.appendingPathComponent($0)) != nil }.count
    return (record.reconciledState(completed: completed), completed, min(completed, record.keys.count - 1))
  }

  private nonisolated static func wifiPath(_ path: NWPath) -> Bool {
    OfflineAudioFiles.usesOnlyWiFi(satisfied: path.status == .satisfied,
      wifi: path.usesInterfaceType(.wifi), cellular: path.usesInterfaceType(.cellular))
  }

  private func receiptPath() -> URL? {
    OfflineAudioFiles.base?.appendingPathComponent("offline-save-receipt-v1", isDirectory: true).appendingPathComponent("receipt")
  }

  private func advance(_ job: Job) {
    guard self.job === job, job.live, job.operation == nil, job.retry == nil else { return }
    guard job.valid() else { finish(job, state: .interrupted); return }
    while job.completed < job.keys.count, OfflineAudioFiles.saved(job.keys[job.completed]) != nil { job.completed += 1 }
    guard job.completed < job.keys.count else { finish(job, state: .completed); return }
    job.waiting = job.monitor.map { !Self.wifiPath($0.currentPath) } ?? false
    job.progress = -1
    job.publish()
    if job.waiting { return }

    let attempt = Attempt(), id = job.id
    job.attempt = attempt
    let deadline = min(job.deadline, DispatchTime.now() + .seconds(MediaHTTPSFile.totalSeconds))
    let active: @Sendable () -> Bool = {
      attempt.active && DispatchTime.now() < deadline && OfflineAudioSaveAuthority.shared.active(id)
    }
    let sink = MediaHTTPSFile(directory: Self.staging, deadline: deadline, active: active, format: "detect", availableWhileLocked: true) { [weak self, weak job] written, total in
      guard attempt.reportProgress() else { return }
      Task { @MainActor in
        guard let self, let job, self.job === job, job.attempt === attempt, job.live, attempt.active, job.valid() else { return }
        job.progress = written * 100 / total
        job.publish()
      }
    }
    do {
      job.operation = try PublishedPinnedHTTPS.fetchMediaFile(job.urls[job.completed], wifiOnly: job.record.wifi,
        sink: sink, deadline: deadline, active: active) { [weak self, job] result in
          let file = try? result.get()
          let transient: Bool
          switch result {
          case .failure(PublishedPinnedHTTPS.Failure.connection), .failure(PublishedPinnedHTTPS.Failure.resolution): transient = true
          default: transient = false
          }
          Task { @MainActor in
            guard let self else {
              if let file { try? FileManager.default.removeItem(at: file) }
              return
            }
            self.completed(job, attempt: attempt, file: file, transient: transient)
          }
        }
    } catch { finish(job, state: .interrupted) }
  }

  private func completed(_ job: Job, attempt: Attempt, file: URL?, transient: Bool) {
    func discardStaged() { if let file { try? FileManager.default.removeItem(at: file) } }
    guard self.job === job, job.attempt === attempt else { discardStaged(); return }
    job.operation = nil
    job.attempt = nil
    guard job.live else { discardStaged(); self.job = nil; return }
    guard job.valid() else { discardStaged(); finish(job, state: .interrupted); return }
    if !attempt.active || job.monitor.map({ !Self.wifiPath($0.currentPath) }) == true {
      // Wait for the old operation to drain before trying the same entry again.
      discardStaged()
      guard job.retries < 2 else { finish(job, state: .interrupted); return }
      job.retries += 1
      advance(job)
      return
    }
    guard let file else {
      if transient, job.record.wifi, job.retries < 2 {
        job.retries += 1
        job.retry = Task { @MainActor [weak self, weak job] in
          do { try await Task.sleep(for: .seconds(2)) } catch { return }
          guard let job else { return }
          job.retry = nil
          self?.advance(job)
        }
      } else { finish(job, state: .interrupted) }
      return
    }
    let key = job.keys[job.completed]
    do {
      let saved = try OfflineAudioSaveAuthority.shared.withJob(job.id) {
        if let existing = OfflineAudioFiles.saved(key) { return existing }
        return try OfflineAudioFiles.install(file, key: key)
      }
      discardStaged()
      guard saved != nil else { finish(job, state: .interrupted); return }
    } catch { discardStaged(); finish(job, state: .interrupted); return }
    job.completed += 1
    job.retries = 0
    advance(job)
  }

  private func finish(_ job: Job, state: OfflineAudioSaveRecord.State) {
    guard self.job === job, job.live else { return }
    OfflineAudioSaveAuthority.shared.release(job.id)
    job.attempt?.cancel()
    job.operation?.cancel()
    job.monitor?.cancel()
    job.expiry?.cancel()
    job.retry?.cancel()
    job.record.state = state
    job.waiting = false
    job.progress = -1
    try? job.record.save(at: job.path)
    if job.operation == nil { self.job = nil }
    if job.background != .invalid {
      UIApplication.shared.endBackgroundTask(job.background)
      job.background = .invalid
    }
    job.publish()
  }
}
