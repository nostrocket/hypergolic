import AVFoundation
import Foundation

// swift tests/native/check-launch-canvas.swift capture.mp4 startSeconds endSeconds RRGGBB
// Use a cold launch of a known fixture whose page uses the shell background. Inspect the
// interval after native review dismisses and before guest content appears in the viewport.
func check() throws {
  let args = CommandLine.arguments
  guard args.count == 5, let start = Double(args[2]), let end = Double(args[3]), end > start, start >= 0,
        args[4].count == 6, let hex = Int(args[4], radix: 16) else {
    throw NSError(domain: "Usage: capture.mp4 startSeconds endSeconds RRGGBB", code: 2)
  }
  let expected = (hex >> 16, (hex >> 8) & 255, hex & 255)
  let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
  guard let track = asset.tracks(withMediaType: .video).first else {throw NSError(domain: "Missing video", code: 2)}
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
  reader.add(output)
  reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600),
                                 end: CMTime(seconds: end, preferredTimescale: 600))
  guard reader.startReading() else {throw reader.error ?? NSError(domain: "Video read failed", code: 2)}
  var frames = 0, mismatches: [Double] = []
  while let sample = output.copyNextSampleBuffer(), let image = CMSampleBufferGetImageBuffer(sample) {
    frames += 1
    CVPixelBufferLockBaseAddress(image, .readOnly)
    defer {CVPixelBufferUnlockBaseAddress(image, .readOnly)}
    let bytes = CVPixelBufferGetBaseAddress(image)!.assumingMemoryBound(to: UInt8.self)
    let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image), rowBytes = CVPixelBufferGetBytesPerRow(image)
    // An empty canvas fills nearly all of this inset area. A photo or a page with
    // mixed colors does not. Color bins absorb small H.264 quantization differences.
    var histogram: [Int: Int] = [:], count = 0
    for y in stride(from: height / 5, to: height * 4 / 5, by: max(height / 80, 1)) {
      for x in stride(from: width / 5, to: width * 4 / 5, by: max(width / 50, 1)) {
        let index = y * rowBytes + x * 4
        let r = Int(bytes[index + 2]) >> 3, g = Int(bytes[index + 1]) >> 3, b = Int(bytes[index]) >> 3
        histogram[(r << 10) | (g << 5) | b, default: 0] += 1
        count += 1
      }
    }
    guard let peak = histogram.max(by: {$0.value < $1.value}) else {continue}
    let nearby = histogram.reduce(0) { total, bin in
      let dr = abs((bin.key >> 10) - (peak.key >> 10))
      let dg = abs(((bin.key >> 5) & 31) - ((peak.key >> 5) & 31))
      let db = abs((bin.key & 31) - (peak.key & 31))
      return total + (max(dr, dg, db) <= 1 ? bin.value : 0)
    }
    guard nearby * 100 >= 96 * count else {continue}
    let rgb = ((peak.key >> 10) * 8 + 4, ((peak.key >> 5) & 31) * 8 + 4, (peak.key & 31) * 8 + 4)
    let distance = max(abs(rgb.0 - expected.0), abs(rgb.1 - expected.1), abs(rgb.2 - expected.2))
    if distance > 12 {mismatches.append(CMSampleBufferGetPresentationTimeStamp(sample).seconds)}
  }
  guard reader.status == .completed, frames > 0 else {throw reader.error ?? NSError(domain: "Incomplete or empty capture interval", code: 2)}
  print("\(frames) source frames checked, \(mismatches.count) mismatched canvas frames")
  if let first = mismatches.first, let last = mismatches.last {
    print(String(format: "Mismatched frame timestamps %.4f through %.4f seconds", first, last))
    throw NSError(domain: "Launch canvas differs from the active shell palette", code: 1)
  }
}
do {try check()} catch {FileHandle.standardError.write(Data("\(error)\n".utf8)); exit(1)}
