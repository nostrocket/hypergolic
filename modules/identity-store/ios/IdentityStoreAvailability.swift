/// Environment support only: no filesystem, Keychain, authentication or identity access.
/// A supported device must still pass the actual storage protection checks on every operation.
#if HYPERGOLIC_SIMULATOR_IDENTITY && !targetEnvironment(simulator)
#error("HYPERGOLIC_SIMULATOR_IDENTITY is a Simulator-only test build condition and must never compile for a device.")
#endif
enum IdentityStoreAvailability {
  static var isSupportedEnvironment: Bool {
    #if os(iOS) && !targetEnvironment(simulator)
    true
    #elseif os(iOS) && HYPERGOLIC_SIMULATOR_IDENTITY
    // Opt-in Simulator test builds only (HYPERGOLIC_SIMULATOR_IDENTITY=1 at `pod install`).
    // The Simulator has no Data Protection, so this proves UI flows, never key protection.
    true
    #else
    false
    #endif
  }
}
