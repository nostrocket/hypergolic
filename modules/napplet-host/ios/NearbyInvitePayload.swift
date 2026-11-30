import CoreImage
#if os(iOS)
import CoreNFC
#endif
import ImageIO
import UniformTypeIdentifiers

enum InviteReaderError: String, Error, CustomStringConvertible {
  case cancelled = "CANCELLED", busy = "BUSY", unavailable = "UNAVAILABLE", cameraDenied = "CAMERA_DENIED", invalid = "INVALID_INVITE"
  var code: String { rawValue }
  var description: String {
    switch self {
    case .cancelled: "Reading the invitation was cancelled."
    case .busy: "An invitation reader is already open."
    case .unavailable: "The invitation reader is unavailable."
    case .cameraDenied: "Allow camera access in Settings to scan a neighborhood invitation."
    case .invalid: "This tag does not contain a neighborhood invitation."
    }
  }
}

enum NearbyInvitePayload {
  static let prefix = "hypergolic:nearby/1#"

  static func accepts(_ value: String) -> Bool {
    value.hasPrefix(prefix) && value.utf8.count > prefix.utf8.count && value.utf8.count <= 1024
      && value.utf8.allSatisfy { (33...126).contains($0) }
  }

  // NFC Forum well-known URI (U), empty record ID, no URI-prefix abbreviation.
  static func decodeRecord(format: UInt8, type: Data, identifier: Data, payload: Data) -> String? {
    guard format == 1, type == Data([0x55]), identifier.isEmpty, payload.count <= 1025, payload.first == 0,
          let value = String(data: payload.dropFirst(), encoding: .utf8), accepts(value) else { return nil }
    return value
  }

  #if os(iOS)
  static func ndef(_ messages: [NFCNDEFMessage]) -> String? {
    guard messages.count == 1, messages[0].records.count == 1, let record = messages[0].records.first else { return nil }
    return decodeRecord(format: record.typeNameFormat.rawValue, type: record.type,
                        identifier: record.identifier, payload: record.payload)
  }
  #endif

  static func qrImage(_ value: String) throws -> String {
    guard accepts(value) else { throw InviteReaderError.invalid }
    guard let code = CIFilter(name: "CIQRCodeGenerator", parameters: [
      "inputMessage": Data(value.utf8), "inputCorrectionLevel": "M"
    ])?.outputImage else { throw InviteReaderError.unavailable }
    let quietZone = code.extent.insetBy(dx: -4, dy: -4)
    let paper = CIImage(color: .white).cropped(to: quietZone)
    let pixels = code.composited(over: paper).transformed(by: CGAffineTransform(scaleX: 6, y: 6))
    let bytes = NSMutableData()
    guard let image = CIContext().createCGImage(pixels, from: pixels.extent),
          let png = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil) else {
      throw InviteReaderError.unavailable
    }
    CGImageDestinationAddImage(png, image, nil)
    guard CGImageDestinationFinalize(png) else { throw InviteReaderError.unavailable }
    return "data:image/png;base64," + bytes.base64EncodedString()
  }
}
