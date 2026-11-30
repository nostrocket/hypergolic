package org.nostrocket.hypergolic.host

import android.nfc.NdefMessage
import android.nfc.NdefRecord

internal object NeighborInviteWire {
  fun checked(value:String):String {
    require(value.length in 21..1024 && value.startsWith("hypergolic:nearby/1#") && value.all { it.code in 0x21..0x7e })
    return value
  }
  fun file(value:String):ByteArray {
    val data=byteArrayOf(0)+checked(value).toByteArray(Charsets.US_ASCII)
    val message=NdefMessage(arrayOf(NdefRecord(NdefRecord.TNF_WELL_KNOWN, NdefRecord.RTD_URI, byteArrayOf(),data))).toByteArray()
    return byteArrayOf((message.size ushr 8).toByte(),message.size.toByte())+message
  }
  fun parse(message:NdefMessage):String {
    val record=message.records.single()
    require(record.tnf==NdefRecord.TNF_WELL_KNOWN && record.id.isEmpty() && record.type.contentEquals(NdefRecord.RTD_URI))
    val bytes=record.payload
    require(bytes.size in 2..1025 && bytes[0]==0.toByte())
    return checked(String(bytes,1,bytes.size-1,Charsets.US_ASCII))
  }
}
