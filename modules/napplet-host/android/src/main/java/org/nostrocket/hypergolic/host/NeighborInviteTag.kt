package org.nostrocket.hypergolic.host

/** NFC Forum Type 4 read-only NDEF file. Selection belongs to one RF activation. */
internal class NeighborInviteTag(private val file: ByteArray) {
  private enum class Selection { NONE, APP, CAPABILITY, NDEF }
  private var selected = Selection.NONE

  fun exchange(request: ByteArray): ByteArray {
    if (request.size < 4) return response(0x6700)
    if (u(request[0]) != 0) return response(0x6e00)
    return when (u(request[1])) {
      0xa4 -> select(request)
      0xb0 -> read(request)
      else -> response(0x6d00)
    }
  }

  private fun select(command: ByteArray): ByteArray {
    if (command.size < 5) return response(0x6700)
    val length = u(command[4])
    if (command.size != length + 5 && command.size != length + 6) return response(0x6700)
    val data = command.copyOfRange(5, length+5)
    val p1 = u(command[2])
    val p2 = u(command[3])
    if (p2 != 0 && p2 != 12) return response(0x6a86)
    val next = when {
      p1 == 4 && data.contentEquals(application) -> Selection.APP
      p1 == 0 && selected != Selection.NONE && data.contentEquals(byteArrayOf(0xe1.toByte(),3)) -> Selection.CAPABILITY
      p1 == 0 && selected != Selection.NONE && data.contentEquals(byteArrayOf(0xe1.toByte(),4)) -> Selection.NDEF
      else -> null
    }
    selected = next ?: Selection.NONE
    return response(if(next == null) 0x6a82 else 0x9000)
  }

  private fun read(command: ByteArray): ByteArray {
    if (command.size != 5) return response(0x6700)
    val bytes = when(selected) {
      Selection.CAPABILITY -> capability
      Selection.NDEF -> file
      else -> return response(0x6986)
    }
    val offset = (u(command[2]) shl 8) or u(command[3])
    if (offset >= bytes.size) return response(0x6b00)
    val count = u(command[4]).let { if (it == 0) 256 else it }
    return bytes.copyOfRange(offset, minOf(offset + count, bytes.size)) + response(0x9000)
  }

  companion object {
    const val AID = "D2760000850101"
    private val application = byteArrayOf(0xd2.toByte(),0x76,0,0,0x85.toByte(),1,1)
    // Version 2.0, MLe 256, MLc 52, file E104 with 1056 bytes; read-only.
    private val capability = byteArrayOf(0,15,0x20,1,0,0,52,4,6,0xe1.toByte(),4,4,32,0,0xff.toByte())
    private fun u(value:Byte) = value.toInt() and 255
    fun response(status:Int) = byteArrayOf((status ushr 8).toByte(), status.toByte())
  }
}
