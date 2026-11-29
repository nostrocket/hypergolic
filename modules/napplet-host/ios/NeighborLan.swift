import Foundation
import CryptoKit
import Network
import Security
import UIKit

/// Direct, foreground-only Wi-Fi transport for the two-device development experiment.
final class NeighborLan: @unchecked Sendable {
  static let shared = NeighborLan()
  typealias Emit = @Sendable (String, [String: String]) -> Void
  struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }
  private struct Invite: Decodable { let v: Int; let host: String; let port: UInt16; let pin: String; let token: String }
  private let queue = DispatchQueue(label: "hypergolic.neighbor.link")
  private var connection: NWConnection?
  private var emit: Emit?
  private var session = "", phase = "idle", code = "", detail = ""
  private var interval = Date(), frames = 0
  private var outgoing: [String:@Sendable (Bool)->Void] = [:]
  private var incoming: [String] = []
  private var background: NSObjectProtocol?

  init() {
    background = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in self?.close() }
  }
  deinit { if let background { NotificationCenter.default.removeObserver(background) }; connection?.cancel() }
  func observe(_ callback: Emit?) { queue.sync { emit = callback } }
  private func state() -> [String:String] { ["phase":phase,"session":session,"code":code,"detail":detail] }
  func status() -> [String:String] { queue.sync { state() } }
  private func change(_ next: String, detail message: String = "") {
    phase = next; detail = message; emit?("onNeighborState",state())
  }
  private func end(_ reason:String = "") {
    let old = connection; connection = nil
    old?.stateUpdateHandler = nil; old?.cancel()
    let callbacks = outgoing; outgoing.removeAll(); incoming.removeAll()
    for callback in callbacks.values { callback(false) }
    session = ""; code = ""; change("idle",detail:reason)
  }
  func close() { queue.sync { end() } }
  private func privateAddress(_ host: String) -> IPv4Address? {
    guard let address = IPv4Address(host), address.debugDescription == host else { return nil }
    let bytes = Array(address.rawValue)
    guard bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) || (bytes[0] == 192 && bytes[1] == 168) || (bytes[0] == 169 && bytes[1] == 254) else { return nil }
    return address
  }
  private func validHex(_ value: String) -> Bool { value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }

  private func networkError(_ error: NWError) -> String {
    switch error {
    case .posix(let code): return "socket error " + String(code.rawValue)
    case .tls(let code): return "TLS error " + String(code)
    case .dns(let code): return "DNS error " + String(code)
    default: return "network error"
    }
  }

  private func verifyCertificate(_ peer: sec_trust_t, pin: String) -> String? {
    let trust = sec_trust_copy_ref(peer).takeRetainedValue()
    guard SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
          let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], chain.count == 1,
          let cert = chain.first else { return "The peer did not present one local certificate." }
    let actual = SHA256.hash(data: SecCertificateCopyData(cert) as Data).map { String(format: "%02x", $0) }.joined()
    guard actual == pin else { return "The peer certificate did not match the invitation." }
    // This one-time user invitation selects the private, self-signed peer trust anchor.
    guard SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess,
          SecTrustSetAnchorCertificates(trust, [cert] as CFArray) == errSecSuccess,
          SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
          SecTrustEvaluateWithError(trust, nil) else { return "The pinned peer certificate failed trust validation." }
    return nil
  }

  @MainActor func join(_ input: String) throws {
    guard Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev", UIApplication.shared.applicationState == .active else { throw Failure("Open the development app in the foreground.") }
    try connect(input)
  }

  // Network.framework runs these callbacks on the link queue. Constructing them inside the
  // foreground UI check would give them main-actor isolation.
  private func connect(_ input: String) throws {
    guard input.utf8.count <= 512, let invite = try? JSONDecoder().decode(Invite.self,from:Data(input.utf8)), invite.v == 1,
          let address = privateAddress(invite.host), let port = NWEndpoint.Port(rawValue:invite.port), invite.port > 0,
          validHex(invite.pin), validHex(invite.token) else { throw Failure("Enter a fresh invitation from the other phone.") }
    queue.sync {
      if connection != nil || phase != "idle" { end() }
      session = UUID().uuidString
      let tls = NWProtocolTLS.Options()
      sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
      let attempt = session
      sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { [weak self] _, peer, verify in
        guard let self, self.session == attempt else { verify(false); return }
        if let reason = self.verifyCertificate(peer, pin: invite.pin) {
          self.change("connecting", detail: reason)
          verify(false)
        } else {
          self.change("connecting", detail: "Peer certificate verified. Finishing the TLS handshake…")
          verify(true)
        }
      },queue)
      let parameters = NWParameters(tls:tls,tcp:NWProtocolTCP.Options())
      parameters.requiredInterfaceType = .wifi
      let peer = NWConnection(host:.ipv4(address),port:port,using:parameters)
      connection = peer; change("connecting", detail: "Connecting over Wi-Fi…")
      queue.asyncAfter(deadline:.now()+180) { [weak self,weak peer] in
        guard let self, let peer, self.connection === peer, self.phase != "connected" else { return }
        self.end("Pairing expired. Ask for a new invitation.")
      }
      peer.stateUpdateHandler = { [weak self,weak peer] state in
        guard let self, let peer, self.connection === peer else { return }
        switch state {
        case .ready:
          self.code = String(format:"%06d",Int.random(in:0...999999))
          guard let hello = try? JSONEncoder().encode(["token":invite.token,"code":self.code]) else { self.end(); return }
          self.change("confirm", detail: "Compare the code on both phones.")
          self.write(peer, hello) { [weak self,weak peer] error in
            guard let self, let peer, self.connection === peer else { return }
            if error != nil { self.end("The local link closed."); return }
            self.readFrame(peer)
          }
        case .waiting(let error):
          self.change("connecting", detail: "Waiting for a Wi-Fi path (" + self.networkError(error) + ").")
        case .failed(let error):
          self.end(self.detail + " The connection failed (" + self.networkError(error) + ").")
        case .cancelled: self.end("The local connection was cancelled.")
        default: break
        }
      }
      peer.start(queue:queue)
    }
  }
  private func write(_ peer:NWConnection,_ bytes:Data,complete:@escaping @Sendable (NWError?) -> Void) {
    var length = UInt32(bytes.count).bigEndian
    var packet = withUnsafeBytes(of:&length) { Data($0) }; packet.append(bytes)
    peer.send(content:packet,completion:.contentProcessed(complete))
  }
  private func readFrame(_ peer: NWConnection) {
    peer.receive(minimumIncompleteLength:4,maximumLength:4) { [weak self,weak peer] head,_,done,error in
      guard let self, let peer, self.connection === peer else { return }
      guard error == nil, !done, let head, head.count == 4 else { self.end("The local link closed."); return }
      let size = head.reduce(0) { ($0 << 8) + Int($1) }
      guard (1...32768).contains(size) else { self.end("Invalid local message."); return }
      peer.receive(minimumIncompleteLength:size,maximumLength:size) { [weak self,weak peer] body,_,finished,err in
        guard let self, let peer, self.connection === peer else { return }
        guard err == nil, let body, body.count == size, let text = String(data:body,encoding:.utf8) else { self.end("The local link closed."); return }
        if self.phase == "confirm" {
          guard text == "paired" else { self.end("Pairing was not confirmed."); return }
          self.interval = Date(); self.frames = 0; self.change("connected")
        } else if self.phase == "connected" {
          let now = Date()
          if now.timeIntervalSince(self.interval) >= 1 { self.interval = now; self.frames = 0 }
          self.frames += 1
          guard self.frames <= 64 else { self.end("The peer sent too many messages."); return }
          guard let wire = try? JSONSerialization.jsonObject(with:body) as? [Any], wire.count == 2 else { self.end("Invalid local message."); return }
          if wire[0] as? String == "OK", let id = wire[1] as? String { self.outgoing.removeValue(forKey:id)?(true) }
          else if wire[0] as? String == "EVENT", let event = wire[1] as? [String:Any], let id = event["id"] as? String, self.validHex(id) {
            if self.incoming.count >= 64 { self.incoming.removeFirst() }
            self.incoming.append(id)
            self.emit?("onNeighborPacket",["session": self.session,"packet": text])
          } else { self.end("Invalid local message."); return }
        }
        if finished { self.end("The local link closed.") } else { self.readFrame(peer) }
      }
    }
  }
  func connectedSession() -> String? { queue.sync { phase == "connected" ? session : nil } }
  func enqueue(_ id:String, event:String, frame:String, acknowledged:@escaping @Sendable (Bool)->Void) -> Bool {
    let bytes = Data(frame.utf8)
    return queue.sync {
      guard id == session, phase == "connected", let peer = connection, (1...32768).contains(bytes.count), outgoing.count < 4, outgoing[event] == nil else { return false }
      outgoing[event] = acknowledged
      queue.asyncAfter(deadline:.now()+7) { [weak self] in
        guard let self, self.session == id else { return }
        self.outgoing.removeValue(forKey:event)?(false)
      }
      write(peer,bytes) { [weak self] error in
        guard let self, self.session == id, error != nil else { return }
        self.end("The local send could not be confirmed.")
      }
      return true
    }
  }
  func acknowledge(_ id:String,event:String) async throws {
    try queue.sync {
      guard id == session, phase == "connected", let index = incoming.firstIndex(of:event) else { throw Failure("The event is not pending.") }
      incoming.remove(at:index)
    }
    let packet = try JSONSerialization.data(withJSONObject:["OK",event])
    try await send(id,String(decoding:packet,as:UTF8.self))
  }
  private func send(_ id: String, _ packet: String) async throws {
    let data = Data(packet.utf8)
    guard (1...32768).contains(data.count) else { throw Failure("Invalid local message size.") }
    try await withCheckedThrowingContinuation { (resume: CheckedContinuation<Void,any Error>) in
      queue.async { [self] in
        guard id == session, phase == "connected", let peer = connection else { resume.resume(throwing:Failure("The paired link is closed.")); return }
        write(peer,data) { [weak self,weak peer] error in
          guard let self, let peer, self.connection === peer, error == nil else { resume.resume(throwing:Failure("The local send could not be confirmed.")); return }
          resume.resume()
        }
      }
    }
  }
}
