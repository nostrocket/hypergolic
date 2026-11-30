import CoreBluetooth
import Foundation
import UIKit

/// Core Bluetooth and the L2CAP channel streams are all owned by the main run loop.
/// No central manager exists until the user chooses Bluetooth in the development shell.
@MainActor
final class NeighborBluetooth: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate, @preconcurrency StreamDelegate {
  static let shared = NeighborBluetooth()
  private static let service = CBUUID(string: "5689ba01-fab7-4f27-95f4-0b70785aef01")
  private static let characteristic = CBUUID(string: "5689ba02-fab7-4f27-95f4-0b70785aef01")
  private let maxFrame = 32792
  private var manager: CBCentralManager?
  private var peer: CBPeripheral?
  private var candidates = [UUID: CBPeripheral]()
  private var channel: CBL2CAPChannel?
  private var expectedPSM: CBL2CAPPSM?
  private var inbox = Data(), output = Data()
  private var phase = "idle", detail = "", session = "", code = ""
  private var handshake: NeighborBleHandshake?
  private var approval: NeighborBleApproval?
  private var outgoing: [String: @Sendable (Bool) -> Void] = [:]
  private var incoming = Set<String>()
  private var interval = ContinuousClock.now, frames = 0
  var emit: NeighborLan.Emit?

  override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }

  @objc private func background() { if phase != "idle" { close() } }

  func status() -> [String: String] {
    ["transport": "bluetooth", "phase": phase, "detail": detail, "session": session, "code": code]
  }

  private func change(_ next: String, _ message: String) {
    phase = next
    detail = message
    emit?("onNeighborState", status())
  }

  func start() throws {
    guard Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev", UIApplication.shared.applicationState == .active else {
      throw NeighborLan.Failure("Open the development app in the foreground.")
    }
    if phase != "idle" { close() }
    session = UUID().uuidString
    let attempt = session
    change("connecting", "Looking for a nearby phone advertising Hypergolic…")
    manager = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
    DispatchQueue.main.asyncAfter(deadline: .now() + 180) { [weak self] in
      guard let self, self.session == attempt, self.phase != "connected" else { return }
      self.close("Bluetooth pairing expired.")
    }
  }

  func close(_ message: String = "") {
    approval?.revoke()
    approval = nil
    handshake = nil
    code = ""
    session = ""
    if let channel {
      for stream: Stream in [channel.inputStream, channel.outputStream] {
        stream.delegate = nil
        stream.close()
        stream.remove(from: .main, forMode: .common)
      }
    }
    channel = nil
    expectedPSM = nil
    inbox.removeAll()
    output.removeAll()
    candidates.removeAll()
    peer?.delegate = nil
    if let manager {
      manager.delegate = nil
      if manager.isScanning { manager.stopScan() }
      if let peer { manager.cancelPeripheralConnection(peer) }
    }
    peer = nil
    manager = nil
    let callbacks = outgoing
    outgoing.removeAll()
    incoming.removeAll()
    change("idle", message)
    for callback in callbacks.values { callback(false) }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central === manager else { return }
    switch central.state {
    case .unknown, .resetting: break
    case .poweredOn:
      if peer == nil && !central.isScanning { central.scanForPeripherals(withServices: [Self.service]) }
    case .unauthorized: close("Bluetooth access is required. You can allow it in iPhone Settings.")
    case .poweredOff: close("Turn Bluetooth on and try again.")
    default: close("Bluetooth Low Energy is unavailable.")
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover device: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    guard central === manager, peer == nil else { return }
    if let first = candidates.keys.first, first != device.identifier {
      close("More than one nearby phone is advertising. Stop the other invitation and try again.")
      return
    }
    guard candidates.isEmpty else { return }
    candidates[device.identifier] = device
    let attempt = session
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
      guard let self, self.session == attempt, let manager = self.manager, let candidate = self.candidates.values.first else { return }
      manager.stopScan()
      self.peer = candidate
      candidate.delegate = self
      self.change("connecting", "Connecting to the nearby Bluetooth phone…")
      manager.connect(candidate)
    }
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    guard central === manager, peripheral === peer else { return }
    peripheral.discoverServices([Self.service])
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    if central === manager, peripheral === peer { close("The Bluetooth phone could not connect.") }
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    if central === manager, peripheral === peer { close("The nearby Bluetooth phone disconnected.") }
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard peripheral === peer else { return }
    guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
      close("The nearby phone did not offer the Hypergolic Bluetooth service.")
      return
    }
    peripheral.discoverCharacteristics([Self.characteristic], for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard peripheral === peer, service.uuid == Self.service else { return }
    guard error == nil, let port = service.characteristics?.first(where: { $0.uuid == Self.characteristic && $0.properties.contains(.read) }) else {
      close("The nearby phone did not offer its secure Bluetooth port.")
      return
    }
    change("connecting", "Reading the secure Bluetooth port. Confirm system pairing if prompted.")
    peripheral.readValue(for: port)
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard peripheral === peer, characteristic.uuid == Self.characteristic else { return }
    guard error == nil, let value = characteristic.value, value.count == 2 else {
      close("Could not read the secure Bluetooth port. Check Bluetooth pairing on both phones.")
      return
    }
    let psm = UInt16(value[0]) | UInt16(value[1]) << 8
    guard (0x80...0xff).contains(psm), expectedPSM == nil else { close("Invalid Bluetooth port."); return }
    expectedPSM = psm
    change("connecting", "Opening the private Bluetooth channel…")
    peripheral.openL2CAPChannel(psm)
  }

  func peripheral(_ peripheral: CBPeripheral, didOpen channel: CBL2CAPChannel?, error: Error?) {
    guard peripheral === peer else { return }
    guard error == nil, let channel, channel.psm == expectedPSM, self.channel == nil else {
      close("The nearby phone could not open the Bluetooth channel.")
      return
    }
    self.channel = channel
    for stream: Stream in [channel.inputStream, channel.outputStream] {
      stream.delegate = self
      stream.schedule(in: .main, forMode: .common)
      stream.open()
    }
    do {
      let exchange = try NeighborBleHandshake()
      handshake = exchange
      try writeFrame(exchange.initial())
    } catch { close("The private Bluetooth handshake could not start.") }
  }

  func stream(_ stream: Stream, handle event: Stream.Event) {
    guard let channel, stream === channel.inputStream || stream === channel.outputStream else { return }
    switch event {
    case .hasBytesAvailable: read(channel.inputStream)
    case .hasSpaceAvailable: flush()
    case .errorOccurred, .endEncountered: close("The private Bluetooth channel closed.")
    default: break
    }
  }

  private func read(_ input: InputStream) {
    var buffer = [UInt8](repeating: 0, count: 4096)
    let count = input.read(&buffer, maxLength: buffer.count)
    guard count > 0 else { close("The private Bluetooth channel closed."); return }
    inbox.append(buffer, count: count)
    do {
      while inbox.count >= 4 {
        let size = inbox.prefix(4).reduce(0) { ($0 << 8) + Int($1) }
        guard (1...maxFrame).contains(size) else { throw invalid }
        guard inbox.count >= size + 4 else { break }
        let frame = Data(inbox.dropFirst(4).prefix(size))
        inbox.removeFirst(4 + size)
        try handle(frame)
      }
    } catch { close("The private Bluetooth message could not be verified.") }
  }

  private var invalid: NeighborLan.Failure { NeighborLan.Failure("Invalid private Bluetooth frame.") }

  private func writeFrame(_ bytes: Data) throws {
    guard channel != nil, (1...maxFrame).contains(bytes.count), output.count + bytes.count + 4 <= 5 * (maxFrame + 4) else { throw invalid }
    var size = UInt32(bytes.count).bigEndian
    withUnsafeBytes(of: &size) { output.append(contentsOf: $0) }
    output.append(bytes)
    flush()
  }

  private func flush() {
    guard let stream = channel?.outputStream else { return }
    while !output.isEmpty, stream.hasSpaceAvailable {
      let count = output.withUnsafeBytes { bytes in stream.write(bytes.bindMemory(to: UInt8.self).baseAddress!, maxLength: bytes.count) }
      if count < 0 { close("The private Bluetooth send failed."); return }
      if count == 0 { return }
      output.removeFirst(count)
    }
  }

  private func handle(_ frame: Data) throws {
    guard let handshake else { throw invalid }
    if approval == nil {
      let response = try handshake.advance(frame)
      if let response { try writeFrame(response) }
      if let comparison = handshake.code {
        code = comparison
        approval = NeighborBleApproval()
        change("confirm", "Compare the code on both phones.")
      }
      return
    }
    let plain = try handshake.open(frame)
    guard plain.count <= 32768, let wire = try JSONSerialization.jsonObject(with: plain) as? [Any], let tag = wire.first as? String else { throw invalid }
    if phase != "connected" {
      guard tag == "BA1", wire.count == 1, approval?.remote() == true else { throw invalid }
      activateIfReady()
      return
    }
    guard wire.count == 2 else { throw invalid }
    let now = ContinuousClock.now
    if now - interval >= .seconds(1) { interval = now; frames = 0 }
    frames += 1
    guard frames <= 64 else { throw invalid }
    if tag == "OK", let id = wire[1] as? String {
      outgoing.removeValue(forKey: id)?(true)
    } else if tag == "EVENT", let event = wire[1] as? [String: Any], let id = event["id"] as? String, id.utf8.count == 64,
              id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }), let text = String(data: plain, encoding: .utf8) {
      guard incoming.count < 64, incoming.insert(id).inserted else { throw invalid }
      emit?("onNeighborPacket", ["session": session, "packet": text])
    } else { throw invalid }
  }

  func approve() throws {
    guard phase == "confirm", let handshake, approval?.local() == true else { throw invalid }
    do {
      try writeFrame(handshake.seal(JSONSerialization.data(withJSONObject: ["BA1"])))
      change("connecting", "Waiting for the other phone to confirm the code…")
      activateIfReady()
    } catch { close("The private Bluetooth confirmation failed."); throw error }
  }

  private func activateIfReady() {
    guard approval?.ready() == true else { return }
    interval = .now
    frames = 0
    code = ""
    change("connected", "Connected over Bluetooth")
  }

  func connectedSession() -> String? { phase == "connected" ? session : nil }

  func enqueue(_ id: String, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    let bytes = Data(frame.utf8)
    guard id == connectedSession(), let handshake, (1...32768).contains(bytes.count), outgoing.count < 4, outgoing[event] == nil else { return false }
    outgoing[event] = acknowledged
    do { try writeFrame(handshake.seal(bytes)) } catch { close("The private Bluetooth send failed."); return false }
    DispatchQueue.main.asyncAfter(deadline: .now() + 7) { [weak self] in
      guard let self, self.session == id else { return }
      self.outgoing.removeValue(forKey: event)?(false)
    }
    return true
  }

  func acknowledge(_ id: String, event: String) throws {
    guard id == connectedSession(), let handshake, incoming.remove(event) != nil else { throw invalid }
    do { try writeFrame(handshake.seal(JSONSerialization.data(withJSONObject: ["OK", event]))) }
    catch { close("The private Bluetooth acknowledgment failed."); throw error }
  }
}
