package org.nostrocket.hypergolic.host

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.nfc.NfcAdapter
import android.nfc.cardemulation.CardEmulation
import android.nfc.tech.Ndef

internal class NeighborInviteNfc(private val activity:Activity) {
  private val adapter=checkNotNull(NfcAdapter.getDefaultAdapter(activity)) { "NFC is unavailable on this phone." }
  private val component=ComponentName(activity,NeighborInviteNfcService::class.java)
  private var reader=false
  private var presenter:CardEmulation?=null

  fun read(deliver:(Result<String>)->Unit) {
    check(adapter.isEnabled) { "Turn on NFC to read a neighborhood invitation." }
    reader=true
    adapter.enableReaderMode(activity,{tag->
      val result=runCatching {
        val ndef=checkNotNull(Ndef.get(tag)) { "The tag does not contain a neighborhood invitation." }
        try { ndef.connect();NeighborInviteWire.parse(checkNotNull(ndef.ndefMessage)) } finally {runCatching { ndef.close() }}
      }
      activity.runOnUiThread { if(reader) deliver(result) }
    },NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V,null)
  }

  fun present(payload:String) {
    check(adapter.isEnabled && canPresent(activity)) { "NFC presentation is unavailable. Check that NFC is turned on." }
    val card=CardEmulation.getInstance(adapter)
    val file=NeighborInviteWire.file(payload)
    presenter=card
    try {
      check(card.registerAidsForService(component,CardEmulation.CATEGORY_OTHER,listOf(NeighborInviteTag.AID)))
      check(card.setPreferredService(activity,component))
      NeighborInvitePresentation.offer(file)
    } catch (error:Exception) {close();throw error}
  }
  fun close() {
    NeighborInvitePresentation.clear()
    if(reader){reader=false;runCatching {adapter.disableReaderMode(activity)}}
    presenter?.let { card->
      runCatching {card.unsetPreferredService(activity)}
      runCatching {card.removeAidsForService(component,CardEmulation.CATEGORY_OTHER)}
    }
    presenter=null
  }
  companion object {
    fun supports(context:Context)=context.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC)
    fun canPresent(context:Context)=context.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)
  }
}
