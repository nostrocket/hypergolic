import GameController
import UIKit

/// A single controller reader across the independent WebViews in the workspace.
@MainActor
final class NativeGamepad: NSObject {
  static let shared = NativeGamepad()

  struct Button: Encodable, Equatable {
    let value: Float
    let pressed: Bool
    let touched: Bool
    static let neutral = Button(value: 0, pressed: false, touched: false)
  }
  struct Pad: Encodable, Equatable {
    let index: Int
    let id: String
    let mapping: String
    let connected = true
    var timestamp: Double
    var axes: [Float]
    var buttons: [Button]

    func neutral() -> Self {
      var result = self
      result.timestamp = 0
      result.axes = Array(repeating: 0, count: axes.count)
      result.buttons = Array(repeating: .neutral, count: buttons.count)
      return result
    }
  }
  struct Snapshot: Encodable {
    let available = true
    let pads: [Pad?]
  }

  private struct Observer {
    var focused: Bool
    var previous: [Pad?]?
    let deliver: (String) -> Void
  }
  private var observers = [String: Observer]()
  // Keep a connected controller's index across an interval with no subscribers.
  private struct Slot { weak var controller: GCController? }
  private var slots = [Slot]()
  private var displayLink: CADisplayLink?

  func observe(_ generation: String, focused: Bool, deliver: @escaping (String) -> Void) {
    if observers.isEmpty {
      let center = NotificationCenter.default
      center.addObserver(self, selector: #selector(topologyChanged), name: .GCControllerDidConnect, object: nil)
      center.addObserver(self, selector: #selector(topologyChanged), name: .GCControllerDidDisconnect, object: nil)
      center.addObserver(self, selector: #selector(topologyChanged), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    refreshSlots()
    observers[generation] = Observer(focused: false, deliver: deliver)
    setFocus(generation, focused: focused)
    publish()
  }

  func stop(_ generation: String) {
    observers.removeValue(forKey: generation)
    if observers.isEmpty {
      NotificationCenter.default.removeObserver(self)
    }
    schedule()
  }

  func setFocus(_ generation: String, focused: Bool) {
    guard let observer = observers[generation], observer.focused != focused else { return }
    if focused {
      for other in observers.keys where other != generation { observers[other]?.focused = false }
    }
    observers[generation]?.focused = focused
    schedule()
    publish()
  }

  private func schedule() {
    if observers.values.contains(where: \.focused) {
      guard displayLink == nil else { return }
      let link = CADisplayLink(target: self, selector: #selector(publish))
      link.preferredFramesPerSecond = 60
      displayLink = link
      link.add(to: .main, forMode: .common)
    } else {
      displayLink?.invalidate()
      displayLink = nil
    }
  }

  @objc private func topologyChanged() {
    refreshSlots()
    publish()
  }

  private func refreshSlots() {
    let connected = GCController.controllers()
    for i in slots.indices where !connected.contains(where: { $0 === slots[i].controller }) { slots[i].controller = nil }
    for pad in connected where !slots.contains(where: { $0.controller === pad }) {
      if let index = slots.firstIndex(where: { $0.controller == nil }) { slots[index].controller = pad }
      else if slots.count < 16 { slots.append(Slot(controller: pad)) }
    }
  }

  @objc private func publish() {
    let pads = slots.enumerated().map { index, slot in slot.controller.map { Self.read($0, index: index) } }
    let neutral = pads.map { $0?.neutral() }
    for (key, observer) in observers {
      let view = observer.focused ? pads : neutral
      guard observer.previous != view,
        let data = try? JSONEncoder().encode(Snapshot(pads: view)) else { continue }
      observers[key]?.previous = view
      observer.deliver(String(decoding: data, as: UTF8.self))
    }
  }

  static func read(_ controller: GCController, index: Int) -> Pad {
    let profile = controller.physicalInputProfile
    let layout: String
    let axes: [Float]
    let buttons: [GCControllerButtonInput?]
    if let pad = controller.extendedGamepad {
      layout = "standard"
      axes = [pad.leftThumbstick.xAxis.value, -pad.leftThumbstick.yAxis.value,
              pad.rightThumbstick.xAxis.value, -pad.rightThumbstick.yAxis.value]
      buttons = [pad.buttonA, pad.buttonB, pad.buttonX, pad.buttonY,
                 pad.leftShoulder, pad.rightShoulder, pad.leftTrigger, pad.rightTrigger,
                 pad.buttonOptions, pad.buttonMenu, pad.leftThumbstickButton, pad.rightThumbstickButton,
                 pad.dpad.up, pad.dpad.down, pad.dpad.left, pad.dpad.right, pad.buttonHome]
    } else if let pad = controller.microGamepad {
      layout = ""
      axes = [pad.dpad.xAxis.value, -pad.dpad.yAxis.value]
      buttons = [pad.buttonA, pad.buttonX, pad.buttonMenu]
    } else {
      layout = ""
      axes = profile.axes.keys.sorted().compactMap { profile.axes[$0]?.value }
      buttons = profile.buttons.keys.sorted().map { profile.buttons[$0] }
    }
    return Pad(index: index, id: controller.vendorName ?? controller.productCategory, mapping: layout,
      timestamp: profile.lastEventTimestamp * 1000, axes: axes, buttons: buttons.map {
        guard let button = $0 else { return .neutral }
        let touch = button.aliases.lazy.compactMap { controller.input.buttons[$0]?.touchedInput }.first
        return Button(value: button.value, pressed: button.isPressed, touched: touch?.isTouched ?? button.isPressed)
      })
  }
}
