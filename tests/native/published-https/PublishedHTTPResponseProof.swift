import Foundation

@main private struct PublishedHTTPResponseProof {
  static func main() throws {
    var checks = 0
    func accept(_ wire: Data, body: String) throws {
      let response = try PublishedHTTPResponse.parse(wire)
      guard response.status == 200, response.body == Data(body.utf8) else { throw NSError(domain: "accepted response", code: 1) }
      checks += 1
    }
    func check(_ value: Bool, _ name: String) throws {
      guard value else { throw NSError(domain: name, code: 1) }
      checks += 1
    }
    let ceiling = PublishedHTTPResponse.maximumArtifactBodyBytes
    try check(PublishedHTTPResponse.admitsDownload(ceiling, reservations: [ceiling]), "stalled first mirror allows one full hedge")
    try check(!PublishedHTTPResponse.admitsDownload(ceiling, reservations: [ceiling, 1]), "ready bytes remain charged")
    try check(!PublishedHTTPResponse.admitsDownload(1, reservations: [ceiling, ceiling]), "no third reservation")
    try check(PublishedHTTPResponse.admitsDownload(ceiling, reservations: [1]), "cancelled or completed first request releases room")
    func reject(_ wire: Data, maximumBodyBytes: Int = 20) throws {
      do {
        _ = try PublishedHTTPResponse.parse(wire, maximumBodyBytes: maximumBodyBytes)
        throw NSError(domain: "response accepted unexpectedly", code: 1)
      } catch is PublishedHTTPResponse.Failure { checks += 1 }
    }
    func data(_ text: String) -> Data { Data(text.utf8) }

    try accept(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello"), body: "hello")
    try accept(data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhe\r\n3\r\nllo\r\n0\r\n\r\n"), body: "hello")
    try reject(data("HTTP/1.1 302 Found\r\nLocation: https://elsewhere.test/\r\nContent-Length: 0\r\n\r\n"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhell"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello!"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 21\r\n\r\n" + String(repeating: "a", count: 21)))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\ncontent-length: 5\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 5\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\n Content-Length: 5\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\ntrailer"))
    try reject(data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5;anything\r\nhello\r\n0\r\n\r\n"))
    try reject(data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n15\r\n" + String(repeating: "a", count: 21) + "\r\n0\r\n\r\n"))
    try reject(data("HTTP/1.1 200 OK\r\n\r\nhello"))
    try reject(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello"), maximumBodyBytes: 0)
    try reject(data("HTTP/1.1 200X\r\nContent-Length: 5\r\n\r\nhello"))
    let hugeHeader = "HTTP/1.1 200 OK\r\nX-Value: " + String(repeating: "a", count: PublishedHTTPResponse.maximumHeaderBytes) + "\r\nContent-Length: 0\r\n\r\n"
    try reject(data(hugeHeader))
    try reject(Data(repeating: 0x61, count: PublishedHTTPResponse.maximumBodyBytes + PublishedHTTPResponse.maximumHeaderBytes + PublishedHTTPResponse.maximumFramingBytes + 1), maximumBodyBytes: PublishedHTTPResponse.maximumBodyBytes)
    let accumulator = try PublishedHTTPResponseAccumulator(maximumBodyBytes: 5)
    try accumulator.append(data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n"))
    try accumulator.append(data("hello"))
    try checkResponse(accumulator.finish(), expected: data("hello"))
    checks += 1
    do {
      try accumulator.append(Data(repeating: 0x61, count: 8193))
      throw NSError(domain: "oversized native read accepted", code: 1)
    } catch is PublishedHTTPResponse.Failure { checks += 1 }
    let noHeaderEnd = try PublishedHTTPResponseAccumulator(maximumBodyBytes: 5)
    for _ in 0..<2 { try noHeaderEnd.append(Data(repeating: 0x61, count: 8192)) }
    do {
      try noHeaderEnd.append(Data(repeating: 0x61, count: 5))
      throw NSError(domain: "unbounded header accepted", code: 1)
    } catch is PublishedHTTPResponse.Failure { checks += 1 }
    let artifactCap = 20 * 1024 * 1024
    guard artifactCap == PublishedHTTPResponse.maximumArtifactBodyBytes else { throw NSError(domain: "artifact profile cap", code: 1) }
    for count in [artifactCap - 1, artifactCap] {
      let wire = data("HTTP/1.1 200 OK\r\nContent-Length: \(count)\r\n\r\n") + Data(repeating: 0x61, count: count)
      let artifact = try PublishedHTTPResponse.parse(wire, maximumBodyBytes: artifactCap, artifactProfile: true)
      guard artifact.body.count == count else { throw NSError(domain: "artifact byte limit", code: 1) }
      checks += 1
    }
    do {
      _ = try PublishedHTTPResponse.parse(data("HTTP/1.1 200 OK\r\nContent-Length: \(artifactCap + 1)\r\n\r\n"),
          maximumBodyBytes: artifactCap, artifactProfile: true)
      throw NSError(domain: "oversized artifact accepted", code: 1)
    } catch is PublishedHTTPResponse.Failure { checks += 1 }
    do {
      let redirect = data("HTTP/1.1 302 Found\r\nLocation: https://cdn.example.net/asset.html\r\nContent-Length: 0\r\n\r\n")
      let reader = try PublishedHTTPResponseAccumulator(maximumBodyBytes: artifactCap, artifactProfile: true)
      try reader.append(redirect)
      throw NSError(domain: "artifact redirect not classified", code: 1)
    } catch PublishedHTTPResponse.Failure.resourceRedirect(let location) {
      guard location == "https://cdn.example.net/asset.html" else { throw NSError(domain: "incorrect redirect URL", code: 1) }
      checks += 1
    }
    var retry = VettedAddressCursor(["first", "second"])
    guard retry.next() == "first", retry.next() == "second", retry.next() == nil else {
      throw NSError(domain: "vetted address exhaustion", code: 1)
    }
    checks += 1
    var ready = VettedAddressCursor(["first", "second"])
    guard ready.next() == "first", ready.markReady(), !ready.markReady(), ready.next() == nil else {
      throw NSError(domain: "no failover after ready", code: 1)
    }
    checks += 1
    let request = try PublishedPinnedHTTPS.Request("https://blossom.example.net:8443/abc?format=html")
    try checkRequest(request, host: "blossom.example.net", port: 8443,
      wire: "GET /abc?format=html HTTP/1.1\r\nHost: blossom.example.net:8443\r\nAccept: text/html\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n")
    checks += 1
    let resource = try PublishedPinnedHTTPS.Request("https://media.example.net/image.jpg", resourceProfile: true)
    let identifier = try PublishedPinnedHTTPS.Request("https://id.example.org/.well-known/nostr.json?name=alice", resourceProfile: true)
    try check(!identifier.allowsRedirect && resource.allowsRedirect, "NIP-05 cannot redirect")
    try checkRequest(resource, host: "media.example.net", port: 443,
      wire: "GET /image.jpg HTTP/1.1\r\nHost: media.example.net\r\nAccept: */*\r\nUser-Agent: Hypergolic-Resource/1.0 (https://github.com/nostrocket/hypergolic)\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n")
    checks += 1
    let modified = "Sun, 06 Nov 1994 08:49:37 GMT"
    let sink = MediaHTTPRange.Sink(range: try MediaHTTPRange(start: 0))
    try sink.append(Data(("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\n" +
      "Date: Sun, 06 Nov 1994 08:50:37 GMT\r\nLast-Modified: \(modified)\r\n\r\nabc").utf8))
    try sink.finish()
    guard var first = sink.response else { throw NSError(domain: "missing first media range", code: 1) }
    let mediaURL = "https://cdn.example.net/track.m4a"
    func rejectTarget(_ target: String, previous: MediaHTTPRange.Response) throws {
      do {
        _ = try PublishedPinnedHTTPS.Request(target, resourceProfile: true, mediaRange: MediaHTTPRange(start: 0, previous: previous))
        throw NSError(domain: "unbound conditional date accepted", code: 1)
      } catch PublishedPinnedHTTPS.Failure.invalidURL { checks += 1 }
    }
    try rejectTarget(mediaURL, previous: first)
    first.effectiveURL = mediaURL
    try rejectTarget("https://cdn.example.net/different.m4a", previous: first)
    try rejectTarget("https://other.example.net/track.m4a", previous: first)
    let media = try PublishedPinnedHTTPS.Request(mediaURL, resourceProfile: true, mediaRange: MediaHTTPRange(start: 0, previous: first))
    try checkRequest(media, host: "cdn.example.net", port: 443,
      wire: "GET /track.m4a HTTP/1.1\r\nHost: cdn.example.net\r\nAccept: */*\r\n" +
        "User-Agent: Hypergolic-Resource/1.0 (https://github.com/nostrocket/hypergolic)\r\n" +
        "Range: bytes=0-262143\r\nIf-Range: \(modified)\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n")
    checks += 1
    let contentHash = String(repeating: "a", count: 64)
    let artifact = try PublishedPinnedHTTPS.Request("https://blossom.example.net/\(contentHash)", artifactProfile: true)
    let recovery = try PublishedPinnedHTTPS.Request("https://blossom.example.net/\(contentHash)", recoveryProfile: true)
    guard [artifact, recovery].allSatisfy({ !String(decoding: $0.wire, as: UTF8.self).contains("User-Agent:") }) else {
      throw NSError(domain: "Resource agent leaked to another profile", code: 1)
    }
    checks += 1
    for invalid in ["http://blossom.example.net/", "https://localhost/", "https://127.0.0.1/",
                    "https://user:pass@blossom.example.net/", "https://blossom.example.net/#fragment",
                    "https://blossom.example.net/%0d%0aInjected"] {
      do {
        _ = try PublishedPinnedHTTPS.Request(invalid)
        throw NSError(domain: "unsafe URL accepted", code: 1)
      } catch is PublishedPinnedHTTPS.Failure { checks += 1 }
    }
    do {
      _ = try PublishedPinnedHTTPS.resolve("localhost")
      throw NSError(domain: "private DNS address accepted", code: 1)
    } catch PublishedPinnedHTTPS.Failure.privateAddress { checks += 1 }
    print("{\"language\":\"Swift\",\"checks\":\(checks),\"failed\":0}")
  }

  private static func checkResponse(_ response: PublishedHTTPResponse, expected: Data) throws {
    guard response.body == expected else { throw NSError(domain: "bounded accumulator", code: 1) }
  }

  private static func checkRequest(_ request: PublishedPinnedHTTPS.Request, host: String, port: UInt16, wire: String) throws {
    guard request.host == host, request.port == port, request.wire == Data(wire.utf8) else {
      throw NSError(domain: "pinned request", code: 1)
    }
  }
}
