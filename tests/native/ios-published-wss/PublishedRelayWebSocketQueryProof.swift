import CryptoKit
import Foundation

@main
struct PublishedRelayWebSocketQueryProof {
  static func main() throws {
    let slots = PublishedPinnedHTTPS.ResolutionSlots(1)
    try check(slots.acquire() && !slots.acquire(), "pending resolution occupies its slot")
    slots.release()
    try check(slots.acquire(), "completed resolution releases capacity")
    slots.release()
    try urlAndRequestProof()
    try coalescedUpgradeProof()
    try boundedEnvelopeDeliveryProof()
    try structuralRelayEnvelopeProof()
    try serviceUnavailableProof()
    print("iOS relay WSS query URL, framing, bounds, and envelope proofs passed")
  }
  private static func serviceUnavailableProof() throws {
    try check(PublishedRelayWebSocketHandshake.isServiceUnavailable(Data("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nServer: cloudflare\r\n\r\n".utf8)), "complete service unavailable headers")
    try check(PublishedRelayWebSocketHandshake.isServiceUnavailable(Data("HTTP/1.1 503 Service Unavailable\r\nTransfer-Encoding: chunked\r\n\r\n".utf8)), "chunked 503 headers need no body")
    for status in ["HTTP/1.1 302 Found", "HTTP/1.1 401 Unauthorized", "HTTP/1.1 5030 Unavailable"] {
      try check(!PublishedRelayWebSocketHandshake.isServiceUnavailable(Data("\(status)\r\nContent-Length: 0\r\n\r\n".utf8)), "other status cannot authorize exclusion")
    }
    for malformed in [
      "HTTP/1.1 503 Unavailable\r\nBroken header\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\n Folded: no\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\nContent-Length: invalid\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nContent-Length: 1\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nTransfer-Encoding: chunked\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\nX: injected\nvalue\r\n\r\n",
      "HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\n",
      "HTTP/1.1 503 Unavailable\r\nX: " + String(repeating:"x",count:16_384) + "\r\n\r\n",
    ] {
      do { _ = try PublishedRelayWebSocketHandshake.isServiceUnavailable(Data(malformed.utf8)); throw ProofFailure.failed("malformed 503 accepted") }
      catch is ProofFailure { throw ProofFailure.failed("503 rejection assertion") }
      catch { /* expected */ }
    }
  }

  private static func urlAndRequestProof() throws {
    let allowed = try PublishedRelayWebSocketQuery.Request("wss://relay.example.org/nostr")
    try check(allowed.host == "relay.example.org" && allowed.port == 443 && allowed.target == "/nostr", "valid relay URL")
    let original = try PublishedRelayWebSocketQuery.Request("wss://relay.example.org/a/../nostr")
    try check(original.target == "/a/../nostr", "ordinary accepted path preserved")
    try check(NativeSignerRelayPolicy.normalized("wss://relay.example.org/a/../nostr") == "wss://relay.example.org/nostr", "saved signer path normalized")
    let nonce = Data(0..<16)
    let wire = try allowed.upgrade(nonce: nonce)
    let text = String(decoding: wire, as: UTF8.self)
    try check(text.contains("GET /nostr HTTP/1.1\r\n"), "request path")
    try check(text.contains("Host: relay.example.org\r\n"), "request authority")
    try check(text.contains("Sec-WebSocket-Key: \(nonce.base64EncodedString())\r\n"), "nonce header")
    try check(text.hasSuffix("\r\n\r\n") && !text.contains("Sec-WebSocket-Extensions:"), "strict upgrade request")
    for rejected in [
      "wss://127.0.0.1/", "wss://relay.example.org/?q=1", "wss://relay.example.org/?",
      "wss://relay.example.org/#fragment", "wss://relay.example.org/#",
      "wss://user@relay.example.org/", "wss://relay.localdomain/", "wss://relay.example.123/",
      "wss://relay.example.org/%0d%0aInjected:yes", "wss://relay.example.org/%0a/../nostr", "wss://relay.example.org:0/",
    ] {
      do { _ = try PublishedRelayWebSocketQuery.Request(rejected); throw ProofFailure.failed("accepted URL: \(rejected)") }
      catch is ProofFailure { throw ProofFailure.failed("URL rejection assertion") }
      catch { /* expected */ }
    }
  }

  private static func coalescedUpgradeProof() throws {
    let nonce = Data(0..<16)
    var source = Data(nonce.base64EncodedString().utf8)
    source.append(contentsOf: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11".utf8)
    let accept = Data(Insecure.SHA1.hash(data: source)).base64EncodedString()
    let header = Data("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n".utf8)
    let firstFrame = Data([0x81, 0x02, 0x6f, 0x6b])
    var combined = header
    combined.append(firstFrame)
    var accumulator = PublishedRelayWebSocketQuery.HandshakeAccumulator()
    let result = try accumulator.append(combined)
    guard let result else { throw ProofFailure.failed("coalesced response split") }
    try PublishedRelayWebSocketHandshake.validate(result.headers, nonce: nonce)
    try check(result.prefetchedFrames == firstFrame, "coalesced WebSocket frame retained")
    let parser = PublishedRelayWebSocketFrames()
    try check(parser.feed(result.prefetchedFrames) == [.text("ok")], "coalesced frame decodes")
    do { _ = try accumulator.append(Data([0x00])); throw ProofFailure.failed("second upgrade chunk accepted") }
    catch is ProofFailure { throw ProofFailure.failed("second upgrade chunk assertion") }
    catch { /* expected */ }

    var oversized = PublishedRelayWebSocketQuery.HandshakeAccumulator()
    do {
      _ = try oversized.append(Data(repeating: 65, count: PublishedRelayWebSocketHandshake.maxHeaderBytes))
      throw ProofFailure.failed("unterminated oversized handshake accepted")
    } catch is ProofFailure { throw ProofFailure.failed("oversized handshake assertion") }
    catch { /* expected */ }
  }

  private static func boundedEnvelopeDeliveryProof() throws {
    var collector = PublishedRelayWebSocketQuery.TextCollector()
    let complete = try collector.accept([
      ("event-envelope", .event), ("notice-envelope", .other), ("eose-envelope", .eose),
    ])
    try check(complete && collector.envelopes == ["event-envelope", "notice-envelope", "eose-envelope"],
              "all validated text envelopes delivered through EOSE")
    do {
      _ = try collector.accept([("late-envelope", .other)])
      throw ProofFailure.failed("text after EOSE accepted")
    } catch is ProofFailure { throw ProofFailure.failed("post-EOSE assertion") }
    catch { /* expected */ }

    var eventLimit = PublishedRelayWebSocketQuery.TextCollector()
    let tooManyEvents = (0...PublishedRelayWebSocketQuery.maxEvents).map { ("event-\($0)", PublishedRelayWebSocketQuery.TextKind.event) }
    do { _ = try eventLimit.accept(tooManyEvents); throw ProofFailure.failed("33 EVENT texts accepted") }
    catch is ProofFailure { throw ProofFailure.failed("event cap assertion") }
    catch { /* expected */ }

    let outboxEvents = Array(tooManyEvents.prefix(1))
    let maximumEvents = Array(repeating: outboxEvents[0], count: 200)
    let other = ("notice", PublishedRelayWebSocketQuery.TextKind.other)
    var outbox = PublishedRelayWebSocketQuery.TextCollector(profile: .outbox)
    let last = try outbox.accept(maximumEvents + Array(repeating: other, count: 55) + [("eose", .eose)])
    try check(last && outbox.envelopes.count == 256, "Outbox accepts 200 events and 256 frames with matching EOSE")
    var outboxEventOverflow = PublishedRelayWebSocketQuery.TextCollector(profile: .outbox)
    do {
      _ = try outboxEventOverflow.accept(maximumEvents + outboxEvents)
      throw ProofFailure.failed("Outbox accepted 201 events")
    } catch is ProofFailure { throw ProofFailure.failed("Outbox event cap assertion") }
    catch { /* expected */ }
    var outboxFrameOverflow = PublishedRelayWebSocketQuery.TextCollector(profile: .outbox)
    do {
      _ = try outboxFrameOverflow.accept(Array(repeating: other, count: 257))
      throw ProofFailure.failed("Outbox accepted 257 frames")
    } catch is ProofFailure { throw ProofFailure.failed("Outbox frame cap assertion") }
    catch { /* expected */ }

    let large = (String(repeating: "x", count: 64 * 1024), PublishedRelayWebSocketQuery.TextKind.other)
    for profile in [PublishedRelayWebSocketQuery.ResponseProfile.standard, .outbox] {
      var byteLimit = PublishedRelayWebSocketQuery.TextCollector(profile: profile)
      _ = try byteLimit.accept(Array(repeating: large, count: 32))
      do {
        _ = try byteLimit.accept([large])
        throw ProofFailure.failed("Response profile exceeded the shared 2 MiB byte cap")
      } catch is ProofFailure { throw ProofFailure.failed("byte cap assertion") }
      catch { /* expected */ }
    }

    var textLimit = PublishedRelayWebSocketQuery.TextCollector()
    let tooManyTexts = (0...PublishedRelayWebSocketQuery.maxTextMessages).map { ("other-\($0)", PublishedRelayWebSocketQuery.TextKind.other) }
    do { _ = try textLimit.accept(tooManyTexts); throw ProofFailure.failed("65 text envelopes accepted") }
    catch is ProofFailure { throw ProofFailure.failed("text cap assertion") }
    catch { /* expected */ }
  }

  private static func structuralRelayEnvelopeProof() throws {
    let sid = "query-123"
    let event: [String: Any] = [
      "id": String(repeating: "a", count: 64), "pubkey": String(repeating: "b", count: 64),
      "created_at": 1_700_000_000, "kind": 1, "tags": [["t", "test"]],
      "content": "hello", "sig": String(repeating: "c", count: 128),
    ]
    let eventEnvelope = try jsonText(["EVENT", sid, event])
    let count = #"["COUNT","count-1",{"count":7,"approximate":false}]"#
    try check(PublishedRelayEnvelope.classify(count, subscriptionId:"count-1", count:true) == .eose, "count is terminal")
    try check(PublishedRelayEnvelope.classify(count, subscriptionId:"other", count:true) == .invalid, "count id is bound")
    try check(PublishedRelayEnvelope.classify(count, subscriptionId:"count-1") == .invalid, "COUNT rejected on ordinary REQ")
    try check(PublishedRelayEnvelope.classify(eventEnvelope, subscriptionId:sid, count:true) == .invalid, "no EVENT on count channel")
    try check(PublishedRelayEnvelope.classify(eventEnvelope, subscriptionId: sid) == .event, "valid EVENT classified")
    try check(PublishedRelayEnvelope.classify(eventEnvelope, subscriptionId: "other") == .invalid, "wrong EVENT subscription rejected")
    try check(PublishedRelayEnvelope.classify(try jsonText(["EOSE", sid]), subscriptionId: sid) == .eose,
              "exact EOSE subscription classified")
    try check(PublishedRelayEnvelope.classify(try jsonText(["EOSE", sid, "extra"]), subscriptionId: sid) == .invalid,
              "malformed EOSE rejected")
    try check(PublishedRelayEnvelope.classify(try jsonText(["NOTICE", String(repeating: "n", count: 256)]), subscriptionId: sid) == .other,
              "256-byte NOTICE accepted")
    try check(PublishedRelayEnvelope.classify(try jsonText(["NOTICE", String(repeating: "n", count: 257)]), subscriptionId: sid) == .invalid,
              "oversized NOTICE rejected")
    for challenge in ["", "rotated", String(repeating: "é", count: 256)] {
      try check(PublishedRelayEnvelope.classify(try jsonText(["AUTH", challenge]), subscriptionId: sid) == .other,
                "optional AUTH string announcement")
    }
    for malformedAuth: [Any] in [["AUTH"], ["AUTH", NSNull()], ["AUTH", ["challenge": "forged"]], ["AUTH", "challenge", "extra"]] {
      try check(PublishedRelayEnvelope.classify(try jsonText(malformedAuth), subscriptionId: sid) == .invalid,
                "malformed AUTH rejected")
    }
    try check(PublishedRelayEnvelope.classify(try jsonText(["AUTH", String(repeating: "é", count: PublishedRelayWebSocketFrames.maxBytes)]), subscriptionId: sid) == .invalid,
              "AUTH cannot exceed frame byte budget")
    try check(PublishedRelayEnvelope.classify(try jsonText(["CLOSED", sid, "closed"]), subscriptionId: sid) == .invalid,
              "CLOSED fails closed")
    try check(PublishedRelayEnvelope.classify(try jsonText(["CLOSED", sid, "auth-required: restricted"]), subscriptionId: sid, stream: true) == .closed,
              "stream CLOSED reaches the coordinator")
    for invalid: [Any] in [["CLOSED", "wrong", "policy"], ["CLOSED", sid, false], ["CLOSED", sid, String(repeating: "é", count: 129)], ["CLOSED", sid, "policy", 0]] {
      try check(PublishedRelayEnvelope.classify(try jsonText(invalid), subscriptionId: sid, stream: true) == .invalid,
                "invalid stream refusal")
    }
    try check(PublishedRelayEnvelope.classify(try jsonText(["EOSE", "prefix-\(sid)"]), subscriptionId: sid) == .invalid,
              "substring subscription id rejected")
    try check(PublishedRelayEnvelope.classify(try jsonText(["UNKNOWN", sid]), subscriptionId: sid) == .invalid,
              "unknown command rejected")
    var malformed = event
    malformed["kind"] = true
    try check(PublishedRelayEnvelope.classify(try jsonText(["EVENT", sid, malformed]), subscriptionId: sid) == .invalid,
              "boolean EVENT kind rejected")
  }

  private static func jsonText(_ object: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: object)
    guard let text = String(data: data, encoding: .utf8) else { throw ProofFailure.failed("JSON fixture encoding") }
    return text
  }

  private static func check(_ value: Bool, _ label: String) throws {
    guard value else { throw ProofFailure.failed(label) }
  }

  enum ProofFailure: Error { case failed(String) }
}
