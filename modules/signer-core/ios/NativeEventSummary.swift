import Foundation

/// A plain account of one event, read from the event itself. No word of it comes from JavaScript.
/// tests/native/event-summary holds this to the same words as src/security/event-summary.ts.
struct NativeEventSummary: Sendable {
  struct Row: Equatable, Sendable { let label: String, text: String }
  let action: String
  /// What the event acts on, then its readable content.
  let rows: [Row]

  init(kind: UInt64, content: String, tags: [[String]]) {
    action = Self.action(kind, content, tags)
    rows = Self.subjects(kind, tags) + (Self.content(kind, content).map { [$0] } ?? [])
  }

  private static func action(_ kind: UInt64, _ content: String, _ tags: [[String]]) -> String {
    if kind == 7 {
      return content.isEmpty || same(content, "+") ? "Like a post" : same(content, "-") ? "Dislike a post" : "React to a post"
    }
    if kind == 1, parent(tags) != nil { return "Reply to a note" }
    return switch kind {
    case 0: "Update your public profile"
    case 1: "Publish a note"
    case 3: "Replace your follow list"
    case 4: "Send a private message"
    case 5: "Ask relays to delete posts"
    case 6: "Repost a note"
    case 8: "Award a badge"
    case 9: "Send a group message"
    case 11: "Start a thread"
    case 16: "Repost"
    case 17: "React to a website"
    case 20: "Publish a photo"
    case 21: "Publish a video"
    case 22: "Publish a short video"
    case 40: "Create a public channel"
    case 41: "Update a public channel"
    case 42: "Send a channel message"
    case 62: "Ask relays to delete everything you have published"
    case 78: "Save app data"
    case 1018: "Vote in a poll"
    case 1063: "Share a file"
    case 1068: "Publish a poll"
    case 1111: "Comment"
    case 1222: "Publish a voice message"
    case 1244: "Reply with a voice message"
    case 1311: "Send a live chat message"
    case 1337: "Share a code snippet"
    case 1984: "Report a post or account"
    case 1985: "Label a post or account"
    case 9000: "Add someone to a group"
    case 9001: "Remove someone from a group"
    case 9002: "Edit a group"
    case 9005: "Delete a group message"
    case 9007: "Create a group"
    case 9008: "Delete a group"
    case 9009: "Create a group invitation"
    case 9021: "Ask to join a group"
    case 9022: "Leave a group"
    case 9041: "Publish a zap goal"
    case 9802: "Publish a highlight"
    case 10000: "Replace your mute list"
    case 10001: "Replace your pinned notes"
    case 10002: "Replace your public relay list"
    case 10003: "Replace your bookmarks"
    case 10004: "Replace your communities list"
    case 10005: "Replace your public chats list"
    case 10006: "Replace your blocked relays"
    case 10007: "Replace your search relays"
    case 10009: "Replace your groups list"
    case 10015: "Replace your interests"
    case 10030: "Replace your emoji list"
    case 10050: "Replace your message relays"
    case 10063: "Replace your media servers"
    case 24242: "Authorise a file upload"
    case 30000: "Save a follow set"
    case 30002: "Save a relay set"
    case 30003: "Save a bookmark set"
    case 30004: "Save a curated list"
    case 30008: "Replace your profile badges"
    case 30009: "Save a badge"
    case 30017: "Save a shop"
    case 30018: "Save a product"
    case 30023: "Publish an article"
    case 30024: "Save a draft article"
    case 30030: "Save an emoji set"
    case 30078: "Save app data"
    case 30267: "Save a list of apps"
    case 30311: "Publish a live event"
    case 30315: "Update your status"
    case 30402: "Publish a listing"
    case 30818: "Publish a wiki article"
    case 31922: "Publish a calendar event"
    case 31923: "Publish a calendar event"
    case 31924: "Save a calendar"
    case 31925: "Answer a calendar invitation"
    case 31989: "Recommend an app"
    case 35129: "Publish a napplet"
    case 34550: "Save a community"
    case 39089: "Save a starter pack"
    case 39701: "Save a web bookmark"
    default: "Unrecognised action (kind \(kind))"
    }
  }
  private static func content(_ kind: UInt64, _ content: String) -> Row? {
    if content.isEmpty || kind == 7 && (same(content, "+") || same(content, "-")) { return nil }
    if [0, 4, 10003].contains(kind) { return Row(label: "Content", text: "Encoded. The exact event shows it in full.") }
    return Row(label: kind == 7 ? "Reaction" : "Content", text: content)
  }
  private static func subjects(_ kind: UInt64, _ tags: [[String]]) -> [Row] {
    func row(_ label: String, _ values: [String]) -> [Row] {
      values.isEmpty ? [] : [Row(label: label, text: values.joined(separator: "\n"))]
    }
    return switch kind {
    case 1: row("In reply to", parent(tags).map { [$0] } ?? [])
    case 5: row("To delete", values(tags, ["e", "a"]))
    // NIP-25: when a reaction names several, the last one is its target.
    case 6, 7, 16: row("Post", values(tags, ["e", "a"]).suffix(1)) + row("Author", values(tags, ["p"]).suffix(1))
    case 17: row("Website", Array(values(tags, ["i", "r"]).prefix(1)))
    case 62: row("Relays", values(tags, ["relay"]))
    case 1111: row("Commenting on", Array(values(tags, ["e", "a", "i"]).prefix(1)))
    case 1984: row("Post", values(tags, ["e"])) + row("Account", values(tags, ["p"]))
    case 9000, 9001: row("Account", values(tags, ["p"]))
    default: []
    }
  }
  /// Swift compares canonically equivalent text as equal. An event is its exact bytes.
  private static func same(_ left: String, _ right: String) -> Bool { left.utf8.elementsEqual(right.utf8) }
  private static func at(_ tag: [String], _ index: Int) -> String { index < tag.count ? tag[index] : "" }
  private static func values(_ tags: [[String]], _ names: [String]) -> [String] {
    tags.filter { tag in names.contains { same($0, at(tag, 0)) } && !at(tag, 1).isEmpty }.map { at($0, 1) }
  }
  private static func parent(_ tags: [[String]]) -> String? {
    let posts = tags.filter { same(at($0, 0), "e") && !at($0, 1).isEmpty && !same(at($0, 3), "mention") }
    return (posts.first { same(at($0, 3), "reply") } ?? posts.first { same(at($0, 3), "root") } ?? posts.last).map { at($0, 1) }
  }

  /// NIP-19 public key text, as the rest of the app shows an account.
  static func npub(_ pubkey: String) -> String {
    let alphabet = Array("qpzry9x8gf2tvdw0s3jn54khce6mua7l")
    var data: [UInt32] = [], pending: UInt32 = 0, bits = 0
    for digit in pubkey {
      pending = pending << 4 | UInt32(digit.hexDigitValue ?? 0); bits += 4
      if bits >= 5 { bits -= 5; data.append(pending >> bits & 31); pending &= (1 << bits) - 1 }
    }
    if bits > 0 { data.append(pending << (5 - bits) & 31) }
    let checksum = ([3, 3, 3, 3, 0, 14, 16, 21, 2] + data + [0, 0, 0, 0, 0, 0]).reduce(1, step) ^ 1
    data += (0..<6).map { checksum >> (5 * (5 - $0)) & 31 }
    return "npub1" + String(data.map { alphabet[Int($0)] })
  }
  private static func step(_ checksum: UInt32, _ value: UInt32) -> UInt32 {
    let generator: [UInt32] = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
    let shifted = (checksum & 0x1ffffff) << 5 ^ value
    return generator.enumerated().reduce(shifted) { (checksum >> UInt32(25 + $1.offset)) & 1 == 1 ? $0 ^ $1.element : $0 }
  }
}
