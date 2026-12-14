import Foundation
import Darwin

/// Sequentially owns one native response file. Only a validated closed file can leave this owner.
final class MediaHTTPSFile: PublishedHTTPFileSink {
  static let maximumBytes = 256 * 1024 * 1024
  static let totalSeconds = 300
  let idleSeconds = 10
  private static let headroomBytes = 128 * 1024 * 1024
  private static let separator = Data([13, 10, 13, 10])
  enum Failure: Error { case framing, cancelled, storage, invalidVideo }

  private let directory: URL
  private let deadline: DispatchTime
  private let active: @Sendable () -> Bool
  private let format: String?
  private let availableWhileLocked: Bool
  private let progress: @Sendable (Int, Int) -> Void
  private var head = Data()
  private var file: URL?
  private var output: FileHandle?
  private var length = 0, written = 0

  init(directory: URL, deadline: DispatchTime, active: @escaping @Sendable () -> Bool,
       format: String? = nil, availableWhileLocked: Bool = false, progress: @escaping @Sendable (Int, Int) -> Void) {
    self.directory = directory; self.deadline = deadline; self.active = active; self.progress = progress
    self.format = format; self.availableWhileLocked = availableWhileLocked
  }

  func check() throws {
    guard active(), DispatchTime.now() < deadline else { throw Failure.cancelled }
  }

  func append(_ chunk: Data) throws {
    try check()
    guard chunk.count <= 8192 else { throw Failure.framing }
    if length > 0 { try write(chunk); return }
    head.append(chunk)
    guard let boundary = head.range(of: Self.separator) else {
      guard head.count <= PublishedHTTPResponse.maximumHeaderBytes + 3 else { throw Failure.framing }
      return
    }
    guard boundary.lowerBound <= PublishedHTTPResponse.maximumHeaderBytes else { throw Failure.framing }
    let (status, headers) = try PublishedHTTPResponse.parseHead(head.prefix(upTo: boundary.lowerBound), allowsRepeatedInformational: true)
    if [301, 302, 303, 307, 308].contains(status) {
      guard let location = headers["location"], !location.isEmpty, location.utf8.count <= 8192 else { throw Failure.framing }
      throw PublishedHTTPResponse.Failure.resourceRedirect(location)
    }
    guard status == 200, headers["location"] == nil, headers["content-range"] == nil,
      headers["transfer-encoding"] == nil, PublishedHTTPResponse.mediaConnectionCloses(headers["connection"]),
      headers["content-encoding"].map({ $0.lowercased() == "identity" }) ?? true,
      let rawLength = headers["content-length"], rawLength.utf8.allSatisfy({ (48...57).contains($0) }),
      let count = Int(rawLength), (1...Self.maximumBytes).contains(count),
      head.distance(from: boundary.upperBound, to: head.endIndex) <= count else { throw Failure.framing }
    try open(count)
    length = count
    progress(0, length)
    defer { head.removeAll(keepingCapacity: false) }
    try write(head.suffix(from: boundary.upperBound))
  }

  private func open(_ length: Int) throws {
    let fm = FileManager.default
    if !fm.fileExists(atPath: directory.path) {
      try fm.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    }
    guard try fm.attributesOfItem(atPath: directory.path)[.type] as? FileAttributeType == .typeDirectory else {
      throw Failure.storage
    }
    let name = format.map { "audio.\($0)" } ?? "video.mp4"
    let url = directory.appendingPathComponent(name)
    guard Darwin.unlink(url.path) == 0 || errno == ENOENT,
          let free = try fm.attributesOfFileSystem(forPath: directory.path)[.systemFreeSize] as? NSNumber,
          free.int64Value >= Int64(length + Self.headroomBytes) else { throw Failure.storage }
    try check()
    let fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
    guard fd >= 0 else { throw Failure.storage }
    file = url
    output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
#if os(iOS)
    let protection = availableWhileLocked ? FileProtectionType.completeUntilFirstUserAuthentication : .complete
    try fm.setAttributes([.protectionKey: protection], ofItemAtPath: url.path)
#endif
  }

  private func write(_ chunk: Data) throws {
    guard let output, chunk.count <= length - written else { throw Failure.framing }
    guard !chunk.isEmpty else { return }
    try check()
    try output.write(contentsOf: chunk)
    try check()
    written += chunk.count
    progress(written, length)
  }

  func finish() throws -> URL {
    try check()
    guard length > 0, written == length, let file, let output else { throw Failure.framing }
    try output.close()
    self.output = nil
    var result = file
    if let format {
      let input = try FileHandle(forReadingFrom: file)
      defer { try? input.close() }
      guard let bytes = try input.read(upToCount: 16),
            let kind = format == "detect" ? Self.detectAudio(bytes) : format,
            Self.validAudioPrefix(bytes, format: kind) else { throw Failure.invalidVideo }
      if kind == "m4a", !FiniteMP4.accepts(file, audioOnly: true, staging: true, check: check) { throw Failure.invalidVideo }
      if format == "detect" {
        result = file.deletingPathExtension().appendingPathExtension(kind)
        try check()
        try FileManager.default.moveItem(at: file, to: result)
        self.file = result
      }
    } else if !FiniteMP4.accepts(file, check: check) { throw Failure.invalidVideo }
    try check()
    self.file = nil
    return result
  }

  static func detectAudio(_ bytes: Data) -> String? {
    ["m4a", "aac", "mp3"].first { validAudioPrefix(bytes, format: $0) }
  }

  static func validAudioPrefix(_ bytes: Data, format: String) -> Bool {
    guard bytes.count >= 16 else { return false }
    let first = bytes[0], second = bytes[1]
    switch format {
    case "mp3": return bytes.starts(with: [73, 68, 51]) || first == 255 && second & 224 == 224 && second & 6 != 0
    case "m4a": return bytes[4..<8].elementsEqual("ftyp".utf8)
    case "aac": return first == 255 && second & 246 == 240
    default: return false
    }
  }

  func discard() {
    try? output?.close()
    output = nil
    if let file { try? FileManager.default.removeItem(at: file) }
    file = nil
    head.removeAll(keepingCapacity: false)
    length = 0; written = 0
  }

  deinit { discard() }
}

/// Owned by a single progressive player on its loader queue. Only completed,
/// validated responses enter the cache. Discard all windows on close.
struct ProgressiveAudioWindows {
  let first: MediaHTTPRange.Response
  private var prefix: Data?
  private var movieEnd: Int?
  var needsPrefix: Bool { movieEnd != nil && prefix == nil }
  private(set) var rejectedPrefix = false
  private var indexStart: Int?
  private var index: Data?
  // AVFoundation can revisit recent audio while replacing a loading request.
  private var recent: [(start: Int, bytes: Data)] = []
  private var charged: Int

  init(first: MediaHTTPRange.Response, format: String) {
    self.first = first
    charged = first.bytes.count
    if format == "m4a", let end = FiniteMP4.leadingMovie(in: first.bytes, total: first.total),
       end <= first.bytes.count + MediaHTTPRange.maximumIndex {
      if end > first.bytes.count { movieEnd = end }
      else {
        prefix = FiniteMP4.audioPrefix(first.bytes, movieEnd: end)
        rejectedPrefix = prefix == nil
      }
    }
    if format == "m4a", let end = FiniteMP4.trailingIndex(in: first.bytes, total: first.total) {
      // A decoder may probe just before the first index box.
      let start = max(first.bytes.count, end - 64 * 1024)
      if first.total - start <= MediaHTTPRange.maximumIndex { indexStart = start }
    }
  }

  func bytes(at offset: Int, wanted: Int) -> Data? {
    guard !needsPrefix, !rejectedPrefix else { return nil }
    let bytes: Data, from: Int
    if let prefix, offset < prefix.count {
      bytes = prefix; from = offset
    } else if offset < first.bytes.count {
      bytes = first.bytes; from = offset
    } else if let indexStart, offset >= indexStart, let index {
      bytes = index; from = offset - indexStart
    } else if let current = recent.last(where: { offset >= $0.start && offset - $0.start < $0.bytes.count }) {
      bytes = current.bytes; from = offset - current.start
    } else { return nil }
    guard from >= 0, from < bytes.count, wanted > 0 else { return nil }
    return bytes.subdata(in: from..<(from + min(wanted, bytes.count - from)))
  }

  mutating func request(at offset: Int) throws -> MediaHTTPRange {
    guard (first.bytes.count..<first.total).contains(offset) else { throw PublishedHTTPResponse.Failure.invalidResponse }
    let start: Int, count: Int
    if let movieEnd, needsPrefix {
      start = first.bytes.count
      count = movieEnd - start
    } else if let indexStart, offset >= indexStart {
      start = indexStart
      count = first.total - start
    } else {
      start = offset / MediaHTTPRange.window * MediaHTTPRange.window
      count = min(MediaHTTPRange.window, (indexStart ?? first.total) - start)
    }
    charged += count
    guard charged <= MediaHTTPRange.maximumTransfer else { throw PublishedHTTPResponse.Failure.tooLarge }
    return try MediaHTTPRange(start: start, previous: first, count: count, leadingEnd: movieEnd)
  }

  mutating func store(_ response: MediaHTTPRange.Response, for range: MediaHTTPRange) {
    if let end = movieEnd, needsPrefix, range.start == first.bytes.count {
      prefix = FiniteMP4.audioPrefix(first.bytes + response.bytes, movieEnd: end)
      movieEnd = nil
      rejectedPrefix = prefix == nil
      return
    }
    if range.start == indexStart { index = response.bytes }
    else {
      recent.removeAll { $0.start == range.start }
      if recent.count == 5 { recent.removeFirst() }
      recent.append((range.start, response.bytes))
    }
  }

  mutating func connectionFailed(_ range: MediaHTTPRange) {
    if range.start == indexStart { indexStart = nil }
    // The leading movie is mandatory once selected. Retry the exact extent.
  }
}
