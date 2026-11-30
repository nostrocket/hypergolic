package org.nostrocket.hypergolic.host

import android.nfc.cardemulation.HostApduService
import android.os.Bundle
import android.os.SystemClock

internal const val INVITE_CARRIER_WINDOW_MS = 120_000L

class NeighborInviteNfcService : HostApduService() {
  private var active: NeighborInvitePresentation.Tag? = null
  private var reader: NeighborInviteTag? = null

  override fun processCommandApdu(commandApdu: ByteArray?, extras: Bundle?): ByteArray =
    NeighborInvitePresentation.withLive { current ->
      if (active !== current) {
        active = current
        reader = NeighborInviteTag(current.file)
      }
      if (commandApdu == null) NeighborInviteTag.response(0x6700) else reader!!.exchange(commandApdu)
    } ?: NeighborInviteTag.response(0x6a82)

  override fun onDeactivated(reason:Int) { active=null; reader=null }
}

/** Never persist a bearer invitation. Native lifecycle callbacks clear permission to answer NFC reads. */
internal object NeighborInvitePresentation {
  class Tag(val file:ByteArray,val expires:Long)
  private var active:Tag? = null
  @Synchronized fun offer(file:ByteArray) { clear(); active=Tag(file, SystemClock.elapsedRealtime()+INVITE_CARRIER_WINDOW_MS) }
  @Synchronized fun clear() { active?.file?.fill(0); active=null }
  @Synchronized fun <T> withLive(read:(Tag)->T):T? {
    val current=active ?: return null
    if (SystemClock.elapsedRealtime()>=current.expires) { clear();return null }
    return read(current)
  }
}
