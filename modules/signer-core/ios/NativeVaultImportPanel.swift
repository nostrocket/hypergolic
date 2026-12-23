import UIKit
#if canImport(HypergolicIdentityStore)
import HypergolicIdentityStore
#endif

@MainActor final class NativePrivateKeyField: UITextField {
  override var accessibilityValue: String? {
    get { "Private entry is hidden" }
    set { }
  }
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(copy(_:)) || action == #selector(cut(_:)) { return false }
    return super.canPerformAction(action, withSender: sender)
  }
}

/// Native entry owns all text, paste and validation. It emits a C key owner, never text or bytes.
@MainActor final class NativeVaultImportPanel: UIViewController {
  private let input = NativePrivateKeyField()
  private let password = NativePrivateKeyField()
  private let proceed = UIButton(type: .system)
  private let status = UILabel()
  private let current: @Sendable () -> Bool
  private let complete: (NativeVaultKey?) -> Void
  init(current: @escaping @Sendable () -> Bool, complete: @escaping (NativeVaultKey?) -> Void) {
    self.current = current; self.complete = complete
    super.init(nibName: nil, bundle: nil); isModalInPresentation = true
  }
  required init?(coder: NSCoder) { nil }
  override func viewDidLoad() {
    super.viewDidLoad()
    nativeSecretField(input, name: "Private key or encrypted backup", identifier: "native-vault.import-secret")
    input.keyboardType = .asciiCapable; input.textContentType = nil
    input.addAction(UIAction { [weak self] _ in self?.inputChanged() }, for: .editingChanged)
    nativeSecretField(password, name: "Backup password", identifier: "native-vault.import-password")
    password.isHidden = true
    status.numberOfLines = 0; status.font = .preferredFont(forTextStyle: .body); status.adjustsFontForContentSizeCategory = true
    status.accessibilityIdentifier = "native-vault.import-status"
    let cancel = UIButton(type: .system); cancel.setTitle("Cancel", for: .normal)
    cancel.accessibilityIdentifier = "native-vault.import-cancel"
    cancel.addAction(UIAction { [weak self] _ in self?.clear(); self?.complete(nil) }, for: .touchUpInside)
    proceed.setTitle("Continue", for: .normal)
    proceed.accessibilityIdentifier = "native-vault.import-continue"
    proceed.addAction(UIAction { [weak self] _ in self?.prepare() }, for: .touchUpInside)
    layoutNativePanel([nativePanelText("Import an identity", style: .title2),
      nativePanelText("Enter your nsec, or an encrypted backup that starts with ncryptsec. Your private key stays in native storage. Import does not switch accounts until you confirm the transition."),
      input, password, status], cancel: cancel, primary: proceed)
  }
  func clear() {
    for field in [input, password] { field.text = nil; field.resignFirstResponder() }
    viewIfLoaded?.isHidden = true
  }
  private var entered: String { (input.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
  private var isEncrypted: Bool { entered.lowercased().hasPrefix("ncryptsec1") }
  private func inputChanged() { password.isHidden = !isEncrypted }
  private func say(_ text: String) {
    status.text = text
    UIAccessibility.post(notification: .announcement, argument: text)
  }
  private func deliver(_ key: NativeVaultKey) {
    clear()
    guard current() else { key.destroy(); complete(nil); return }
    complete(key)
  }
  private func prepare() {
    guard current(), UIApplication.shared.applicationState == .active else { clear(); complete(nil); return }
    if isEncrypted { openBackup(); return }
    do {
      let text = entered
      guard text.utf8.count <= 128 else { throw NativeVaultFailure.invalidInput }
      var secret = try NativeSignerSecretCodec.decodeNsec(text)
      defer { secret.resetBytes(in: 0..<secret.count) }
      deliver(try NativeVaultKey(secret: secret))
    } catch { input.text = nil; say("Enter a valid nsec private key or encrypted backup.") }
  }
  private func openBackup() {
    guard let secret = password.text, !secret.isEmpty else { say("Enter the password for this backup."); return }
    let text = Data(entered.lowercased().utf8), bytes = NativeBackupPassword.bytes(secret)
    let controls: [UIControl] = [input, password, proceed]
    for control in controls { control.isEnabled = false }
    say("Decrypting…")
    Task { [weak self] in
      let result = await Task.detached { () -> Result<NativeVaultKey, any Error> in
        var password = bytes
        defer { password.resetBytes(in: 0..<password.count) }
        return Result { try NativeVaultKey.openBackup(text: text, password: password) }
      }.value
      guard let self, self.viewIfLoaded?.isHidden == false else { try? result.get().destroy(); return }
      switch result {
      case .success(let key): self.deliver(key)
      case .failure(let error):
        for control in controls { control.isEnabled = true }
        self.say((error as? NativeBackupUnreadable)?.explanation ?? "The backup could not be opened. Try again.")
      }
    }
  }
}

/// Native opaque candidates are limited, expire independently and are consumed before commit.
final class NativeVaultCandidatePool: @unchecked Sendable {
  struct Candidate: Sendable {
    let handle: String; let pubkey: String; let key: NativeVaultKey
    let vaultID: String; let revision: UInt64; let epoch: UInt64; let expires: ContinuousClock.Instant
  }
  private let lock = NSLock()
  private var candidate: Candidate?
  private var consumed: Candidate?
  private let lifetime: Duration
  init() { lifetime = .seconds(120) }
  init(testingLifetime: Duration) { precondition(testingLifetime > .zero && testingLifetime <= .seconds(120)); lifetime = testingLifetime }
  func prepare(key: NativeVaultKey, vaultID: String, revision: UInt64, epoch: UInt64) throws -> String {
    try lock.withLock {
      candidate?.key.destroy(); consumed?.key.destroy(); consumed = nil; candidate = nil
      let row = Candidate(handle: UUID().uuidString.lowercased(), pubkey: try key.publicKey(), key: key,
        vaultID: vaultID, revision: revision, epoch: epoch, expires: .now.advanced(by: lifetime))
      candidate = row
      let parts = lifetime.components
      let delay = Double(parts.seconds) + Double(parts.attoseconds) / 1e18
      DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [weak self] in self?.cancel(row.handle); row.key.destroy() }
      return String(decoding: try JSONSerialization.data(withJSONObject: ["handle": row.handle, "pubkey": row.pubkey]), as: UTF8.self)
    }
  }
  func take(handle: String, vaultID: String, revision: UInt64, epoch: UInt64) throws -> Candidate {
    try lock.withLock {
      guard let row = candidate, row.handle == handle else { throw NativeVaultFailure.denied }
      candidate = nil // A failed commit cannot replay its candidate.
      guard row.vaultID == vaultID, row.revision == revision, row.epoch == epoch,
        ContinuousClock.now < row.expires else { row.key.destroy(); throw NativeVaultFailure.stale }
      consumed = row; return row
    }
  }
  func cancel(_ handle: String, beforeDestroy: @Sendable () -> Void = {}) {
    lock.withLock {
      guard candidate?.handle == handle || consumed?.handle == handle else { return }
      beforeDestroy()
      if candidate?.handle == handle { candidate?.key.destroy(); candidate = nil }
      if consumed?.handle == handle { consumed?.key.destroy(); consumed = nil }
    }
  }
  func cancelAll() { lock.withLock { candidate?.key.destroy(); consumed?.key.destroy(); candidate = nil; consumed = nil } }
  func release(_ handle: String) { cancel(handle) }
  deinit { candidate?.key.destroy(); consumed?.key.destroy() }
}
