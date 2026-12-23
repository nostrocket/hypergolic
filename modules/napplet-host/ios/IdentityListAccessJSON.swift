import Foundation

extension IdentityListAccess {
  func replaceJSON(_ raw: String) throws {
    do {
      guard UploadWire.boundedJSON(raw, limit: 140000), let rows = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [[String: Any]], rows.count <= 64 else {throw Failure.invalid}
      let owners = try rows.map {row -> Owner in
        guard Set(row.keys).subtracting(["scope", "version", "card"]) == Set(["user", "publisher", "appId"]), let user = row["user"] as? String,
          let publisher = row["publisher"] as? String, let appId = row["appId"] as? String,
          ["scope", "version", "card"].allSatisfy({ row[$0] == nil || row[$0] is String }) else {throw Failure.invalid}
        return try Owner(user: user, publisher: publisher, appId: appId, scope: row["scope"] as? String,
          version: row["version"] as? String, card: row["card"] as? String)
      }
      try replace(owners)
    } catch {clear(); throw error}
  }
  func captureJSON(_ snapshot: String) throws -> Ticket? {
    let data = try UploadWire.object(snapshot, limit: CapabilityLeaseRegistry.maxBytes)
    guard let raw = data["request"] as? String else {throw Failure.invalid}
    let request = try UploadWire.object(raw, limit: CapabilityLeaseRegistry.maxBytes, maximumDepth: 40)
    guard request["type"] as? String == "routing.call" || UploadWire.boundedJSON(raw, limit: CapabilityLeaseRegistry.maxBytes) else {throw Failure.invalid}
    let scope: String?
    switch request["type"] as? String {
    case "identity.getMutes", "identity.getList": scope = nil
    case "identity.getZaps": scope = "zaps"
    case "identity.getBlocked": scope = "blocks"
    case "relay.queryDirect": scope = "relay-direct"
    case "relay.subscribe" where request["direct"] as? Bool == true: scope = "relay-direct"
    default: return nil
    }
    guard let owner = data["registration"] as? [String: Any], let user = owner["user"] as? String,
      let publisher = owner["publisher"] as? String, let appId = owner["appId"] as? String else {throw Failure.invalid}
    guard scope == "relay-direct" else {return capture(try Owner(user: user, publisher: publisher, appId: appId, scope: scope))}
    guard let version = owner["version"] as? String, let card = owner["sessionId"] as? String else {throw Failure.invalid}
    return capture(try Owner(user: user, publisher: publisher, appId: appId, scope: scope, version: version, card: card))
  }
}
