import Foundation

enum FipsPsm {
  // Bluetooth Core, Vol 3A, Table 4.15. The FIPS default 0x0085 is in this range.
  static let range: ClosedRange<UInt16> = 0x0080...0x00ff

  static func decode(_ data: Data?) -> UInt16? {
    guard let data, data.count >= 2 else { return nil }
    let start = data.startIndex
    let port = UInt16(data[start]) | UInt16(data[data.index(after: start)]) << 8
    return range.contains(port) ? port : nil
  }
}
