import Foundation

/** Main-thread only. A retiring view may observe only the empty public identity. */
@MainActor
final class ShellUserIdentity {
  static let shared = ShellUserIdentity()
  private struct Owner: Equatable { let user: String; let epoch: UInt64; let connected: Bool }
  private var owner: Owner?
  private var views: [String: () -> Void] = [:]
  private var retiring: Set<String> = []
  private var receipt: CheckedContinuation<Void, Never>?

  func register(_ generation: String, user: String, epoch: UInt64, clear: @escaping () -> Void) -> String {
    guard let owner, owner.user == user, owner.epoch == epoch, owner.connected else { return "" }
    views[generation] = clear
    return user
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
    guard let previous, previous.connected, previous.user != user || !connected, !old.isEmpty else { return }
    await withCheckedContinuation { continuation in
      receipt = continuation
      retiring = Set(old.keys)
      for clear in old.values { clear() }
      Task { @MainActor in
        try? await Task.sleep(nanoseconds:500_000_000)
        if owner == next { finish() }
      }
    }
  }
}
