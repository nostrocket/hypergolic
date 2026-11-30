package org.nostrocket.hypergolic.host

/** One authenticated channel after its pairing transcript has been verified.
 * The channel owner serializes calls and revokes this instance when the channel closes.
 */
internal class NeighborBleApproval {
  private var localApproved = false
  private var remoteApproved = false
  private var revoked = false
  private var identified = false

  fun local(): Boolean {
    if (revoked || localApproved) return false
    localApproved = true
    return true
  }

  fun remote(): Boolean {
    if (revoked || remoteApproved) return false
    remoteApproved = true
    return true
  }

  fun ready(): Boolean = !revoked && localApproved && remoteApproved

  fun identify(): Boolean {
    if (!ready() || identified) return false
    identified = true
    return true
  }

  fun canSend(): Boolean = ready() && identified

  fun revoke() {
    revoked = true
  }
}
