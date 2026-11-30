import CryptoKit
import Foundation

@main struct NeighborProof {
  struct Row: Decodable { let action: String; let changed, canSend: Bool }
  struct Plan: Decodable { let snapshot, plan, event, address: String }
  struct Peer: Decodable { let commitment, publicKey, nonce, approval, message, approvalRecord, messageRecord: String }
  struct Vector: Decodable { let code: String; let android, ios: Peer }

  static func load<T: Decodable>(_ path: String, as type: T.Type) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
  }

  static func denied(_ attempt: () throws -> Void) {
    do { try attempt() } catch { return }
    preconditionFailure("Expected refusal")
  }

  static func hex(_ string: String) -> Data {
    let digits = Array(string.utf8)
    precondition(digits.count.isMultiple(of: 2))
    return Data(stride(from: 0, to: digits.count, by: 2).map {
      UInt8(String(decoding: digits[$0...$0 + 1], as: UTF8.self), radix: 16)!
    })
  }

  static func records(_ vector: Vector) throws {
    let local = vector.ios, peer = vector.android
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0, count: 31) + [2])
    func start() throws -> NeighborBleHandshake { try NeighborBleHandshake(privateKey: key, nonce: hex(local.nonce)) }
    let handshake = try start()
    func wire(_ row: [String]) throws -> Data { try JSONEncoder().encode(row) }
    let commit = try JSONDecoder().decode([String].self, from: handshake.initial())
    precondition(commit == ["BC1", local.commitment])
    let reveal = try handshake.advance(wire(["BC1", peer.commitment]))!
    let unpacked = try JSONDecoder().decode([String].self, from: reveal)
    precondition(unpacked == ["BR1", local.publicKey, local.nonce])
    let bad = try start()
    _ = try bad.advance(wire(["BC1", peer.commitment]))
    denied { _ = try bad.advance(wire(["BR1", peer.publicKey, local.nonce])) }
    let reflected = try start()
    let material = "hypergolic-neighbor-ble-v1|android|" + local.publicKey + "|" + peer.nonce
    let reflectedHash = SHA256.hash(data: Data(material.utf8)).map { String(format: "%02x", $0) }.joined()
    _ = try reflected.advance(wire(["BC1", reflectedHash]))
    denied { _ = try reflected.advance(wire(["BR1", local.publicKey, peer.nonce])) }
    let done = try handshake.advance(wire(["BR1", peer.publicKey, peer.nonce]))
    precondition(done == nil && handshake.code == vector.code)
    let first = hex(peer.approvalRecord)
    denied { _ = try handshake.open(hex(peer.messageRecord)) }
    var damaged = first
    damaged[damaged.count - 1] ^= 1
    denied { _ = try handshake.open(damaged) }
    denied { _ = try handshake.open(hex(local.approvalRecord)) }
    for (message, expected) in [(local.approval, local.approvalRecord), (local.message, local.messageRecord)] {
      let record = try handshake.seal(Data(message.utf8))
      precondition(record == hex(expected))
    }
    for (message, expected) in [(peer.approval, peer.approvalRecord), (peer.message, peer.messageRecord)] {
      let record = hex(expected), plain = try handshake.open(record)
      precondition(plain == Data(message.utf8))
      denied { _ = try handshake.open(record) }
    }
  }

  static func trace(_ rows: [Row], plan: Plan) throws {
    var approval: NeighborBleApproval?, pending: NativeOutboxPlan?
    var discovered = false, closed = false
    defer { NativeOutboxPlan.setNeighborLookup(nil) }
    for row in rows {
      let changed: Bool
      switch row.action {
      case "discover":
        changed = !closed && !discovered
        if changed { discovered = true }
      case "verify":
        changed = discovered && !closed && approval == nil
        if changed { approval = NeighborBleApproval() }
      case "local": changed = approval?.local() == true
      case "remote": changed = approval?.remote() == true
      case "close":
        changed = !closed
        closed = true
        approval?.revoke()
      default: preconditionFailure(row.action)
      }
      let actual = approval?.ready() == true
      precondition(changed == row.changed && actual == row.canSend, row.action)
      NativeOutboxPlan.setNeighborLookup { actual ? "test-channel" : nil }
      func capture() throws -> NativeOutboxPlan { try NativeOutboxPlan.capture(snapshot: plan.snapshot, raw: plan.plan) }
      if actual {
        let send = try capture().reserve(group: "primary", wire: plan.event, relay: plan.address)
        precondition(send.neighbor == "test-channel")
        pending = try capture()
      } else {
        denied { _ = try capture() }
        if let pending { denied { _ = try pending.reserve(group: "primary", wire: plan.event, relay: plan.address) } }
      }
    }
  }

  static func main() throws {
    let args = CommandLine.arguments
    let plan = try load(args[3], as: Plan.self)
    for rows in try load(args[1], as: [[Row]].self) { try trace(rows, plan: plan) }
    try records(load(args[2], as: Vector.self))
    print("iOS approved-session trace, Outbox reservations, and record vectors passed")
  }
}
