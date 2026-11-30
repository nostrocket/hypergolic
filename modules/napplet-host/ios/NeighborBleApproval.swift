/// One authenticated channel after its pairing transcript has been verified.
/// Its owner serializes calls and revokes this instance when the channel closes.
final class NeighborBleApproval {
  private let session: String
  private let code: String

  init(session: String, code: String) {
    self.session = session
    self.code = code
  }

  private var localApproved = false
  private var remoteApproved = false
  private var revoked = false
  private var identified = false

  func local(expectedSession: String, expectedCode: String) -> Bool {
    guard !revoked, !localApproved, expectedSession == session, expectedCode == code else { return false }
    localApproved = true
    return true
  }

  func remote() -> Bool {
    guard !revoked, !remoteApproved else { return false }
    remoteApproved = true
    return true
  }

  func ready() -> Bool { !revoked && localApproved && remoteApproved }

  func identify() -> Bool {
    guard ready(), !identified else { return false }
    identified = true
    return true
  }

  func canSend() -> Bool { ready() && identified }

  func revoke() { revoked = true }
}
