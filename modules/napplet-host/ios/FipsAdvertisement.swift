/// Core Bluetooth reports advertising starts asynchronously, including after demand changes.
struct FipsAdvertisement {
  enum Effect { case none, start, stop, failed }
  private enum Phase { case idle, starting, active }
  private var phase = Phase.idle
  private(set) var requested = false

  mutating func request(_ enabled: Bool, ready: Bool) -> Effect {
    requested = enabled
    switch phase {
    case .idle where enabled && ready:
      phase = .starting
      return .start
    case .active where !enabled:
      phase = .idle
      return .stop
    default:
      return .none
    }
  }

  mutating func completed(success: Bool) -> Effect {
    guard phase == .starting else { return .none }
    if success && requested {
      phase = .active
      return .none
    }
    phase = .idle
    if success { return .stop }
    return requested ? .failed : .none
  }
}
