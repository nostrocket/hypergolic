import CoreBluetooth
import Foundation
import UIKit

/// Core Bluetooth and the L2CAP channel streams are all owned by the main run loop.
/// No central manager exists until the user chooses Bluetooth in the trusted shell.
@MainActor
final class NeighborBluetooth: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate, @preconcurrency StreamDelegate {
  static let shared = NeighborBluetooth()
  static let service = CBUUID(string: "5689ba01-fab7-4f27-95f4-0b70785aef01")
  static let hello = CBUUID(string: "5689ba03-fab7-4f27-95f4-0b70785aef01")
  static let characteristic = CBUUID(string: "5689ba02-fab7-4f27-95f4-0b70785aef01")
  #if HYPERGOLIC_FIPS
  private var fips: FipsMobileNode?
  #endif
  #if HYPERGOLIC_MYCO_ROOM
  private var room: FipsMycoRoom? { fips?.room }
  #endif
  nonisolated static var supportsMycoRoom: Bool {
    #if HYPERGOLIC_MYCO_ROOM
    Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev"
    #else
    false
    #endif
  }
  private var isMycoRoom: Bool {
    #if HYPERGOLIC_MYCO_ROOM
    room != nil
    #else
    false
    #endif
  }
  private var fipsTransport = false
  nonisolated static var supportsFips: Bool {
    #if HYPERGOLIC_FIPS
    true
    #else
    false
    #endif
  }
  private var hasChannel: Bool {
    #if HYPERGOLIC_FIPS
    if let fips { return fips.hasStream }
    #endif
    return channel != nil
  }
  private let maxFrame = 32792
  private var manager: CBCentralManager?
  private var advertiser: NeighborBlePeripheral?
  private var roleEpoch = UUID()
  private var protectedPort: CBCharacteristic?

  private var peer: CBPeripheral?
  private var candidates = [UUID: CBPeripheral]()
  private var recovery = NeighborBleRecovery()
  private var portRead: CBCharacteristic?
  private var channel: CBL2CAPChannel?
  private var expectedPSM: CBL2CAPPSM?
  private var inbox = Data(), output = Data()
  private var phase = "idle", detail = "", session = "", code = ""
  private var handshake: NeighborBleHandshake?
  private var approval: NeighborBleApproval?
  private var account = "", peerKey = ""
  private var sentIdentity = false
  private struct Receipt: Hashable {
    let wire, mode, event: String
    var frame: [String] { ["OK", wire, mode, event] }
  }
  private struct Pending { let token: UUID; let reply: @Sendable (Bool) -> Void }
  private var outgoing: [Receipt: Pending] = [:]
  private var incoming = [Receipt: Data]()
  private var interval = ContinuousClock.now, frames = 0
  var emit: NeighborLan.Emit?

  override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }

  @objc private func background() { NativeNeighborRoutes.shared.clearHistory(); if phase != "idle" { close() } }

  func status() -> [String: String] {
    var state = ["transport": fipsTransport ? "fips" : "bluetooth", "phase": phase, "detail": detail, "session": session, "code": code]
    if phase == "connected" {
      state["peerKey"] = peerKey
      #if HYPERGOLIC_MYCO_ROOM
      if let room, room.connected {
        state["roomKey"] = room.wireKey
        state["roomName"] = room.name
      }
      #endif
    }
    return state
  }

  private func change(_ next: String, _ message: String) {
    phase = next
    detail = message
    emit?("onNeighborState", status())
  }

  nonisolated static func isSupported(bundle: String?) -> Bool {
    bundle == "space.hypergolic" || bundle == "org.nostrocket.hypergolic.dev"
  }

  func start(account: String, fips requestedFips: Bool = false, invitation: String? = nil) throws {
    if invitation != nil && (!requestedFips || !Self.supportsMycoRoom) { throw invalid }
    #if HYPERGOLIC_MYCO_ROOM
    let selectedRoom = try invitation.map(FipsMycoRoom.init)
    #endif
    guard Self.isSupported(bundle: Bundle.main.bundleIdentifier), UIApplication.shared.applicationState == .active else {
      throw NeighborLan.Failure("Open Hypergolic in the foreground to find a nearby phone.")
    }
    guard account.utf8.count == 64, account.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      throw NeighborLan.Failure("Select an active account before pairing.")
    }
    guard !requestedFips || Self.supportsFips else { throw NeighborLan.Failure("FIPS is unavailable in this build.") }
    if phase != "idle" { close() }
    fipsTransport = requestedFips
    self.account = account
    session = UUID().uuidString
    let attempt = session
    if requestedFips {
      #if HYPERGOLIC_FIPS
      change("connecting", "Looking for a nearby phone over FIPS…")
      let driver = FipsMobileNode(opened: { [weak self] server in self?.startHandshake(peripheral: server) },
                                  received: { [weak self] data in self?.receive(data) },
                                  writable: { [weak self] in self?.flush() },
                                  progress: { [weak self] detail in
                                    guard let self, self.session == attempt, self.phase == "connecting" else { return }
                                    self.change("connecting", detail)
                                  },
                                  failed: { [weak self] reason in self?.close(reason) })
      #if HYPERGOLIC_MYCO_ROOM
      if let selectedRoom {
        selectedRoom.stateChanged = { [weak self, weak selectedRoom] connected, detail in
          guard let self, self.session == attempt, let selectedRoom else { return }
          if connected { self.peerKey = selectedRoom.peerKey }
          self.change(connected ? "connected" : "connecting", detail)
        }
        selectedRoom.received = { [weak self] text in
          guard let self, self.session == attempt, self.phase == "connected" else { return }
          self.emit?("onNeighborPacket", ["session": attempt, "packet": text])
        }
        selectedRoom.failed = { [weak self] reason in
          guard let self, self.session == attempt else { return }
          self.close(reason)
        }
        driver.room = selectedRoom
      }
      #endif
      fips = driver
      driver.start()
      #endif
    } else {
      change("connecting", "Looking for a nearby phone advertising Hypergolic…")
      startScan()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 180) { [weak self] in
      guard let self, self.session == attempt, self.phase != "connected" else { return }
      self.close(self.fipsTransport ? "FIPS discovery expired." : "Bluetooth pairing expired.")
    }
  }

  private func startScan() {
    advertiser?.stop(); advertiser = nil
    roleEpoch = UUID()
    manager = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
  }

  private func nextRole(after seconds: Double, advertise: Bool) {
    let epoch = roleEpoch
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
      guard let self, self.roleEpoch == epoch, self.phase == "connecting", self.channel == nil,
            self.candidates.isEmpty, self.recovery.peerID == nil else { return }
      if advertise { self.startAdvertising() } else { self.startScan() }
    }
  }

  private func startAdvertising() {
    resetCentral()
    let epoch = UUID()
    roleEpoch = epoch
    advertiser = NeighborBlePeripheral(available: { [weak self] in
      guard let self, self.roleEpoch == epoch else { return }
      self.nextRole(after: .random(in: 8...15), advertise: false)
    }, selected: { [weak self] in
      guard let self, self.roleEpoch == epoch else { return }
      self.roleEpoch = UUID()
      self.change("connecting", "Pairing with the nearby Bluetooth phone…")
    }, opened: { [weak self] channel in
      guard let self, self.advertiser != nil, self.channel == nil else { return }
      self.startChannel(channel, peripheral: true)
    }, failed: { [weak self] reason in
      guard let self, self.advertiser != nil else { return }
      self.close(reason)
    })
  }

  func close(_ message: String = "") {
    approval?.revoke()
    approval = nil
    account = ""
    peerKey = ""
    sentIdentity = false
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
    #if HYPERGOLIC_FIPS
    let node = fips
    fips = nil
    node?.stop()
    #endif
    advertiser?.stop(); advertiser = nil
    roleEpoch = UUID()
    resetCentral()
    recovery = NeighborBleRecovery()
    inbox.removeAll()
    output.removeAll()
    let callbacks = outgoing
    outgoing.removeAll()
    incoming.removeAll()
    change("idle", message)
    for item in callbacks.values { item.reply(false) }
  }

  private func resetCentral() {
    expectedPSM = nil
    portRead = nil
    protectedPort = nil
    candidates.removeAll()
    peer?.delegate = nil
    if let manager {
      manager.delegate = nil
      if manager.isScanning { manager.stopScan() }
      if let peer { manager.cancelPeripheralConnection(peer) }
    }
    peer = nil
    manager = nil
  }

  private func recoverPort(orClose message: String, error: Error? = nil) {
    guard mayRecover(error), recovery.retry() else { close(message); return }
    let attempt = session
    resetCentral()
    change("connecting", "Reconnecting to the same nearby phone…")
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      guard let self, self.session == attempt, self.manager == nil else { return }
      self.startScan()
    }
  }

  private func mayRecover(_ error: Error?) -> Bool {
    guard let error = error as NSError? else { return true }
    if error.domain == CBATTErrorDomain {
      return [CBATTError.invalidHandle, .attributeNotFound, .unlikelyError, .insufficientResources].contains { $0.rawValue == error.code }
    }
    return error.domain == CBErrorDomain && [CBError.unknown, .notConnected, .connectionTimeout, .peripheralDisconnected,
                                              .connectionFailed].contains { $0.rawValue == error.code }
  }

  private func watchPortRead(_ port: CBCharacteristic) {
    let attempt = session
    DispatchQueue.main.asyncAfter(deadline: .now() + 36) { [weak self, weak port] in
      guard let self, let port, self.session == attempt, self.portRead === port else { return }
      // iOS may still be showing its system pairing dialog. Let it finish.
      if UIApplication.shared.applicationState == .inactive { self.watchPortRead(port); return }
      self.recoverPort(orClose: "The phone did not return its Bluetooth port. Start pairing again on both phones.")
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central === manager else { return }
    switch central.state {
    case .unknown, .resetting: break
    case .poweredOn:
      if peer == nil && !central.isScanning {
        central.scanForPeripherals(withServices: [Self.service])
        if recovery.peerID == nil { nextRole(after: .random(in: 6...11), advertise: true) }
      }
    case .unauthorized: close("Bluetooth access is required. You can allow it in iPhone Settings.")
    case .poweredOff: close("Turn Bluetooth on and try again.")
    default: close("Bluetooth Low Energy is unavailable.")
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover device: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    guard central === manager, peer == nil else { return }
    if let pinned = recovery.peerID, pinned != device.identifier { return }
    if let first = candidates.keys.first, first != device.identifier {
      close("More than one nearby phone is advertising. Stop the other invitation and try again.")
      return
    }
    guard candidates.isEmpty else { return }
    candidates[device.identifier] = device
    let attempt = session
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
      guard let self, self.session == attempt, let manager = self.manager, let candidate = self.candidates.values.first else { return }
      guard self.recovery.select(candidate.identifier) else { return }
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
    guard central === manager, peripheral === peer else { return }
    recoverPort(orClose: "The Bluetooth phone could not connect.", error: error)
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    guard central === manager, peripheral === peer else { return }
    recoverPort(orClose: "The nearby Bluetooth phone disconnected.", error: error)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard peripheral === peer else { return }
    guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
      recoverPort(orClose: "The nearby phone did not offer the Hypergolic Bluetooth service.", error: error)
      return
    }
    peripheral.discoverCharacteristics([Self.hello, Self.characteristic], for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard peripheral === peer, service.uuid == Self.service else { return }
    guard error == nil, let port = service.characteristics?.first(where: { $0.uuid == Self.characteristic && $0.properties.contains(.read) }) else {
      recoverPort(orClose: "The nearby phone did not offer its secure Bluetooth port.", error: error)
      return
    }
    protectedPort = port
    if let hello = service.characteristics?.first(where: { $0.uuid == Self.hello && $0.properties.contains(.read) }) {
      peripheral.readValue(for: hello)
    } else { readProtectedPort(peripheral, port: port) }
  }

  private func readProtectedPort(_ peripheral: CBPeripheral, port: CBCharacteristic) {
    change("connecting", "Reading the secure Bluetooth port. Confirm system pairing if prompted.")
    portRead = port
    peripheral.readValue(for: port)
    watchPortRead(port)
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard peripheral === peer else { return }
    if characteristic.uuid == Self.hello {
      guard error == nil, characteristic.value == Data([2]), let port = protectedPort else { close("The nearby phone did not confirm its Bluetooth service."); return }
      readProtectedPort(peripheral, port: port); return
    }
    guard portRead === characteristic else { return }
    portRead = nil
    if let error {
      let message = "Could not read the secure Bluetooth port. Check Bluetooth pairing on both phones."
      recoverPort(orClose: message, error: error)
      return
    }
    guard let value = characteristic.value, value.count == 2 else {
      close("The nearby phone returned an invalid Bluetooth port.")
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
    if let error {
      let message = "The nearby phone could not open the Bluetooth channel."
      recoverPort(orClose: message, error: error)
      return
    }
    guard let channel, channel.psm == expectedPSM, self.channel == nil else {
      close("The nearby phone returned a different Bluetooth channel.")
      return
    }
    recovery.channelOpened()
    startChannel(channel, peripheral: false)
  }

  private func startChannel(_ channel: CBL2CAPChannel, peripheral: Bool) {
    self.channel = channel
    for stream: Stream in [channel.inputStream, channel.outputStream] {
      stream.delegate = self
      stream.schedule(in: .main, forMode: .common)
      stream.open()
    }
    startHandshake(peripheral: peripheral)
  }

  private func startHandshake(peripheral: Bool) {
    do {
      let exchange = try NeighborBleHandshake(peripheral: peripheral)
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
    receive(Data(buffer.prefix(count)))
  }

  private func receive(_ bytes: Data) {
    inbox.append(bytes)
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
    guard hasChannel, (1...maxFrame).contains(bytes.count), output.count + bytes.count + 4 <= 5 * (maxFrame + 4) else { throw invalid }
    var size = UInt32(bytes.count).bigEndian
    withUnsafeBytes(of: &size) { output.append(contentsOf: $0) }
    output.append(bytes)
    flush()
    guard hasChannel else { throw invalid }
  }

  private func flush() {
    #if HYPERGOLIC_FIPS
    if let fips {
      while !output.isEmpty {
        let count = fips.write(output)
        if count < 0 { close("The private FIPS send failed."); return }
        if count == 0 { return }
        output.removeFirst(count)
      }
      return
    }
    #endif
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
        approval = NeighborBleApproval(session: session, code: comparison)
        change("confirm", "Compare the code on both phones.")
      }
      return
    }
    let plain = try handshake.open(frame)
    guard plain.count <= 32768, let wire = try JSONSerialization.jsonObject(with: plain) as? [Any], let tag = wire.first as? String else { throw invalid }
    if phase != "connected" {
      if !sentIdentity {
        guard tag == "BA1", wire.count == 1, approval?.remote() == true else { throw invalid }
        try identifyIfReady()
      } else {
        guard approval?.ready() == true else { throw invalid }
        let verified = try handshake.authenticateIdentity(wire)
        guard approval?.identify() == true else { throw invalid }
        peerKey = verified
        interval = .now
        frames = 0
        change("connected", fipsTransport ? "Connected over FIPS" : "Connected over Bluetooth")
      }
      return
    }
    let now = ContinuousClock.now
    if now - interval >= .seconds(1) { interval = now; frames = 0 }
    frames += 1
    guard frames <= 64 else { throw invalid }
    if tag == "CONTROL" {
      _ = try NeighborBluetoothControl.decode(plain)
      guard let text = String(data: plain, encoding: .utf8) else { throw invalid }
      emit?("onNeighborPacket", ["session": session, "packet": text])
      return
    }
    guard wire.count == 4, let wireKey = wire[1] as? String, NativeNeighborRoutes.wireKey(wireKey),
          let mode = wire[2] as? String, ["neighborhood", "peer"].contains(mode) else { throw invalid }
    if tag == "OK", let id = wire[3] as? String, NativeOutboxPlan.hex(id, 64) {
      outgoing.removeValue(forKey: Receipt(wire: wireKey, mode: mode, event: id))?.reply(true)
    } else if tag == "EVENT", let event = wire[3] as? [String: Any], let id = event["id"] as? String, NativeOutboxPlan.hex(id, 64),
              let text = String(data: plain, encoding: .utf8) {
      let key = Receipt(wire: wireKey, mode: mode, event: id)
      guard incoming.count < 64 else { throw invalid }
      incoming[key] = try JSONSerialization.data(withJSONObject: event, options: .sortedKeys)
      emit?("onNeighborPacket", ["session": session, "packet": text])
    } else { throw invalid }
  }

  func control(_ id: String, payload: String) throws {
    guard id == connectedSession(), let handshake, payload.utf8.count <= 16_384,
          let object = try JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any] else { throw invalid }
    try writeFrame(handshake.seal(NeighborBluetoothControl.frame(object)))
  }

  func approve(_ expectedSession: String, code expectedCode: String) throws {
    guard UIApplication.shared.applicationState == .active, phase == "confirm", let handshake,
          approval?.local(expectedSession: expectedSession, expectedCode: expectedCode) == true else { throw invalid }
    do {
      try writeFrame(handshake.seal(JSONSerialization.data(withJSONObject: ["BA1"])))
      change("connecting", "Waiting for the other phone to confirm the code…")
      try identifyIfReady()
    } catch { close("The private Bluetooth confirmation failed."); throw error }
  }

  private func identifyIfReady() throws {
    guard approval?.ready() == true, !sentIdentity else { return }
    guard UIApplication.shared.applicationState == .active, let handshake else { throw invalid }
    let identity = try NeighborBleIdentity(account: account)
    let frame = try handshake.identityFrame(publicKey: identity.publicKey, sign: identity.sign)
    try writeFrame(handshake.seal(frame))
    sentIdentity = true
    code = ""
    change("connecting", "Verifying the paired phone…")
  }

  func connectedSession() -> String? {
    guard phase == "connected" else { return nil }
    #if HYPERGOLIC_MYCO_ROOM
    if let room { return room.connected ? session : nil }
    #endif
    return approval?.canSend() == true ? session : nil
  }

  func enqueue(_ route: NativeNeighborRoutes.Binding, event: String, frame: String, acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    guard route.link.session == connectedSession(), route.link.peerKey == peerKey, route.link.user == account,
          let payload = try? JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [Any], payload.count == 2,
          payload.first as? String == "EVENT", let signed = payload[1] as? [String: Any] else { return false }
    #if HYPERGOLIC_MYCO_ROOM
    if let room {
      guard room.wireKey == route.row.wireKey, route.mode == "neighborhood" else { return false }
      return room.send(signed, id: event, acknowledge: acknowledged)
    }
    #endif
    let key = Receipt(wire: route.row.wireKey, mode: route.mode, event: event)
    return waitForPeer(key, signed: signed, acknowledged: acknowledged)
  }

  func update(_ id: String, wire: String, event: String) async throws -> Bool {
    guard !isMycoRoom, id == connectedSession(), !account.isEmpty, NativeNeighborRoutes.wireKey(wire) else { throw invalid }
    let signed = try NativeOutboxPlan.publishedUpdate(event)
    guard let eventID = signed["id"] as? String else { throw invalid }
    return await withCheckedContinuation { continuation in
      let accepted = waitForPeer(Receipt(wire: wire, mode: "neighborhood", event: eventID), signed: signed) { ok in continuation.resume(returning: ok) }
      if !accepted { continuation.resume(returning: false) }
    }
  }

  private func waitForPeer(_ key: Receipt, signed: [String: Any], acknowledged: @escaping @Sendable (Bool) -> Void) -> Bool {
    guard outgoing.count < 4, outgoing[key] == nil else { return false }
    let token = UUID()
    outgoing[key] = Pending(token: token, reply: acknowledged)
    do { try writeEvent(key, signed) } catch { close("The private Bluetooth send failed."); return true }
    let session = self.session
    DispatchQueue.main.asyncAfter(deadline: .now() + 7) { [weak self] in
      guard let self, self.session == session, self.outgoing[key]?.token == token else { return }
      self.outgoing.removeValue(forKey: key)?.reply(false)
    }
    return true
  }

  private func writeEvent(_ key: Receipt, _ event: [String: Any]) throws {
    guard let handshake, connectedSession() != nil, event["id"] as? String == key.event else { throw invalid }
    let bytes = try JSONSerialization.data(withJSONObject: ["EVENT", key.wire, key.mode, event] as [Any])
    try writeFrame(handshake.seal(bytes))
  }

  func acknowledge(_ id: String, wireKey: String, scope: String, event: String) throws {
    let key = Receipt(wire: wireKey, mode: scope, event: event)
    guard id == connectedSession(), let handshake, let accepted = incoming.removeValue(forKey: key) else { throw invalid }
    NativeNeighborRoutes.shared.remember(accepted, event: event, wire: wireKey, mode: scope, session: id)
    do { try writeFrame(handshake.seal(JSONSerialization.data(withJSONObject: key.frame))) }
    catch { close("The private Bluetooth acknowledgment failed."); throw error }
  }

  func forward(_ id: String, wireKey: String, scope: String, event: String) throws {
    guard !isMycoRoom, scope == "neighborhood", id == connectedSession(), event.utf8.count <= 32768,
          let signed = try JSONSerialization.jsonObject(with: Data(event.utf8)) as? [String: Any], let eventID = signed["id"] as? String else { throw invalid }
    let key = Receipt(wire: wireKey, mode: scope, event: eventID)
    let captured = try NativeNeighborRoutes.shared.reserveForward(JSONSerialization.data(withJSONObject: signed, options: .sortedKeys),
                                                                  event: eventID, wire: wireKey, mode: scope, session: id)
    guard let original = try JSONSerialization.jsonObject(with: captured) as? [String: Any] else { throw invalid }
    try writeEvent(key, original)
  }
}
