import XCTest

/// The whole app on a disposable Simulator: open more napplets than can stay loaded. The idle one is unloaded
/// and says so on return. The one with unsaved work keeps it.
@MainActor
final class MemoryReleaseTests: XCTestCase {
  private struct Failure: Error, CustomStringConvertible { let description: String }
  private static let draft = "unsaved draft"
  private let app = XCUIApplication(bundleIdentifier: "org.nostrocket.hypergolic.dev")

  override func setUp() async throws { continueAfterFailure = false }
  override func tearDown() async throws {
    capture("final")
    if (testRun?.totalFailureCount ?? 0) > 0 { print("On screen:\n" + app.debugDescription) }
  }

  func testIdleNappletIsUnloadedAndUnsavedWorkStays() async throws {
    app.launch()
    // SigningReviewTests may have created the identity already.
    let create = app.buttons["first-run-create"].firstMatch, settings = app.buttons["shell-settings"].firstMatch
    try until("The first screen", timeout: 90) { create.exists || settings.exists }
    if create.exists { create.tap() }

    let idle = try open("state-lab")
    let unsaved = try open("close-lab")
    let field = app.webViews.textViews.firstMatch
    try until("The draft field", timeout: 60) { field.exists && field.isHittable }
    field.tap()
    field.typeText(Self.draft)
    try until("An unsaved draft") { self.app.webViews.staticTexts["Unsaved"].firstMatch.exists }
    let draft = try typeAfterMenu(field)
    // More than enough to need room twice. The UX Lab cannot say whether it has unsaved work.
    for _ in 0..<8 {
      _ = try open("ux-lab")
      // A background napplet has 1.5 seconds to answer before the next one needs its room.
      RunLoop.current.run(until: Date().addingTimeInterval(3))
    }

    try show(idle)
    let notice = app.staticTexts[idle + " was reloaded to free up memory. Unsaved changes may have been lost."]
    try until("The reload notice", timeout: 30) { notice.exists }
    capture("an-idle-napplet-was-unloaded-and-says-so")
    try show(unsaved)
    try until("The draft kept in memory", timeout: 30) { field.exists && field.value as? String == draft }
    XCTAssertFalse(app.buttons["reload-dismiss"].exists, "The napplet with unsaved work was reloaded")
    capture("unsaved-work-stays-loaded")
  }

  /// Covers a field that has a draft with the napplet menu, then types without tapping the field again.
  private func typeAfterMenu(_ field: XCUIElement) throws -> String {
    try until("The keyboard") { self.app.keyboards.firstMatch.exists }
    try press("shell-napplet-menu")
    try press("shell-menu-done")
    try until("The keyboard after the menu closed", timeout: 10) { self.app.keyboards.firstMatch.exists }
    app.typeText(" and more")
    try until("Text typed after the menu closed") { field.value as? String == Self.draft + " and more" }
    capture("typing-continues-after-a-menu")
    return Self.draft + " and more"
  }

  /// Opens a new copy of a test napplet and returns its title.
  private func open(_ lab: String) throws -> String {
    let title = app.descendants(matching: .any)["focused-napplet-name"].firstMatch
    let before = title.exists ? title.label : ""
    try press("shell-settings", timeout: 60)
    try press("settings-section-developer")
    try press("settings-open-" + lab)
    try until(lab, timeout: 30) { title.exists && title.label != before }
    return title.label
  }

  private func show(_ title: String) throws {
    try press("shell-napplet-menu")
    try press("shell-menu-overview")
    // The cards move into place.
    RunLoop.current.run(until: Date().addingTimeInterval(1))
    let card = app.buttons["Open " + title].firstMatch
    try reveal(card, title).tap()
    let name = app.descendants(matching: .any)["focused-napplet-name"].firstMatch
    try until(title) { name.exists && name.label == title }
  }

  private func press(_ identifier: String, timeout: TimeInterval = 30) throws {
    let button = app.buttons[identifier].firstMatch
    try until(identifier, timeout: timeout) { button.exists }
    try reveal(button, identifier).tap()
  }

  /// Scroll down, then back up, until the element can be tapped. A slow drag cannot flick a card closed.
  private func reveal(_ element: XCUIElement, _ description: String) throws -> XCUIElement {
    for attempt in 0..<24 {
      if element.exists && element.isHittable { return element }
      if attempt < 12 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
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
    let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screen.name = "memory-" + name
    screen.lifetime = .keepAlways
    add(screen)
  }
}
