import Foundation

// The runner inserts the host's command, teardown and exact job cancellation
// methods into these shells. UIKit and network resources are inert test doubles.
enum BackgroundTask { case invalid }
struct Application {
  static let shared = Self()
  func endBackgroundTask(_ task: BackgroundTask) {}
}
typealias UIApplication = Application

struct Resource {
  func cancel() {}
  func close() {}
}
struct MediaPlaybackReservation {
  static let shared = Self()
  func draining(_ row: Video.Session) {}
}

final class OfflineAudioSave {
  struct Job {
    let id: String
    let revision: String
    func valid() -> Bool { true }
  }
  enum State { case cancelled }
  nonisolated(unsafe) static let shared = OfflineAudioSave()
  var job: Job?
  var onCancellation: (() -> Void)?
  private(set) var cancelled: [String] = []

  func finish(_ job: Job, state: State) {
    self.job = nil
    cancelled.append(job.id)
    onCancellation?()
  }

  // INSERT_WORKER_CANCEL
}

final class Video {
  final class Session {
    let id = "session"
    let transfer = true
    var independentSaveID: String?
    var backgroundSave = BackgroundTask.invalid
    var retired = false
    var independentSave: Bool { independentSaveID != nil }
    var consent: String? = "approved"
    var fetch, operation, monitor, retry, systemAudio: Resource?
    var file, saved: URL?
    func push(_ event: [String: String]) {}
  }
  nonisolated(unsafe) static weak var active: Video?
  var onAudio: (([String: String]) -> Void)?
  var session: Session?
  var panel: Panel?
  func allowed() -> Bool { true }
  func backgroundPermit() -> Bool { true }
  struct Panel { var isHidden = false }
  func clearCheckpoint(_ row: Session) {}
  func rememberOnStop(_ row: Session) {}
  func releasePlayer(_ row: Session) {}
  func cancelTimer(_ row: Session) {}
  func removeCard() {}
  static func releaseReservation(_ row: Session) {}

  func receive(_ request: [String: Any]) {
    guard let row = session, request["sessionId"] as? String == row.id else { return }
    let fields = Set(request.keys)
    // INSERT_DESTROY
    switch request["action"] as? String {
    // INSERT_COMMANDS
    default: break
    }
  }

  // INSERT_VIDEO_METHODS
}

@main
enum Proof {
  static func main() {
    let host = Video()
    let worker = OfflineAudioSave.shared
    worker.onCancellation = { precondition(host.session == nil, "worker observed the retiring session") }

    func begin(_ id: String, sessionID: String?) {
      let row = Video.Session()
      row.independentSaveID = sessionID
      host.session = row
      worker.job = .init(id: id, revision: "same-reviewed-revision")
    }

    func command(_ action: String) {
      host.receive(["type": "media.command", "sessionId": "session", "action": action])
    }

    for action in ["pause", "stop"] {
      begin(action, sessionID: action)
      command(action)
      precondition(host.session == nil && worker.job == nil && worker.cancelled.last == action)

      begin("replacement", sessionID: action)
      let cancelled = worker.cancelled
      command(action)
      precondition(host.session == nil && worker.job?.id == "replacement" && worker.cancelled == cancelled)
    }

    begin("card-closed", sessionID: "card-closed")
    host.retire()
    precondition(host.session == nil && worker.job?.id == "card-closed")

    begin("focus-lost", sessionID: "focus-lost")
    host.focusChanged(visible: false)
    precondition(host.session != nil && worker.job?.id == "focus-lost")

    begin("destroyed", sessionID: "destroyed")
    host.receive(["type": "media.session.destroy", "sessionId": "session"])
    precondition(host.session == nil && worker.job?.id == "destroyed")

    begin("already-detached", sessionID: nil)
    command("stop")
    precondition(host.session == nil && worker.job?.id == "already-detached")
    print("iOS offline commands cancel only their own job, with session detached before callback.")
  }
}
