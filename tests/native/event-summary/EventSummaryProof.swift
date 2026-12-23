import Foundation

private func text(_ hex: Substring) -> String {
  let digits = Array(hex)
  return String(decoding: stride(from: 0, to: digits.count, by: 2).map { UInt8(String(digits[$0...$0 + 1]), radix: 16)! }, as: UTF8.self)
}
private func hex(_ text: String) -> String { text.utf8.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined() }

@main struct EventSummaryProof {
  static func main() throws {
    var checked = 0
    for line in try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8).split(separator: "\n") {
      let row = line.split(separator: "\t", omittingEmptySubsequences: false)
      let actual: String, expected: String
      if row[0] == "npub" { actual = NativeEventSummary.npub(String(row[1])); expected = String(row[2]) } else {
        let tags = row[3].isEmpty ? [] : row[3].split(separator: ";", omittingEmptySubsequences: false).map {
          $0.split(separator: ",", omittingEmptySubsequences: false).map(text)
        }
        let summary = NativeEventSummary(kind: UInt64(row[1])!, content: text(row[2]), tags: tags)
        actual = hex(summary.action) + "\t" + summary.rows.map { hex($0.label) + "," + hex($0.text) }.joined(separator: ";")
        expected = row[4] + "\t" + row[5]
      }
      guard actual == expected else { fatalError("iOS summary differs for \(line)\n\(actual)") }
      checked += 1
    }
    print("PASS iOS event summary: \(checked) vectors")
  }
}
