import Foundation
import CoreFoundation

enum NeighborBluetoothControl {
  private enum Failure: Error { case malformed }
  private static let maxPayload = 16_384
  private static let requestPattern = #"\A[0-9a-f]{64}\z"#
  private static let invitePattern = #"\Ahypergolic:nearby/1#[0-9a-f]{64}\.[0-9a-f]{64}\.[1-9][0-9]{0,10}\.[A-Za-z0-9_-]+\z"#

  static func accepts(_ object: [String: Any]) -> Bool {
    guard let type = object["type"] as? String, JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object), data.count <= maxPayload else { return false }
    switch type {
    case "channels", "invite", "decision", "receipt", "content":
      return true
    case "encounterClaim", "encounterResult":
      guard object.count == 3, let request = object["request"] as? String, request.utf8.count == 64,
            request.range(of: requestPattern, options: .regularExpression) != nil else { return false }
      if type == "encounterClaim" {
        guard let invite = object["invite"] as? String, invite.utf8.count <= 1024 else { return false }
        return invite.range(of: invitePattern, options: .regularExpression) != nil
      }
      guard let accepted = object["accepted"] as? NSNumber else { return false }
      return CFGetTypeID(accepted) == CFBooleanGetTypeID()
    default:
      return false
    }
  }

  static func frame(_ object: [String: Any]) throws -> Data {
    guard accepts(object) else { throw Failure.malformed }
    return try JSONSerialization.data(withJSONObject: ["CONTROL", object] as [Any])
  }

  static func decode(_ data: Data) throws -> [String: Any] {
    guard let wire = try JSONSerialization.jsonObject(with: data) as? [Any], wire.count == 2,
          wire[0] as? String == "CONTROL", let object = wire[1] as? [String: Any], accepts(object) else {
      throw Failure.malformed
    }
    return object
  }
}
