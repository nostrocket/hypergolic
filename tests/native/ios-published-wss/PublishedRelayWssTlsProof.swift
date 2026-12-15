import Foundation
import Network

private final class ResultBox: @unchecked Sendable {
  private let lock = NSLock()
  private var stored: Result<[String], Error>?

  func set(_ value: Result<[String], Error>) {
    lock.lock(); defer { lock.unlock() }
    stored = value
  }

  func get() -> Result<[String], Error>? {
    lock.lock(); defer { lock.unlock() }
    return stored
  }
}

@main private struct PublishedRelayWssTlsProof {
  static func main() throws {
    let args = CommandLine.arguments
    guard args.count == 4, let port = UInt16(args[1]),
          let anchor = try? Data(contentsOf: URL(fileURLWithPath: args[2])) else {
      throw NSError(domain: "proof arguments", code: 1)
    }
    let mode = args[3]
    let loopback = PublishedPinnedHTTPS.Address(host: .ipv4(IPv4Address("127.0.0.1")!),
                                                  bytes: Data([127, 0, 0, 1]))
    let addresses: [PublishedPinnedHTTPS.Address]
    if mode == "failover" {
      addresses = [PublishedPinnedHTTPS.Address(host: .ipv6(IPv6Address("::1")!),
                                                 bytes: Data(repeating: 0, count: 15) + Data([1])), loopback]
    } else { addresses = [loopback] }
    let result = ResultBox()
    let done = DispatchSemaphore(value: 0)
    let request = mode == "auth-announcement"
      ? #"["REQ","proof",{"kinds":[31237],"limit":32,"search":"café jazz"}]"#
      : #"["REQ","proof",{"kinds":[35129]}]"#
    let timings = PublishedRelayWebSocketQuery.Timings()
    let operation = try PublishedRelayWebSocketQuery.queryForProof(
      "wss://relay.example.org:\(port)/fixture", subscription: request,
      addresses: addresses, anchorDER: mode == "untrusted" ? nil : anchor,
      timeoutMs: mode == "short-deadline" ? 1_000 : 10_000,
      timings: timings, classifyText: { value in
        if mode == "auth-announcement" { return PublishedRelayEnvelope.classify(value, subscriptionId: "proof") }
        switch value {
        case "EVENT": return .event
        case "EOSE": return .eose
        default: return .invalid
        }
      }, completion: { outcome in
        result.set(outcome)
        done.signal()
      }
    )
    if mode == "cancel" {
      DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) { operation.cancel() }
    }
    guard done.wait(timeout: .now() + 9) == .success, let outcome = result.get() else {
      throw NSError(domain: "proof timed out", code: 1)
    }
    if case .success = outcome {
      let offsets = timings.snapshot()
      guard let connected = offsets["connectedMs"], let eose = offsets["eoseMs"], eose >= connected,
            mode == "auth-announcement" ? offsets["firstEventMs"] == nil :
              offsets["firstEventMs"].map({ (connected...eose).contains($0) }) == true else {
        throw NSError(domain: "Missing or unordered relay timings", code: 1)
      }
    }
    switch (mode, outcome) {
    case ("valid", .success(let envelopes)), ("failover", .success(let envelopes)):
      guard envelopes == ["EVENT", "EOSE"] else { throw NSError(domain: "wrong relay envelopes", code: 1) }
    case ("auth-announcement", .success(let envelopes)):
      guard envelopes == ["[\"AUTH\",\"first\"]", "[\"AUTH\",\"rotated\"]", "[\"EOSE\",\"proof\"]"] else {
        throw NSError(domain: "wrong AUTH relay envelopes", code: 1)
      }
    case ("empty-close", .failure(let error)), ("service-unavailable", .failure(let error)):
      guard case PublishedRelayWebSocketQuery.Failure.unreachable = error else { throw NSError(domain: "empty transport close was not classified", code: 1) }
    case ("untrusted", .failure(let error)), ("wrong-host", .failure(let error)), ("redirect", .failure(let error)),
         ("bad-accept", .failure(let error)), ("oversize", .failure(let error)), ("partial-close", .failure(let error)), ("malformed-503", .failure(let error)):
      if case PublishedRelayWebSocketQuery.Failure.unreachable = error { throw NSError(domain: "invalid or partial response classified as transport", code: 1) }
    case ("short-deadline", .failure(let error)):
      guard case PublishedRelayWebSocketQuery.Failure.timeout = error else {
        throw NSError(domain: "wrong native peer deadline result", code: 1)
      }
    case ("cancel", .failure(let error)):
      guard case PublishedRelayWebSocketQuery.Failure.cancelled = error else {
        throw NSError(domain: "wrong cancellation result", code: 1)
      }
    default:
      throw NSError(domain: "unexpected WSS outcome for \(mode): \(outcome)", code: 1)
    }
    print("{\"mode\":\"\(mode)\",\"checks\":1,\"failed\":0}")
  }
}
