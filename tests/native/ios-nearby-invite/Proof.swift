import Foundation
import ImageIO
import Vision

@main struct NearbyInviteProof {
  static func main() throws {
    let prefix = NearbyInvitePayload.prefix
    let uri = prefix + "eyJyb29tIjoiY2FmZSJ9"
    let maximum = prefix + String(repeating: "ab_9-", count: 205).prefix(1024 - prefix.utf8.count)
    for value in [uri, maximum] {
      let url = try NearbyInvitePayload.qrImage(value)
      let head = "data:image/png;base64,"
      precondition(url.hasPrefix(head))
      let bytes = Data(base64Encoded: String(url.dropFirst(head.count)))!
      let source = CGImageSourceCreateWithData(bytes as CFData, nil)!
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
      let recognition = VNDetectBarcodesRequest()
      recognition.symbologies = [.qr]
      try VNImageRequestHandler(cgImage: image).perform([recognition])
      precondition(recognition.results?.compactMap(\.payloadStringValue) == [value])
      precondition(NearbyInvitePayload.decodeRecord(format: 1, type: Data([85]), identifier: Data(),
                                                     payload: Data([0]) + Data(value.utf8)) == value)
    }
    for value in [prefix, maximum + "0", "https://example.com", uri + "\n", uri + "é"] {
      precondition(!NearbyInvitePayload.accepts(value))
      do { _ = try NearbyInvitePayload.qrImage(value); preconditionFailure("Unexpected QR output") }
      catch InviteReaderError.invalid {}
    }
    let body = Data([0]) + Data(uri.utf8)
    let malformed: [(UInt8, Data, Data, Data)] = [
      (2, Data([85]), Data(), body), (1, Data([84]), Data(), body), (1, Data([85]), Data([1]), body),
      (1, Data([85]), Data(), Data([4]) + Data(uri.utf8)), (1, Data([85]), Data(), Data([])),
      (1, Data([85]), Data(), Data([0, 0xff])), (1, Data([85]), Data(), Data([0]) + Data((maximum + "X").utf8))
    ]
    for (format, type, identifier, bytes) in malformed {
      precondition(NearbyInvitePayload.decodeRecord(format: format, type: type, identifier: identifier, payload: bytes) == nil)
    }
    print("Apple Vision decoded both production QR images, including 1024 bytes; strict NDEF URI and reject cases passed.")
  }
}
