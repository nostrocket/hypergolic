
@MainActor final class ShareProbeTests: XCTestCase {
  func testEachSetup() {
    let app = XCUIApplication(bundleIdentifier: "org.nostrocket.shareprobe")
    for name in ["centred", "plain", "anchored"] {
      app.terminate(); app.launch()
      app.buttons[name].tap()
      let sheet = app.otherElements["ActivityListView"].firstMatch, status = app.staticTexts["status"]
      let opened = sheet.waitForExistence(timeout: 40)
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); shot.name = "probe-" + name; shot.lifetime = .keepAlways; add(shot)
      let close = app.buttons.matching(NSPredicate(format: "identifier == 'header.closeButton' OR label == 'Close'")).firstMatch
      let hasClose = close.exists, region = app.descendants(matching: .any)["PopoverDismissRegion"].exists
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42)).tap()
      let tapped = sheet.waitForNonExistence(timeout: 10)
      var closed = "unused"
      if !tapped && hasClose { close.tap(); closed = String(sheet.waitForNonExistence(timeout: 10)) }
      print("PROBE \(name) opened=\(opened) close=\(hasClose) region=\(region) tapOutside=\(tapped) closeButton=\(closed) status=\(status.exists ? status.label : "hidden")")
    }
  }
}
