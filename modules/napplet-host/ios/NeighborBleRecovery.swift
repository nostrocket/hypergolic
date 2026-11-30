import Foundation

/// A foreground search may rediscover the same peripheral when Android restarts
/// its advertised GATT service or finishes system bonding. An open channel never resumes.
struct NeighborBleRecovery {
  private(set) var peerID: UUID?
  private var remaining = 2

  mutating func select(_ id: UUID) -> Bool {
    guard peerID == nil || peerID == id else { return false }
    peerID = id
    return true
  }

  mutating func retry() -> Bool {
    guard peerID != nil, remaining > 0 else { return false }
    remaining -= 1
    return true
  }

  mutating func channelOpened() {
    remaining = 0
  }
}
