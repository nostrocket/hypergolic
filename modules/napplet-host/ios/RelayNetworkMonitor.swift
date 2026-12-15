import Foundation
import Network

/// Network changes invalidate old connections. Only a relay response establishes coverage.
final class RelayNetworkMonitor: @unchecked Sendable {
  private let monitor = NWPathMonitor()
  private let lock = NSLock()
  private var path: NWPath?
  private var revision = 0
  private var stopped = false

  func start(_ emit: @escaping @Sendable (String) -> Void) {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let snapshot = self?.changed(path) else { return }
      emit(snapshot)
    }
    monitor.start(queue: DispatchQueue(label: "hypergolic.relay-network"))
  }

  private func changed(_ next: NWPath) -> String? {
    lock.withLock {
      guard !stopped, path != next else { return nil }
      path = next
      revision += 1
      return encode(next)
    }
  }

  private func encode(_ path: NWPath) -> String {
    // A connection attempt may itself activate a requiresConnection path.
    #"{"available":\#(path.status != .unsatisfied),"revision":\#(revision)}"#
  }

  func snapshot() -> String {
    lock.withLock { path.map(encode) ?? "" }
  }

  func stop() {
    lock.withLock {
      stopped = true
      path = nil
    }
    monitor.cancel()
  }

  deinit { monitor.cancel() }
}
