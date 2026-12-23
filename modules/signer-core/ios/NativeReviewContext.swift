import Foundation

/// What the shell adds to a native review: names, a list comparison, decoded text. It can never replace the
/// native summary of the event. A confirmation it asks for keeps native approval off until the user accepts.
struct NativeReviewContext: Decodable, Sendable {
  struct Note: Decodable, Sendable { let label: String, text: String, exact: Bool? }
  struct Confirmation: Decodable, Sendable { let title: String, detail: String, label: String }
  private static let maximumCharacters = 1024 * 1024
  let napplet: String
  let account: String?
  let action: String
  let notes: [Note]
  let details: [Note]
  let confirmation: Confirmation?

  /// Nil means the shell already showed its own review. Anything unreadable refuses the signature.
  static func capture(_ raw: String?) throws -> NativeReviewContext? {
    guard let raw else { return nil }
    guard raw.utf16.count <= maximumCharacters else { throw SignerFailure.invalidInput }
    do { return try JSONDecoder().decode(Self.self, from: Data(raw.utf8)) } catch { throw SignerFailure.invalidInput }
  }
}
