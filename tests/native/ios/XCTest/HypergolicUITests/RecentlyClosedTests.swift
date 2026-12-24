import Network
import SQLite3
import XCTest

/// Scratch only: Recently closed and the Not saved notice in the whole app on a disposable offline Simulator.
@MainActor
final class RecentlyClosedTests: XCTestCase {
  private struct Failure: Error, CustomStringConvertible { let description: String }
  private static let other = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"  // Public key of the scalar 1.
  private static let event = "260c0022cd659e56261edfed046d1e8755bff8bcb22c7d6189a042fe2e5c3d6e"
  private let app = XCUIApplication(bundleIdentifier: "org.nostrocket.hypergolic.dev")
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private var captures = 0

  override func setUp() async throws {
    continueAfterFailure = false
    for host in ["1.1.1.1", "8.8.8.8", "github.com"] where await Self.reaches(host) { throw Failure(description: "The Simulator can reach \(host)") }
  }
  override func tearDown() async throws {
    capture("final")
    if (testRun?.totalFailureCount ?? 0) > 0 { print("On screen:\n" + app.debugDescription + springboard.alerts.debugDescription) }
  }

  func testRecentlyClosed() throws {
    app.launch()
    try tap("first-run-create", timeout: 90)
    let first = try openedIdentity()
    try openProfile()
    let mine = try XCTUnwrap(try workspaces().keys.first)
    try saved(mine, "Profile is saved as open") { self.card($0["sessions"]) != nil }
    let id = try XCTUnwrap(card(try workspaces()[mine]?["sessions"])?["id"] as? String)
    try closeProfile()
    try row(id)
    try saved(mine, "the closed napplet is saved") { self.card($0["closed"])?["id"] as? String == id && self.card($0["sessions"]) == nil }
    capture("closed-napplet-is-listed")

    try tap("home-closed-" + id)
    print("STEP review shown when reopening: \(try opened())")
    try saved(mine, "the reopened card is saved") { self.card($0["sessions"])?["id"] as? String == id && $0["closed"] == nil }
    capture("reopened-from-the-list")
    try home(); try noList()
    try tap("home-overview"); try tap("overview-card-" + id); _ = try opened()
    try closeProfile(); try row(id)
    app.terminate(); app.launch()
    XCTAssertEqual(try openedIdentity(), first)
    try home(); try row(id)
    capture("list-survives-a-restart")
    try tap("home-closed-" + id); _ = try opened()
    try closeProfile(); try row(id)

    let kept = try rows(except: "workspaces")
    try tap("Clear recently closed"); try noList()
    try saved(mine, "Clear is saved") { $0["closed"] == nil }
    XCTAssertEqual(try rows(except: "workspaces"), kept, "Clear changed more than the list")
    capture("clear-empties-only-the-list")
    app.terminate(); app.launch(); _ = try openedIdentity(); try home(); try noList()

    try openProfile(); try closeProfile()
    try saved(mine, "the closed napplet is saved") { self.card($0["closed"]) != nil }
    try useOtherIdentity(first)
    try leaveSettings(); try home(); try noList()
    capture("second-identity-does-not-see-the-list")
    try openProfile(); try closeProfile()
    try saved(Self.other, "the second list is saved") { self.card($0["closed"]) != nil }
    let second = try XCTUnwrap(card(try workspaces()[Self.other]?["closed"])?["id"] as? String)
    XCTAssertNotNil(card(try workspaces()[mine]?["closed"]))

    try tap("shell-settings"); try tap("settings-section-identity")
    try tap("identity-delete-" + mine); try tap("identity-delete-confirm")
    let question = app.alerts["Delete this identity?"]
    try until("the native deletion question", timeout: 30) { question.exists }
    capture("native-deletion-question"); question.buttons["Delete identity"].tap()
    try faceID()
    try until("the deleted identity to go", timeout: 60) { !self.app.buttons["identity-delete-" + mine].exists && !self.app.buttons["identity-delete-cancel-auth"].exists && !self.app.buttons["identity-delete-confirm"].exists }
    try until("the deleted identity's rows to go", timeout: 30) { ((try? self.users()) ?? [mine]).contains(mine) == false }
    XCTAssertNotNil(card(try workspaces()[Self.other]?["closed"]), "Deleting one identity changed the other list")
    try leaveSettings(); try home(); try row(second)
    capture("deleting-an-identity-erases-its-list-only")
    app.terminate(); app.launch(); _ = try openedIdentity(); try home(); try row(second)
    XCTAssertFalse(try users().contains(mine))
    capture("other-identity-keeps-its-list-after-a-restart")

  }

  func testNotSavedNotice() throws {
    app.launch()
    try tap("first-run-create", timeout: 90); _ = try openedIdentity()
    try openProfile(); try closeProfile()
    let user = try XCTUnwrap(try workspaces().keys.first)
    try saved(user, "the closed napplet is saved") { self.card($0["closed"]) != nil }
    let id = try XCTUnwrap(card(try workspaces()[user]?["closed"])?["id"] as? String)
    try tap("home-closed-" + id); _ = try opened(); pause(3)
    let lock = try open(database(), SQLITE_OPEN_READWRITE)
    XCTAssertEqual(sqlite3_exec(lock, "BEGIN IMMEDIATE", nil, nil, nil), SQLITE_OK, "The database lock was not taken")
    try menu("shell-pin")
    try notice(); places("napplet")
    XCUIDevice.shared.orientation = .landscapeLeft
    try until("full screen") { !self.app.buttons["shell-settings"].exists }
    pause(2); places("full-screen")
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.075, dy: 0.6)), to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.6))
    from.press(forDuration: 0.02, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0)
    places("full-screen-exit-button")
    XCUIDevice.shared.orientation = .portrait
    try until("portrait") { self.app.buttons["shell-napplet-menu"].exists }
    pause(2)
    try menu("shell-menu-overview"); pause(2); places("all-napplets")
    try home(); places("home")
    try tap("workspace-save-retry"); pause(4); try notice()
    XCTAssertNil(card(try workspaces()[user]?["pins"]), "The pin was saved while the database was locked")
    XCTAssertEqual(sqlite3_exec(lock, "ROLLBACK", nil, nil, nil), SQLITE_OK); sqlite3_close(lock)
    try tap("workspace-save-retry")
    try until("the notice to go") { !self.app.buttons["workspace-save-retry"].exists && !self.noticeText.exists }
    try saved(user, "Retry saves the pin") { self.card($0["pins"]) != nil }
    capture("retry-saves")
  }

  private var noticeText: XCUIElement { app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Not saved.'")).firstMatch }
  private func notice() throws {
    try until("the Not saved notice", timeout: 30) { self.noticeText.exists && self.app.buttons["workspace-save-retry"].exists }
    XCTAssertEqual(noticeText.label, "Not saved. Your latest changes to Home and open napplets will be lost if the app closes.")
  }
  /// Prints where the notice sits against the controls around it, and takes a picture.
  private func places(_ name: String) {
    capture("notice-" + name)
    let exit = app.buttons["fullscreen-overview"], web = app.webViews.firstMatch
    var line = "STEP boxes \(name): screen \(app.frame) notice \(noticeText.frame) retry \(app.buttons["workspace-save-retry"].frame)"
    if exit.exists { line += " exit \(exit.frame)" }
    if web.exists { line += " web \(web.frame)" }
    if app.buttons["shell-settings"].firstMatch.exists { line += " account \(app.buttons["shell-settings"].firstMatch.frame)" }
    print(line)
  }

  private func openProfile() throws {
    try leaveSettings()
    try tap("shell-settings"); try tap("settings-section-defaults")
    // A registered napplet has no Open button.
    let launch = app.buttons["routing-packaged-profile-profile"].firstMatch, remove = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'routing-remove-'")).firstMatch
    try until("the Profile choice", timeout: 30) { launch.exists || remove.exists }
    if !launch.exists { try tap(remove.identifier) }
    try tap("routing-packaged-profile-profile")
    _ = try opened()
  }
  /// Waits for the Profile card. Returns whether a review was shown first.
  private func opened() throws -> Bool {
    var reviewed = false
    let approve = app.buttons.matching(NSPredicate(format: "identifier == 'routing-package-approve' OR identifier BEGINSWITH 'published-approve'")).firstMatch
    try until("the Profile napplet", timeout: 60) {
      if approve.exists && approve.isHittable && approve.isEnabled { approve.tap(); reviewed = true; self.pause(1.5); return false }
      let title = self.app.descendants(matching: .any)["focused-napplet-name"].firstMatch
      return title.exists && title.label == "Profile" && self.app.buttons["shell-napplet-menu"].isHittable
    }
    return reviewed
  }
  /// A tap while a card is still moving into place is ignored, so open the menu again if it did not show.
  private func menu(_ action: String) throws {
    for attempt in 1...4 where !app.buttons[action].exists {
      if attempt > 1 { print("STEP menu tap \(attempt)") }
      pause(1); try tap("shell-napplet-menu")
      _ = app.buttons[action].firstMatch.waitForExistence(timeout: 5)
    }
    try tap(action)
  }
  private func closeProfile() throws {
    try menu("shell-close"); pause(1.5)
    if app.buttons["close-confirm"].exists { try tap("close-confirm"); pause(1.5) }
    try home()
  }
  private var isHome: Bool { app.buttons["home-overview"].exists && !app.buttons["shell-napplet-menu"].exists }
  private func home() throws {
    for _ in 0..<5 where !isHome {
      let button = app.buttons["shell-home-button"].firstMatch
      if button.exists && button.isHittable { button.tap() }
      pause(1.5)
    }
    try until("Home") { self.isHome }
  }
  private func leaveSettings() throws {
    for _ in 0..<5 {
      if let button = ["settings-room-back", "settings-done"].map({ app.buttons[$0].firstMatch }).first(where: { $0.exists && $0.isHittable }) { button.tap(); pause(1) } else { return }
    }
  }
  private func row(_ id: String) throws {
    let found = app.buttons["home-closed-" + id].firstMatch
    try until("a Recently closed row") { found.exists }
    XCTAssertEqual(found.label, "Open Profile")
  }
  private func noList() throws {
    try until("Home without Recently closed") { self.isHome && self.app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'home-closed-'")).count == 0 && !self.app.staticTexts["Recently closed"].exists }
  }
  private func useOtherIdentity(_ first: String) throws {
    try tap("shell-settings"); try tap("settings-section-identity"); try tap("settings-public-identity")
    let field = app.descendants(matching: .any)["identity-public-key"].firstMatch
    try until("the public key field") { field.exists && field.isHittable }
    // The simulated keyboard can put fast typing in the wrong order.
    for attempt in 1...4 where field.value as? String != Self.other {
      if attempt > 1 { print("STEP retyping the key"); field.tap(); field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 70)) } else { field.tap() }
      field.typeText(Self.other); pause(1)
    }
    XCTAssertEqual(field.value as? String, Self.other)
    try tap("identity-public-review"); try tap("identity-change-confirm")
    let alert = app.alerts["Use public identity?"]
    try until("the native confirmation", timeout: 30) { alert.exists }
    alert.buttons["Use public identity"].tap()
    try until("the second identity", timeout: 60) {
      let settings = self.app.buttons["shell-settings"].firstMatch
      return settings.exists && settings.label.contains("npub1") && !settings.label.contains(first)
    }
  }
  /// The system asks once whether the app may use Face ID, then shows its prompt. Either can come late.
  private func faceID() throws {
    let permission = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["OK", "Allow"])).firstMatch
    for attempt in 1...12 {
      pause(2.5)
      let error = app.staticTexts["identity-change-error"].firstMatch
      if error.exists { throw Failure(description: "Deletion failed on try \(attempt): " + error.label) }
      if !app.staticTexts["identity-delete-npub"].exists && app.buttons["settings-public-identity"].exists { print("STEP deleted by try \(attempt)"); return }
      if attempt < 5 { capture("face-id-\(attempt)") }
      if permission.exists { print("STEP Face ID permission on try \(attempt)"); permission.tap(); continue }
      CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("com.apple.BiometricKit_Sim.pearl.match" as CFString), nil, nil, true)
    }
    print("STEP system screen: " + springboard.debugDescription.replacingOccurrences(of: "\n", with: " / ").prefix(3000))
    throw Failure(description: "Face ID never finished")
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

  // The app's own databases, read and locked from outside.
  private func folder() throws -> URL {
    guard let data = ProcessInfo.processInfo.environment["APP_DATA"], !data.isEmpty else { throw Failure(description: "Missing APP_DATA") }
    let files = FileManager.default.enumerator(at: URL(fileURLWithPath: data), includingPropertiesForKeys: nil)
    while let file = files?.nextObject() as? URL { if file.lastPathComponent == "hypergolic-shell-v1.db" { return file.deletingLastPathComponent() } }
    throw Failure(description: "No workspace database")
  }
  private func database() throws -> URL { try folder().appending(path: "hypergolic-shell-v1.db") }
  private func open(_ file: URL, _ flags: Int32) throws -> OpaquePointer {
    var handle: OpaquePointer?
    guard sqlite3_open_v2(file.path, &handle, flags, nil) == SQLITE_OK, let handle else { throw Failure(description: "Cannot open " + file.lastPathComponent) }
    sqlite3_busy_timeout(handle, 5000)
    return handle
  }
  private func query(_ handle: OpaquePointer, _ sql: String) throws -> [[String]] {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK else { throw Failure(description: String(cString: sqlite3_errmsg(handle))) }
    defer { sqlite3_finalize(statement) }
    var found: [[String]] = []
    while sqlite3_step(statement) == SQLITE_ROW {
      found.append((0..<sqlite3_column_count(statement)).map { sqlite3_column_text(statement, $0).map { String(cString: $0) } ?? "NULL" })
    }
    return found
  }
  private func workspaces() throws -> [String: [String: Any]] {
    let handle = try open(database(), SQLITE_OPEN_READWRITE); defer { sqlite3_close(handle) }
    var found: [String: [String: Any]] = [:]
    for row in try query(handle, "SELECT user, payload FROM workspaces") { found[row[0]] = try JSONSerialization.jsonObject(with: Data(row[1].utf8)) as? [String: Any] }
    return found
  }
  /// Every row with a user column in every app database.
  private func each(_ visit: (String, OpaquePointer) throws -> Void) throws {
    for file in try FileManager.default.contentsOfDirectory(at: folder(), includingPropertiesForKeys: nil).sorted(by: { $0.path < $1.path }) where file.pathExtension == "db" {
      let handle = try open(file, SQLITE_OPEN_READWRITE); defer { sqlite3_close(handle) }
      for table in try query(handle, "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").map({ $0[0] })
      where try query(handle, "PRAGMA table_info(\"\(table)\")").contains(where: { $0[1] == "user" }) { try visit(table, handle) }
    }
  }
  private func rows(except skipped: String) throws -> [String] {
    var found: [String] = []
    try each { table, handle in if table != skipped { found += try query(handle, "SELECT * FROM \"\(table)\"").map { table + ":" + $0.joined(separator: "|") } } }
    return found
  }
  private func users() throws -> Set<String> {
    var found = Set<String>()
    // Main already leaves the downloaded napplet code behind when an identity is deleted.
    try each { table, handle in if table == "verified_published_artifacts" { return }; found.formUnion(try query(handle, "SELECT user FROM \"\(table)\"").map { $0[0] }) }
    return found
  }
  private func card(_ items: Any?) -> [String: Any]? { (items as? [[String: Any]])?.first { $0["eventId"] as? String == Self.event } }
  private func saved(_ user: String, _ message: String, _ accepts: ([String: Any]) -> Bool) throws {
    try until(message) { (try? self.workspaces()[user]).flatMap { $0 }.map(accepts) ?? false }
  }

  private func pause(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
  private func tap(_ identifier: String, timeout: TimeInterval = 30) throws {
    let button = app.buttons[identifier].firstMatch
    try until(identifier, timeout: timeout) { button.exists }
    for attempt in 0..<16 {
      // Profile can ask for its topic long after it opened.
      let topic = app.buttons["routing-approve"].firstMatch
      if topic.exists && topic.isHittable { print("STEP topic review allowed"); topic.tap(); pause(1.5) }
      if button.exists && button.isHittable && button.isEnabled { button.tap(); return }
      if attempt < 2 { pause(0.5) } else if attempt < 9 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    throw Failure(description: "Not reached: " + identifier)
  }
  private func until(_ description: String, timeout: TimeInterval = 20, _ condition: () -> Bool) throws {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if condition() { return }
      pause(0.3)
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
