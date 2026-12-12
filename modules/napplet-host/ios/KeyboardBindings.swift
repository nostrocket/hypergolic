@MainActor
enum KeyboardBindings {
  private struct Owner: Equatable {
    let generation: String
    let lease: String
  }
  private static var reservations: [String: Owner] = [:]

  static func claim(_ key: String, generation: String, lease: String) -> Bool {
    guard reservations[key] == nil,
      reservations.values.lazy.filter({ $0.generation == generation }).count < 32 else { return false }
    reservations[key] = Owner(generation: generation, lease: lease)
    return true
  }

  static func release(_ key: String, generation: String, lease: String) {
    if reservations[key] == Owner(generation: generation, lease: lease) {
      reservations.removeValue(forKey: key)
    }
  }

  static func retire(_ generation: String) {
    reservations = reservations.filter { $0.value.generation != generation }
  }
}
