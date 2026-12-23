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

  private struct Log: Decodable { let held: Int, most: Int, sessions: [String: Int], aborted: [String: Int], slowestMs: Int, released: Int }

  func testFocusedPlaceAndStoppedWork() async throws {
    for host in Self.outside where await Self.reaches(host) { throw Failure(description: "The Simulator can reach \(host).") }
    app.launch()
    try press("first-run-create", timeout: 90)
    for _ in 0..<2 {
      try openLab()
      try tap("Wait for start")
      _ = try text("Probe waiting")
    }
    try openLab()
    try tap("Race")
    let race = try text("Probe race ")
    print("RACE " + race)
    capture("race")
    let parts = race.components(separatedBy: " ms ")
    let held = try JSONDecoder().decode(Log.self, from: Data(parts[1].utf8))
    XCTAssertLessThan(Int(parts[0].components(separatedBy: " ").last!)!, 2000, race)
    XCTAssertEqual(held.held, 6, race)
    XCTAssertEqual(held.sessions.values.sorted(), [2, 4], race)
    let end = Date().addingTimeInterval(90)
    while try log().held > 0 {
      XCTAssertLessThan(Date(), end, "Held reads never ended")
      RunLoop.current.run(until: Date().addingTimeInterval(8))
    }

    try tap("Hold now")
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    XCUIDevice.shared.press(.home)
    try until("The app left the screen") { self.app.state != .runningForeground }
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    app.activate()
    try stopped("leaving-the-app", log())

    try tap("Hold now")
    RunLoop.current.run(until: Date().addingTimeInterval(3))
    try press("shell-napplet-menu")
    try press("shell-close")
    RunLoop.current.run(until: Date().addingTimeInterval(5))
    if app.buttons["close-confirm"].exists { app.buttons["close-confirm"].tap() }
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    try openLab()
    try stopped("closing-the-napplet", log())
  }

  private func stopped(_ name: String, _ log: Log) throws {
    capture(name)
    XCTAssertEqual(log.aborted.values.reduce(0, +), 4, "\(name): \(log)")
    XCTAssertNil(log.aborted["timer"], "\(name): \(log)")
    XCTAssertEqual(log.held, 0, "\(name): \(log)")
    XCTAssertEqual(log.released, 0, "\(name): \(log)")
    XCTAssertLessThan(log.slowestMs, 900, "\(name): \(log)")
    print("PASS \(name) \(log)")
  }

  private func log() throws -> Log {
    try tap("Show log")
    let value = try text("Probe log ")
    print("LOG " + value)
    return try JSONDecoder().decode(Log.self, from: Data(value.dropFirst("Probe log ".count).utf8))
  }

  /// Earlier napplets stay loaded behind the one in front, so only the one that can be touched counts.
  private func shown(_ query: XCUIElementQuery) -> XCUIElement? { query.allElementsBoundByIndex.first { $0.exists && $0.isHittable } }

  private func button(_ title: String) -> XCUIElement? {
    shown(app.webViews.buttons.matching(NSPredicate(format: "label == %@", title)))
  }

  private func tap(_ title: String) throws {
    try until(title, timeout: 60) { self.button(title) != nil }
    button(title)!.tap()
  }

  private func text(_ prefix: String) throws -> String {
    let query = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix))
    try until(prefix, timeout: 60) { self.shown(query) != nil }
    return shown(query)!.label
  }

  private func openLab() throws {
    let unavailable = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Runtime unavailable:"))
    for _ in 0..<3 {
      try press("shell-settings", timeout: 60)
      try press("settings-section-developer")
      try press("settings-open-state-lab")
      let idle = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", "Probe idle"))
      try until("State Lab", timeout: 60) { self.shown(idle) != nil || unavailable.firstMatch.exists }
      if shown(idle) != nil { return }
      print("State Lab did not start in time")
    }
    throw Failure(description: "State Lab did not start")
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
