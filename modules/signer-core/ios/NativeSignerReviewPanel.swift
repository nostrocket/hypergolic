import UIKit

/// The shell can dismiss its own modal when Face ID makes the scene inactive.
/// Keep this native review attached to the same scene until its operation settles.
@MainActor final class NativeSignerReviewWindow {
  private let window: UIWindow
  private weak var previousKeyWindow: UIWindow?

  init?(panel: UIViewController, presenter: UIViewController) {
    guard let scene = presenter.viewIfLoaded?.window?.windowScene,
      scene.activationState == .foregroundActive, let previous = scene.keyWindow else { return nil }
    previousKeyWindow = previous
    window = UIWindow(windowScene: scene)
    window.windowLevel = .normal + 1
    window.rootViewController = panel
    window.accessibilityViewIsModal = true
    window.makeKeyAndVisible()
  }

  func dismiss() {
    let ownedKey = window.isKeyWindow
    window.isHidden = true
    window.rootViewController = nil
    if ownedKey, let previousKeyWindow, !previousKeyWindow.isHidden,
      previousKeyWindow.windowScene === window.windowScene { previousKeyWindow.makeKey() }
  }
}

/// Native controls hold the private handle. Neither approval nor handles cross Expo.
@MainActor final class NativeSignerReviewPanel: UIViewController {
  private let event: ExactSignerEvent
  private let requester: String
  private let destinations: [String]
  private let method: String
  private let signerRelays: [String]
  private let signerPeer: String?
  private let reviewTitle: String
  private let decide: (Bool) -> Void
  var conversationDescription: String?
  private(set) var rememberConversation = false
  private var decided = false
  init(review: SignerReview, decide: @escaping (Bool) -> Void) {
    event = review.event; requester = review.requester; destinations = []; method = "Disposable native key"
    signerRelays = []; signerPeer = nil; reviewTitle = "Review disposable signature"; self.decide = decide
    super.init(nibName: nil, bundle: nil)
    isModalInPresentation = true
  }
  init(event: ExactSignerEvent, requester: String, destinations: [String], method: String, signerRelays: [String] = [], signerPeer: String? = nil,
    decide: @escaping (Bool) -> Void) {
    self.event = event; self.requester = requester; self.destinations = destinations; self.method = method; self.signerRelays = signerRelays; self.signerPeer = signerPeer
    reviewTitle = "Review signature"; self.decide = decide
    super.init(nibName: nil, bundle: nil); isModalInPresentation = true
  }
  private func decideOnce(_ approved: Bool) {
    guard !decided else { return }; decided = true; decide(approved)
  }
  required init?(coder: NSCoder) { nil }
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(named: "ShellBackground") ?? .systemBackground
    view.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    let title = UILabel()
    title.text = reviewTitle
    title.font = UIFont.preferredFont(forTextStyle: .title2)
    title.adjustsFontForContentSizeCategory = true
    title.numberOfLines = 0
    let identity = UILabel()
    identity.text = "\(requester)\nSigning method: \(method)\nAction: Sign this exact event once." + (destinations.isEmpty ? " No publication is requested." : "\nDestinations:\n" + destinations.joined(separator: "\n")) + (signerRelays.isEmpty ? "" : "\nSigner peer:\n" + (signerPeer ?? "") + "\nSigner relays (private signing request):\n" + signerRelays.joined(separator: "\n"))
    identity.numberOfLines = 0
    identity.font = UIFont.preferredFont(forTextStyle: .body)
    identity.adjustsFontForContentSizeCategory = true
    let account = UILabel()
    account.text = "Account: " + event.pubkey
    account.numberOfLines = 0
    account.lineBreakMode = .byCharWrapping
    account.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.monospacedSystemFont(ofSize: 15, weight: .regular))
    account.adjustsFontForContentSizeCategory = true
    account.accessibilityIdentifier = "signer.account"
    let details = SignerEventPages(event.canonical)
    let reject = UIButton(type: .system)
    reject.setTitle("Reject", for: .normal)
    reject.accessibilityIdentifier = "signer.reject"
    reject.addAction(UIAction { [weak self] _ in self?.decideOnce(false) }, for: .touchUpInside)
    let approve = UIButton(type: .system)
    approve.setTitle("Approve once", for: .normal)
    approve.accessibilityIdentifier = "signer.approve"
    approve.addAction(UIAction { [weak self] _ in self?.decideOnce(true) }, for: .touchUpInside)
    for button in [reject, approve] {
      button.titleLabel?.font = UIFont.preferredFont(forTextStyle: .headline)
      button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
    }
    var primary = UIButton.Configuration.filled()
    primary.title = approve.currentTitle
    primary.baseBackgroundColor = view.tintColor
    primary.baseForegroundColor = UIColor(named: "ShellOnAccent") ?? .label
    primary.titleLineBreakMode = .byWordWrapping
    primary.cornerStyle = .medium
    approve.configuration = primary
    let actions = UIStackView(arrangedSubviews: [reject, approve])
    actions.axis = .vertical; actions.distribution = .fillEqually; actions.spacing = 12
    let header = UIStackView(arrangedSubviews: [title, account, identity])
    header.axis = .vertical; header.spacing = 16
    if let conversationDescription {
      let trust = UIButton(type: .system)
      trust.setTitle("Trust this conversation", for: .normal)
      trust.accessibilityIdentifier = "signer.trust"
      let explanation = UILabel()
      explanation.text = displayReviewText(conversationDescription, isJSON: false)
      explanation.numberOfLines = 0
      explanation.font = .preferredFont(forTextStyle: .body)
      explanation.adjustsFontForContentSizeCategory = true
      trust.addAction(UIAction { [weak self] _ in
        guard let self, !decided else { return }
        rememberConversation = true
        decideOnce(true)
      }, for: .touchUpInside)
      header.addArrangedSubview(explanation)
      header.addArrangedSubview(trust)
    }
    let content = UIStackView(arrangedSubviews: [header, details])
    content.axis = .vertical; content.spacing = 20; content.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false
    actions.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(content); view.addSubview(scroll); view.addSubview(actions)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
      scroll.bottomAnchor.constraint(equalTo: actions.topAnchor, constant: -20),
      content.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      content.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
      actions.leadingAnchor.constraint(equalTo: scroll.leadingAnchor),
      actions.trailingAnchor.constraint(equalTo: scroll.trailingAnchor),
      actions.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
    ])
  }
}

private func displayReviewText(_ value: String, isJSON: Bool) -> String {
  var display = ""
  for scalar in value.unicodeScalars {
    if scalar.properties.isBidiControl {
      display += String(format: "\\u%04X", scalar.value)
    } else {
      if !isJSON && scalar.value == 0x5C { display += "\\" }
      display.unicodeScalars.append(scalar)
    }
  }
  return display
}

@MainActor private final class SignerEventPages: UIStackView {
  private static let pageSize = 4096
  private let text: NSString
  private let count: Int
  private let event = UITextView()
  private let label = UILabel()
  private let previousButton = UIButton(type: .system)
  private let nextButton = UIButton(type: .system)
  private var page = 0

  init(_ value: String) {
    text = value as NSString
    count = max(1, (text.length + Self.pageSize - 1) / Self.pageSize)
    super.init(frame: .zero)
    axis = .vertical
    spacing = 8
    if count > 1 {
      label.font = .preferredFont(forTextStyle: .body)
      label.adjustsFontForContentSizeCategory = true
      addArrangedSubview(label)
      previousButton.setTitle("Previous page", for: .normal)
      previousButton.addTarget(self, action: #selector(previousPage), for: .touchUpInside)
      nextButton.setTitle("Next page", for: .normal)
      nextButton.addTarget(self, action: #selector(nextPage), for: .touchUpInside)
      for button in [previousButton, nextButton] {
        button.titleLabel?.font = .preferredFont(forTextStyle: .body)
        button.titleLabel?.adjustsFontForContentSizeCategory = true
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        addArrangedSubview(button)
      }
    }
    event.isEditable = false
    event.isScrollEnabled = false
    event.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular))
    event.adjustsFontForContentSizeCategory = true
    event.backgroundColor = .secondarySystemBackground
    event.accessibilityIdentifier = "signer.exactEvent"
    addArrangedSubview(event)
    showPage()
  }
  required init(coder: NSCoder) { fatalError("Storyboard initialization is unsupported") }

  private func boundary(_ offset: Int) -> Int {
    guard offset < text.length else { return text.length }
    if text.character(at: offset) == 0x5C {
      var start = offset
      while start > 0 && text.character(at: start - 1) == 0x5C { start -= 1 }
      return offset - (offset - start) % 2
    }
    guard offset > 0, (0xdc00...0xdfff).contains(text.character(at: offset)),
      (0xd800...0xdbff).contains(text.character(at: offset - 1)) else { return offset }
    return offset - 1
  }

  @objc private func previousPage() { page -= 1; showPage() }
  @objc private func nextPage() { page += 1; showPage() }
  private func showPage() {
    let start = boundary(page * Self.pageSize)
    let end = boundary((page + 1) * Self.pageSize)
    let slice = text.substring(with: NSRange(location: start, length: end - start))
    event.text = displayReviewText(slice, isJSON: true)
    label.text = "Page \(page + 1) of \(count)"
    previousButton.isEnabled = page > 0
    nextButton.isEnabled = page + 1 < count
  }
}

/// Per-runtime native presenter. Runtime/lifecycle state is rechecked at the button and before delivery.
@MainActor final class NativeSignerReviewCoordinator {
  private let core: NativeSignerCore
  private let owner: SignerOwner
  private let current: @Sendable () -> Bool
  private var panel: NativeSignerReviewPanel?
  private var continuation: CheckedContinuation<String, any Error>?
  private var backgroundObserver: SignerBackgroundObservation?
  private var keyExpiry: Task<Void, Never>?
  private var expiry: Task<Void, Never>?
  private let keyLifetime: Duration
  init(core: NativeSignerCore, owner: SignerOwner, current: @escaping @Sendable () -> Bool, testingKeyLifetime: Duration? = nil) {
    self.core = core; self.owner = owner; self.current = current
    keyLifetime = testingKeyLifetime ?? NativeSignerCore.lifetime
    backgroundObserver = SignerBackgroundObservation(NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification,
      object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.cancel(revoke: true) }
      })
  }
  deinit {
    expiry?.cancel(); keyExpiry?.cancel()
  }
  func generate() throws -> String {
    guard current(), UIApplication.shared.applicationState == .active else { throw SignerFailure.staleOwner }
    let pubkey = try core.generate(owner: owner)
    if keyExpiry == nil {
      let lifetime = keyLifetime
      keyExpiry = Task { [weak self] in
        do { try await Task.sleep(for: lifetime) } catch { return }
        self?.cancel(revoke: true, failure: .expired)
      }
    }
    return pubkey
  }
  func reviewAndSign(_ json: String, presenter: UIViewController) async throws -> String {
    guard current(), UIApplication.shared.applicationState == .active,
      presenter.viewIfLoaded?.window != nil else { throw SignerFailure.staleOwner }
    guard continuation == nil, presenter.presentedViewController == nil else { throw SignerFailure.busy }
    let review = try core.beginReview(owner: owner, unsignedJSON: json)
    return try await withCheckedThrowingContinuation { continuation in
      self.continuation = continuation
      let panel = NativeSignerReviewPanel(review: review) { [weak self] approved in
        self?.decide(approved, review: review)
      }
      self.panel = panel
      presenter.present(panel, animated: true)
      expiry = Task { [weak self] in
        do { try await Task.sleep(for: NativeSignerCore.lifetime) } catch { return }
        self?.cancel(revoke: true, failure: .expired)
      }
    }
  }
  func cancel(revoke: Bool = false, failure: SignerFailure = .denied) {
    if revoke { core.revoke(); keyExpiry?.cancel(); keyExpiry = nil } else { core.cancelReview() }
    finish(.failure(failure))
  }
  private func decide(_ approved: Bool, review: SignerReview) {
    guard current(), UIApplication.shared.applicationState == .active,
      panel?.viewIfLoaded?.window != nil else { cancel(revoke: true, failure: .staleOwner); return }
    do {
      guard approved else {
        try core.reject(owner: owner, handle: review.handle)
        finish(.failure(SignerFailure.denied)); return
      }
      let signed = try core.approveAndSign(owner: owner, handle: review.handle)
      guard current(), UIApplication.shared.applicationState == .active else { cancel(revoke: true, failure: .staleOwner); return }
      finish(.success(signed))
    } catch { finish(.failure(error)) }
  }
  private func finish(_ result: Result<String, any Error>) {
    expiry?.cancel(); expiry = nil
    let pending = continuation; continuation = nil
    let presented = panel; panel = nil
    // The promise resolves after the trusted sheet leaves the screen.
    if let presented, presented.presentingViewController != nil {
      presented.dismiss(animated: true) { [weak self] in
        guard let self else { pending?.resume(throwing: SignerFailure.staleOwner); return }
        self.deliver(result, pending: pending)
      }
    } else { deliver(result, pending: pending) }
  }
  private func deliver(_ result: Result<String, any Error>, pending: CheckedContinuation<String, any Error>?) {
    if case .success = result, (!current() || core.isRevoked || UIApplication.shared.applicationState != .active) {
      pending?.resume(throwing: SignerFailure.staleOwner)
    } else { pending?.resume(with: result) }
  }
}

/// NotificationCenter tokens are removable from any thread; keep actor state out of destruction.
private final class SignerBackgroundObservation: @unchecked Sendable {
  private let token: any NSObjectProtocol
  init(_ token: any NSObjectProtocol) { self.token = token }
  deinit { NotificationCenter.default.removeObserver(token) }
}
