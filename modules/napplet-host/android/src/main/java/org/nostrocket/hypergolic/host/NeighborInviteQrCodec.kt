package org.nostrocket.hypergolic.host

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.EncodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.google.zxing.qrcode.QRCodeWriter

internal object NeighborInviteQrCodec {
  fun encode(payload: String) =
    QRCodeWriter().encode(NeighborInviteWire.checked(payload), BarcodeFormat.QR_CODE, 640, 640,
      mapOf(EncodeHintType.MARGIN to 4))

  fun decode(luminance: ByteArray, width: Int, height: Int): String {
    val image = PlanarYUVLuminanceSource(luminance, width, height, 0, 0, width, height, false)
    return QRCodeReader().decode(BinaryBitmap(HybridBinarizer(image)), mapOf(DecodeHintType.TRY_HARDER to true)).text
  }
}
