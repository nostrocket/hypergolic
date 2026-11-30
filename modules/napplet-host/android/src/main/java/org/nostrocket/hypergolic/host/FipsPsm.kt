package org.nostrocket.hypergolic.host

/** Bluetooth LE service multiplexers are 1..255. FIPS encodes them in two little-endian
 * octets, followed by optional application data which is independent of the PSM. */
internal object FipsPsm {
  fun encode(psm: Int): ByteArray {
    require(psm in 1..255)
    return byteArrayOf(psm.toByte(), (psm ushr 8).toByte())
  }
  fun decode(value: ByteArray?): Int? {
    if (value == null || value.size < 2) return null
    val psm = (value[0].toInt() and 255) or ((value[1].toInt() and 255) shl 8)
    return psm.takeIf { it in 1..255 }
  }
}
