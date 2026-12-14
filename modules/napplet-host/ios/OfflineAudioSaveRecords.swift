import CryptoKit
import Foundation

struct OfflineAudioOwner: Hashable, Sendable {
  let user, publisher, app: String
}

struct OfflineAudioScope: Equatable, Sendable {
  let owner: OfflineAudioOwner
  let version: String
  let epoch: UInt64
}

/// Can be revoked or frozen synchronously from the shell, without waiting for a
/// view or a worker callback. The account lock is outside this lock when needed.
final class OfflineAudioSaveAuthority: @unchecked Sendable {
  static let shared = OfflineAudioSaveAuthority()

  private let lock = NSLock()
  private var controlsAvailable = false
  private var changing: [OfflineAudioOwner: Int] = [:]
  private var job: (id: String, owner: OfflineAudioOwner)?

  func setControls(_ value: Bool) {
    lock.withLock {
      controlsAvailable = value
      if !value { job = nil }
    }
  }

  func grantChanging(_ owner: OfflineAudioOwner, _ applying: Bool) {
    lock.withLock {
      if applying {
        changing[owner, default: 0] += 1
        if job?.owner == owner { job = nil }
      } else if let count = changing[owner] {
        changing[owner] = count == 1 ? nil : count - 1
      }
    }
  }

  func stableGrant(_ owner: OfflineAudioOwner) -> Bool { lock.withLock { changing[owner] == nil } }

  func accept(_ id: String, owner: OfflineAudioOwner) -> Bool {
    lock.withLock {
      guard controlsAvailable, changing[owner] == nil, job == nil else { return false }
      job = (id, owner)
      return true
    }
  }

  func revokeAccount() { lock.withLock { job = nil } }

  func release(_ id: String) {
    lock.withLock { if job?.id == id { job = nil } }
  }

  func active(_ id: String) -> Bool { lock.withLock { job?.id == id } }

  func withJob<T>(_ id: String, _ effect: () throws -> T) rethrows -> T? {
    try lock.withLock {
      guard job?.id == id else { return nil }
      return try effect()
    }
  }
}

enum OfflineAudioFiles {
  static func usesOnlyWiFi(satisfied: Bool, wifi: Bool, cellular: Bool) -> Bool {
    satisfied && wifi && !cellular
  }

  static func hash(_ fields: [String]) -> String {
    var hash = SHA256()
    for field in fields {
      let bytes = Data(field.utf8)
      withUnsafeBytes(of: UInt32(bytes.count).bigEndian) { hash.update(bufferPointer: $0) }
      hash.update(data: bytes)
    }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }

  static var base: URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
  }

  static func key(_ owner: OfflineAudioOwner, _ url: String) -> URL? {
    let name = hash([owner.user, owner.publisher, owner.app, url])
    return base?.appendingPathComponent("offline-media-v1", isDirectory: true).appendingPathComponent(name)
  }

  static func saved(_ key: URL) -> URL? {
    ["mp3", "m4a", "aac"].map { key.appendingPathExtension($0) }.first {
      (try? FileManager.default.attributesOfItem(atPath: $0.path)[.type] as? FileAttributeType) == .typeRegular
    }
  }

  static func privateDirectory(_ directory: URL) throws {
    var directory = directory
    let files = FileManager.default
    try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    guard try files.attributesOfItem(atPath: directory.path)[.type] as? FileAttributeType == .typeDirectory else {
      throw CocoaError(.fileWriteUnknown)
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
  }

  static func install(_ staged: URL, key: URL) throws -> URL {
    let files = FileManager.default
    let directory = key.deletingLastPathComponent()
    try privateDirectory(directory)
    let copies = try files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey])
    let used = try (copies + [staged]).reduce(0) { total, file in
      guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw CocoaError(.fileWriteUnknown) }
      return total + size
    }
    guard used <= 1024 * 1024 * 1024 else { throw CocoaError(.fileWriteOutOfSpace) }
    let target = key.appendingPathExtension(staged.pathExtension)
    try files.moveItem(at: staged, to: target)
    return target
  }
}

/// The one receipt holds no source URLs or executable plan. It allows a later
/// guest to reconcile installed copies, even if the process died during a move.
struct OfflineAudioSaveRecord: Codable, Sendable {
  enum State: String, Codable, Sendable { case working, interrupted, completed, cancelled }
  let scope: String
  let keys: [String]
  let wifi: Bool
  let created: UInt64
  var state: State

  func reconciledState(completed: Int) -> State {
    if state == .cancelled { return .cancelled }
    return completed == keys.count ? .completed : .interrupted
  }

  func installedFiles(in directory: URL) -> (completed: Int, savedMask: Int) {
    var completed = 0
    var mask = 0
    for (index, key) in keys.enumerated() {
      guard OfflineAudioFiles.saved(directory.appendingPathComponent(key)) != nil else { continue }
      mask |= 1 << index
      if index == completed { completed += 1 }
    }
    return (completed, mask)
  }

  static func scopeKey(_ scope: OfflineAudioScope, revision: String) -> String {
    let owner = scope.owner
    return OfflineAudioFiles.hash([owner.user, owner.publisher, owner.app, scope.version, revision])
  }

  static func read(at path: URL, now: UInt64) -> Self? {
    guard let file = try? FileHandle(forReadingFrom: path) else { return nil }
    defer { try? file.close() }
    func hash(_ value: String) -> Bool {
      value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    guard let data = try? file.read(upToCount: 1025), data.count <= 1024,
          let record = try? JSONDecoder().decode(Self.self, from: data),
          now >= record.created, now - record.created < ListeningCheckpoint.ttlMillis, hash(record.scope),
          (1...4).contains(record.keys.count), Set(record.keys).count == record.keys.count,
          record.keys.allSatisfy(hash) else { return nil }
    return record
  }

  func save(at path: URL) throws {
    try OfflineAudioFiles.privateDirectory(path.deletingLastPathComponent())
    try JSONEncoder().encode(self).write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}
