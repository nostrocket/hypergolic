import UIKit

/// Rules and NIP-49 encoding for a backup password. Android applies the same ones.
enum NativeBackupPassword {
  static let minimumCharacters = 12
  static let maximumCharacters = 256
  static let explanation = "Use at least 12 characters. A few unrelated words work well.\n\nYou need this password to restore the backup. Nobody can recover it for you, including Hypergolic."
  static func problem(_ first: String, _ second: String) -> String? {
    if first.unicodeScalars.count < minimumCharacters { return "Use at least 12 characters." }
    if first.unicodeScalars.count > maximumCharacters { return "Use at most 256 characters." }
    // Swift compares canonically equal text as equal, and both forms normalize to the same password.
    return first == second ? nil : "The passwords do not match."
  }
  /// NFKC-normalized UTF-8, so the same password works on every keyboard. The caller clears the result.
  static func bytes(_ password: String) -> Data { Data(password.precomposedStringWithCompatibilityMapping.utf8) }
}

extension UIViewController {
  /// One hidden text field for a key or password. Screen readers hear its name, never its contents.
  func nativeSecretField(_ field: UITextField, name: String, identifier: String) {
    field.isSecureTextEntry = true; field.placeholder = name; field.accessibilityLabel = name
    field.accessibilityIdentifier = identifier
    field.autocorrectionType = .no; field.autocapitalizationType = .none; field.spellCheckingType = .no
    field.smartQuotesType = .no; field.smartDashesType = .no; field.smartInsertDeleteType = .no
    field.borderStyle = .roundedRect
    field.font = .preferredFont(forTextStyle: .body); field.adjustsFontForContentSizeCategory = true
    field.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
  }
  func nativePanelText(_ text: String, style: UIFont.TextStyle = .body) -> UILabel {
    let label = UILabel(); label.text = text; label.numberOfLines = 0
    label.font = .preferredFont(forTextStyle: style); label.adjustsFontForContentSizeCategory = true
    return label
  }
  /// A scrolling column that stays above the keyboard, with the primary action last.
  func layoutNativePanel(_ content: [UIView], cancel: UIButton, primary: UIButton) {
    view.backgroundColor = UIColor(named: "ShellBackground") ?? .systemBackground
    view.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    for button in [cancel, primary] { button.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true }
    var filled = UIButton.Configuration.filled()
    filled.title = primary.currentTitle
    filled.baseBackgroundColor = view.tintColor
    filled.baseForegroundColor = UIColor(named: "ShellOnAccent") ?? .label
    filled.titleLineBreakMode = .byWordWrapping
    filled.cornerStyle = .medium
    primary.configuration = filled
    let actions = UIStackView(arrangedSubviews: [cancel, primary]); actions.spacing = 8; actions.axis = .vertical; actions.distribution = .fillEqually
    let stack = UIStackView(arrangedSubviews: content + [actions])
    stack.axis = .vertical; stack.spacing = 24; stack.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scroll); scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48),
    ])
  }
}

/// Native password entry for an encrypted backup. Neither the password nor the key crosses Expo.
@MainActor final class NativeBackupPasswordPanel: UIViewController {
  typealias Encrypt = @MainActor (Data) async throws -> String
  private let first = NativePrivateKeyField()
  private let second = NativePrivateKeyField()
  private let status = UILabel()
  private let encrypt: Encrypt
  private var reply: CheckedContinuation<String?, any Error>?
  private var work: Task<Void, Never>?
  init(encrypt: @escaping Encrypt) {
    self.encrypt = encrypt
    super.init(nibName: nil, bundle: nil); isModalInPresentation = true
  }
  required init?(coder: NSCoder) { nil }
  /// Returns nil when the person cancels.
  func present(from host: UIViewController) async throws -> String? {
    try await withCheckedThrowingContinuation { reply in
      self.reply = reply
      host.present(self, animated: true)
    }
  }
  /// Native authority ended: the app left, the time ran out or another action replaced this one.
  func cancel() { finish(.failure(NativeVaultFailure.denied)) }
  override func viewDidLoad() {
    super.viewDidLoad()
    nativeSecretField(first, name: "Password", identifier: "native-vault.backup-password")
    nativeSecretField(second, name: "Repeat password", identifier: "native-vault.backup-password-repeat")
    status.numberOfLines = 0; status.font = .preferredFont(forTextStyle: .body); status.adjustsFontForContentSizeCategory = true
    status.accessibilityIdentifier = "native-vault.backup-status"
    let cancel = UIButton(type: .system); cancel.setTitle("Cancel", for: .normal)
    cancel.addAction(UIAction { [weak self] _ in self?.finish(.success(nil)) }, for: .touchUpInside)
    let confirm = UIButton(type: .system); confirm.setTitle("Encrypt backup", for: .normal)
    confirm.accessibilityIdentifier = "native-vault.backup-encrypt"
    confirm.addAction(UIAction { [weak self, weak confirm] _ in self?.confirm(confirm) }, for: .touchUpInside)
    layoutNativePanel([nativePanelText("Choose a backup password", style: .title2), nativePanelText(NativeBackupPassword.explanation),
      first, second, status], cancel: cancel, primary: confirm)
  }
  private func say(_ text: String) {
    status.text = text
    UIAccessibility.post(notification: .announcement, argument: text)
  }
  private func confirm(_ button: UIButton?) {
    guard work == nil else { return }
    if let problem = NativeBackupPassword.problem(first.text ?? "", second.text ?? "") { say(problem); return }
    let bytes = NativeBackupPassword.bytes(first.text ?? "")
    clear(); say("Encrypting…"); button?.isEnabled = false
    work = Task { [weak self, encrypt] in
      var password = bytes
      defer { password.resetBytes(in: 0..<password.count) }
      do { let text = try await encrypt(password); self?.finish(.success(text)) }
      catch { self?.finish(.failure(error)) }
    }
  }
  private func clear() { for field in [first, second] { field.text = nil; field.resignFirstResponder() } }
  private func finish(_ result: Result<String?, any Error>) {
    guard let reply else { return }
    self.reply = nil; work?.cancel(); clear()
    let deliver = { reply.resume(with: result) }
    if presentingViewController != nil { dismiss(animated: true, completion: deliver) } else { deliver() }
  }
}
