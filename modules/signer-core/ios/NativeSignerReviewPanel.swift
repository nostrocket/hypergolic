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
/// The summary is read from the event. The exact event is behind Show details.
@MainActor final class NativeSignerReviewPanel: UIViewController {
  /// A request can open this review by itself, so approval waits until the user can have seen it.
  private static let arming: Duration = .milliseconds(700)
  private let event: ExactSignerEvent
  private let requester: String
  private let destinations: [String]
  private let method: String
  private let signerRelays: [String]
  private let signerPeer: String?
  private let reviewTitle: String
  private let decide: (Bool) -> Void
  /// Set before presentation when this review replaces the shell's own.
  var context: NativeReviewContext?
  var conversationDescription: String?
  var nearby: (topic: String, peerKey: String)?
  private(set) var allowNearby = false
  private(set) var rememberConversation = false
  /// The user declined and asked to hold the remaining reviews.
  private(set) var pauseRequested = false
  private var decided = false
  private var armed = false
  private var confirmed = false
  private let approve = UIButton(type: .system)
  private let trust = UIButton(type: .system)
  private let details = UIStackView()

  init(review: SignerReview, decide: @escaping (Bool) -> Void) {
    event = review.event; requester = review.requester; destinations = []; method = "Disposable native key"
    signerRelays = []; signerPeer = nil; reviewTitle = "Review disposable signature"; self.decide = decide
    super.init(nibName: nil, bundle: nil)
    isModalInPresentation = true
  }
  init(event: ExactSignerEvent, requester: String, destinations: [String], method: String, signerRelays: [String] = [], signerPeer: String? = nil,
    decide: @escaping (Bool) -> Void) {
    self.event = event; self.requester = requester; self.destinations = destinations; self.method = method; self.signerRelays = signerRelays; self.signerPeer = signerPeer
    reviewTitle = "Review signing request"; self.decide = decide
    super.init(nibName: nil, bundle: nil); isModalInPresentation = true
  }
  required init?(coder: NSCoder) { nil }

  private func decideOnce(_ approved: Bool) {
    guard !decided, !approved || armed && confirmed else { return }
    decided = true; decide(approved)
  }
  private func refresh() {
    approve.isEnabled = armed && confirmed
    trust.isEnabled = armed && confirmed
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    Task { [weak self] in
      try? await Task.sleep(for: Self.arming)
      self?.armed = true; self?.refresh()
    }
  }
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(named: "ShellBackground") ?? .systemBackground
    view.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    confirmed = context?.confirmation == nil
    let content = ReviewLayout.column(summary() + decisions() + [detailsToggle(), exactDetails()], spacing: 20)
    let actions = actionButtons()
    let scroll = UIScrollView()
    for view in [content, scroll, actions] { view.translatesAutoresizingMaskIntoConstraints = false }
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
    refresh()
  }

  /// Everything the user needs to decide, most important first.
  private func summary() -> [UIView] {
    let summary = NativeEventSummary(kind: event.kind, content: event.content, tags: event.tags)
    let action = nearby == nil ? summary.action : "Sign and send to one nearby peer"
    var heading = [ReviewLayout.label(reviewTitle, .subheadline, muted: true), ReviewLayout.heading(action, .title1)]
    if let context {
      if nearby == nil && context.action != summary.action { heading.append(ReviewLayout.label(context.action, .headline)) }
      heading.append(ReviewLayout.label("Requested by " + context.napplet, .body, muted: true))
    }
    if let nearby {
      let scope = "Session approval lets this napplet sign and send up to 120 messages on \(nearby.topic), including this one. Any text is allowed. This peer can save or repost messages. Signing stops when you leave the napplet or disconnect."
      heading.append(ReviewLayout.label(scope, .subheadline))
    }
    let key = ReviewLayout.label(NativeEventSummary.npub(event.pubkey), .footnote, exact: true)
    key.accessibilityIdentifier = "signer.account"
    let account = [ReviewLayout.label("Signing as", .subheadline, muted: true)]
      + (context?.account.map { [ReviewLayout.label($0, .headline)] } ?? []) + [key]
    var rows = (context?.notes ?? []).map { ReviewLayout.note($0.label, $0.text, exact: $0.exact == true) }
    if let nearby {
      rows.insert(ReviewLayout.note("Peer key", nearby.peerKey, exact: true), at: 0)
      rows.insert(ReviewLayout.note("Topic", nearby.topic, exact: true), at: 0)
    }
    rows += summary.rows.map { ReviewLayout.note($0.label, $0.text, exact: $0.label != "Content" && $0.label != "Reaction") }
    rows.append(destinationNote())
    // The shell names the napplet in its own words above. This is what native code admitted.
    rows.append(ReviewLayout.note("Source", context == nil ? requester : shortSource, exact: context != nil))
    if context == nil { rows.append(methodNote()) }
    let dated = Date(timeIntervalSince1970: TimeInterval(event.createdAt)).formatted(date: .abbreviated, time: .shortened)
    return [ReviewLayout.column(heading, spacing: 4), ReviewLayout.card(account, border: "ShellBorder")] + rows
      + [ReviewLayout.label("Dated " + dated, .subheadline, muted: true)]
  }
  private func destinationNote() -> UIView {
    guard !destinations.isEmpty else { return ReviewLayout.note("", "Nothing will be published.", exact: false) }
    if nearby != nil { return ReviewLayout.note("Direct route", destinations[0], exact: true) }
    let title = context == nil ? "Destinations" : destinations.count == 1 ? "Publish to 1 relay" : "Publish to \(destinations.count) relays"
    return ReviewLayout.note(title, destinations.joined(separator: "\n"), exact: true)
  }
  /// Version and session only matter to someone tracing a request.
  private var shortSource: String {
    requester.split(separator: "\n").filter { !$0.hasPrefix("Version: ") && !$0.hasPrefix("Session: ") }.joined(separator: "\n")
  }
  private func methodNote() -> UIView {
    let relays = signerRelays.isEmpty ? "" : "\nSigner peer:\n" + (signerPeer ?? "") + "\nSigner relays (private signing request):\n" + signerRelays.joined(separator: "\n")
    return ReviewLayout.note("Signing method", method + relays, exact: false)
  }

  /// Choices that change what approval means.
  private func decisions() -> [UIView] {
    var views: [UIView] = []
    if nearby == nil, let conversationDescription {
      trust.configuration = ReviewLayout.link("Trust this conversation")
      trust.accessibilityIdentifier = "signer.trust"
      trust.addAction(UIAction { [weak self] _ in
        guard let self, !decided, armed, confirmed else { return }
        rememberConversation = true
        decideOnce(true)
      }, for: .touchUpInside)
      views.append(ReviewLayout.column([ReviewLayout.label(conversationDescription, .body), trust], spacing: 4))
    }
    if let confirmation = context?.confirmation {
      let toggle = UISwitch()
      toggle.accessibilityLabel = confirmation.label
      toggle.accessibilityIdentifier = "signer.confirm"
      toggle.onTintColor = view.tintColor
      toggle.setContentCompressionResistancePriority(.required, for: .horizontal)
      toggle.addAction(UIAction { [weak self, weak toggle] _ in
        self?.confirmed = toggle?.isOn == true; self?.refresh()
      }, for: .valueChanged)
      let choice = UIStackView(arrangedSubviews: [ReviewLayout.label(confirmation.label, .body), toggle])
      choice.spacing = 12; choice.alignment = .center
      let detail: [UIView] = confirmation.detail.isEmpty ? [] : [ReviewLayout.label(confirmation.detail, .body)]
      views.append(ReviewLayout.card([ReviewLayout.heading(confirmation.title, .headline)] + detail + [choice], border: "ShellAccent"))
    }
    return views
  }

  private func exactDetails() -> UIView {
    if let context {
      details.addArrangedSubview(ReviewLayout.note("Full source", requester, exact: true))
      details.addArrangedSubview(methodNote())
      for note in context.details { details.addArrangedSubview(ReviewLayout.note(note.label, note.text, exact: note.exact == true)) }
    }
    details.addArrangedSubview(ReviewLayout.note("Event ID", event.digest.hex, exact: true))
    let exact = SignerReviewText(event.canonical, json: true, exact: true)
    exact.textIdentifier = "signer.exactEvent"
    details.addArrangedSubview(ReviewLayout.column([ReviewLayout.label("Exact event", .subheadline, muted: true), exact], spacing: 4))
    details.axis = .vertical; details.spacing = 20; details.isHidden = true
    return details
  }
  private func detailsToggle() -> UIView {
    let toggle = UIButton(type: .system)
    toggle.configuration = ReviewLayout.link("Show details")
    toggle.accessibilityIdentifier = "signer.details"
    toggle.contentHorizontalAlignment = .leading
    toggle.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    toggle.addAction(UIAction { [weak self, weak toggle] _ in
      guard let self else { return }
      details.isHidden.toggle()
      toggle?.configuration = ReviewLayout.link(details.isHidden ? "Show details" : "Hide details")
    }, for: .touchUpInside)
    return toggle
  }

  private func actionButtons() -> UIStackView {
    var primary = UIButton.Configuration.filled()
    primary.title = "Approve once"
    primary.baseBackgroundColor = view.tintColor
    primary.baseForegroundColor = UIColor(named: "ShellOnAccent") ?? .label
    primary.titleLineBreakMode = .byWordWrapping
    primary.cornerStyle = .medium
    approve.configuration = primary
    approve.accessibilityIdentifier = "signer.approve"
    approve.addAction(UIAction { [weak self] _ in self?.decideOnce(true) }, for: .touchUpInside)
    let decline = refusal("Decline", identifier: "signer.reject") { [weak self] in self?.decideOnce(false) }
    var buttons = [approve, decline]
    if context != nil {
      buttons.append(refusal("Decline and pause", identifier: "signer.pause") { [weak self] in
        self?.pauseRequested = true; self?.decideOnce(false)
      })
    }
    for button in buttons { button.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true }
    let refusals = UIStackView(arrangedSubviews: Array(buttons.dropFirst()))
    refusals.spacing = 8; refusals.distribution = .fillEqually
    // Side by side, these would truncate at accessibility text sizes.
    refusals.axis = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
    guard nearby != nil else { return ReviewLayout.column([approve, refusals], spacing: 8) }
    // Keep both choices above the refusals even when the event needs scrolling.
    let approvals = UIStackView(arrangedSubviews: [approve, sessionApproval()])
    approvals.spacing = 8; approvals.distribution = .fillEqually
    return ReviewLayout.column([approvals, refusals], spacing: 8)
  }
  private func sessionApproval() -> UIButton {
    var session = UIButton.Configuration.bordered()
    session.title = "Allow this session"
    session.subtitle = "Up to 120 messages"
    session.titleAlignment = .center
    session.titleLineBreakMode = .byWordWrapping
    session.subtitleLineBreakMode = .byWordWrapping
    trust.configuration = session
    trust.accessibilityIdentifier = "signer.session"
    trust.addAction(UIAction { [weak self] _ in
      guard let self, !decided, armed, confirmed else { return }
      allowNearby = true
      decideOnce(true)
    }, for: .touchUpInside)
    return trust
  }
  private func refusal(_ title: String, identifier: String, action: @escaping @MainActor () -> Void) -> UIButton {
    var style = UIButton.Configuration.bordered()
    style.title = title
    style.titleLineBreakMode = .byWordWrapping
    style.cornerStyle = .medium
    style.baseForegroundColor = UIColor(named: "ShellText") ?? .label
    let button = UIButton(type: .system)
    button.configuration = style
    button.accessibilityIdentifier = identifier
    button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    return button
  }
}

/// The shell's look for native reviews.
@MainActor private enum ReviewLayout {
  static func column(_ views: [UIView], spacing: CGFloat) -> UIStackView {
    let column = UIStackView(arrangedSubviews: views)
    column.axis = .vertical; column.spacing = spacing
    return column
  }
  static func card(_ views: [UIView], border: String) -> UIView {
    let card = column(views, spacing: 6)
    card.isLayoutMarginsRelativeArrangement = true
    card.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)
    card.backgroundColor = UIColor(named: "ShellSurface") ?? .secondarySystemBackground
    card.layer.cornerRadius = 12
    card.layer.borderWidth = 1
    card.layer.borderColor = (UIColor(named: border) ?? .separator).cgColor
    return card
  }
  static func label(_ text: String, _ style: UIFont.TextStyle, muted: Bool = false, exact: Bool = false) -> UILabel {
    let label = UILabel()
    label.text = displayReviewText(text, isJSON: false)
    label.font = font(style, exact: exact)
    label.textColor = muted ? UIColor(named: "ShellMuted") ?? .secondaryLabel : UIColor(named: "ShellText") ?? .label
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    if exact { label.lineBreakMode = .byCharWrapping }
    return label
  }
  static func heading(_ text: String, _ style: UIFont.TextStyle) -> UILabel {
    let heading = label(text, style)
    heading.accessibilityTraits.insert(.header)
    return heading
  }
  static func note(_ title: String, _ text: String, exact: Bool) -> UIView {
    let body = SignerReviewText(text, json: false, exact: exact)
    return column(title.isEmpty ? [body] : [label(title, .subheadline, muted: true), body], spacing: 3)
  }
  static func font(_ style: UIFont.TextStyle, exact: Bool) -> UIFont {
    guard exact else { return .preferredFont(forTextStyle: style) }
    return UIFontMetrics(forTextStyle: style).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
  }
  static func link(_ title: String) -> UIButton.Configuration {
    var link = UIButton.Configuration.plain()
    link.title = title
    link.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0)
    return link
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

/// Exact text in pages, so long content can always be read to its end.
@MainActor private final class SignerReviewText: UIStackView {
  private static let pageSize = 4096
  private let text: NSString
  private let json: Bool
  private let count: Int
  private let event = UITextView()
  private let label = UILabel()
  private let previousButton = UIButton(type: .system)
  private let nextButton = UIButton(type: .system)
  private var page = 0

  var textIdentifier: String? {
    get { event.accessibilityIdentifier }
    set { event.accessibilityIdentifier = newValue }
  }

  init(_ value: String, json: Bool, exact: Bool) {
    text = value as NSString
    self.json = json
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
    event.font = ReviewLayout.font(exact ? .footnote : .body, exact: exact)
    event.textColor = UIColor(named: "ShellText") ?? .label
    event.textContainerInset = .zero
    event.textContainer.lineFragmentPadding = 0
    event.adjustsFontForContentSizeCategory = true
    event.backgroundColor = .clear
    addArrangedSubview(event)
    showPage()
  }
  required init(coder: NSCoder) { fatalError("Storyboard initialization is unsupported") }

  private func boundary(_ offset: Int) -> Int {
    guard offset < text.length else { return text.length }
    if json, text.character(at: offset) == 0x5C {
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
    event.text = displayReviewText(slice, isJSON: json)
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
