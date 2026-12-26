import ExpoModulesCore
import HypergolicNappletHost
import LocalAuthentication
import UIKit

@MainActor final class NativeDevicePrivacy {
  static let shared = NativeDevicePrivacy()
  private let preferences = UserDefaults.standard
  private let lockKey = "hypergolic.workspace-lock.v1"
  private var locked = true
  private var away: ContinuousClock.Instant?
  private var curtain: UIWindow?
  private weak var lockControls: UIView?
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
    lockControls?.isHidden = !locked
    curtain?.isHidden = false
    if locked { curtain?.makeKey() }
  }

  private func makeCurtain(in scene: UIWindowScene) -> UIWindow {
    let window = UIWindow(windowScene: scene)
    let view = WorkspaceLockViewController()
    view.unlockButton.addAction(UIAction { [weak self] _ in
      Task { @MainActor in await self?.unlock() }
    }, for: .touchUpInside)
    window.rootViewController = view
    window.windowLevel = .alert + 2
    window.accessibilityViewIsModal = true
    lockControls = view.controls
    return window
  }
  private func unlock() async {
    guard locked, await confirm("Unlock your Hypergolic workspace.") else { return }
    locked = false
    hide()
    opening?.resume(returning: true)
    opening = nil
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
    // Previously approved sends cannot outlive a change in the device authentication policy.
    NativeSigningSourceFacade.stopNearbySigning()
    if mode == "workspace" {
      locked = false
      preferences.set(value, forKey: lockKey)
      hide()
    } else { preferences.set(value, forKey: signingKey(pubkey, mode == "external")) }
    return true
  }
}

@MainActor private final class WorkspaceLockViewController: UIViewController {
  let controls = UIView()
  let unlockButton = UIButton(type: .system)
  private let status = UILabel()
  private var actionWidth: NSLayoutConstraint?
  private var statusPosition: NSLayoutConstraint?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(named: "ShellBackground") ?? .systemBackground
    view.isOpaque = true

    let horizon = UIImageView(image: UIImage(named: "WorkspaceLockHorizon"))
    horizon.contentMode = .scaleAspectFill
    horizon.clipsToBounds = true
    horizon.isAccessibilityElement = false
    for layer in [horizon, controls] {
      layer.frame = view.bounds
      layer.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      view.addSubview(layer)
    }

    let text = NSMutableAttributedString(string: "LOCKED")
    text.addAttribute(.kern, value: 18, range: NSRange(location: 0, length: text.length - 1))
    status.attributedText = text
    status.font = .preferredFont(forTextStyle: .title2)
    status.adjustsFontForContentSizeCategory = true
    status.adjustsFontSizeToFitWidth = true
    status.minimumScaleFactor = 0.65
    status.textAlignment = .center
    status.textColor = UIColor(named: "ShellText") ?? .label
    status.accessibilityLabel = "Locked"
    status.accessibilityTraits.insert(.header)

    var style = UIButton.Configuration.filled()
    style.title = "Unlock Hypergolic"
    style.titleAlignment = .center
    style.titleLineBreakMode = .byWordWrapping
    style.baseBackgroundColor = UIColor(named: "ShellAccent") ?? .systemOrange
    style.baseForegroundColor = UIColor(named: "ShellOnAccent") ?? .label
    style.cornerStyle = .fixed
    style.background.cornerRadius = 14
    unlockButton.accessibilityLabel = style.title
    unlockButton.configuration = style
    for item in [status, unlockButton] {
      item.translatesAutoresizingMaskIntoConstraints = false
      controls.addSubview(item)
    }
    let safe = controls.safeAreaLayoutGuide
    let actionPosition = controls.topAnchor.anchorWithOffset(to: unlockButton.centerYAnchor)
      .constraint(equalTo: controls.heightAnchor, multiplier: 0.87)
    actionPosition.priority = .defaultHigh
    NSLayoutConstraint.activate([
      actionPosition,
      status.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
      status.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -16),
      status.topAnchor.constraint(greaterThanOrEqualTo: safe.topAnchor, constant: 4),
      status.bottomAnchor.constraint(lessThanOrEqualTo: unlockButton.topAnchor, constant: -8),
      unlockButton.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
      unlockButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 58),
      unlockButton.bottomAnchor.constraint(lessThanOrEqualTo: safe.bottomAnchor, constant: -8),
    ])
    updateLayoutForTraits()
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitVerticalSizeClass.self]) {
      (controller: WorkspaceLockViewController, _) in controller.updateLayoutForTraits()
    }
  }

  private func updateLayoutForTraits() {
    statusPosition?.isActive = false
    let headingFraction = traitCollection.verticalSizeClass == .compact ? 0.26 : 0.40
    statusPosition = controls.topAnchor.anchorWithOffset(to: status.centerYAnchor)
      .constraint(equalTo: controls.heightAnchor, multiplier: headingFraction)
    statusPosition?.priority = .defaultHigh
    statusPosition?.isActive = true

    let accessibilitySize = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    actionWidth?.isActive = false
    let safeWidth = controls.safeAreaLayoutGuide.widthAnchor
    actionWidth = accessibilitySize
      ? unlockButton.widthAnchor.constraint(equalTo: safeWidth, constant: -16)
      : unlockButton.widthAnchor.constraint(equalTo: safeWidth, multiplier: 0.80)
    actionWidth?.isActive = true
    let inset: CGFloat = accessibilitySize ? 6 : 16
    unlockButton.configuration?.contentInsets = .init(top: 12, leading: inset, bottom: 12, trailing: inset)
    let alignment = NSMutableParagraphStyle()
    alignment.alignment = .center
    let font = UIFontMetrics(forTextStyle: .headline).scaledFont(
      for: .systemFont(ofSize: 21, weight: .semibold), compatibleWith: traitCollection)
    unlockButton.configuration?.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
      var result = attributes
      result.font = font
      result.paragraphStyle = alignment
      return result
    }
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
