/// One authenticated channel after its pairing transcript has been verified.
/// Its owner serializes calls and revokes this instance when the channel closes.
final class NeighborBleApproval {
  private var localApproved = false
  private var remoteApproved = false
  private var revoked = false

  func local() -> Bool {
    guard !revoked, !localApproved else { return false }
    localApproved = true
    return true
  }

  func remote() -> Bool {
    guard !revoked, !remoteApproved else { return false }
    remoteApproved = true
    return true
  }

  func ready() -> Bool { !revoked && localApproved && remoteApproved }

  func revoke() { revoked = true }
}
