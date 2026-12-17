import Foundation

/// Timestamp-only subset of ID3v2.3/4 CHAP. Never follow byte offsets, links or nested frames.
struct AudioChapters: Sendable {
  private static let limit = 32_768
  private var ranges: [Range<Int>] = []

  func endAt(position: Double, duration: Double) -> Double? {
    guard position.isFinite, duration.isFinite, position >= 0, position < duration, duration <= 43_200,
      let range = ranges.first(where: { $0.contains(Int(position * 1000)) }) else { return nil }
    let end = Double(range.upperBound) / 1000
    return end <= duration ? end : nil
  }

  static func read(_ file: URL) -> Self {
    guard let handle = try? FileHandle(forReadingFrom: file) else { return Self() }
    defer { try? handle.close() }
    guard let data = try? handle.read(upToCount: limit) else { return Self() }
    return parse(data)
  }

  static func parse(_ data: Data) -> Self {
    guard data.count >= 10, data.starts(with: "ID3".utf8) else { return Self() }
    let b = Array(data.prefix(limit))
    guard (b[3] == 3 || b[3] == 4), b[4] == 0, b[5] == 0 else { return Self() }
    func number(_ pos: Int, syncSafe: Bool = false) -> Int {
      var value = 0
      for i in pos..<(pos + 4) {
        if syncSafe && b[i] >= 128 { return -1 }
        value = (value << (syncSafe ? 7 : 8)) | Int(b[i])
      }
      return value
    }
    let end = 10 + number(6, syncSafe: true)
    guard end > 10, end <= b.count else { return Self() }
    var cursor = 10, frames = 0, result = Self()
    while cursor < end, b[cursor] != 0 {
      frames += 1
      guard frames <= 512, end - cursor >= 10, b[cursor + 8] == 0, b[cursor + 9] == 0 else { return Self() }
      let id = b[cursor..<(cursor + 4)]
      guard id.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }) else { return Self() }
      let size = number(cursor + 4, syncSafe: b[3] == 4)
      guard size > 0, size <= end - cursor - 10 else { return Self() }
      let next = cursor + 10 + size
      if id.elementsEqual("CHAP".utf8) {
        let element = cursor + 10
        guard let pos = b[element..<next].firstIndex(of: 0), (1...128).contains(pos - element),
          next - pos >= 17, result.ranges.count < 128 else { return Self() }
        let start = number(pos + 1), finish = number(pos + 5)
        guard start < finish, finish <= 43_200_000, start >= (result.ranges.last?.upperBound ?? 0),
          number(pos + 9) == 0xffff_ffff, number(pos + 13) == 0xffff_ffff else { return Self() }
        result.ranges.append(start..<finish)
      }
      cursor = next
    }
    return b[cursor..<end].allSatisfy({ $0 == 0 }) ? result : Self()
  }
}
