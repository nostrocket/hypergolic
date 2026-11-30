import CryptoKit
import Foundation

@main struct NeighborProof {
  struct Row: Decodable { let action: String; let changed, canSend: Bool }
  struct Plan: Decodable { let snapshot, plan, event, address: String }
  struct Identity: Decodable { let publicKey, signature, peerKey: String }
  struct Peer: Decodable { let identity: Identity; let commitment, publicKey, nonce, approval, message, approvalRecord, messageRecord: String }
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
    precondition(commit == ["BC2", local.commitment])
    let reveal = try handshake.advance(wire(["BC2", peer.commitment]))!
    let unpacked = try JSONDecoder().decode([String].self, from: reveal)
    precondition(unpacked == ["BR1", local.publicKey, local.nonce])
    let legacy = try start()
    denied { _ = try legacy.advance(wire(["BC1", peer.commitment])) }
    let bad = try start()
    _ = try bad.advance(wire(["BC2", peer.commitment]))
    denied { _ = try bad.advance(wire(["BR1", peer.publicKey, local.nonce])) }
    let reflected = try start()
    let material = "hypergolic-neighbor-ble-v1|android|" + local.publicKey + "|" + peer.nonce
    let reflectedHash = SHA256.hash(data: Data(material.utf8)).map { String(format: "%02x", $0) }.joined()
    _ = try reflected.advance(wire(["BC2", reflectedHash]))
    denied { _ = try reflected.advance(wire(["BR1", local.publicKey, peer.nonce])) }
    let done = try handshake.advance(wire(["BR1", peer.publicKey, peer.nonce]))
    precondition(done == nil && handshake.code == vector.code)
    let peripheralKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0, count: 31) + [1])
    let advertiser = try NeighborBleHandshake(privateKey: peripheralKey, nonce: hex(peer.nonce), peripheral: true)
    let advertiserCommit = try JSONDecoder().decode([String].self, from: advertiser.initial())
    precondition(advertiserCommit == ["BC2", peer.commitment])
    let advertiserReveal = try advertiser.advance(wire(commit))!
    let advertiserFields = try JSONDecoder().decode([String].self, from: advertiserReveal)
    precondition(advertiserFields == ["BR1", peer.publicKey, peer.nonce])
    let advertiserDone = try advertiser.advance(wire(unpacked))
    precondition(advertiserDone == nil && advertiser.code == handshake.code)
    let centralHandle = try advertiser.authenticateIdentity(["BI1", local.identity.publicKey, local.identity.signature])
    precondition(centralHandle == local.identity.peerKey)
    let approval = try advertiser.seal(Data(peer.approval.utf8))
    let decrypted = try advertiser.open(hex(local.approvalRecord))
    precondition(approval == hex(peer.approvalRecord) && decrypted == Data(local.approval.utf8))
    let stable = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 0, count: 31) + [3])
    let pub = stable.publicKey.x963Representation
    let pubHex = pub.map { String(format: "%02x", $0) }.joined()
    let expected = SHA256.hash(data: pub).map { String(format: "%02x", $0) }.joined()
    let signed = try stable.signature(for: handshake.identityMessage(role: "android", publicHex: pubHex)).derRepresentation
    let proven = ["BI1", pubHex, signed.map { String(format: "%02x", $0) }.joined()]
    let independent = peer.identity
    let independentHandle = try handshake.authenticateIdentity(["BI1", independent.publicKey, independent.signature])
    precondition(independentHandle == independent.peerKey)
    let handle = try handshake.authenticateIdentity(proven)
    precondition(handle == expected)
    denied { _ = try handshake.authenticateIdentity(["BI1", peer.publicKey, proven[2]]) }
    let reflection = try handshake.identityFrame(publicKey: pub) { try stable.signature(for: $0).derRepresentation }
    let reflectedIdentity = try JSONDecoder().decode([String].self, from: reflection)
    denied { _ = try handshake.authenticateIdentity(reflectedIdentity) }
    denied { _ = try legacy.authenticateIdentity(proven) }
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
    let routes = NativeNeighborRoutes.shared
    let registration = try NativeOutboxPlan.object(plan.snapshot)["registration"] as! [String: Any]
    let body = try JSONSerialization.data(withJSONObject: registration)
    let scope = String(decoding: body, as: UTF8.self), user = registration["user"] as! String
    let peer = String(repeating: "d", count: 64)
    let routeBytes = try JSONSerialization.data(withJSONObject: [["address": plan.address, "wireKey": "nearby", "peers": [["peerKey": peer, "session": "test-channel"]]]])
    let replacement = String(decoding: routeBytes, as: UTF8.self)
    defer { routes.updateLink(nil) }
    for row in rows {
      let changed: Bool
      switch row.action {
      case "discover":
        changed = !closed && !discovered
        if changed { discovered = true }
      case "verify":
        changed = discovered && !closed && approval == nil
        if changed { approval = NeighborBleApproval(session: "test-channel", code: "123456") }
      case "local": changed = approval?.local(expectedSession: "test-channel", expectedCode: "123456") == true
      case "remote": changed = approval?.remote() == true
      case "identify": changed = approval?.identify() == true
      case "close":
        changed = !closed
        closed = true
        approval?.revoke()
      default: preconditionFailure(row.action)
      }
      let actual = approval?.canSend() == true
      precondition(changed == row.changed && actual == row.canSend, row.action)
      routes.updateLink(actual ? .init(user: user, session: "test-channel", peerKey: peer, lan: false) : nil)
      if actual { try routes.replace(scope, rows: replacement) }
      func capture() throws -> NativeOutboxPlan { try NativeOutboxPlan.capture(snapshot: plan.snapshot, raw: plan.plan) }
      if actual {
        let send = try capture().reserve(group: "primary", wire: plan.event, relay: plan.address)
        precondition(send.neighbor?.link.session == "test-channel")
        pending = try capture()
      } else {
        denied { _ = try capture() }
        if let pending { denied { _ = try pending.reserve(group: "primary", wire: plan.event, relay: plan.address) } }
      }
    }
  }

  static func forwarding(_ plan: Plan) throws {
    let registry = NativeNeighborRoutes.shared
    let r = try NativeOutboxPlan.object(plan.snapshot)["registration"] as! [String: Any]
    let scope = String(decoding: try JSONSerialization.data(withJSONObject: r), as: UTF8.self)
    let user = r["user"] as! String
    let source = String(repeating: "d", count: 64), recipient = String(repeating: "e", count: 64)
    let wire = String(repeating: "7", count: 64), id = String(repeating: "a", count: 64)
    let body = Data(plan.event.utf8)
    func selected(_ key: String, _ session: String, room: String, direct: Bool = false) throws {
      registry.updateLink(.init(user: user, session: session, peerKey: key, lan: false))
      var row: [String: Any] = ["address": plan.address, "wireKey": room, "peers": [["peerKey": key, "session": session]]]
      if direct { row["peerKey"] = key }
      try registry.replace(scope, rows: String(decoding: JSONSerialization.data(withJSONObject: [row]), as: UTF8.self))
    }
    defer { registry.updateLink(nil); registry.clearHistory() }
    try selected(source, "one", room: wire)
    registry.remember(body, event: id, wire: wire, mode: "peer", session: "one")
    try selected(recipient, "two", room: wire)
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "two") }
    try selected(source, "one", room: wire)
    registry.remember(body, event: id, wire: wire, mode: "neighborhood", session: "one")
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "one") }
    try selected(recipient, "two", room: "nearby")
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "two") }
    try selected(recipient, "two", room: wire, direct: true)
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "two") }
    try selected(recipient, "two", room: wire)
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "peer", session: "two") }
    denied { _ = try registry.reserveForward(body + [0], event: id, wire: wire, mode: "neighborhood", session: "two") }
    let forwarded = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "two")
    precondition(forwarded == body)
    denied { _ = try registry.reserveForward(body, event: id, wire: wire, mode: "neighborhood", session: "two") }
  }

  static func staleComparisonAndPortRecovery() {
    let approval = NeighborBleApproval(session: "current", code: "002313")
    precondition(!approval.local(expectedSession: "previous", expectedCode: "002313"))
    precondition(!approval.local(expectedSession: "current", expectedCode: "2313"))
    precondition(approval.remote() && !approval.ready())
    precondition(approval.local(expectedSession: "current", expectedCode: "002313") && approval.ready())
    approval.revoke()
    precondition(!approval.ready() && !approval.local(expectedSession: "current", expectedCode: "002313"))

    let selected = UUID(), stranger = UUID()
    var recovery = NeighborBleRecovery()
    precondition(!recovery.retry() && recovery.select(selected))
    precondition(!recovery.select(stranger))
    precondition(recovery.retry() && recovery.select(selected) && !recovery.select(stranger))
    precondition(recovery.retry() && !recovery.retry())

    var established = NeighborBleRecovery()
    precondition(established.select(selected))
    established.channelOpened()
    precondition(!established.retry())
  }

  static func main() throws {
    staleComparisonAndPortRecovery()
    let args = CommandLine.arguments
    let plan = try load(args[3], as: Plan.self)
    try forwarding(plan)
    for rows in try load(args[1], as: [[Row]].self) { try trace(rows, plan: plan) }
    try records(load(args[2], as: Vector.self))
    print("iOS approved-session trace, Outbox reservations, and record vectors passed")
  }
}
