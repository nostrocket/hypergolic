import Foundation
import Network

// Run on a test worker only. Each wait uses the original monotonic deadline.
private enum TrialFailure: Error { case invalid, offline }

private final class Signal<Value: Sendable>: @unchecked Sendable {
  private let ready = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var result: Result<Value, TrialFailure>?

  func complete(_ value: Result<Value, TrialFailure>) {
    lock.withLock {
      if result == nil {
        result = value
        ready.signal()
      }
    }
  }

  func wait(_ deadline: DispatchTime) throws -> Value {
    guard ready.wait(timeout: deadline) == .success else { throw TrialFailure.offline }
    return try lock.withLock { try result!.get() }
  }
}

struct RelayReuseTrial {
  let host: NWEndpoint.Host
  let port: NWEndpoint.Port
  let anchor: Data
  let event: String

  init(_ arguments: [String]) throws {
    guard arguments.count == 5, let port = NWEndpoint.Port(arguments[1]),
          let anchor = Data(base64Encoded: arguments[2]),
          let payload = Data(base64Encoded: arguments[3]),
          let event = String(data: payload, encoding: .utf8) else { throw TrialFailure.invalid }
    self.host = NWEndpoint.Host(arguments[0])
    self.port = port
    self.anchor = anchor
    self.event = event
  }

  private final class Session {
    let socket: NWConnection
    let deadline: DispatchTime
    let decoder = PublishedRelayWebSocketFrames()

    init(_ trial: RelayReuseTrial, deadline: DispatchTime) {
      self.deadline = deadline
      let queue = DispatchQueue(label: "relay-reuse-proof")
      let tls = NWProtocolTLS.Options()
      let options = tls.securityProtocolOptions
      sec_protocol_options_set_tls_server_name(options, "relay.example.org")
      sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
      sec_protocol_options_set_verify_block(options, { [der = trial.anchor] _, peer, verify in
        let trust = sec_trust_copy_ref(peer).takeRetainedValue()
        guard let anchor = SecCertificateCreateWithData(nil, der as CFData),
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, "relay.example.org" as CFString)) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess else { verify(false); return }
        verify(SecTrustEvaluateWithError(trust, nil))
      }, queue)
      socket = NWConnection(host: trial.host, port: trial.port, using: NWParameters(tls: tls))
      socket.start(queue: queue)
    }

    func send(_ data: Data) throws {
      guard DispatchTime.now() < deadline else { throw TrialFailure.offline }
      let signal = Signal<Void>()
      socket.send(content: data, completion: .contentProcessed { error in
        signal.complete(error == nil ? .success(()) : .failure(.offline))
      })
      try signal.wait(deadline)
    }

    func receive(until limit: DispatchTime) throws -> Data {
      let signal = Signal<Data>()
      socket.receive(minimumIncompleteLength: 1, maximumLength: PublishedRelayWebSocketFrames.maxRead) {
        data, _, ended, error in
        guard let data, !data.isEmpty else { signal.complete(.failure(.offline)); return }
        signal.complete(error == nil && !ended ? .success(data) : .failure(.invalid))
      }
      return try signal.wait(limit)
    }

    func open(port: NWEndpoint.Port) throws {
      var nonce = [UInt8](repeating: 0, count: 16)
      guard SecRandomCopyBytes(kSecRandomDefault, nonce.count, &nonce) == errSecSuccess else { throw TrialFailure.invalid }
      let headers = "GET /fixture HTTP/1.1\r\nHost: relay.example.org:\(port.rawValue)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: \(Data(nonce).base64EncodedString())\r\nSec-WebSocket-Version: 13\r\n\r\n"
      try send(Data(headers.utf8))
      var response = Data()
      while !response.suffix(4).elementsEqual([13, 10, 13, 10]) {
        response.append(try receive(until: deadline))
        guard response.count <= PublishedRelayWebSocketHandshake.maxHeaderBytes else { throw TrialFailure.invalid }
      }
      try PublishedRelayWebSocketHandshake.validate(response, nonce: Data(nonce))
    }

    func read(_ id: String, event: String, retired: String? = nil) throws -> Bool {
      func payload(_ name: String) -> String { "[\"EVENT\",\"\(name)\",\(event)]" }
      func eose(_ name: String) -> String { "[\"EOSE\",\"\(name)\"]" }
      var bytes = 0
      var received = false
      var ended = false
      do {
        try send(PublishedRelayWebSocketClientFrames.textReq("[\"REQ\",\"\(id)\",{\"kinds\":[35129],\"limit\":1}]"))
        while !ended {
          let data = try receive(until: min(deadline, .now() + .milliseconds(retired == nil ? 3000 : 250)))
          bytes += data.count
          guard bytes <= 16_384 else { throw TrialFailure.invalid }
          for frame in decoder.feed(data) {
            guard case .text(let text) = frame else { throw TrialFailure.invalid }
            if let retired, text == payload(retired) || text == eose(retired) { continue }
            if !received && text == payload(id) { received = true }
            else if received && !ended && text == eose(id) { ended = true }
            else { throw TrialFailure.invalid }
          }
        }
      } catch TrialFailure.offline where bytes == 0 { return false }
      try send(PublishedRelayWebSocketClientFrames.textReq("[\"CLOSE\",\"\(id)\"]"))
      return DispatchTime.now() < deadline
    }
  }

  private func sample(_ name: String) {
    let start = DispatchTime.now()
    let deadline = start + .milliseconds(name == "expiry" ? 600 : 10_000)
    var second: DispatchTime?
    var sockets = 1
    var success = false
    do {
      var next = name + "b"
      do {
        let session = Session(self, deadline: deadline)
        defer { session.socket.cancel() }
        try session.open(port: port)
        guard try session.read(name + "a", event: event) else { throw TrialFailure.offline }
        second = .now()
        if !name.hasPrefix("f") {
          success = try session.read(next, event: event, retired: name + "a")
          next = name + "c"
        }
      }
      if !success && DispatchTime.now() < deadline {
        sockets += 1
        let fresh = Session(self, deadline: deadline)
        defer { fresh.socket.cancel() }
        try fresh.open(port: port)
        success = try fresh.read(next, event: event)
      }
    } catch { success = false }
    let end = DispatchTime.now().uptimeNanoseconds
    let total = (end - start.uptimeNanoseconds) / 1000
    let follow = second.map { Int((end - $0.uptimeNanoseconds) / 1000) } ?? -1
    print("trial,\(name),\(success ? 1 : 0),\(sockets),\(total),\(follow)")
  }

  static func run(_ arguments: [String]) throws {
    let trial = try RelayReuseTrial(arguments)
    for name in arguments[4].split(separator: ",") { trial.sample(String(name)) }
  }
}

#if RELAY_TRIAL_CLI
@main private struct Command {
  static func main() throws { try RelayReuseTrial.run(Array(CommandLine.arguments.dropFirst())) }
}
#endif
