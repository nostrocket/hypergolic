import Foundation

/// Grants are written only from native signer review and never enter an app backup.
enum ConversationTrust {
  private static let lock = NSLock()
  private static func file(_ user: String) throws -> URL {
    guard user.utf8.count == 64, user.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { throw CocoaError(.fileReadCorruptFile) }
    var dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("ConversationTrust", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try dir.setResourceValues(values)
    return dir.appendingPathComponent(user)
  }
  private static func rows(_ file: URL) throws -> [String] {
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 1_048_576,
      let rows = try JSONSerialization.jsonObject(with: Data(contentsOf:file)) as? [String], rows.count <= 128 else { throw CocoaError(.fileReadCorruptFile) }
    return rows
  }
  private static func save(_ rows: [String], _ file: URL) throws {
    let data = try JSONSerialization.data(withJSONObject: rows)
    guard data.count <= 1_048_576 else { throw CocoaError(.fileWriteOutOfSpace) }
    try data.write(to: file, options: [.atomic, .completeFileProtection])
  }
  private static func fields(_ scope: String) throws -> [Any] {
    guard let values = try JSONSerialization.jsonObject(with: Data(scope.utf8)) as? [Any], values.count == 8 else { throw CocoaError(.fileReadCorruptFile) }
    return values
  }
  static func has(_ scope: String) -> Bool {
    lock.withLock {
      guard let user = try? fields(scope)[0] as? String else { return false }
      return (try? rows(file(user)).contains(scope)) == true
    }
  }
  static func grant(_ scope: String) -> Bool {
    lock.withLock {
      do {
        guard let user = try fields(scope)[0] as? String else { return false }
        let url = try file(user)
        var items = try rows(url)
        if items.contains(scope) { return true }
        guard items.count < 128 else { return false }
        items.append(scope); try save(items,url); return true
      } catch { return false }
    }
  }
  static func list(_ user: String) throws -> String {
    try lock.withLock {
      let result: [[String:Any]] = try rows(file(user)).map { scope in
        let f = try fields(scope)
        guard f[0] as? String == user else { throw CocoaError(.fileReadCorruptFile) }
        return ["id":scope,"publisher":f[1],"appId":f[2],"version":f[3],"room":f[5],"kind":f[6],"group":f[7]]
      }
      return String(decoding:try JSONSerialization.data(withJSONObject:result),as:UTF8.self)
    }
  }
  static func revoke(_ user: String, _ id: String) throws {
    try lock.withLock {
      let url = try file(user), items = try rows(url)
      if items.contains(id) { try save(items.filter { $0 != id },url) }
    }
  }
  static func clear(_ user: String) throws {
    try lock.withLock {
      let url = try file(user)
      if FileManager.default.fileExists(atPath:url.path) { try FileManager.default.removeItem(at:url) }
    }
  }
}
