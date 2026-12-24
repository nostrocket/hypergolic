/// Generated from config/capabilities.json by scripts/generate-capabilities.mjs. Do not edit.
enum CapabilityDefinition {
  struct Profile: Sendable {
    let values: Set<String>
    let allOf: Set<String>
    let anyOf: Set<String>
    let fixtures: Set<String>
  }

  static let domains: Set<String> = [
    "identity", "storage", "theme", "relay", "resource", "upload", "link", "intent", "inc", "notify", "config",
    "outbox", "keys", "media", "common", "cvm", "lists", "fs", "gamepad", "neighbor", "count", "catalog",
    "system",
  ]
  static let requiredDomains: [String: Set<String>] = [
    "lists": ["relay"],
  ]
  static let requiredProfiles: [String: String] = [
    "cvm": "cvmProfile",
  ]
  static let profiles: [String: Profile] = [
    "dataAccessProfile": Profile(
      values: ["reviewed-data-v1"],
      allOf: [], anyOf: ["identity", "lists", "outbox", "relay"], fixtures: ["published"]),
    "commonProfile": Profile(
      values: ["social-v1"],
      allOf: ["common", "identity"], anyOf: ["outbox", "relay"], fixtures: ["published"]),
    "cvmProfile": Profile(
      values: ["free-foreground-v1", "directory-free-v2"],
      allOf: ["cvm"], anyOf: [], fixtures: ["published"]),
    "mediaProfile": Profile(
      values: ["finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1"],
      allOf: ["media"], anyOf: [], fixtures: ["published"]),
    "fsProfile": Profile(
      values: ["documents-tree-v1"],
      allOf: ["fs"], anyOf: [], fixtures: ["published"]),
    "resourceProfile": Profile(
      values: ["hashtree-read-v1"],
      allOf: ["resource"], anyOf: [], fixtures: ["published", "resource-lab"]),
  ]
  static let fixtures: [String: Set<String>] = [
    "napplet-discovery": ["relay", "resource", "theme", "link", "lists"],
    "nap-support": ["link", "theme"],
    "keyboard-lab": ["keys"],
    "catalog-lab": ["catalog", "intent"],
    "system-lab": ["storage", "system"],
    "close-lab": ["theme"],
    "ux-lab": ["theme"],
    "state-lab": ["identity", "storage", "theme"],
    "state-lab-peer": ["identity", "storage", "theme"],
    "state-lab-v1": ["identity", "storage", "theme"],
    "state-lab-peer-v1": ["identity", "storage", "theme"],
    "approval-lab": ["identity", "relay", "theme"],
    "approval-lab-v1": ["identity", "relay", "theme"],
    "approval-lab-v2": ["identity", "relay", "theme"],
    "approval-lab-v3": ["identity", "relay", "theme"],
    "upload-lab": ["upload", "theme"],
    "upload-queue-lab": ["upload", "theme"],
    "resource-lab": ["resource", "link", "theme"],
    "resource-lab-v1": ["resource", "link", "theme"],
    "routing-lab": ["intent", "inc", "notify", "config", "theme"],
    "routing-lab-peer": ["intent", "inc", "notify", "config", "theme"],
    "routing-lab-v1": ["intent", "inc", "notify", "config", "theme"],
    "routing-lab-peer-v1": ["intent", "inc", "notify", "config", "theme"],
    "feed-lab": ["identity", "outbox", "relay", "theme"],
    "feed-lab-v1": ["identity", "outbox", "relay", "theme"],
    "feed-lab-v2": ["identity", "outbox", "relay", "theme"],
  ]

  static let configurationBytes = 8192
  static let messageBytes = 2097152
  static let sessionRequests = 1024
  static let openSessions = 64
  static let activeRequests = 8
  static let activeRequestsPerSession = 4
  static let activeRequestsForFocused = 2
  static let waitingRequests = 16
  static let waitingRequestsPerSession = 8
  static let waitingRequestsForFocused = 4
  static let requestSeconds = 25
  static let userSelectionSeconds = 120
  static let neighborResourceSeconds = 310
}
