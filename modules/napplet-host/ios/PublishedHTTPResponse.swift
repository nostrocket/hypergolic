import Foundation

/// Strict HTTP/1.1 response framing for a pinned, TLS-protected Blossom connection.
/// The network owner must feed this parser in bounded chunks and enforce its own deadline.
struct PublishedHTTPResponse {
  static func mediaConnectionCloses(_ value: String?) -> Bool {
    guard let value else { return true }
    let tokens = value.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    return tokens.contains("close") && tokens.allSatisfy { $0 == "close" || $0 == "upgrade" }
  }

  static let maximumHeaderBytes = 16 * 1024
  static let maximumFramingBytes = 64 * 1024
  static let maximumBodyBytes = 2 * 1024 * 1024
  static let maximumArtifactBodyBytes = 20 * 1024 * 1024
  // Charge a pending request at its ceiling and a completed request at its actual byte length.
  static func admitsDownload(_ bytes: Int, reservations: [Int]) -> Bool {
    reservations.count < 4 && reservations.reduce(bytes, +) <= 2 * maximumArtifactBodyBytes
  }
  static let maximumUploadBodyBytes = 32 * 1024
  static let maximumResourceBodyBytes = 10 * 1024 * 1024

  enum Failure: Error { case invalidResponse, tooLarge, mediaRangesUnavailable, resourceStatus(Int), resourcePolicy, resourceRedirect(String), uploadStatus(Int), uploadPolicy, recoveryStatus(Int), recoveryRedirect(String) }

  let status: Int
  let headers: [String: String]
  let body: Data
  var resourceSource: String?

  static func validLimit(_ bytes: Int, resource: Bool, upload: Bool, recovery: Bool, artifact: Bool) -> Bool {
    guard [resource, upload, recovery, artifact].filter({ $0 }).count <= 1 else { return false }
    if upload { return (1...maximumUploadBodyBytes).contains(bytes) }
    if resource || recovery { return (1...maximumResourceBodyBytes).contains(bytes) }
    return (1...(artifact ? maximumArtifactBodyBytes : maximumBodyBytes)).contains(bytes)
  }

  static func parse(_ wire: Data, maximumBodyBytes: Int = maximumBodyBytes, resourceProfile: Bool = false,
                    uploadProfile: Bool = false, recoveryProfile: Bool = false, artifactProfile: Bool = false) throws -> PublishedHTTPResponse {
    guard validLimit(maximumBodyBytes, resource: resourceProfile, upload: uploadProfile, recovery: recoveryProfile, artifact: artifactProfile),
          wire.count <= maximumBodyBytes + maximumHeaderBytes + maximumFramingBytes else { throw Failure.tooLarge }
    let separator = Data([13, 10, 13, 10])
    guard let boundary = wire.range(of: separator), boundary.lowerBound <= maximumHeaderBytes else { throw Failure.invalidResponse }
    let (status, headers) = try parseHead(wire.prefix(upTo: boundary.lowerBound),
      allowsRepeatedInformational: resourceProfile || uploadProfile || recoveryProfile || artifactProfile,
      resourceConnection: resourceProfile)
    if (resourceProfile || artifactProfile) && [301,302,303,307,308].contains(status) {
      guard let location = headers["location"], !location.isEmpty, location.utf8.count <= 8192 else { throw Failure.resourcePolicy }
      throw Failure.resourceRedirect(location)
    }
    if recoveryProfile && [301,302,303,307,308].contains(status) {
      guard let location = headers["location"], !location.isEmpty, location.utf8.count <= 8192 else { throw Failure.uploadPolicy }
      throw Failure.recoveryRedirect(location)
    }
    if (uploadProfile || recoveryProfile) && (300...399).contains(status) { throw Failure.uploadPolicy }
    guard uploadProfile || recoveryProfile || status == 200 else {
      if resourceProfile { throw Failure.resourceStatus(status) }
      throw Failure.invalidResponse
    }
    guard !headers.keys.contains("content-encoding") || (recoveryProfile || artifactProfile) && headers["content-encoding"]?.lowercased() == "identity",
          !headers.keys.contains("location"),
          !headers.keys.contains("connection") || headers["connection"]?.lowercased() == "close" || headers["connection"]?.lowercased() == "keep-alive"
    else { throw resourceProfile ? Failure.resourcePolicy : Failure.invalidResponse }
    func complete(_ body: Data) throws -> PublishedHTTPResponse {
      // Classify rejection/absence only after all bounded framing and bytes are valid.
      if uploadProfile && status != 200 && status != 201 { throw Failure.uploadStatus(status) }
      if recoveryProfile && status != 200 && status != 404 { throw Failure.recoveryStatus(status) }
      return PublishedHTTPResponse(status: status, headers: headers, body: body)
    }
    let payload = wire.suffix(from: boundary.upperBound)
    let hasLength = headers["content-length"] != nil
    let chunked = headers["transfer-encoding"]?.lowercased() == "chunked"
    guard hasLength != chunked, headers["transfer-encoding"] == nil || chunked else { throw Failure.invalidResponse }
    if hasLength {
      let value = headers["content-length"]!
      guard !value.isEmpty, value.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }),
            let length = Int(value), length <= maximumBodyBytes, payload.count == length
      else { throw Failure.invalidResponse }
      return try complete(Data(payload))
    }
    let body = try decodeChunked(Data(payload), limit: maximumBodyBytes)
    return try complete(body)
  }

  static func parseHead(_ rawHead: Data, allowsRepeatedInformational: Bool, additionalSingular: Set<String> = [], resourceConnection: Bool = false) throws -> (Int, [String: String]) {
    guard rawHead.allSatisfy({ $0 >= 32 && $0 <= 126 || $0 == 13 || $0 == 10 }),
          let head = String(data: rawHead, encoding: .ascii) else { throw Failure.invalidResponse }
    let lines = head.components(separatedBy: "\r\n")
    guard let statusLine = lines.first, statusLine.hasPrefix("HTTP/1.1 "),
          statusLine.count >= 12, let status = Int(statusLine.dropFirst(9).prefix(3)),
          (statusLine.count == 12 || statusLine[statusLine.index(statusLine.startIndex, offsetBy: 12)] == " "),
          statusLine.dropFirst(12).allSatisfy({ $0 == " " || $0.isASCII && !$0.isNewline }),
          lines.dropFirst().allSatisfy({ !$0.isEmpty && !$0.hasPrefix(" ") && !$0.hasPrefix("\t") })
    else { throw Failure.invalidResponse }
    let singular = additionalSingular.union(["content-length", "transfer-encoding", "content-encoding", "location", "connection"])
    var headers: [String: String] = [:]
    var splitConnection = false
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { throw Failure.invalidResponse }
      let name = String(line[..<colon]).lowercased()
      let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
      // A CDN can split these two connection options across header lines.
      if resourceConnection, name == "connection", let prior = headers[name] {
        guard !splitConnection, Set([prior.lowercased(), value.lowercased()]) == ["close", "transfer-encoding"]
        else { throw Failure.invalidResponse }
        headers[name] = "close"
        splitConnection = true
        continue
      }
      guard !name.isEmpty, name.utf8.allSatisfy({ byte in
        (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57) || byte == 45
      }), (!headers.keys.contains(name) || allowsRepeatedInformational && !singular.contains(name)), !value.contains("\r"), !value.contains("\n")
      else { throw Failure.invalidResponse }
      // Resource headers never enter the SDK; repeated informational values have no authority.
      if headers[name] == nil { headers[name] = value }
    }
    if splitConnection && headers["transfer-encoding"]?.lowercased() != "chunked" { throw Failure.invalidResponse }
    return (status, headers)
  }

  private static func decodeChunked(_ payload: Data, limit: Int) throws -> Data {
    var cursor = payload.startIndex
    var body = Data()
    var overhead = 0
    let crlf = Data([13, 10])
    while true {
      guard let end = payload.range(of: crlf, in: cursor..<payload.endIndex)?.lowerBound,
            end - cursor <= 8 else { throw Failure.invalidResponse }
      let lengthText = payload[cursor..<end]
      guard !lengthText.isEmpty, lengthText.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 70) || ($0 >= 97 && $0 <= 102) }),
            let length = Int(String(decoding: lengthText, as: UTF8.self), radix: 16), length <= limit - body.count
      else { throw Failure.invalidResponse }
      overhead += end - cursor + 2
      cursor = end + 2
      guard overhead <= maximumFramingBytes else { throw Failure.tooLarge }
      if length == 0 {
        guard payload.distance(from: cursor, to: payload.endIndex) == 2,
              payload[cursor] == 13, payload[cursor + 1] == 10 else { throw Failure.invalidResponse }
        return body
      }
      guard length <= payload.distance(from: cursor, to: payload.endIndex) - 2,
            payload[cursor + length] == 13, payload[cursor + length + 1] == 10 else { throw Failure.invalidResponse }
      body.append(contentsOf: payload[cursor..<(cursor + length)])
      cursor += length + 2
      overhead += 2
      guard overhead <= maximumFramingBytes else { throw Failure.tooLarge }
    }
  }
}

/// Stores at most one bounded response while Network.framework delivers small reads.
final class PublishedHTTPResponseAccumulator {
  private var wire = Data()
  private let maximumBodyBytes: Int
  private let resourceProfile: Bool
  private let uploadProfile: Bool
  private let recoveryProfile: Bool
  private let artifactProfile: Bool

  init(maximumBodyBytes: Int, resourceProfile: Bool = false, uploadProfile: Bool = false,
       recoveryProfile: Bool = false, artifactProfile: Bool = false) throws {
    guard PublishedHTTPResponse.validLimit(maximumBodyBytes, resource: resourceProfile, upload: uploadProfile,
          recovery: recoveryProfile, artifact: artifactProfile) else {
      throw PublishedHTTPResponse.Failure.tooLarge
    }
    self.maximumBodyBytes = maximumBodyBytes
    self.resourceProfile = resourceProfile
    self.uploadProfile = uploadProfile
    self.recoveryProfile = recoveryProfile
    self.artifactProfile = artifactProfile
  }

  func append(_ chunk: Data) throws {
    let ceiling = maximumBodyBytes + PublishedHTTPResponse.maximumHeaderBytes + PublishedHTTPResponse.maximumFramingBytes
    guard chunk.count <= 8192, chunk.count <= ceiling - wire.count else { throw PublishedHTTPResponse.Failure.tooLarge }
    wire.append(chunk)
    let separator = Data([13, 10, 13, 10])
    if let boundary = wire.range(of: separator) {
      guard boundary.lowerBound <= PublishedHTTPResponse.maximumHeaderBytes else { throw PublishedHTTPResponse.Failure.tooLarge }
      if wire.count >= 12, let status = Int(String(decoding: wire[9..<12], as: UTF8.self)),
        ((resourceProfile || artifactProfile) && status != 200 || recoveryProfile && [301,302,303,307,308].contains(status)) {
        _ = try PublishedHTTPResponse.parse(wire, maximumBodyBytes: maximumBodyBytes, resourceProfile: resourceProfile, uploadProfile: uploadProfile, recoveryProfile: recoveryProfile, artifactProfile: artifactProfile)
      }
    } else if wire.count > PublishedHTTPResponse.maximumHeaderBytes + separator.count {
      throw PublishedHTTPResponse.Failure.tooLarge
    }
  }

  func discard() { wire.removeAll(keepingCapacity: false) }

  func finish() throws -> PublishedHTTPResponse {
    defer { discard() }
    return try PublishedHTTPResponse.parse(wire, maximumBodyBytes: maximumBodyBytes, resourceProfile: resourceProfile, uploadProfile: uploadProfile, recoveryProfile: recoveryProfile, artifactProfile: artifactProfile)
  }
}


/// A private sink for pinned HTTPS owners that stage files without buffering their bodies.
protocol PublishedHTTPFileSink: AnyObject {
  var idleSeconds: Int { get }
  func append(_ chunk: Data) throws
  func finish() throws -> URL
  func discard()
}

/// Independent byte-stream receiver. The decoder receives payload bytes, never a URL.
protocol PublishedHTTPStreamSink: AnyObject {
  var idleSeconds: Int { get }
  var maximumReadSize: Int { get }
  func append(_ chunk: Data) throws
  func finish() throws
  func resetResponse() throws
  func cancel()
}

/// The platform player can only read a bounded window of one immutable representation at a time.
struct MediaHTTPRange: Sendable {
  static let window = 256 * 1024
  private static let m4aPrefix = 4 * window

  static func initial(_ format: String) throws -> MediaHTTPRange {
    try MediaHTTPRange(start: 0, count: format == "m4a" ? m4aPrefix : window)
  }
  static let maximumIndex = 2 * 1024 * 1024
  static let maximumLength = 256 * 1024 * 1024
  static let maximumTransfer = 2 * maximumLength
  let start: Int
  let end: Int
  let previous: Response?

  init(start: Int, previous: Response? = nil, count: Int = Self.window, leadingEnd: Int? = nil) throws {
    guard (0..<Self.maximumLength).contains(start), (1...Self.maximumIndex).contains(count),
          count <= Self.window || (start >= Self.window && previous?.total == start + count) ||
          (start == 0 && previous == nil && count == Self.m4aPrefix) ||
          (start >= Self.window && previous?.bytes.count == start &&
            start + count <= (previous?.total ?? 0) && leadingEnd == start + count) else {
      throw PublishedHTTPResponse.Failure.tooLarge
    }
    self.start = start; end = min(start + count, Self.maximumLength) - 1
    self.previous = previous
  }

  var header: String {
    let condition = previous?.modified.map { "If-Range: \($0)\r\n" } ?? ""
    return "Range: bytes=\(start)-\(end)\r\n" + condition
  }

  struct Response: Sendable {
    let total: Int
    let tag: String?
    let bytes: Data
    let modified: String?
    var effectiveURL: String?
  }

  // RFC 9110 §§8.8.2.2, 13.1.5. A date must not replace a valid weak tag.
  // Use a conservative clock-skew allowance and accept only canonical IMF-fixdate.
  private static func strongDate(_ headers: [String: String]) -> String? {
    guard let modified = headers["last-modified"], let date = headers["date"],
          modified.utf8.count == 29, date.utf8.count == 29 else { return nil }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    formatter.isLenient = false
    guard let changed = formatter.date(from: modified), changed.timeIntervalSince1970 >= 0,
          let served = formatter.date(from: date), served.timeIntervalSince(changed) >= 60,
          formatter.string(from: changed) == modified, formatter.string(from: served) == date else { return nil }
    return modified
  }

  final class Sink: PublishedHTTPStreamSink, @unchecked Sendable {
    let idleSeconds = 5, maximumReadSize = 8 * 1024
    private let range: MediaHTTPRange
    private var previous: Response? { range.previous }
    private var head = Data(), payload = Data()
    private var expected: Int?, total = 0, tag: String?, modified: String?
    private(set) var response: Response?

    init(range: MediaHTTPRange) { self.range = range }

    func append(_ chunk: Data) throws {
      if expected == nil {
        head.append(chunk)
        let delimiter = Data([13, 10, 13, 10])
        guard let split = head.range(of: delimiter) else {
          guard head.count <= PublishedHTTPResponse.maximumHeaderBytes else { throw PublishedHTTPResponse.Failure.tooLarge }
          return
        }
        guard split.lowerBound <= PublishedHTTPResponse.maximumHeaderBytes else { throw PublishedHTTPResponse.Failure.tooLarge }
        let (status, headers) = try PublishedHTTPResponse.parseHead(head.prefix(upTo: split.lowerBound),
          allowsRepeatedInformational: true, additionalSingular: ["content-range", "etag", "date", "last-modified"])
        if [301, 302, 303, 307, 308].contains(status) {
          guard previous == nil, let location = headers["location"], !location.isEmpty, location.utf8.count <= 8192 else {
            throw PublishedHTTPResponse.Failure.resourcePolicy
          }
          throw PublishedHTTPResponse.Failure.resourceRedirect(location)
        }
        guard headers["location"] == nil, headers["transfer-encoding"] == nil,
              (headers["content-encoding"]?.lowercased() ?? "identity") == "identity",
              PublishedHTTPResponse.mediaConnectionCloses(headers["connection"]),
              let rawLength = headers["content-length"], let length = decimal(rawLength) else { throw PublishedHTTPResponse.Failure.invalidResponse }
        if status == 200, previous == nil, range.start == 0, headers["content-range"] == nil,
          (1...MediaHTTPRange.maximumLength).contains(length) { throw PublishedHTTPResponse.Failure.mediaRangesUnavailable }
        guard status == 206, let field = headers["content-range"], field.hasPrefix("bytes ") else {
          throw PublishedHTTPResponse.Failure.invalidResponse
        }
        let tag = headers["etag"]
        let parts = field.dropFirst(6).split(whereSeparator: { $0 == "-" || $0 == "/" })
        guard parts.count == 3, let start = decimal(parts[0]), let end = decimal(parts[1]), let total = decimal(parts[2]),
              field == "bytes \(parts[0])-\(parts[1])/\(parts[2])", start == range.start,
              total > start, total <= MediaHTTPRange.maximumLength, end == min(range.end, total - 1), length == end - start + 1,
              previous.map({ $0.total == total && $0.tag == tag }) ?? true else { throw PublishedHTTPResponse.Failure.invalidResponse }
        if (previous != nil || start == 0), tag == nil || tag?.range(of: #"^[A-Za-z0-9._-]{1,126}$"#, options: .regularExpression) != nil {
          modified = MediaHTTPRange.strongDate(headers)
        }
        guard previous == nil || previous?.modified == modified else { throw PublishedHTTPResponse.Failure.invalidResponse }
        expected = length; self.total = total; self.tag = tag
        payload = Data(head.suffix(from: split.upperBound)); head.removeAll()
      } else { payload.append(chunk) }
      guard payload.count <= (expected ?? 0) else { throw PublishedHTTPResponse.Failure.tooLarge }
    }

    private func decimal<S: StringProtocol>(_ value: S) -> Int? {
      guard (1...10).contains(value.utf8.count), value.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
      return Int(value)
    }

    func finish() throws {
      guard payload.count == expected else { throw PublishedHTTPResponse.Failure.invalidResponse }
      guard modified != nil || tag?.range(of: #"^"[!#-~]{1,126}"$"#, options: .regularExpression) != nil else {
        if range.start == 0, previous == nil { throw PublishedHTTPResponse.Failure.mediaRangesUnavailable }
        throw PublishedHTTPResponse.Failure.invalidResponse
      }
      response = Response(total: total, tag: tag, bytes: payload, modified: modified)
      payload.removeAll()
    }

    func resetResponse() throws { head.removeAll(); payload.removeAll(); expected = nil; modified = nil }
    func cancel() { head.removeAll(); payload.removeAll(); response = nil }
  }
}

/// Owned under the Resource bridge lock. Receipts are consumed once per feed and renderer.
struct ResourceFeedDirectories {
  private var receipts: [(generation: String, url: String, base: String, time: DispatchTime)] = []

  static func directory(_ url: String) -> String? {
    guard url.utf8.count <= 1024, url.range(of: #"^https://[A-Za-z0-9.-]+(?::443)?/[A-Za-z0-9._/-]*$"#, options:.regularExpression) != nil,
      url.range(of: #"(?i)token|secret|private|member|patreon|premium|signed|auth|passkey|access.key|[a-f0-9]{24}|[a-z0-9_-]{35}|/[.]{1,2}(/|$)"#, options:.regularExpression) == nil,
      let slash = url.lastIndex(of: "/") else { return nil }
    return String(url[...slash])
  }

  mutating func store(_ generation: String, url: String, base: String?, now: DispatchTime = .now()) {
    receipts.removeAll { $0.generation == generation && $0.url == url }
    guard let base else { return }
    if receipts.count == 4 { receipts.removeFirst() }
    receipts.append((generation, url, base, now))
  }

  mutating func take(_ generation: String, url: String, now: DispatchTime = .now()) -> String? {
    receipts.removeAll { now >= $0.time + .seconds(10) }
    guard let index = receipts.firstIndex(where: { $0.generation == generation && $0.url == url }) else { return nil }
    return receipts.remove(at: index).base
  }

  mutating func revoke(_ generation: String) {
    receipts.removeAll { $0.generation == generation }
  }
}
