import Foundation

// Only UIKit/Expo ownership and storage dispatch are doubles. The session methods,
// launch gate, mutation gate and failure enum are compiled from their owning sources.
@MainActor final class UIApplication {
  enum State { case active, inactive, background }
  static let shared = UIApplication()
  var applicationState: State = .inactive
  var isProtectedDataAvailable = true
}
final class TestAuthority: @unchecked Sendable {
  let gate = NativeVaultMutationGate()
  var owner = true
  func update(foreground: Bool, protectedData: Bool) { gate.update(foreground: foreground, protectedData: protectedData) }
  func epoch() throws -> UInt64 { guard owner else { throw NativeVaultFailure.stale }; return try gate.epoch() }
  func current(_ epoch: UInt64, requireForeground: Bool = true) -> Bool { owner && gate.current(epoch, requireForeground: requireForeground) }
  func permit(_ epoch: UInt64) -> TestPermit { TestPermit(authority: self, epoch: epoch) }
}
struct TestPermit {
  let authority: TestAuthority
  let epoch: UInt64
  func mutate(_ work: () -> Void) throws {
    guard authority.owner else { throw NativeVaultFailure.stale }
    try authority.gate.mutate(epoch, operation: work)
  }
}
@MainActor final class TestCore {
  var calls = 0, writes = 0
  func open(authority: TestPermit, current: @Sendable () -> Bool) async throws -> String {
    calls += 1
    guard current() else { throw NativeVaultFailure.denied }
    try authority.mutate { writes += 1 }
    return "public-snapshot"
  }
}
@MainActor final class SessionUnderTest {
  let authority = TestAuthority(), core = TestCore(), launch = NativeVaultLaunchGate()
  var importReply: Int?, remoteReply: Int?, signReply: Int?, authentication: Int?, confirmation: Int?, safari: Int?
  init(active: Bool = false, protectedData: Bool = true) {
    UIApplication.shared.applicationState = active ? .active : .inactive
    UIApplication.shared.isProtectedDataAvailable = protectedData
    refresh()
  }
  func notification() { refresh(); launch.changed() }
  // ACTUAL_SESSION_METHODS
}

// Fake only the system prompt and scene; the confirmation and lifecycle methods
// below are compiled from NativeDevicePrivacy.
@MainActor final class UIWindowScene {
  enum State { case foregroundActive, foregroundInactive, background }
  var activationState = State.foregroundActive
  weak var keyWindow: UIWindow?
}

@MainActor final class UIWindow {
  struct Level { static let normal = Level(); static func + (level: Level, offset: Int) -> Level { level } }
  var windowLevel = Level.normal
  var accessibilityViewIsModal = false
  let windowScene: UIWindowScene?
  var rootViewController: UIViewController? {
    didSet { oldValue?.window = nil; rootViewController?.window = self }
  }
  var isHidden = true
  var isKeyWindow: Bool { windowScene?.keyWindow === self }
  init(windowScene: UIWindowScene) { self.windowScene = windowScene }
  func makeKey() { windowScene?.keyWindow = self }
  func makeKeyAndVisible() { isHidden = false; makeKey() }
}
@MainActor final class UIViewController {
  weak var window: UIWindow?
  var viewIfLoaded: UIViewController? { self }
}
@MainActor final class LAContext {
  enum Policy { case deviceOwnerAuthentication }
  static var onEvaluate: () -> Bool = { false }
  static var retired = false
  var touchIDAuthenticationAllowableReuseDuration = 0
  func canEvaluatePolicy(_ policy: Policy, error: UnsafeMutablePointer<NSError?>?) -> Bool { true }
  func evaluatePolicy(_ policy: Policy, localizedReason: String) async throws -> Bool { Self.onEvaluate() }
  func invalidate() { Self.retired = true }
}
@MainActor final class PrivacyUnderTest {
  var scene: UIWindowScene? = UIWindowScene()
  var generation = 0, locked = false, enabled = false
  var away: ContinuousClock.Instant?
  var authentication: LAContext?, signingOperation: UUID?
  let activation = NativeVaultLaunchGate()
  final class Controls { var isHidden = false }
  var lockControls: Controls?
  var opening: CheckedContinuation<Bool, Never>?
  func tapUnlock() async { await unlock() }
  func makeCurtain(in scene: UIWindowScene) -> UIWindow {
    lockControls = Controls()
    return UIWindow(windowScene: scene)
  }
  func becomeInactive() { scene?.activationState = .foregroundInactive; inactive() }
  var curtain: UIWindow?
  weak var previousKeyWindow: UIWindow?
  // ACTUAL_HIDE
  func endCurtain() { hide() }
  func enterBackground() { scene?.activationState = .background; background() }
  func becomeActive() { scene?.activationState = .foregroundActive; active() }
  func authenticate(operation: UUID? = nil) -> Task<Bool, Never> {
    UIApplication.shared.isProtectedDataAvailable = true
    LAContext.retired = false
    LAContext.onEvaluate = { self.scene?.activationState = .foregroundInactive; return true }
    return Task { await self.confirm("Test confirmation", operation: operation) }
  }
  // ACTUAL_PRIVACY_METHODS
}
