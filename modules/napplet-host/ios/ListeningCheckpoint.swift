import CryptoKit
import Foundation

/// One short-lived point. It contains no source URL, metadata, or playback permission.
/// The host orders reads, writes, and removals on one disk queue.
struct ListeningCheckpoint: Sendable {
  struct Point: Equatable, Sendable {
    let index: Int
    let millis: Int

    fileprivate var valid: Bool { (0..<4).contains(index) && (0...43_200_000).contains(millis) }
  }

  static let ttlMillis: UInt64 = 24 * 60 * 60 * 1000
  static var nowMillis: UInt64 { UInt64(max(0, Date().timeIntervalSince1970 * 1000)) }

  private let path: URL
  private let scope: Data

  static func validRevision(_ revision: String) -> Bool {
    revision.utf8.count == 32 && revision.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  init?(directory: URL, user: String, publisher: String, app: String, version: String, revision: String) {
    guard Self.validRevision(revision) else { return nil }
    var digest = SHA256()
    for field in [user, publisher, app, version, revision] {
      let bytes = Data(field.utf8)
      guard let length = UInt16(exactly: bytes.count) else { return nil }
      withUnsafeBytes(of: length.bigEndian) { digest.update(bufferPointer: $0) }
      digest.update(data: bytes)
    }
    scope = Data(digest.finalize())
    path = directory.appendingPathComponent("position")
  }

  func save(_ point: Point, now: UInt64) throws {
    guard point.valid else { throw CocoaError(.fileWriteUnknown) }
    var directory = path.deletingLastPathComponent()
    let files = FileManager.default
    try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    guard try files.attributesOfItem(atPath: directory.path)[.type] as? FileAttributeType == .typeDirectory else {
      throw CocoaError(.fileWriteUnknown)
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    var bytes = scope
    withUnsafeBytes(of: now.bigEndian) { bytes.append(contentsOf: $0) }
    withUnsafeBytes(of: UInt32(point.index).bigEndian) { bytes.append(contentsOf: $0) }
    withUnsafeBytes(of: UInt32(point.millis).bigEndian) { bytes.append(contentsOf: $0) }
    try bytes.write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  func read(now: UInt64) -> Point? {
    guard let file = try? FileHandle(forReadingFrom: path) else { return nil }
    defer { try? file.close() }
    let bytes: Data
    do { bytes = try file.read(upToCount: 49) ?? Data() } catch { return nil }
    if bytes.count == 48 {
      let saved = bytes[32..<40].withUnsafeBytes { $0.loadUnaligned(as: UInt64.self).bigEndian }
      let index = bytes[40..<44].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).bigEndian }
      let millis = bytes[44..<48].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).bigEndian }
      let point = Point(index: Int(index), millis: Int(millis))
      if saved <= now, now - saved < Self.ttlMillis, point.valid {
        return bytes.prefix(32) == scope ? point : nil
      }
    }
    try? FileManager.default.removeItem(at: path)
    return nil
  }

  func clear(now: UInt64) {
    if read(now: now) != nil { try? FileManager.default.removeItem(at: path) }
  }
}
