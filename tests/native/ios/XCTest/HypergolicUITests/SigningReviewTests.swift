import Network
import XCTest

/// The whole app on a disposable Simulator: read, decline, leave, pause and approve one signing review.
/// The approved test note is real, so nothing is sent to the app while the Simulator can reach the internet.
@MainActor
final class SigningReviewTests: XCTestCase {
  private struct Failure: Error, CustomStringConvertible { let description: String }
  private static let note = "Approval Lab test note"
  private static let outside = ["1.1.1.1", "8.8.8.8", "github.com"]
  /// Both follow a completed signature. A declined or failed signature reads differently.
  private static let signedWithoutRelay = ["No relay accepted the event.", "Publication could not be confirmed."]
  private let app = XCUIApplication(bundleIdentifier: "org.nostrocket.hypergolic.dev")
  private var captures = 0

  override func setUp() async throws { continueAfterFailure = false }
  override func tearDown() async throws {
    capture("final")
    // The job log alone should explain a failure.
    if (testRun?.totalFailureCount ?? 0) > 0 { print("On screen:\n" + app.debugDescription) }
  }

  func testReviewDeclineLeavePauseApprove() async throws {
    for host in Self.outside where await Self.reaches(host) {
      throw Failure(description: "The Simulator can reach \(host). The approved test note would be published.")
    }
    app.launch()
    try press("shell-settings", timeout: 90)
    try press("settings-section-developer")
    try press("settings-open-approval-lab")

    try send("Send note")
    try review()
    capture("signing-review")
    try reveal(app.buttons["signer.details"], "Show details").tap()
    let exact = try reveal(app.textViews["signer.exactEvent"], "the exact event")
    XCTAssertTrue((exact.value as? String ?? "").contains("\"" + Self.note + "\""), "The exact event does not hold the note")
    capture("signing-review-details")
    app.buttons["signer.reject"].tap()
    try refused(1)
    capture("declined-request-is-refused")

    try send("Send 3 notes")
    try review()
    XCUIDevice.shared.press(.home)
    try until("The app left the screen") { self.app.state != .runningForeground }
    app.activate()
    try until("The next review waits for the user", timeout: 30) { self.app.buttons["approval-resume"].isHittable }
    XCTAssertFalse(app.buttons["signer.approve"].exists, "The review stayed open")
    try refused(2)
    capture("leaving-the-app-declines-the-open-review")

    try press("approval-resume")
    try review()
    app.buttons["signer.pause"].tap()
    try refused(3)
    try until("The last review waits for the user") { self.app.buttons["approval-resume"].isHittable }
    capture("decline-and-pause-holds-the-next-review")

    try press("approval-resume")
    try review()
    app.buttons["signer.approve"].tap()
    let outcome = app.buttons["approval-outcome"]
    try until("The signed outcome", timeout: 90) { outcome.exists }
    XCTAssertTrue(Self.signedWithoutRelay.contains { outcome.label.hasPrefix($0) }, "Not signed: " + outcome.label)
    capture("approved-request-is-signed")
  }

  /// The one signing review, which must name the action and show the note before it can be approved.
  private func review() throws {
    let approve = app.buttons["signer.approve"]
    try until("A signing review that can be approved", timeout: 30) { approve.exists && approve.isHittable && approve.isEnabled }
    XCTAssertTrue(app.staticTexts["Publish a note"].exists, "The review does not name the action")
    XCTAssertTrue(app.textViews.allElementsBoundByIndex.contains { $0.value as? String == Self.note }, "The review does not show the note")
  }

  private func send(_ title: String) throws {
    let buttons = app.webViews.buttons.matching(NSPredicate(format: "label == %@", title))
    try until(title, timeout: 60) { buttons.firstMatch.exists && buttons.firstMatch.isEnabled }
    try reveal(buttons.firstMatch, title).tap()
  }

  private func refused(_ number: Int) throws {
    let status = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Request \(number) failed"))
    try until("Request \(number) refused", timeout: 30) { status.firstMatch.exists }
  }

  private func press(_ identifier: String, timeout: TimeInterval = 30) throws {
    let button = app.buttons[identifier].firstMatch
    try until(identifier, timeout: timeout) { button.exists }
    try reveal(button, identifier).tap()
  }

  /// Scroll down, then back up, until the element can be tapped.
  private func reveal(_ element: XCUIElement, _ description: String) throws -> XCUIElement {
    for attempt in 0..<16 {
      if element.exists && element.isHittable { return element }
      if attempt < 8 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    throw Failure(description: "Not reached: " + description)
  }

  private func until(_ description: String, timeout: TimeInterval = 15, _ condition: () -> Bool) throws {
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
    let tree = XCTAttachment(string: app.debugDescription)
    tree.name = String(format: "%02d-", captures) + name + "-hierarchy"
    tree.lifetime = .keepAlways
    add(tree)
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
