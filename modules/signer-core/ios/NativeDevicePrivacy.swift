import ExpoModulesCore
import LocalAuthentication
import UIKit

@MainActor final class NativeDevicePrivacy {
  static let shared = NativeDevicePrivacy()
  private let preferences = UserDefaults.standard
  private let lockKey = "hypergolic.workspace-lock.v1"
  private var locked = true
  private var away: ContinuousClock.Instant?
  private var curtain: UIWindow?
  private weak var unlockButton: UIButton?
  private weak var previousKeyWindow: UIWindow?
  private var signingOperation: UUID?
  private let activation = NativeVaultLaunchGate()
  private var authentication: LAContext?
  private var generation = 0
  private var installed = false
  private var opening: CheckedContinuation<Bool, Never>?
  var enabled: Bool { preferences.bool(forKey: lockKey) }
  var accessible: Bool { !enabled || !locked }
  private var scene: UIWindowScene? {
    UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.session.role == .windowApplication }
  }

  func prepare() async -> Bool {
    if !installed {
      installed = true
      let center = NotificationCenter.default
      for (name, selector) in [
        (UIScene.willDeactivateNotification, #selector(inactive)),
        (UIScene.didEnterBackgroundNotification, #selector(background)),
        (UIScene.didActivateNotification, #selector(active)),
        (UIApplication.protectedDataWillBecomeUnavailableNotification, #selector(lockNow))
      ] { center.addObserver(self, selector: selector, name: name, object: nil) }
    }
    if accessible { return true }
    show()
    return await withCheckedContinuation { reply in
      opening?.resume(returning: false)
      opening = reply
    }
  }

  @objc func lockNow() {
    generation += 1
    activation.cancel()
    authentication?.invalidate()
    locked = true
    if enabled { show() }
  }
  @objc private func inactive() { if enabled { show() } }
  @objc private func background() {
    if away == nil { away = .now }
    generation += 1
    activation.cancel()
    authentication?.invalidate()
    if enabled { show() }
  }
  @objc private func active() {
    if let away, away.duration(to: .now) >= .seconds(60) { locked = true }
    away = nil
    if enabled && locked { show() } else { hide() }
    activation.changed()
  }

  private func show() {
    guard let scene else { return }
    if curtain == nil {
      previousKeyWindow = scene.keyWindow
      curtain = makeCurtain(in: scene)
    }
    unlockButton?.isHidden = !locked
    curtain?.isHidden = false
    if locked { curtain?.makeKey() }
  }

  private func makeCurtain(in scene: UIWindowScene) -> UIWindow {
    let window = UIWindow(windowScene: scene)
    let view = UIViewController()
    view.view.backgroundColor = UIColor(named: "ShellBackground") ?? .systemBackground
    view.view.isOpaque = true
    let button = UIButton(type: .system)
    var style = UIButton.Configuration.filled()
    style.title = "Unlock Hypergolic"
    style.baseBackgroundColor = UIColor(named: "ShellAccent") ?? .systemOrange
    style.baseForegroundColor = UIColor(named: "ShellOnAccent") ?? .label
    style.cornerStyle = .medium
    style.contentInsets = .init(top: 12, leading: 20, bottom: 12, trailing: 20)
    button.configuration = style
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.font = .preferredFont(forTextStyle: .title2)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.addAction(UIAction { [weak self] _ in
      Task { @MainActor in
        guard let self, self.locked, await self.confirm("Unlock your Hypergolic workspace.") else { return }
        self.locked = false
        self.hide()
        self.opening?.resume(returning: true)
        self.opening = nil
      }
    }, for: .touchUpInside)
    button.translatesAutoresizingMaskIntoConstraints = false
    view.view.addSubview(button)
    NSLayoutConstraint.activate([button.centerXAnchor.constraint(equalTo: view.view.centerXAnchor),
      button.centerYAnchor.constraint(equalTo: view.view.centerYAnchor),
      button.widthAnchor.constraint(lessThanOrEqualTo: view.view.safeAreaLayoutGuide.widthAnchor, constant: -32),
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)])
    window.rootViewController = view
    window.windowLevel = .alert + 2
    window.accessibilityViewIsModal = true
    unlockButton = button
    return window
  }
  private func hide() {
    guard let window = curtain else { return }
    let ownedKey = window.isKeyWindow
    window.isHidden = true
    curtain = nil
    if ownedKey, let previousKeyWindow, !previousKeyWindow.isHidden,
      previousKeyWindow.windowScene === window.windowScene { previousKeyWindow.makeKey() }
    previousKeyWindow = nil
  }

  func cancelSigning(_ operation: UUID) {
    guard signingOperation == operation else { return }
    signingOperation = nil
    authentication?.invalidate()
    activation.cancel()
  }
  func confirm(_ reason: String, operation: UUID? = nil) async -> Bool {
    guard authentication == nil, let promptScene = scene, promptScene.activationState == .foregroundActive,
      UIApplication.shared.isProtectedDataAvailable else { return false }
    let context = LAContext(), attempt = generation
    context.touchIDAuthenticationAllowableReuseDuration = 0
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
    authentication = context
    signingOperation = operation
    defer { authentication = nil; signingOperation = nil }
    let accepted = try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
    context.invalidate()
    guard accepted == true else { return false }

    // Face ID may finish while its surface still owns the foreground. Retire the
    // system prompt, then wait for this same scene and authentication attempt.
    let state: () -> NativeVaultLaunchGate.State = { [self] in
      guard attempt == generation, signingOperation == operation, scene === promptScene,
        UIApplication.shared.isProtectedDataAvailable else { return .denied }
      switch promptScene.activationState {
      case .foregroundActive: return .ready
      case .foregroundInactive: return .waiting
      default: return .denied
      }
    }
    do {
      try await activation.open(state: state, timeout: .seconds(30)) {}
      return !Task.isCancelled && state() == .ready
    } catch { return false }
  }

  func requiresSigning(_ pubkey: String, external: Bool) -> Bool {
    preferences.bool(forKey: signingKey(pubkey, external))
  }
  private func signingKey(_ pubkey: String, _ external: Bool) -> String {
    "hypergolic.sign-confirm.v1." + (external ? "external." : "local.") + pubkey
  }
  func configure(_ mode: String, pubkey: String, enabled value: Bool) async -> Bool {
    let action = value ? "Enable" : "Disable"
    let target = mode == "workspace" ? "workspace lock" : "\(mode) signing confirmation for \(pubkey)"
    guard accessible, pubkey.count == 64, pubkey.allSatisfy({ "0123456789abcdef".contains($0) }),
      ["workspace", "local", "external"].contains(mode),
      await confirm("\(action) \(target)."), accessible else { return false }
    if mode == "workspace" {
      locked = false
      preferences.set(value, forKey: lockKey)
      hide()
    } else { preferences.set(value, forKey: signingKey(pubkey, mode == "external")) }
    return true
  }
}

public final class HypergolicDevicePrivacyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HypergolicDevicePrivacy")
    AsyncFunction("prepare") { () async -> Bool in await NativeDevicePrivacy.shared.prepare() }
    AsyncFunction("preferences") { (pubkey: String) async -> [String: Bool] in
      await MainActor.run {
        let privacy = NativeDevicePrivacy.shared
        return ["workspace": privacy.enabled, "local": privacy.requiresSigning(pubkey, external: false),
          "external": privacy.requiresSigning(pubkey, external: true)]
      }
    }
    AsyncFunction("configure") { (mode: String, pubkey: String, enabled: Bool) async -> Bool in
      await NativeDevicePrivacy.shared.configure(mode, pubkey: pubkey, enabled: enabled)
    }
    AsyncFunction("lock") { () async in await NativeDevicePrivacy.shared.lockNow() }
  }
}
