import Foundation

@main struct NeighborControlCodec {
  static func main() throws {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let output: Data
    switch CommandLine.arguments[1] {
    case "psm":
      output = Data((FipsPsm.decode(input).map(String.init) ?? "invalid").utf8)
    case "send":
      guard let object = try JSONSerialization.jsonObject(with: input) as? [String: Any] else {
        throw CocoaError(.propertyListReadCorrupt)
      }
      output = try NeighborBluetoothControl.frame(object)
    case "receive":
      let object = try NeighborBluetoothControl.decode(input)
      output = try JSONSerialization.data(withJSONObject: ["CONTROL", object] as [Any])
    default:
      throw CocoaError(.featureUnsupported)
    }
    FileHandle.standardOutput.write(output)
  }
}
