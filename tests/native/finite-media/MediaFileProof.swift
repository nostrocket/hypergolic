import CoreGraphics
import Foundation

private final class Transfer: @unchecked Sendable {
  // The test drives the sink and callbacks synchronously on the calling thread.
  var active = true
  var received = -1
  var total = 0
}

@main
struct MediaFileProof {
  static let head = "HTTP/1.1 200 OK\r\n"
  static func response(_ raw: String) -> Data { Data((raw + "\r\n").utf8) }

  static func proveRanges() throws {
    let range = try MediaHTTPRange(start: 0)
    let m4a = try MediaHTTPRange.initial("m4a")
    precondition(m4a.end == 1_048_575)
    for format in ["mp3", "aac", "detect"] {
      let other = try MediaHTTPRange.initial(format)
      precondition(other.end == 262_143)
    }
    let head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\n"
    let matching = head + "ETag: \"episode-v1\"\r\nConnection: Upgrade, close\r\n"
    let first = MediaHTTPRange.Sink(range: range)
    try first.append(response(matching) + Data([1, 2, 3])); try first.finish()
    precondition(first.response?.total == 3 && first.response?.bytes == Data([1, 2, 3]))
    let sequential = "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n"
    let fallback = MediaHTTPRange.Sink(range: range)
    do {
      try fallback.append(response(sequential) + Data([1, 2, 3]))
      preconditionFailure("Sequential origin must select the file fallback")
    } catch PublishedHTTPResponse.Failure.mediaRangesUnavailable { precondition(fallback.response == nil) }
    let unquoted = head + "ETag: episode-v1\r\n"
    let noValidator = [head, head + "ETag:\r\n", head + "ETag: \"\"\r\n",
                       head + "ETag: W/\"episode-v1\"\r\n", unquoted]
    for probe in noValidator {
      let sink = MediaHTTPRange.Sink(range: range)
      do {
        try sink.append(response(probe) + Data([1, 2, 3])); try sink.finish()
        preconditionFailure("Initial range without a strong validator must restart as one whole file")
      } catch PublishedHTTPResponse.Failure.mediaRangesUnavailable { precondition(sink.response == nil) }
    }
    for probe in [unquoted.replacingOccurrences(of: "0-2/3", with: "1-2/3"),
                  unquoted.replacingOccurrences(of: "Length: 3", with: "Length: 2"),
                  unquoted.replacingOccurrences(of: "0-2/3", with: "0-3/4").replacingOccurrences(of: "Length: 3", with: "Length: 4"),
                  unquoted.replacingOccurrences(of: "0-2/3", with: "0-1/2").replacingOccurrences(of: "Length: 3", with: "Length: 2")] {
      let sink = MediaHTTPRange.Sink(range: range)
      do {
        try sink.append(response(probe) + Data([1, 2, 3])); try sink.finish()
        preconditionFailure("Invalid initial range accepted")
      } catch PublishedHTTPResponse.Failure.mediaRangesUnavailable { preconditionFailure("Malformed probe selected fallback") }
      catch { precondition(sink.response == nil) }
    }
    let invalid = [sequential, head, unquoted, head + "ETag: W/\"episode-v1\"\r\n", head + "ETag: \"episode-v2\"\r\n",
      matching.replacingOccurrences(of: "0-2/3", with: "1-2/3"), matching.replacingOccurrences(of: "0-2/3", with: "0-2/*"),
      matching.replacingOccurrences(of: "206", with: "200"), matching + "ETag: \"episode-v1\"\r\n", matching.replacingOccurrences(of: "Upgrade, close", with: "keep-alive, close")]
    for invalid in invalid {
      let sink = MediaHTTPRange.Sink(range: try MediaHTTPRange(start: 0, previous: first.response))
      do {
        try sink.append(response(invalid) + Data([1, 2, 3])); try sink.finish()
        preconditionFailure("Invalid range accepted")
      } catch PublishedHTTPResponse.Failure.mediaRangesUnavailable { preconditionFailure("Later range selected fallback") }
      catch { precondition(sink.response == nil) }
    }
  }

  static func proveConditionalRanges() throws {
    let modified = "Sun, 06 Nov 1994 08:49:37 GMT"
    let dates = "Date: Sun, 06 Nov 1994 08:50:37 GMT\r\nLast-Modified: \(modified)\r\n"
    let token = "ETag: unquoted-1\r\n"
    let probe = try MediaHTTPRange(start: 0)
    let prefix = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes "
    let small = prefix + "0-2/3\r\nContent-Length: 3\r\n"
    let tail = prefix + "262144-262146/262147\r\nContent-Length: 3\r\n"
    let bytes = Data([1, 2, 3])
    precondition(probe.header == "Range: bytes=0-262143\r\n")

    func reject(_ raw: String, _ range: MediaHTTPRange, fallback: Bool = false) throws {
      let sink = MediaHTTPRange.Sink(range: range)
      do {
        try sink.append(response(raw) + bytes)
        try sink.finish()
        preconditionFailure("Invalid conditional range accepted")
      } catch PublishedHTTPResponse.Failure.mediaRangesUnavailable {
        precondition(fallback)
      } catch PublishedHTTPResponse.Failure.invalidResponse {
        precondition(!fallback)
      } catch PublishedHTTPResponse.Failure.resourcePolicy {
        precondition(!fallback)
      }
      precondition(sink.response == nil)
    }

    for tag in ["", token, "ETag: \"strong-tag\"\r\n"] {
      let first = MediaHTTPRange.Sink(range: probe)
      try first.append(response(prefix + "0-262143/262147\r\nContent-Length: 262144\r\n" + dates + tag))
      for _ in 0..<32 { try first.append(Data(repeating: 42, count: 8192)) }
      try first.finish()
      guard let initial = first.response else { preconditionFailure("First window missing") }
      let range = try MediaHTTPRange(start: 262144, previous: initial)
      let condition = tag.contains("\"") ? "" : "If-Range: \(modified)\r\n"
      precondition(range.header == "Range: bytes=262144-524287\r\n" + condition)
      let last = MediaHTTPRange.Sink(range: range)
      try last.append(response(tail + tag + dates.replacingOccurrences(of: "08:50", with: "08:51")) + bytes)
      try last.finish()
      precondition(last.response?.bytes == bytes)
      try reject("HTTP/1.1 302 Found\r\nLocation: /changed\r\n", range)
      if condition.isEmpty { continue }
      for wrong in [tag, tag + dates.replacingOccurrences(of: "08:49:37", with: "08:49:36"),
                    tag + dates.replacingOccurrences(of: "08:50:37", with: "08:50:36"),
                    tag + dates + "Date: Sun, 06 Nov 1994 08:50:37 GMT\r\n",
                    tag + dates + "Last-Modified: \(modified)\r\n",
                    dates + "ETag: changed\r\n", dates + "ETag: \"strong-tag\"\r\n",
                    dates + (tag.isEmpty ? token : "")] {
        try reject(tail + wrong, range)
      }
      try reject("HTTP/1.1 200 OK\r\nContent-Length: 3\r\n" + dates + tag, range)
      try reject("HTTP/1.1 302 Found\r\nLocation: https://other.example.org/audio\r\n", range)
      try reject(tail.replacingOccurrences(of: "/262147", with: "/262148") + tag + dates, range)
    }

    try reject(tail + dates, MediaHTTPRange(start: 262144))
    for invalid in ["ETag: W/\"weak\"\r\n", "ETag: W/weak\r\n", "ETag: \"\"\r\n", "ETag:\r\n",
                    "ETag: \"unterminated\r\n", "ETag: multiple, tokens\r\n"] {
      try reject(small + dates + invalid, probe, fallback: true)
    }
    for invalid in ["Date: \(modified)\r\n", "Last-Modified: \(modified)\r\n",
                    dates.replacingOccurrences(of: "08:50:37", with: "08:50:36"),
                    dates.replacingOccurrences(of: "08:49:37", with: "08:51:37"),
                    dates.replacingOccurrences(of: "Sun", with: "Mon"),
                    dates.replacingOccurrences(of: "Nov", with: "nov"),
                    dates.replacingOccurrences(of: "06 Nov", with: "31 Nov"),
                    dates.replacingOccurrences(of: "GMT", with: "UTC")] {
      try reject(small + token + invalid, probe, fallback: true)
    }
  }

  static func proveAudioWindows() throws {
    let window = MediaHTTPRange.window, movie = 16 * window + 32, total = movie + 4 * window
    let overlap = 64 * 1024
    func word(_ value: Int) -> Data { withUnsafeBytes(of: UInt32(value).bigEndian) { Data($0) } }
    let type = word(16) + Data("ftypM4A ".utf8) + word(0)
    let padding = word(8) + Data("free".utf8)
    let sample = word(movie - 24) + Data("mdat".utf8)
    var prefix = type + padding + sample
    prefix.append(Data(repeating: 0, count: window - prefix.count))
    let extended = type + word(1) + Data("mdat".utf8) + word(0) + word(movie - 16)
    precondition(FiniteMP4.trailingIndex(in: extended, total: total) == movie)
    func reject(_ data: Data) {
      precondition(FiniteMP4.trailingIndex(in: data, total: total) == nil)
    }
    let mdat = Data("mdat".utf8)
    reject(type + padding + word(0) + mdat)
    reject(extended.dropLast())
    reject(type + word(1) + mdat + word(1) + word(32))
    reject(type + word(7) + mdat)
    reject(type + word(total) + mdat)
    reject(type + word(8) + Data("moov".utf8) + sample)
    reject(type + word(16) + Data("free".utf8) + sample)
    let modified = "Sun, 06 Nov 1994 08:49:37 GMT"
    let first = MediaHTTPRange.Response(total: total, tag: nil, bytes: prefix, modified: modified)
    var cache = ProgressiveAudioWindows(first: first, format: "m4a")
    let probe = movie - 48 * 1024
    precondition(cache.bytes(at: 0, wanted: total) == prefix && cache.bytes(at: probe, wanted: 1) == nil)
    let range = try cache.request(at: probe)
    precondition(range.header == "Range: bytes=\(movie - overlap)-\(total - 1)\r\nIf-Range: \(modified)\r\n")
    let count = total - range.start
    let head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes \(range.start)-\(range.end)/\(total)\r\nContent-Length: \(count)\r\n" +
               "Date: Sun, 06 Nov 1994 09:50:37 GMT\r\nLast-Modified: \(modified)\r\n"
    let sink = MediaHTTPRange.Sink(range: range)
    try sink.append(response(head))
    let body = Data((0..<count).map { UInt8(truncatingIfNeeded: $0) })
    for offset in stride(from: 0, to: count, by: 8192) {
      try sink.append(body.subdata(in: offset..<min(count, offset + 8192)))
    }
    try sink.finish()
    guard let tail = sink.response else { preconditionFailure("Missing index") }
    cache.store(tail, for: range)
    let middle = try cache.request(at: window + 1)
    precondition(middle.start == window && middle.end == 2 * window - 1)
    cache.store(first, for: middle)
    for at in [probe, total - 1, movie, movie + 512] {
      precondition(cache.bytes(at: at, wanted: total) == body.suffix(total - at))
    }
    precondition(cache.bytes(at: total, wanted: 1) == nil && cache.bytes(at: window, wanted: 4) == prefix.prefix(4))
    // Replacement requests revisit recent, validated bytes without another transfer.
    for number in 2...6 {
      let next = try cache.request(at: number * window)
      let bytes = Data(repeating: UInt8(number), count: window)
      cache.store(.init(total: total, tag: nil, bytes: bytes, modified: modified), for: next)
    }
    precondition(cache.bytes(at: window, wanted: 1) == nil)
    for number in 2...6 {
      precondition(cache.bytes(at: number * window + window - 1, wanted: 2) == Data([UInt8(number)]))
    }
    precondition(cache.bytes(at: 0, wanted: window) == prefix)
    precondition(cache.bytes(at: movie, wanted: 1) == body.subdata(in: overlap..<(overlap + 1)))
    let changed = MediaHTTPRange.Sink(range: range)
    do {
      try changed.append(response(head.replacingOccurrences(of: "08:49:37", with: "08:49:36")))
      preconditionFailure("A changed index was admitted")
    } catch PublishedHTTPResponse.Failure.invalidResponse { precondition(changed.response == nil) }

    var slow = ProgressiveAudioWindows(first: first, format: "m4a")
    let timedOut = try slow.request(at: probe)
    slow.connectionFailed(timedOut)
    let retry = try slow.request(at: probe)
    precondition(retry.start <= probe && retry.end >= probe && retry.end - retry.start + 1 == window)
    var other = ProgressiveAudioWindows(first: first, format: "mp3")
    let ordinary = try other.request(at: probe)
    precondition(ordinary.header == retry.header)
    let oversized = MediaHTTPRange.Response(total: movie + MediaHTTPRange.maximumIndex, tag: nil, bytes: prefix, modified: modified)
    var large = ProgressiveAudioWindows(first: oversized, format: "m4a")
    let bounded = try large.request(at: probe)
    precondition(bounded.header == ordinary.header)
    for size in [0, MediaHTTPRange.maximumIndex + 1, count - 1] {
      do {
        _ = try MediaHTTPRange(start: range.start, previous: first, count: size)
        preconditionFailure("Invalid index range admitted")
      } catch PublishedHTTPResponse.Failure.tooLarge {}
    }
    // Failed attempts count against the session budget, including the larger timed-out read.
    let remaining = (MediaHTTPRange.maximumTransfer - window - count - window) / window
    for _ in 0..<remaining { _ = try slow.request(at: probe) }
    do {
      _ = try slow.request(at: probe)
      preconditionFailure("Retry budget exceeded")
    } catch PublishedHTTPResponse.Failure.tooLarge {}
  }

  static func proveListeningCheckpoint(_ root: URL) throws {
    let directory = root.appendingPathComponent("swift-listening-checkpoint", isDirectory: true)
    let path = directory.appendingPathComponent("position")
    let files = FileManager.default
    let revision = String(repeating: "ad", count: 16)
    func record(user: String = "disposable-account", publisher: String = "test-publisher",
                app: String = "test-napplet", version: String = "signed-release", revision: String = revision) -> ListeningCheckpoint? {
      ListeningCheckpoint(directory: directory, user: user, publisher: publisher, app: app, version: version, revision: revision)
    }
    let now: UInt64 = 1_800_000_000_000
    let checkpoint = record()!
    let playing = ListeningCheckpoint.Point(index: 1, millis: 18_250)
    let pausedAfterRewind = ListeningCheckpoint.Point(index: 1, millis: 3_250)
    precondition(checkpoint.read(now: now) == nil)
    for invalid in ["", revision + "\n", revision.uppercased(), String(repeating: "ü", count: 16)] {
      precondition(record(revision: invalid) == nil)
    }
    try checkpoint.save(playing, now: now)
    let bytes = try Data(contentsOf: path)
    let resources = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
    precondition(resources.isExcludedFromBackup == true)
    precondition(bytes.count == 48)
    precondition(bytes.range(of: Data("disposable-account".utf8)) == nil && bytes.range(of: Data(revision.utf8)) == nil)
    // Cold open, then use the newest result even if the listener moved backward.
    precondition(record()?.read(now: now + 1) == playing)
    try checkpoint.save(pausedAfterRewind, now: now + 2)
    for other in [record(user: "other"), record(publisher: "other"), record(app: "other"),
                  record(version: "other"), record(revision: String(repeating: "0", count: 32))] {
      precondition(other?.read(now: now + 3) == nil)
      other?.clear(now: now + 3)
    }
    precondition(record()?.read(now: now + 3) == pausedAfterRewind)
    // End of the item or policy retirement clears only the matching scope.
    checkpoint.clear(now: now + 3)
    precondition(record()?.read(now: now + 3) == nil)
    let replay = ListeningCheckpoint.Point(index: 1, millis: 0)
    try checkpoint.save(replay, now: now)
    precondition(checkpoint.read(now: now + ListeningCheckpoint.ttlMillis - 1) == replay)
    precondition(checkpoint.read(now: now + ListeningCheckpoint.ttlMillis) == nil)
    precondition(!files.fileExists(atPath: path.path))

    try checkpoint.save(playing, now: now)
    precondition(checkpoint.read(now: now - 1) == nil)
    var invalidIndex = bytes
    invalidIndex[43] = 4
    var invalidPosition = bytes
    invalidPosition[44] = 3
    for invalid in [Data(), bytes.dropLast(), bytes + Data([0]), invalidIndex, invalidPosition] {
      try invalid.write(to: path)
      precondition(checkpoint.read(now: now + 1) == nil)
      precondition(!files.fileExists(atPath: path.path))
    }
    for invalid in [ListeningCheckpoint.Point(index: -1, millis: 0), .init(index: 0, millis: 43_200_001)] {
      do {
        try checkpoint.save(invalid, now: now)
        preconditionFailure("Invalid listening position was saved")
      } catch {
        precondition(!files.fileExists(atPath: path.path))
      }
    }
  }

  static func proveOfflineSaveRecords(_ root: URL) throws {
    let files = FileManager.default
    precondition(OfflineAudioFiles.usesOnlyWiFi(satisfied: true, wifi: true, cellular: false))
    precondition(!OfflineAudioFiles.usesOnlyWiFi(satisfied: true, wifi: false, cellular: true))
    precondition(!OfflineAudioFiles.usesOnlyWiFi(satisfied: true, wifi: true, cellular: true))
    precondition(!OfflineAudioFiles.usesOnlyWiFi(satisfied: false, wifi: true, cellular: false))
    let owner = OfflineAudioOwner(user: "account-a", publisher: "publisher", app: "napplet")
    let other = OfflineAudioOwner(user: "account-b", publisher: "publisher", app: "napplet")
    let scope = OfflineAudioScope(owner: owner, version: "v1", epoch: 3)
    let revision = String(repeating: "ab", count: 16)
    let scopeKey = OfflineAudioSaveRecord.scopeKey(scope, revision: revision)
    let otherKeys = [
      OfflineAudioSaveRecord.scopeKey(.init(owner: other, version: scope.version, epoch: scope.epoch), revision: revision),
      OfflineAudioSaveRecord.scopeKey(.init(owner: owner, version: "v2", epoch: scope.epoch), revision: revision),
      OfflineAudioSaveRecord.scopeKey(scope, revision: String(repeating: "00", count: 16))
    ]
    precondition(otherKeys.allSatisfy { $0 != scopeKey })
    // A receipt remains a lookup after a process change. It has no active lease.
    precondition(scopeKey == OfflineAudioSaveRecord.scopeKey(.init(owner: owner, version: "v1", epoch: 4), revision: revision))
    let authority = OfflineAudioSaveAuthority()
    precondition(!authority.accept("job-1", owner: owner))
    authority.setControls(true)
    precondition(authority.accept("job-1", owner: owner))
    precondition(authority.active("job-1") && !authority.accept("job-2", owner: other))
    authority.grantChanging(other, true)
    precondition(authority.active("job-1"))
    authority.grantChanging(owner, true)
    authority.grantChanging(owner, true)
    precondition(!authority.active("job-1") && !authority.stableGrant(owner))
    precondition(authority.withJob("job-1", { true }) == nil)
    authority.grantChanging(owner, false)
    precondition(!authority.accept("job-2", owner: owner))
    authority.grantChanging(owner, false)
    precondition(authority.stableGrant(owner) && authority.accept("job-2", owner: owner))
    authority.revokeAccount()
    precondition(!authority.active("job-2"))
    authority.setControls(false)
    authority.grantChanging(other, false)
    authority.setControls(true)
    precondition(authority.accept("job-3", owner: other))
    authority.release("job-1")
    precondition(authority.active("job-3"))
    precondition(authority.withJob("job-3", { true }) == true)
    authority.setControls(false)
    precondition(!authority.active("job-3"))
    authority.setControls(true)
    precondition(!authority.active("job-3"))

    let source = "https://example.test/private.mp3?secret=synthetic-membership-credential"
    let fileKey = OfflineAudioFiles.hash([owner.user, owner.publisher, owner.app, source])
    let directory = root.appendingPathComponent("swift-save-receipt", isDirectory: true)
    let path = directory.appendingPathComponent("status")
    let now: UInt64 = 1_800_000_000_000
    var record = OfflineAudioSaveRecord(scope: scopeKey, keys: [fileKey], wifi: true, created: now, state: .working)
    try record.save(at: path)
    let raw = try String(contentsOf: path, encoding: .utf8)
    let resources = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
    precondition(resources.isExcludedFromBackup == true && !raw.contains(source) && !raw.contains("synthetic-membership-credential"))
    let reopened = OfflineAudioSaveRecord.read(at: path, now: now + 1)
    precondition(reopened?.scope == scopeKey && reopened?.keys == [fileKey] && reopened?.wifi == true)
    precondition(reopened?.reconciledState(completed: 0) == .interrupted)
    precondition(reopened?.reconciledState(completed: 1) == .completed)
    precondition(OfflineAudioSaveRecord.read(at: path, now: now - 1) == nil)
    precondition(OfflineAudioSaveRecord.read(at: path, now: now + ListeningCheckpoint.ttlMillis) == nil)
    record.state = .cancelled
    try record.save(at: path)
    precondition(OfflineAudioSaveRecord.read(at: path, now: now)?.state == .cancelled)
    precondition(record.reconciledState(completed: 0) == .cancelled)
    precondition(record.reconciledState(completed: 1) == .cancelled)
    let keys = (0..<4).map { OfflineAudioFiles.hash([fileKey, String($0)]) }
    let queued = OfflineAudioSaveRecord(scope: scopeKey, keys: keys, wifi: true, created: now, state: .completed)
    let installed = keys.map { directory.appendingPathComponent($0).appendingPathExtension("m4a") }
    for mask in 0..<16 {
      for (index, file) in installed.enumerated() {
        if mask & (1 << index) != 0 { try Data([UInt8(index)]).write(to: file) }
        else if files.fileExists(atPath: file.path) { try files.removeItem(at: file) }
      }
      let exact = queued.installedFiles(in: directory)
      let firstMissing = (0..<keys.count).first { mask & (1 << $0) == 0 } ?? keys.count
      precondition(exact.savedMask == mask && exact.completed == firstMissing)
      precondition(queued.reconciledState(completed: exact.completed) == (mask == 15 ? .completed : .interrupted))
    }
    print("iOS offline receipt preserves all sixteen saved-file patterns after removal.")
    let malformed = OfflineAudioSaveRecord(scope: scopeKey, keys: [fileKey, fileKey], wifi: true, created: now, state: .working)
    try malformed.save(at: path)
    precondition(OfflineAudioSaveRecord.read(at: path, now: now) == nil)
    try Data(repeating: 0, count: 1025).write(to: path)
    precondition(OfflineAudioSaveRecord.read(at: path, now: now) == nil)
  }

  static func proveChapterSelection(_ root: URL) throws {
    for version in [3, 4] {
      let file = root.appendingPathComponent("valid-chapters-\(version)")
      let tag = try Data(contentsOf: file)
      let chapters = AudioChapters.parse(tag)
      precondition(chapters.endAt(position: 0, duration: 3) == 1.5)
      precondition(chapters.endAt(position: 1.499, duration: 3) == 1.5)
      precondition(chapters.endAt(position: 1.5, duration: 3) == 3)
      precondition(chapters.endAt(position: 1.5, duration: 2.999) == nil)
      precondition(chapters.endAt(position: 3, duration: 3) == nil)
      precondition(AudioChapters.read(file).endAt(position: 1, duration: 3) == 1.5)
      for i in 0..<tag.count {
        precondition(AudioChapters.parse(tag.prefix(i)).endAt(position: 0, duration: 3) == nil)
      }
    }
    for name in try FileManager.default.contentsOfDirectory(atPath: root.path) where name.hasPrefix("invalid-chapters-") {
      precondition(AudioChapters.read(root.appendingPathComponent(name)).endAt(position: 0, duration: 43_200) == nil, name)
    }
    print("iOS ID3 chapter selection, duration, truncation and malformed cases passed.")
  }

  static func main() throws {
    try proveChapterSelection(URL(fileURLWithPath: CommandLine.arguments[1]))
    precondition(ListeningHost.supports("space.hypergolic"))
    precondition(ListeningHost.supports("org.nostrocket.hypergolic.dev"))
    precondition(!ListeningHost.supports("space.hypergolic.other") && !ListeningHost.supports(nil))
    let padding = Data(repeating: 0, count: 16)
    precondition(MediaHTTPSFile.detectAudio(padding) == nil)
    precondition(MediaHTTPSFile.detectAudio(Data("ID3".utf8) + padding) == "mp3")
    precondition(MediaHTTPSFile.detectAudio(Data([255, 241]) + padding) == "aac")
    precondition(MediaHTTPSFile.detectAudio(Data("0000ftyp".utf8) + padding) == "m4a")
    let host = CGRect(x: 0, y: 0, width: 390, height: 808)
    let player = CGRect(x: 0, y: 678, width: 390, height: 130)
    let guest = Viewport.guestViewport(in: host, cards: [player])
    let home = CGRect(x: 28, y: guest.maxY - 52, width: 110, height: 48)
    let play = CGRect(x: 32, y: 756, width: 165, height: 48)
    precondition(guest.maxY == player.minY && !home.intersects(play))
    precondition(Viewport.guestViewport(in: host, cards: [.zero]) == host)
    precondition(Viewport.guestViewport(in: host, cards: []) == host)
    precondition(Viewport.guestViewport(in: host, cards: [player, host]).height == 0)
    try proveAudioWindows()
    try proveRanges()
    try proveConditionalRanges()
    let root = URL(fileURLWithPath: CommandLine.arguments[1])
    try proveListeningCheckpoint(root)
    try proveOfflineSaveRecords(root)
    let directory = root.appendingPathComponent("swift-sink")
    let destination = directory.appendingPathComponent("video.mp4")
    let fm = FileManager.default
    let fixtures = CommandLine.arguments.dropFirst(2).map { URL(fileURLWithPath: $0) }
    for url in fixtures {
      var windows = 0
      let valid = FiniteMP4.accepts(url) { windows += 1 }
      precondition(valid == url.lastPathComponent.hasPrefix("ok-"), url.lastPathComponent)
      if url.lastPathComponent.hasPrefix("audio-") {
        let audio = FiniteMP4.accepts(url, audioOnly: true, check: {})
        precondition(audio == url.lastPathComponent.hasPrefix("audio-ok-"), url.lastPathComponent)
      }
      if url.lastPathComponent == "audio-ok-chapters" {
        let staged = url.deletingLastPathComponent().appendingPathComponent("staged.m4a")
        try fm.copyItem(at: url, to: staged)
        precondition(FiniteMP4.accepts(staged, audioOnly: true, staging: true, check: {}))
        let bytes = try Data(contentsOf: staged)
        precondition(String(decoding: bytes, as: UTF8.self).components(separatedBy: "free").count == 3)
        precondition(FiniteMP4.accepts(staged, audioOnly: true, check: {}))
        let original = try Data(contentsOf: url)
        let whole = MediaHTTPRange.Response(total: original.count, tag: nil, bytes: original, modified: nil)
        let small = ProgressiveAudioWindows(first: whole, format: "m4a")
        precondition(small.bytes(at: 0, wanted: original.count) == bytes)
        let window = MediaHTTPRange.window
        let padding = 3 * window
        func word(_ n: Int) -> Data { withUnsafeBytes(of: UInt32(n).bigEndian) { Data($0) } }
        var leading = Data(original.prefix(20))
        leading.append(word(original.count - 34 + padding))
        leading.append(Data("moov".utf8))
        leading.append(word(padding))
        leading.append(Data("free".utf8))
        leading.append(Data(repeating: 0, count: padding - 8))
        leading.append(original.dropFirst(28))
        let first = MediaHTTPRange.Response(total: leading.count, tag: nil, bytes: leading.prefix(window), modified: nil)
        var large = ProgressiveAudioWindows(first: first, format: "m4a")
        precondition(large.needsPrefix && large.bytes(at: 0, wanted: 1) == nil)
        let range = try large.request(at: window)
        precondition(range.start == window && range.end == leading.count - 15)
        let body = leading.subdata(in: window..<(range.end + 1))
        large.store(.init(total: leading.count, tag: nil, bytes: body, modified: nil), for: range)
        precondition(!large.needsPrefix && !large.rejectedPrefix)
        precondition(large.bytes(at: padding + 28, wanted: bytes.count - 42) == bytes.subdata(in: 28..<(bytes.count - 14)))
        var bad = ProgressiveAudioWindows(first: first, format: "m4a")
        bad.store(.init(total: leading.count, tag: nil, bytes: body.dropLast(), modified: nil), for: range)
        precondition(bad.rejectedPrefix && bad.bytes(at: 0, wanted: 16) == nil)
        try fm.removeItem(at: staged)
      }
      if url.lastPathComponent == "ok-mdat-before-moov" { precondition(windows <= 3, "large mdat was not skipped") }
    }
    let invalid = [
      head, head + "Content-Length: 3\r\nContent-Length: 3\r\n",
      head + "Content-Length: 0\r\n", head + "Content-Length: 268435457\r\n",
      head + "Content-Length: +3\r\n", head + "Content-Length: 3,3\r\n",
      head + "Transfer-Encoding: chunked\r\n",
      head + "Content-Length: 3\r\nTransfer-Encoding: chunked\r\n",
      head + "Content-Length: 3\r\nContent-Encoding: gzip\r\n",
      head + "Content-Length: 3\r\nContent-Range: bytes 0-2/3\r\n",
      head + "Content-Length: 3\r\nConnection: keep-alive\r\n",
      head + "Content-Length: 3\r\nX-Invalid: \0\r\n",
      "HTTP/1.0 200 OK\r\nContent-Length: 3\r\n",
      "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\n",
      "HTTP/1.1 302 Found\r\nLocation: https://other.example.org/video.mp4\r\nLocation: /other\r\n"
    ]
    func make(_ state: Transfer = Transfer(), until deadline: DispatchTime = .now() + .seconds(300)) -> MediaHTTPSFile {
      MediaHTTPSFile(directory: directory, deadline: deadline, active: { state.active }) { n, total in
        precondition(n > state.received && total >= n)
        state.received = n; state.total = total
      }
    }
    func reject(_ sink: MediaHTTPSFile, _ consume: () throws -> Void) {
      do { try consume(); preconditionFailure("Invalid body accepted") }
      catch {}
      sink.discard()
      precondition(!fm.fileExists(atPath: destination.path), "failed transfer retained its file")
    }
    for headers in invalid {
      let sink = make()
      reject(sink) { try sink.append(response(headers)) }
    }
    for count in [2, 4] {
      let sink = make()
      reject(sink) {
        try sink.append(response(head + "Content-Length: 3\r\n"))
        try sink.append(Data(repeating: 0, count: count))
        _ = try sink.finish()
      }
    }
    let expired = make(until: .now() - .seconds(1))
    reject(expired) { try expired.append(response(head + "Content-Length: 3\r\n")) }
    do {
      _ = try expired.finish()
      preconditionFailure("Expired transfer reached file validation")
    } catch MediaHTTPSFile.Failure.cancelled {}
    let invalidFile = make()
    reject(invalidFile) {
      try invalidFile.append(response(head + "Content-Length: 3\r\n") + Data([0, 0, 0]))
      _ = try invalidFile.finish()
    }

    let redirect = make()
    do {
      try redirect.append(response("HTTP/1.1 302 Found\r\nLocation: /target\r\n"))
      preconditionFailure("Expected redirect")
    } catch PublishedHTTPResponse.Failure.resourceRedirect(let location) {
      precondition(location == "/target" && !fm.fileExists(atPath: destination.path))
    }
    let revoked = Transfer(), cancelled = make(revoked)
    reject(cancelled) {
      try cancelled.append(response(head + "Content-Length: 168532851\r\n"))
      try cancelled.append(Data(repeating: 0, count: 8192))
      revoked.active = false
      try cancelled.append(Data(repeating: 0, count: 8192))
    }
    precondition(revoked.received == 8192, "revoked copy wrote another chunk")

    try Data([1]).write(to: destination)
    let sibling = directory.appendingPathComponent("unrelated")
    try Data([2]).write(to: sibling)
    let state = Transfer(), sink = make(state)
    let headers = response(head + "Content-Length: 168532851\r\nContent-Encoding: identity\r\n")
    try sink.append(headers.dropLast(1))
    precondition(state.received == -1, "truncated header started a transfer")
    try sink.append(headers.suffix(1))
    let input = try FileHandle(forReadingFrom: root.appendingPathComponent("ok-mdat-before-moov"))
    defer { try? input.close() }
    while let chunk = try input.read(upToCount: 8192), !chunk.isEmpty { try sink.append(chunk) }
    let staged = try sink.finish()
    sink.discard()
    let size = try fm.attributesOfItem(atPath: staged.path)[.size] as? NSNumber
    precondition(staged == destination && size?.intValue == 168532851 && state.received == state.total)
    let unrelated = try Data(contentsOf: sibling)
    precondition(unrelated == Data([2]), "orphan cleanup changed a sibling")
    try fm.removeItem(at: staged)
    print("Swift bounded 161 MiB copy and file validation passed with malformed, expiry, cancellation and orphan cleanup cases.")
  }
}
