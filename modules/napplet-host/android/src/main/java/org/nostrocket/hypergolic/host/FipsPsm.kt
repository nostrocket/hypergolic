package org.nostrocket.hypergolic.host

/** FIPS uses a dynamic LE service multiplexer (Bluetooth Core, Vol 3A, Table 4.15).
 * Only the first two little-endian octets identify the PSM. */
internal object FipsPsm {
  val range = 0x0080..0x00ff

  fun encode(psm: Int): ByteArray {
    require(psm in range)
    return byteArrayOf(psm.toByte(), (psm ushr 8).toByte())
  }
  fun decode(value: ByteArray?): Int? {
    if (value == null || value.size < 2) return null
    val psm = (value[0].toInt() and 255) or ((value[1].toInt() and 255) shl 8)
    return psm.takeIf { it in range }
  }
}
