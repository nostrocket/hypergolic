import XCTest
import Synchronization

@MainActor final class SignerUITests: XCTestCase {
  override func tearDown() {
    print("SIGNER_UI_ASSERTIONS=\(signerAssertionCount.withLock { $0 })")
    super.tearDown()
  }
  private func ready(paged: Bool = false) -> XCUIApplication {
    let app = XCUIApplication()
    if paged { app.launchArguments.append("paged-review") }
    app.launch()
    app.buttons["probe.generate"].tap()
    signerAssertTrue(app.staticTexts["Disposable identity ready"].waitForExistence(timeout: 5))
    app.buttons["probe.review"].tap()
    signerAssertTrue(app.buttons["signer.approve"].waitForExistence(timeout: 5))
    return app
  }
  /// Approval waits until the review has been visible for a moment.
  private func approve(_ app: XCUIApplication) {
    let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: app.buttons["signer.approve"])
    signerAssertTrue(XCTWaiter.wait(for: [ready], timeout: 5) == .completed)
    app.buttons["signer.approve"].tap()
  }
  func testApprovalSignsExactNativeReview() {
    let app = ready()
    signerAssertTrue(app.staticTexts["Review disposable signature"].exists)
    signerAssertTrue(app.staticTexts["Publish a note"].exists)
    signerAssertFalse(app.textViews["signer.exactEvent"].exists)
    app.buttons["signer.details"].tap()
    signerAssertTrue(app.textViews["signer.exactEvent"].waitForExistence(timeout: 5))
    let screenshot = XCTAttachment(screenshot: app.screenshot())
    screenshot.name = "native-exact-event-review"; screenshot.lifetime = .keepAlways; add(screenshot)
    approve(app)
    signerAssertTrue(app.staticTexts["Signed exact event once"].waitForExistence(timeout: 5))
    signerAssertFalse(app.buttons["signer.approve"].exists)
    app.buttons["probe.review"].tap()
    signerAssertTrue(app.buttons["signer.approve"].waitForExistence(timeout: 5))
    approve(app)
    signerAssertTrue(app.staticTexts["Signed exact event once"].waitForExistence(timeout: 5))
  }
  func testRejectReturnsNoSignature() {
    let app = ready(paged: true)
    signerAssertTrue(app.staticTexts["Page 1 of 2"].exists)
    app.buttons["Next page"].tap()
    signerAssertTrue(app.staticTexts["Page 2 of 2"].exists)
    let tail = NSPredicate(format: "value CONTAINS %@", "iOS native exact event")
    signerAssertTrue(app.textViews.matching(tail).firstMatch.exists)
    app.buttons["Previous page"].tap()
    signerAssertTrue(app.staticTexts["Page 1 of 2"].exists)
    app.buttons["signer.reject"].tap()
    signerAssertTrue(app.staticTexts["Review denied"].waitForExistence(timeout: 5))
    signerAssertFalse(app.buttons["signer.approve"].exists)
    app.buttons["probe.review"].tap()
    signerAssertTrue(app.buttons["signer.approve"].waitForExistence(timeout: 5))
    app.buttons["signer.reject"].tap()
    signerAssertTrue(app.staticTexts["Review denied"].waitForExistence(timeout: 5))
  }
  func testBackgroundRevokesReviewAndKey() {
    let app = ready()
    XCUIDevice.shared.press(.home); app.activate()
    signerAssertTrue(app.staticTexts["Review denied"].waitForExistence(timeout: 5))
    signerAssertFalse(app.buttons["signer.approve"].exists)
    app.buttons["probe.generate"].tap()
    signerAssertTrue(app.staticTexts["Generate failed"].exists)
    app.buttons["probe.activate"].tap()
    app.buttons["probe.generate"].tap()
    signerAssertTrue(app.staticTexts["Disposable identity ready"].waitForExistence(timeout: 5))
    app.buttons["probe.review"].tap()
    signerAssertTrue(app.buttons["signer.approve"].waitForExistence(timeout: 5))
    app.buttons["signer.reject"].tap()
  }
}

private let signerAssertionCount = Mutex(0)
private func recordSignerAssertion() { signerAssertionCount.withLock { $0 += 1 } }
private func signerAssertTrue(_ expression: @autoclosure () throws -> Bool, file: StaticString = #filePath, line: UInt = #line) {
  recordSignerAssertion(); XCTAssertTrue(try expression(), file: file, line: line)
}
private func signerAssertFalse(_ expression: @autoclosure () throws -> Bool, file: StaticString = #filePath, line: UInt = #line) {
  recordSignerAssertion(); XCTAssertFalse(try expression(), file: file, line: line)
}
private func signerAssertEqual<T: Equatable>(_ a: @autoclosure () throws -> T, _ b: @autoclosure () throws -> T, file: StaticString = #filePath, line: UInt = #line) {
  recordSignerAssertion(); XCTAssertEqual(try a(), try b(), file: file, line: line)
}
private func signerAssertThrowsError<T>(_ expression: @autoclosure () throws -> T, _ message: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line) {
  recordSignerAssertion(); XCTAssertThrowsError(try expression(), message(), file: file, line: line)
}
private func signerAssertNoThrow<T>(_ expression: @autoclosure () throws -> T, file: StaticString = #filePath, line: UInt = #line) {
  recordSignerAssertion(); XCTAssertNoThrow(try expression(), file: file, line: line)
}
private func signerUnwrap<T>(_ expression: @autoclosure () throws -> T?, file: StaticString = #filePath, line: UInt = #line) throws -> T {
  recordSignerAssertion(); return try XCTUnwrap(try expression(), file: file, line: line)
}
