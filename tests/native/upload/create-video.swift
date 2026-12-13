import Foundation
import AVFoundation
import CoreVideo

/// Independently encoded two-color movie for exact unchanged-attachment acceptance.
@main struct CreateUploadVideo {
  static func main() async throws {
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: 64, AVVideoHeightKey: 32])
    guard writer.canAdd(input) else {throw NSError(domain: "Video fixture", code: 1)}
#if compiler(>=6.2)
    if #available(macOS 26, *) {
      try await writeFrames(writer, input)
    } else {
      try await writeLegacyFrames(writer, input)
    }
#else
    try await writeLegacyFrames(writer, input)
#endif
    await writer.finishWriting()
    guard writer.status == .completed else {throw writer.error ?? NSError(domain: "Video fixture", code: 6)}
  }

#if compiler(>=6.2)
  @available(macOS 26, *)
  private static func writeFrames(_ writer: AVAssetWriter, _ input: AVAssetWriterInput) async throws {
    let receiver = writer.inputPixelBufferReceiver(for: input, pixelBufferAttributes: nil)
    try writer.start()
    writer.startSession(atSourceTime: .zero)
    for frame in 0..<8 {
      let buffer = CVReadOnlyPixelBuffer(unsafeBuffer: try makeFrame())
      let time = CMTime(value: Int64(frame), timescale: 4)
      let deadline = ContinuousClock.now + .seconds(10)
      while try !receiver.appendImmediately(buffer, with: time) {
        guard ContinuousClock.now < deadline else {throw NSError(domain: "Video fixture", code: 3)}
        try await Task.sleep(for: .milliseconds(10))
      }
    }
    receiver.finish()
  }
#endif

  // Keep the legacy writer scoped to hosts predating input receivers.
  @available(macOS, deprecated: 26)
  private static func writeLegacyFrames(_ writer: AVAssetWriter, _ input: AVAssetWriterInput) async throws {
    let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input,
      sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: 64, kCVPixelBufferHeightKey as String: 32])
    writer.add(input)
    guard writer.startWriting() else {throw writer.error ?? NSError(domain: "Video fixture", code: 2)}
    writer.startSession(atSourceTime: .zero)
    for frame in 0..<8 {
      let deadline = ContinuousClock.now + .seconds(10)
      while !input.isReadyForMoreMediaData {
        guard ContinuousClock.now < deadline else {throw NSError(domain: "Video fixture", code: 3)}
        try await Task.sleep(for: .milliseconds(10))
      }
      guard adapter.append(try makeFrame(), withPresentationTime: CMTime(value: Int64(frame), timescale: 4)) else {
        throw writer.error ?? NSError(domain: "Video fixture", code: 5)
      }
    }
    input.markAsFinished()
  }

  private static func makeFrame() throws -> CVPixelBuffer {
    var candidate: CVPixelBuffer?
    guard CVPixelBufferCreate(kCFAllocatorDefault, 64, 32, kCVPixelFormatType_32BGRA, nil, &candidate) == kCVReturnSuccess,
      let buffer = candidate, CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else {
      throw NSError(domain: "Video fixture", code: 4)
    }
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    guard let address = CVPixelBufferGetBaseAddress(buffer) else {throw NSError(domain: "Video fixture", code: 4)}
    let pixels = address.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    for y in 0..<32 {
      for x in 0..<64 {
        let offset = y * stride + x * 4
        pixels[offset] = 0
        pixels[offset + 1] = x >= 32 ? 255 : 0
        pixels[offset + 2] = x < 32 ? 255 : 0
        pixels[offset + 3] = 255
      }
    }
    return buffer
  }
}
