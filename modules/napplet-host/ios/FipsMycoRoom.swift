#if HYPERGOLIC_MYCO_ROOM
import CryptoKit
import Foundation
@_implementationOnly import HypergolicFipsC

/// One owner-selected Myco room, reached over the FIPS node's authenticated direct link.
@MainActor
final class FipsMycoRoom {
  let wireKey: String
  let peerKey: String
  let name: String
  private let rawID: String
  private let device: String
  private let rawPeerKey: String
  private var invitation: Data?
  private var node: UInt64 = 0
  private var phase: Int32 = 0
  private var buffer = [UInt8](repeating: 0, count: 65_536)
  private struct Pending {
    let token: UUID
    let reply: @Sendable (Bool) -> Void
  }
  private var pending = [String: Pending]()
  private(set) var connected = false
  var stateChanged: ((Bool, String) -> Void)?
  var received: ((String) -> Void)?
  var failed: ((String) -> Void)?

  private static func hash(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  init(_ input: String) throws {
    let data = Data(input.utf8)
    guard (1...16_384).contains(data.count),
          let offer = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let offerKey = offer["pk"] as? String, NativeOutboxPlan.hex(offerKey,64),
          let rooms = offer["n"] as? [[String: Any]], rooms.count == 1,
          let id = rooms[0]["id"] as? String, NativeOutboxPlan.hex(id,64),
          let name = rooms[0]["name"] as? String, (1...128).contains(name.utf8.count),
          let urls = offer["link"] as? [String] else {
      throw NeighborLan.Failure("Choose an invitation to one Myco room.")
    }
    let hosts = Set(urls.compactMap { url -> String? in
      guard let parts = URLComponents(string: url), parts.scheme == "http", parts.port == 4873,
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
            parts.percentEncodedPath == "/nh/" + offerKey, let host = parts.host, host.hasSuffix(".fips") else { return nil }
      let key = String(host.dropLast(5))
      guard key.utf8.count == 63, key.hasPrefix("npub1"),
            key.dropFirst(5).allSatisfy({ "023456789acdefghjklmnpqrstuvwxyz".contains($0) }) else { return nil }
      return key
    })
    guard hosts.count == 1, let device = hosts.first else {
      throw NeighborLan.Failure("The room invitation needs one FIPS device address.")
    }
    self.name = name
    self.device = device
    rawID = id
    rawPeerKey = Self.hash("hypergolic-myco-room-v1|" + device)
    wireKey = Self.hash("hypergolic-myco-room-id-v1|" + device + "|" + id)
    peerKey = Self.hash("hypergolic-myco-room-peer-v1|" + rawPeerKey + "|" + id)
    invitation = data
  }

  func begin(_ handle: UInt64) -> Bool {
    guard node == 0, let invitation else { return false }
    self.invitation = nil
    node = handle
    return invitation.withUnsafeBytes {
      hg_fips_room_join(handle, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) == 1
    }
  }

  func poll(_ handle: UInt64) {
    guard handle != 0, handle == node else { return }
    let next = hg_fips_room_status(handle)
    if next != phase {
      phase = next
      switch next {
      case 1: stateChanged?(false, "Looking for the invited Myco phone over FIPS…")
      case 2: stateChanged?(false, "Joining the invited Myco room…")
      case 3:
        guard verifyRoom(handle) else { failed?("The connected Myco room did not match the invitation."); return }
        connected = true
        stateChanged?(true, "Connected to " + name + " over FIPS")
      default:
        failed?(Self.failureText(next))
        return
      }
    }
    guard connected else { return }
    for _ in 0..<16 {
      let count = buffer.withUnsafeMutableBufferPointer { hg_fips_room_next(handle, $0.baseAddress, UInt32($0.count)) }
      if count == 0 { return }
      guard (1...Int32(buffer.count)).contains(count), let packet = try? JSONSerialization.jsonObject(with: Data(buffer.prefix(Int(count)))) as? [String: Any] else {
        failed?("The Myco room returned an invalid response."); return
      }
      if packet["type"] as? String == "ack", let id = packet["id"] as? String, let ok = packet["ok"] as? Bool {
        pending.removeValue(forKey: id)?.reply(ok)
      } else if packet["type"] as? String == "event", let event = packet["event"] as? [String: Any],
                let id = event["id"] as? String, NativeOutboxPlan.hex(id,64),
                let frame = try? JSONSerialization.data(withJSONObject: ["EVENT", wireKey, "neighborhood", event] as [Any]) {
        received?(String(decoding: frame, as: UTF8.self))
      } else {
        failed?("The Myco room returned an invalid event."); return
      }
    }
  }

  private static func failureText(_ stage: Int32) -> String {
    switch stage {
    case 10: return "The invited phone did not come into FIPS range."
    case 11: return "The direct FIPS connection to the invited phone ended."
    case 12: return "The invitation expired or is invalid."
    case 13: return "The invited phone did not return its complete setup response."
    case 14: return "The invited phone declined room setup."
    case 15: return "The room setup response was malformed."
    case 16: return "The signed relay offer did not match the selected room."
    case 17: return "The room relay connection could not open."
    case 18: return "The room relay declined authorization."
    case 19: return "The invited phone’s room relay is unavailable."
    case 20: return "The relay closed before confirming the room subscription."
    case 21: return "The relay declined room reads."
    case 22: return "The relay returned an invalid or oversized reply."
    default: return "The Myco room connection closed."
    }
  }

  private func verifyRoom(_ handle: UInt64) -> Bool {
    let count = buffer.withUnsafeMutableBufferPointer { hg_fips_room_meta(handle, $0.baseAddress, UInt32($0.count)) }
    guard (1...2048).contains(count), let meta = try? JSONSerialization.jsonObject(with: Data(buffer.prefix(Int(count)))) as? [String: Any] else { return false }
    return meta["id"] as? String == rawID && meta["name"] as? String == name &&
      meta["peerNpub"] as? String == device && meta["peerKey"] as? String == rawPeerKey &&
      meta["read"] as? Bool == true && meta["write"] as? Bool == true
  }

  func send(_ event: [String: Any], id: String, acknowledge: @escaping @Sendable (Bool) -> Void) -> Bool {
    guard connected, node != 0, event["id"] as? String == id, NativeOutboxPlan.hex(id,64),
          pending.count < 4, pending[id] == nil,
          let data = try? JSONSerialization.data(withJSONObject: event), data.count <= 32_768 else { return false }
    let sent = data.withUnsafeBytes { hg_fips_room_send(node, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) }
    guard sent == 1 else { return false }
    let token = UUID()
    pending[id] = Pending(token: token, reply: acknowledge)
    DispatchQueue.main.asyncAfter(deadline: .now() + 7) { [weak self] in
      guard let self, self.pending[id]?.token == token else { return }
      self.pending.removeValue(forKey: id)?.reply(false)
    }
    return true
  }

  func close() {
    let previous = node
    node = 0
    connected = false
    invitation = nil
    if previous != 0 { hg_fips_room_leave(previous) }
    let callbacks = pending
    pending.removeAll()
    for entry in callbacks.values { entry.reply(false) }
  }
}
#endif
