import Foundation

/// Text supplied by the napplet. Source approval and playback use separate trusted fields.
struct NativeMediaMetadata {
  private var fields: [String: String] = [:]

  init(_ initial: Any?) { merge(initial) }

  mutating func merge(_ update: Any?) {
    guard let update = update as? [String: Any] else { return }
    for key in ["title", "artist", "album"] {
      guard let value = update[key] as? String, value.utf8.count <= 256,
            value.rangeOfCharacter(from: .controlCharacters) == nil else { continue }
      fields[key] = value
    }
  }

  var title: String { fields["title"] ?? "" }
  var artist: String { fields["artist"] ?? fields["album"] ?? "" }

  var displayText: String {
    ["title", "artist", "album"].compactMap { fields[$0] }.filter {
      !$0.trimmingCharacters(in: .whitespaces).isEmpty
    }.joined(separator: " · ")
  }
}
