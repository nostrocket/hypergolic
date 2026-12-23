
@MainActor final class ShareProbeTests: XCTestCase {
  func testEachSetup() {
    let app = XCUIApplication(bundleIdentifier: "org.nostrocket.shareprobe")
    for name in ["plain", "centred", "plain", "centred", "plain", "centred"] {
      app.terminate(); app.launch()
      app.buttons[name].tap()
      let sheet = app.otherElements["ActivityListView"].firstMatch, status = app.staticTexts["status"]
      let opened = sheet.waitForExistence(timeout: 40)
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); shot.name = "probe-" + name; shot.lifetime = .keepAlways; add(shot)
      let close = app.buttons.matching(NSPredicate(format: "identifier == 'header.closeButton' OR label == 'Close'")).firstMatch
      let hasClose = close.exists, region = app.descendants(matching: .any)["PopoverDismissRegion"].exists
      var taps = 0
      while sheet.exists && taps < 6 {
        taps += 1; app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42)).tap()
        _ = sheet.waitForNonExistence(timeout: 5)
      }
      print("PROBE \(name) opened=\(opened) close=\(hasClose) region=\(region) taps=\(taps) stillOpen=\(sheet.exists) status=\(status.exists ? status.label : "hidden")")
    }
  }
}
