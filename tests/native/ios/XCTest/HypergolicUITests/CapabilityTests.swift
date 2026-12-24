import Network
import XCTest

/// Scratch only: Discover, Shortwave (a Nearby napplet) and Upload Lab on a disposable offline Simulator.
@MainActor
final class CapabilityTests: XCTestCase {
  private struct Failure: Error, CustomStringConvertible { let description: String }
  private let app = XCUIApplication(bundleIdentifier: "org.nostrocket.hypergolic.dev")
  private var captures = 0

  override func setUp() async throws {
    continueAfterFailure = false
    for host in ["1.1.1.1", "8.8.8.8", "github.com"] where await Self.reaches(host) { throw Failure(description: "The Simulator can reach \(host)") }
    app.launch()
    try tap("first-run-create", timeout: 90)
    try until("an open identity", timeout: 90) { self.app.buttons["shell-settings"].firstMatch.label.contains("npub1") }
  }
  override func tearDown() async throws {
    capture("final")
    if (testRun?.totalFailureCount ?? 0) > 0 { print("On screen:\n" + app.debugDescription) }
  }

  func testDiscover() throws {
    try home()
    try tap("home-pin-napplet-discovery-1")
    try focused("Discover")
    try until("the Discover directory", timeout: 60) { self.text("Recently published").exists }
    XCTAssertFalse(text("Directory access is unavailable").exists, "Discover has no relay access")
    try until("the offline notice", timeout: 90) { self.text("usable response").exists || self.text("Refresh to check").exists }
    capture("discover-opens")
  }

  func testUpload() throws {
    try lab("upload-lab", "Request PNG upload")
    try request()
    capture("upload-review")
    try tap("upload-reject")
    try until("a rejected upload") { self.text("Upload cancelled").exists }
    capture("rejected-upload-is-refused")
    if app.buttons["upload-outcome"].exists { try tap("upload-outcome") }
    try request(); try tap("upload-approve")
    try until("an upload result", timeout: 90) {
      if self.app.buttons["signer.approve"].exists && self.app.buttons["signer.approve"].isHittable { self.capture("upload-signing-review"); self.app.buttons["signer.approve"].tap() }
      return self.app.buttons["upload-outcome"].exists
    }
    print("STEP UPLOAD " + app.buttons["upload-outcome"].label)
    capture("approved-upload-is-attempted")
  }

  /// The lab says what it is waiting for, which separates a tap that did nothing from a review that never came.
  private func request() throws {
    for attempt in 1...3 {
      pause(2); try web("Request PNG upload")
      if (try? until("the upload review", timeout: 25) { self.app.buttons["upload-approve"].exists && self.app.buttons["upload-approve"].isEnabled }) != nil { print("STEP review came on tap \(attempt)"); return }
      let status = ["Ready to request", "Waiting for trusted", "Upload ", "failed", "denied"].filter { self.text($0).exists }.map { self.text($0).label }
      print("STEP no review after tap \(attempt): \(status)")
    }
    throw Failure(description: "The upload review never came")
  }

  func testShortwave() throws {
    try tap("shell-settings"); try tap("settings-section-defaults"); try tap("routing-packaged-chat-nearby-group-chat")
    try until("the launch review", timeout: 30) { self.app.buttons["routing-package-approve"].exists }
    capture("shortwave-launch-review")
    try tap("routing-package-approve")
    try focused("Shortwave")
    try until("Shortwave with its Nearby grant", timeout: 60) { self.button("New room").exists }
    capture("shortwave-opens")
    try web("New room")
    let name = app.webViews.textFields.firstMatch
    try until("the room name") { name.exists && name.isHittable }
    name.tap(); name.typeText("Testroom"); pause(1)
    try web("Create room"); try tap("neighbor-review-cancel")
    try until("a cancelled room") { self.text("The room was not created").exists }
    capture("cancelled-room-is-refused")
    try web("Create room")
    try until("the Nearby review") { self.app.buttons["neighbor-review-approve"].exists }
    capture("nearby-review"); try tap("neighbor-review-approve")
    pause(8)
    // Shortwave can leave its dialog open although the room was created.
    if button("Close").exists {
      capture("dialog-still-open"); try web("Close"); pause(1)
      let row = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Testroom'")).firstMatch
      try until("the new room in the list") { row.exists && row.isHittable }
      row.tap()
    }
    try until("the new room", timeout: 30) { self.button("Room details").exists }
    capture("room-created")
    let composer = app.webViews.textViews.firstMatch
    try until("the composer") { composer.exists && composer.isHittable }
    composer.tap(); composer.typeText("Hello"); pause(1)
    try web("Send message")
    try until("the message result", timeout: 60) {
      self.app.buttons["signer.approve"].exists || ["Waiting for a connection", "Sent", "Not sent", "Send unconfirmed"].contains { self.text($0).exists }
    }
    if app.buttons["signer.approve"].exists {
      capture("message-signing-review")
      XCTAssertTrue(app.textViews.allElementsBoundByIndex.contains { $0.value as? String == "Hello" }, "The review does not show the message")
      app.buttons["signer.approve"].tap(); pause(6)
    }
    capture("message-after-sending")
    print("STEP TEXTS " + app.webViews.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " | "))
    app.terminate(); app.launch()
    try focused("Shortwave")
    try until("Shortwave after a restart", timeout: 60) { self.button("New room").exists || self.button("Back to chats").exists }
    if button("Back to chats").exists { try web("Back to chats") }
    try until("the room after a restart", timeout: 30) { self.app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Testroom'")).firstMatch.exists }
    capture("restart-keeps-the-room")
  }

  private func text(_ part: String) -> XCUIElement { app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }
  private func button(_ title: String) -> XCUIElement { app.webViews.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch }
  private func web(_ title: String) throws {
    let found = button(title)
    try until(title, timeout: 30) { found.exists && found.isEnabled }
    for attempt in 0..<8 {
      if found.isHittable { found.tap(); return }
      if attempt < 4 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    throw Failure(description: "Not reached: " + title)
  }
  private func focused(_ title: String) throws {
    try until(title, timeout: 60) { let found = self.app.descendants(matching: .any)["focused-napplet-name"].firstMatch; return found.exists && found.label == title }
  }
  private func lab(_ name: String, _ ready: String) throws {
    let failed = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Runtime unavailable:'")).firstMatch
    for _ in 0..<3 {
      try tap("shell-settings", timeout: 60); try tap("settings-section-developer"); try tap("settings-open-" + name)
      try until(name, timeout: 60) { self.button(ready).exists || failed.exists }
      if button(ready).exists { return }
      print("STEP slow start: " + failed.label)
    }
    throw Failure(description: name + " did not start")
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
