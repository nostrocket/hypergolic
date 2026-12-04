import Foundation

/** Main-thread only. A view can learn only its own connected signer or an empty key. */
@MainActor
final class ShellUserIdentity {
  static let shared = ShellUserIdentity()
  private struct Owner: Equatable { let user: String; let epoch: UInt64; let connected: Bool }
  private var owner: Owner?
  private var views: [String: (String) -> Void] = [:]
  private var retiring: Set<String> = []
  private var receipt: CheckedContinuation<Void, Never>?

  func register(_ generation: String, user: String, epoch: UInt64, deliver: @escaping (String) -> Void) -> String {
    guard let owner, owner.user == user, owner.epoch == epoch else { return "" }
    views[generation] = deliver
    return owner.connected ? user : ""
  }

  func remove(_ generation: String) {
    views.removeValue(forKey: generation)
    acknowledge(generation)
  }

  func acknowledge(_ generation: String) {
    if retiring.remove(generation) != nil && retiring.isEmpty { finish() }
  }

  private func finish() {
    retiring.removeAll()
    receipt?.resume()
    receipt = nil
  }

  func synchronize(_ user: String, epoch: UInt64, connected: Bool) async {
    let next = Owner(user:user,epoch:epoch,connected:connected)
    let previous = owner
    guard previous != next else { return }
    finish()
    owner = next
    let old = views
    views.removeAll()
    guard let previous, !old.isEmpty else { return }
    let nowConnectedForPreviousUser = previous.user == user && connected
    guard previous.connected != nowConnectedForPreviousUser else { return }
    let pubkey = nowConnectedForPreviousUser ? previous.user : ""
    await withCheckedContinuation { continuation in
      receipt = continuation
      retiring = Set(old.keys)
      for deliver in old.values { deliver(pubkey) }
      Task { @MainActor in
        try? await Task.sleep(nanoseconds:500_000_000)
        if owner == next { finish() }
      }
    }
  }
}
