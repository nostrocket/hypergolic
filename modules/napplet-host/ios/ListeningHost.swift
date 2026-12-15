import Foundation

/// Host eligibility only. Media grants and user approval are checked separately.
enum ListeningHost {
  static var supported: Bool { supports(Bundle.main.bundleIdentifier) }

  static func supports(_ identifier: String?) -> Bool {
    identifier == "space.hypergolic" || identifier == "org.nostrocket.hypergolic.dev"
  }
}
