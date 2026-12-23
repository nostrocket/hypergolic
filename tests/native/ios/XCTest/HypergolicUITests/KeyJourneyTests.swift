import Network
import XCTest

/// First run, encrypted backup, restore and recovery in the whole app on a disposable Simulator with Face ID
/// enrolled. The identities are throwaway, but the test still refuses to run while it can reach the internet.
/// The runner passes the app's data folder, because one test damages the stored vault.
@MainActor
final class KeyJourneyTests: XCTestCase {
  private struct Failure: Error, CustomStringConvertible { let description: String }
  private static let outside = ["1.1.1.1", "8.8.8.8", "github.com"]
  private static let password = "throwaway-journey-pass"
  private let app = XCUIApplication(bundleIdentifier: "org.nostrocket.hypergolic.dev")
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private var captures = 0

  override func setUp() async throws {
    continueAfterFailure = false
    for host in Self.outside where await Self.reaches(host) { throw Failure(description: "The Simulator can reach \(host)") }
  }
  override func tearDown() async throws {
    capture("final")
    if (testRun?.totalFailureCount ?? 0) > 0 { print("On screen:\n" + app.debugDescription + springboard.alerts.debugDescription) }
  }

  func testCreateAndBackUp() throws {
    app.launch()
    try firstRun()
    capture("first-run")
    try tap("first-run-import")
    let key = app.secureTextFields["native-vault.import-secret"]
    try until("the key panel") { key.isHittable }
    capture("key-panel")
    key.tap(); key.typeText("nsec1notakey")
    app.buttons["native-vault.import-continue"].tap()
    try until("the invalid key message") { self.app.staticTexts["native-vault.import-status"].label.hasPrefix("Enter a valid nsec") }
    app.buttons["native-vault.import-cancel"].tap()
    try firstRun()
    XCTAssertTrue(try vaultFiles().isEmpty, "Cancelling the key panel stored something")
    try tap("first-run-create")
    let npub = try openedIdentity()
    app.terminate(); app.launch()
    XCTAssertEqual(try openedIdentity(), npub, "The restart opened a different identity")
    capture("created-identity-survives-a-restart")

    try openBackup()
    capture("backup-review")
    try tap("identity-backup-encrypt")
    try faceID(match: false)
    try until("the declined backup message", timeout: 30) { self.app.staticTexts["identity-backup-error"].exists }
    capture("declined-face-id-makes-no-backup")
    try tap("identity-backup-encrypt")
    try faceID(match: true)
    let first = app.secureTextFields["native-vault.backup-password"], second = app.secureTextFields["native-vault.backup-password-repeat"]
    try until("the password panel", timeout: 30) { first.isHittable }
    XCUIDevice.shared.press(.home)
    try until("the app left the screen") { self.app.state != .runningForeground }
    app.activate()
    try until("the password panel closed") { !first.exists }
    capture("leaving-the-app-closes-the-password-panel")

    if !app.buttons["identity-backup-encrypt"].exists { try tap("identity-backup-start") }
    try tap("identity-backup-encrypt")
    try faceID(match: true)
    try until("the password panel", timeout: 30) { first.isHittable }
    let status = app.staticTexts["native-vault.backup-status"], encrypt = app.buttons["native-vault.backup-encrypt"]
    try type("short", into: first)
    try pressPanel(encrypt)
    try until("the length message") { status.label == "Use at least 12 characters." }
    try type(Self.password, into: first, replacing: true)
    try type(Self.password + "x", into: second)
    capture("password-panel")
    try pressPanel(encrypt)
    try until("the mismatch message") { status.label == "The passwords do not match." }
    try type(Self.password, into: second, replacing: true)
    try pressPanel(encrypt)
    try until("the finished backup", timeout: 60) { self.app.buttons["identity-backup-save"].exists }
    capture("encrypted-backup-ready")
    try saveFile()
    try share()
    try tap("identity-backup-copy")
    try until("the copied notice") { self.notice.hasPrefix("Backup copied.") }
    capture("copied-backup")
    try tap("identity-backup-done")

    try tap("identity-backup-start")
    try tap("identity-backup-confirm")
    try faceID(match: true)
    try until("the private key panel", timeout: 30) { self.app.staticTexts["Identity backup"].exists && self.app.buttons["Keep showing"].exists }
    XCTAssertFalse(app.debugDescription.contains("nsec1"), "The private key is readable through accessibility")
    capture("private-key-panel")
    app.buttons["Keep showing"].tap()
    app.buttons["Done"].firstMatch.tap()
    try tap("identity-backup-written")
    capture("back-in-the-identity-room")
  }

  func testRecoverFromABackup() throws {
    app.launch()
    try firstRun()
    try tap("first-run-create")
    let npub = try openedIdentity()
    app.terminate()
    let file = try XCTUnwrap(try vaultFiles().first), healthy = try Data(contentsOf: file)
    var damaged = healthy; damaged[damaged.count - 1] ^= 1
    try overwrite(file, damaged)
    app.launch()
    let restore = app.buttons["identity-recovery-restore"]
    try until("the recovery screen", timeout: 60) { restore.exists }
    capture("damaged-vault-offers-a-restore")
    try tap("identity-recovery-report")
    try until("the copied report") { self.app.buttons["identity-recovery-report"].label == "Report copied" }
    XCUIDevice.shared.press(.home); app.activate()
    try tap("identity-recovery-restore")
    try until("the key panel") { self.app.buttons["native-vault.import-cancel"].isHittable }
    app.buttons["native-vault.import-cancel"].tap()
    try until("the recovery screen") { restore.exists }
    XCTAssertEqual(try Data(contentsOf: file), damaged, "Backing out of a restore changed the vault")

    // The record becomes readable again before the restore finishes. It must win.
    try overwrite(file, healthy)
    try tap("identity-recovery-restore")
    try enterBackup(environment("BACKUP"), password: Self.password)
    try useIdentity()
    try until("the request to restart", timeout: 60) { self.app.staticTexts["Restart Hypergolic"].exists }
    XCTAssertEqual(try Data(contentsOf: file), healthy, "A restore replaced a vault that could be opened")
    capture("readable-vault-is-never-replaced")
    app.terminate(); app.launch()
    XCTAssertEqual(try openedIdentity(), npub)

    // Copy the backup again, then paste it into the restore panel as a person would.
    try openBackup()
    try tap("identity-backup-encrypt")
    try faceID(match: true)
    let first = app.secureTextFields["native-vault.backup-password"], second = app.secureTextFields["native-vault.backup-password-repeat"]
    try until("the password panel", timeout: 30) { first.isHittable }
    try type(Self.password, into: first); try type(Self.password, into: second)
    try pressPanel(app.buttons["native-vault.backup-encrypt"])
    try until("the finished backup", timeout: 60) { self.app.buttons["identity-backup-copy"].exists }
    try tap("identity-backup-copy")
    try until("the copied notice") { self.notice.hasPrefix("Backup copied.") }
    app.terminate()
    try overwrite(file, damaged)
    app.launch()
    try tap("identity-recovery-restore", timeout: 60)
    try enterBackup(nil, password: Self.password)
    try useIdentity()
    XCTAssertEqual(try openedIdentity(), npub, "The restore opened a different identity")
    capture("restored-from-the-pasted-backup")
    let kept = try FileManager.default.contentsOfDirectory(at: support(), includingPropertiesForKeys: nil)
      .filter { $0.lastPathComponent.hasPrefix("NativeSigner-v1-damaged-") }
    XCTAssertEqual(kept.count, 1)
    let record = try XCTUnwrap(try sealed(in: kept[0]).first)
    XCTAssertEqual(try Data(contentsOf: record), damaged, "The damaged vault was not kept unchanged")
    app.terminate(); app.launch()
    XCTAssertEqual(try openedIdentity(), npub, "The restored identity did not survive a restart")
  }

  /// Runs after the app is removed and installed again, so it also covers a Keychain left by the old installation.
  func testFirstRunOpensABackupFromNostrTools() throws {
    app.launch()
    try firstRun()
    capture("first-run-after-reinstalling")
    try tap("first-run-import")
    try enterBackup(environment("BACKUP"), password: "the-wrong-password")
    let status = app.staticTexts["native-vault.import-status"]
    try until("the wrong password message", timeout: 60) { status.label.contains("password is wrong") }
    capture("wrong-password-is-explained")
    let password = app.secureTextFields["native-vault.import-password"]
    try type(Self.password, into: password, replacing: true)
    try pressPanel(app.buttons["native-vault.import-continue"])
    try useIdentity()
    XCTAssertEqual(try openedIdentity(), try environment("BACKUP_NPUB"))
    app.terminate(); app.launch()
    XCTAssertEqual(try openedIdentity(), try environment("BACKUP_NPUB"))
    capture("first-run-opens-a-backup-from-nostr-tools")
  }

  private var notice: String { let text = app.staticTexts["identity-backup-delivered"]; return text.exists ? text.label : "" }

  private func firstRun() throws {
    try until("the first-run choices", timeout: 90) {
      ["first-run-create", "first-run-import", "first-run-signer"].allSatisfy { self.app.buttons[$0].exists }
    }
  }

  private func openBackup() throws {
    try tap("shell-settings", timeout: 60)
    try tap("settings-section-identity")
    try tap("identity-backup-start")
    try until("the backup review") { self.app.buttons["identity-backup-encrypt"].exists }
  }

  private func enterBackup(_ backup: String?, password: String) throws {
    let key = app.secureTextFields["native-vault.import-secret"], secret = app.secureTextFields["native-vault.import-password"]
    try until("the key panel", timeout: 30) { key.isHittable }
    if let backup { try type(backup, into: key) } else {
      key.tap(); key.press(forDuration: 1.2)
      let paste = app.menuItems["Paste"]
      try until("the Paste command") { paste.exists }
      paste.tap()
    }
    try until("the password field", timeout: 30) { secret.exists && secret.isHittable }
    capture("key-panel-with-a-backup")
    try type(password, into: secret)
    try pressPanel(app.buttons["native-vault.import-continue"])
  }

  /// The native confirmation names the exact public key before anything is stored.
  private func useIdentity() throws {
    let alert = app.alerts["Use this identity?"]
    try until("the identity confirmation", timeout: 60) { alert.exists }
    capture("identity-confirmation")
    alert.buttons["Use this identity"].tap()
  }

  /// The system owns this prompt. The first one also asks whether the app may use Face ID at all.
  private func faceID(match: Bool) throws {
    let permission = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "Allow"])).firstMatch
    if permission.waitForExistence(timeout: 4) { capture("face-id-permission"); permission.tap() }
    RunLoop.current.run(until: Date().addingTimeInterval(1.5))
    for _ in 0..<(match ? 1 : 2) {
      let name = "com.apple.BiometricKit_Sim.pearl." + (match ? "match" : "nomatch")
      CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name as CFString), nil, nil, true)
      RunLoop.current.run(until: Date().addingTimeInterval(1.5))
    }
    if match { return }
    capture("face-id-not-recognized")
    // Enough failed attempts end the request. Otherwise the person closes the prompt.
    let cancel = springboard.buttons["Cancel"].firstMatch
    if cancel.exists && cancel.isHittable { cancel.tap() }
  }

  private func saveFile() throws {
    try tap("identity-backup-save")
    let save = app.buttons.matching(NSPredicate(format: "label IN %@", ["Save", "Move", "Export"])).firstMatch
    try until("the file picker", timeout: 40) { save.exists }
    capture("file-picker")
    if !save.isEnabled {
      let local = app.descendants(matching: .any)["On My iPhone"].firstMatch
      if local.exists { local.tap() }
      try until("a folder to save in") { save.isEnabled }
    }
    save.tap()
    try until("the saved notice", timeout: 30) { self.notice == "Backup file saved." }
    capture("saved-file")
  }

  private func share() throws {
    try tap("identity-backup-share")
    let sheet = app.otherElements["ActivityListView"].firstMatch
    try until("the share sheet", timeout: 40) { sheet.exists }
    capture("share-sheet")
    let close = app.buttons.matching(NSPredicate(format: "identifier == 'header.closeButton' OR label == 'Close'")).firstMatch
    let outside = app.descendants(matching: .any)["PopoverDismissRegion"]
    if close.exists && close.isHittable {
      close.tap()
    } else if outside.exists {
      // Between the last button and the sheet. A tap at the very top goes to the status bar instead.
      outside.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.525)).tap()
    } else {
      app.swipeDown(velocity: .fast)
    }
    if !sheet.waitForNonExistence(timeout: 10) {
      print("STEP share-sheet-needs-a-drag")
      let top = sheet.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02))
      top.press(forDuration: 0.1, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 350)))
    }
    try until("the share sheet closed") { !sheet.exists }
    XCTAssertNotEqual(notice, "Backup shared.", "A cancelled share was reported as shared")
  }

  private func type(_ text: String, into field: XCUIElement, replacing: Bool = false) throws {
    try until("a text field") { field.exists && field.isEnabled }
    if !field.isHittable { app.swipeUp(velocity: .slow) }
    field.tap()
    // A hidden field gives no text to a test, so clear more than the longest password used here.
    if replacing { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30)) }
    field.typeText(text)
  }

  private func pressPanel(_ button: XCUIElement) throws {
    for _ in 0..<4 where !button.isHittable { app.swipeUp(velocity: .slow) }
    try until("the panel button") { button.isHittable && button.isEnabled }
    button.tap()
  }

  private func openedIdentity() throws -> String {
    let settings = app.buttons["shell-settings"].firstMatch
    var found: String?
    try until("an open identity", timeout: 90) {
      guard settings.exists, let range = settings.label.range(of: "npub1[a-z0-9]{58}", options: .regularExpression) else { return false }
      found = String(settings.label[range]); return true
    }
    return try XCTUnwrap(found)
  }

  private func environment(_ name: String) throws -> String {
    guard let value = ProcessInfo.processInfo.environment[name], !value.isEmpty else { throw Failure(description: "Missing " + name) }
    return value
  }
  private func support() throws -> URL {
    URL(fileURLWithPath: try environment("APP_DATA")).appending(path: "Library/Application Support")
  }
  private func sealed(in folder: URL) throws -> [URL] {
    guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
    return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "sealed" }
  }
  private func vaultFiles() throws -> [URL] { try sealed(in: support().appending(path: "NativeSigner-v1")) }
  /// Writes in place, so the file keeps the permissions and backup exclusion the app checks.
  private func overwrite(_ file: URL, _ data: Data) throws {
    let handle = try FileHandle(forWritingTo: file); defer { try? handle.close() }
    try handle.write(contentsOf: data); try handle.truncate(atOffset: UInt64(data.count))
  }

  private func tap(_ identifier: String, timeout: TimeInterval = 30) throws {
    let button = app.buttons[identifier].firstMatch
    try until(identifier, timeout: timeout) { button.exists }
    for attempt in 0..<16 {
      if button.exists && button.isHittable { button.tap(); return }
      if attempt < 8 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    throw Failure(description: "Not reached: " + identifier)
  }

  private func until(_ description: String, timeout: TimeInterval = 20, _ condition: () -> Bool) throws {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if condition() { return }
      RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    } while Date() < deadline
    throw Failure(description: "Timed out: " + description)
  }

  private func capture(_ name: String) {
    captures += 1
    let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screen.name = String(format: "%02d-", captures) + name
    screen.lifetime = .keepAlways
    add(screen)
    print("STEP " + name)
  }

  private static func reaches(_ host: String) async -> Bool {
    let connection = NWConnection(host: NWEndpoint.Host(host), port: 443, using: .tcp)
    connection.start(queue: .global())
    defer { connection.cancel() }
    for _ in 0..<20 {
      if case .ready = connection.state { return true }
      try? await Task.sleep(for: .milliseconds(250))
    }
    return false
  }
}
