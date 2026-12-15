import Foundation

// Compile the real worker and file sink without UIKit or an external server.
enum OfflineSaveProofSpace {
  static let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
}

struct Bundle {
  static let main = Self()
  let bundleIdentifier = "space.hypergolic"
}

enum UIBackgroundTaskIdentifier { case invalid, active }
@MainActor final class UIApplication {
  static let shared = UIApplication()
  private var expiration: (() -> Void)?
  func beginBackgroundTask(withName _: String, expirationHandler: @escaping () -> Void) -> UIBackgroundTaskIdentifier {
    expiration = expirationHandler
    return .active
  }
  func endBackgroundTask(_: UIBackgroundTaskIdentifier) { expiration = nil }
  func expireBackgroundTask() { expiration?() }
}

struct NWPath: Sendable {
  enum InterfaceType { case wifi, cellular }
  enum Status { case satisfied }
  let status = Status.satisfied
  func usesInterfaceType(_ type: InterfaceType) -> Bool { type == .wifi }
}
final class NWPathMonitor {
  let currentPath = NWPath()
  var pathUpdateHandler: (@Sendable (NWPath) -> Void)?
  func start(queue _: DispatchQueue) {}
  func cancel() {}
}

struct RoutingTransport {
  static let shared = Self()
  func acquireOfflineSave(_: String, approval: String, scope: OfflineAudioScope, id: String) -> Bool {
    approval == "reviewed" && OfflineAudioSaveAuthority.shared.accept(id, owner: scope.owner)
  }
}

@MainActor enum PublishedPinnedHTTPS {
  enum Failure: Error { case connection, resolution }
  struct Operation { func cancel() {} }
  private(set) static var deadlines: [DispatchTime] = []
  private(set) static var currentSink: MediaHTTPSFile?

  static func fetchMediaFile(_: String, wifiOnly: Bool, sink: MediaHTTPSFile, deadline: DispatchTime,
      active: @Sendable () -> Bool, completion: @escaping @Sendable (Result<URL, Error>) -> Void) throws -> Operation {
    precondition(wifiOnly && active())
    precondition(sink.idleSeconds == 10)
    precondition(Mirror(reflecting: sink).descendant("deadline") as? DispatchTime == deadline)
    deadlines.append(deadline)
    currentSink = sink
    if deadlines.count == 1 { Task { completion(.failure(Failure.connection)) } }
    return Operation()
  }
}

@main enum OfflineSaveDeadlineProof {
  @MainActor static func main() async throws {
    let owner = OfflineAudioOwner(user: "fixture", publisher: "publisher", app: "podcast")
    let scope = OfflineAudioScope(owner: owner, version: "fixture-v1", epoch: 1)
    let worker = OfflineAudioSave.shared
    func denied(_ approval: String) -> Bool {
      worker.start(generation: "fixture", approval: approval, scope: scope,
        revision: String(repeating: "a", count: 32), urls: ["https://example.org/episode.m4a"],
        wifi: true) { _ in preconditionFailure("unapproved transfer") } == nil
    }
    precondition(denied("reviewed"), "missing cancellation controls")
    OfflineAudioSaveAuthority.shared.setControls(true)
    precondition(denied("stale"), "missing user approval")
    precondition(PublishedPinnedHTTPS.deadlines.isEmpty)
    var terminal: OfflineAudioSaveRecord.State?
    let before = DispatchTime.now()
    let id = worker.start(generation: "fixture", approval: "reviewed", scope: scope,
      revision: String(repeating: "a", count: 32), urls: ["https://example.org/episode.m4a"], wifi: true) { update in
        if update.state != .working { terminal = update.state }
      }
    precondition(id != nil)
    let deadlines = PublishedPinnedHTTPS.deadlines
    guard deadlines.count == 1, deadlines[0] >= before + .seconds(30 * 60),
          deadlines[0] <= DispatchTime.now() + .seconds(30 * 60) else {
      print("Reviewed save lost its whole-job deadline.")
      exit(1)
    }
    let retryLimit = DispatchTime.now() + .seconds(10)
    while PublishedPinnedHTTPS.deadlines.count < 2, DispatchTime.now() < retryLimit {
      try await Task.sleep(for: .milliseconds(25))
    }
    precondition(PublishedPinnedHTTPS.deadlines == [deadlines[0], deadlines[0]], "retry did not share the original deadline")
    let sink = PublishedPinnedHTTPS.currentSink!
    let bytes = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
    let head = Data("HTTP/1.1 200 OK\r\nContent-Length: \(bytes.count)\r\n\r\n".utf8)
    try sink.append(head + bytes)
    let staged = OfflineSaveProofSpace.root.appendingPathComponent("hypergolic-offline-job-v1/audio.detect")
    precondition(FileManager.default.fileExists(atPath: staged.path))
    UIApplication.shared.expireBackgroundTask()
    precondition(terminal == .interrupted && worker.status() == nil)
    do {
      _ = try sink.finish()
      preconditionFailure("background-expired transfer returned a validated file")
    } catch MediaHTTPSFile.Failure.cancelled {}
    sink.discard()
    precondition(!FileManager.default.fileExists(atPath: staged.path))
    print("iOS reviewed save retains its original 30-minute deadline across retry and validation, and honors earlier background expiration.")
  }
}
