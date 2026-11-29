import GameController
import UIKit

/// Runs under UIKit on Simulator so GameController sends real notifications and CADisplayLink ticks.
@main
@MainActor
final class GamepadProof: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  private var history = [String: [[String: Any]]]()
  private let reader = NativeGamepad.shared
  private enum Failure: Error { case failed(String) }

  func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    let scene = UIWindow(frame: UIScreen.main.bounds)
    scene.rootViewController = UIViewController()
    window = scene
    scene.makeKeyAndVisible()
    Task {
      let result: [String: String]
      do {
        try await run()
        result = ["status": "passed"]
      } catch {
        result = ["status": "failed", "reason": String(describing: error)]
      }
      let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("receipt.json")
      do { try JSONEncoder().encode(result).write(to: url, options: .atomic) }
      catch { assertionFailure("Could not write gamepad proof receipt: \(error)") }
    }
    return true
  }

  private func wait(_ condition: String, until predicate: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(5)
    while !predicate() {
      guard ContinuousClock.now < deadline else { throw Failure.failed(condition) }
      try await Task.sleep(for: .milliseconds(16))
    }
  }

  private func run() async throws {
    for key in ["playing", "watching"] {
      reader.observe(key, focused: key == "playing") { text in
        if let state = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] {
          self.history[key, default: []].append(state)
        }
      }
    }
    defer { reader.stop("playing"); reader.stop("watching") }
    let config = GCVirtualController.Configuration()
    config.elements = [GCInputButtonA, GCInputLeftTrigger, GCInputLeftThumbstick]
    config.isHidden = true
    let controller = GCVirtualController(configuration: config)
    try await controller.connect()
    defer { controller.disconnect() }
    guard let name = controller.controller?.vendorName else { throw Failure.failed("virtual controller absent") }
    func pad(_ key: String) -> [String: Any]? {
      let pads = history[key]?.last?["pads"] as? [Any] ?? []
      return pads.compactMap { $0 as? [String: Any] }.first { $0["id"] as? String == name }
    }
    try await wait("connection must reach both subscribers before input") { pad("playing") != nil && pad("watching") != nil }
    guard let index = pad("playing")?["index"] as? Int else { throw Failure.failed("index missing") }
    let idleCount = history["watching"]?.count
    controller.setValue(1, forButtonElement: GCInputButtonA)
    controller.setValue(0.375, forButtonElement: GCInputLeftTrigger)
    controller.setPosition(CGPoint(x: 0.25, y: -0.5), forDirectionPadElement: GCInputLeftThumbstick)
    try await wait("button, analog trigger and stick must reach the focused subscriber") {
      guard let axes = pad("playing")?["axes"] as? [Double], axes.count >= 2,
        let buttons = pad("playing")?["buttons"] as? [[String: Any]], buttons.count >= 7,
        let trigger = buttons[6]["value"] as? Double else { return false }
      return buttons[0]["pressed"] as? Bool == true && abs(trigger - 0.375) < 0.03 &&
        abs(axes[0] - 0.25) < 0.03 && abs(axes[1] - 0.5) < 0.03
    }
    guard history["watching"]?.count == idleCount else { throw Failure.failed("unfocused subscriber received input changes") }
    reader.setFocus("watching", focused: true)
    guard let old = pad("playing"), old["timestamp"] as? Double == 0,
      let axes = old["axes"] as? [Double], axes.allSatisfy({ $0 == 0 }),
      let buttons = old["buttons"] as? [[String: Any]], buttons.allSatisfy({
        $0["value"] as? Double == 0 && $0["pressed"] as? Bool == false && $0["touched"] as? Bool == false
      }), (pad("watching")?["buttons"] as? [[String: Any]])?.first?["pressed"] as? Bool == true else {
      throw Failure.failed("focus handoff must immediately neutralize one view and restore the other")
    }
    reader.stop("playing")
    let finalCount = history["playing"]?.count
    controller.disconnect()
    try await wait("disconnect must preserve the slot as null") {
      guard let slots = history["watching"]?.last?["pads"] as? [Any], slots.indices.contains(index) else { return false }
      return slots[index] is NSNull
    }
    guard history["playing"]?.count == finalCount else { throw Failure.failed("unsubscribed recipient received a disconnect") }
  }
}
