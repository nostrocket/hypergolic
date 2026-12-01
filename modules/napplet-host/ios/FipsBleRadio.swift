#if HYPERGOLIC_FIPS
import CoreBluetooth
import Foundation

/// The opaque handles belong to one foreground encounter. Only FIPS authenticates peers.
@MainActor
protocol FipsBleRadioEvents: AnyObject {
  func listening(psm: UInt16)
  func sighted(peer: UInt64, psm: UInt16, rssi: Int16)
  func opened(peer: UInt64, dial: Int64?) -> Int64
  func dialFailed(_ dial: Int64, peer: UInt64)
  func received(channel: Int64, bytes: Data) -> Bool
  func closed(channel: Int64)
  func radioFailed(_ message: String)
}

@MainActor
final class FipsBleRadio: NSObject, @preconcurrency CBPeripheralManagerDelegate,
                          @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
  private static let service = CBUUID(string: "9C90B790-2CC5-42C0-9F87-C9CC40648F4C")
  private static let psmCharacteristic = CBUUID(string: "ABDD3056-28FA-441D-A470-55A75A52553A")
  private static let serviceData = CBUUID(string: "9C90")
  // The FIPS compatibility value lets the core consider a UUID-only advertisement.
  // The dial still reads the actual, dynamically allocated PSM from GATT.
  private static let defaultPsm: UInt16 = 0x0085

  private struct Sight {
    var device: CBPeripheral?
    let handle: UInt64
    var advertised: UInt16?
    var seen: ContinuousClock.Instant
  }
  private struct Dial {
    let id: Int64, peer: UInt64
    var psm: UInt16?
  }
  private weak var events: FipsBleRadioEvents?
  private var central: CBCentralManager?
  private var peripheral: CBPeripheralManager?
  private var psm: UInt16?
  private var publishedService = false
  private var scanRequested = false
  private var advertisement = FipsAdvertisement()
  private var sightings: [UUID: Sight] = [:], dials: [UUID: Dial] = [:]
  private var pipes: [Int64: FipsCocPipe] = [:], outbound: [Int64: CBPeripheral] = [:]

  init(events: FipsBleRadioEvents) { self.events = events }

  func start() {
    guard central == nil, peripheral == nil else { return }
    central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
    peripheral = CBPeripheralManager(delegate: self, queue: .main, options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
  }

  func stop() {
    for pipe in pipes.values { pipe.close() }
    pipes.removeAll()
    if let central {
      central.delegate = nil
      if central.isScanning { central.stopScan() }
      for sight in sightings.values {
        if let device = sight.device {
          device.delegate = nil
          if device.state != .disconnected { central.cancelPeripheralConnection(device) }
        }
      }
    }
    if let peripheral {
      peripheral.delegate = nil
      if peripheral.state == .poweredOn {
        peripheral.stopAdvertising()
        peripheral.removeAllServices()
        if let psm { peripheral.unpublishL2CAPChannel(psm) }
      }
    }
    central = nil; peripheral = nil; psm = nil
    publishedService = false; scanRequested = false
    advertisement = FipsAdvertisement()
    sightings.removeAll(); dials.removeAll(); outbound.removeAll()
  }

  func scan(_ enabled: Bool) {
    scanRequested = enabled
    guard let central, central.state == .poweredOn else { return }
    if enabled && !central.isScanning {
      central.scanForPeripherals(withServices: [Self.service], options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    } else if !enabled && central.isScanning { central.stopScan() }
  }

  func advertise(_ enabled: Bool) {
    let ready = publishedService && peripheral?.state == .poweredOn
    let action = advertisement.request(enabled, ready: ready)
    if let peripheral { apply(action, to: peripheral) }
  }

  private func apply(_ action: FipsAdvertisement.Effect, to manager: CBPeripheralManager, error: Error? = nil) {
    switch action {
    case .start: manager.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [Self.service]])
    case .stop: manager.stopAdvertising()
    case .failed:
      let code = (error as NSError?)?.code
      let reason = code.map { " (Bluetooth error \($0))" } ?? ""
      events?.radioFailed("Could not advertise the FIPS Bluetooth service\(reason).")
    case .none: break
    }
  }

  func pump() { for pipe in Array(pipes.values) { pipe.pump() } }

  var channels: [Int64] { Array(pipes.keys) }
  func writable(_ channel: Int64) -> Int { pipes[channel]?.writableBytes ?? 0 }
  func send(_ channel: Int64, _ data: Data) -> Bool { pipes[channel]?.send(data) == true }

  func close(_ channel: Int64, notify: Bool = false) {
    guard let pipe = pipes.removeValue(forKey: channel) else { return }
    pipe.close()
    if let peer = outbound.removeValue(forKey: channel) { central?.cancelPeripheralConnection(peer) }
    if notify { events?.closed(channel: channel) }
  }

  private func handle(_ id: UUID, device: CBPeripheral? = nil) -> UInt64? {
    if var observed = sightings[id] {
      if let device { observed.device = device }
      observed.seen = .now
      sightings[id] = observed
      return observed.handle
    }
    if sightings.count == 32 {
      let active = Set(pipes.values.map { $0.channel.peer.identifier })
      guard let oldest = sightings.filter({ dials[$0.key] == nil && !active.contains($0.key) && $0.value.seen.duration(to: .now) > .seconds(30) })
        .min(by: { $0.value.seen < $1.value.seen }) else { return nil }
      sightings.removeValue(forKey: oldest.key)
    }
    var fresh = UInt64.random(in: 1...0xffff_ffff_ffff)
    while sightings.values.contains(where: { $0.handle == fresh }) { fresh = UInt64.random(in: 1...0xffff_ffff_ffff) }
    sightings[id] = Sight(device: device, handle: fresh, advertised: nil, seen: .now)
    return fresh
  }

  func dial(_ id: Int64, peer: UInt64, psm requested: UInt16) {
    guard FipsPsm.range.contains(requested), let central, central.state == .poweredOn, pipes.count + dials.count < 8,
          let sight = sightings.values.first(where: { $0.handle == peer }), let device = sight.device,
          dials[device.identifier] == nil, !outbound.values.contains(where: { $0 === device }) else {
      events?.dialFailed(id, peer: peer); return
    }
    dials[device.identifier] = Dial(id: id, peer: peer, psm: sight.advertised == nil ? nil : requested)
    device.delegate = self
    if device.state == .connected { beginDial(device) }
    else { central.connect(device) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self, weak device] in
      guard let self, let device, self.dials[device.identifier]?.id == id else { return }
      self.failDial(device)
    }
  }

  private func beginDial(_ device: CBPeripheral) {
    guard let dial = dials[device.identifier] else { return }
    if let port = dial.psm { device.openL2CAPChannel(port) }
    else { device.discoverServices([Self.service]) }
  }

  private func failDial(_ device: CBPeripheral) {
    guard let dial = dials.removeValue(forKey: device.identifier) else { return }
    central?.cancelPeripheralConnection(device)
    events?.dialFailed(dial.id, peer: dial.peer)
  }

  private func attach(_ socket: CBL2CAPChannel, peer: UInt64, dial: Int64?, device: CBPeripheral?) {
    let id = pipes.count < 8 ? events?.opened(peer: peer, dial: dial) : nil
    guard let id, id > 0, pipes[id] == nil else {
      if let dial, id == nil { events?.dialFailed(dial, peer: peer) }
      socket.inputStream.close(); socket.outputStream.close()
      if let device { central?.cancelPeripheralConnection(device) }
      return
    }
    let pipe = FipsCocPipe(socket, received: { [weak self] data in
      self?.events?.received(channel: id, bytes: data) == true
    }, ended: { [weak self] in self?.close(id, notify: true) })
    pipes[id] = pipe
    outbound[id] = device
    pipe.start()
  }

  func peripheralManagerDidUpdateState(_ manager: CBPeripheralManager) {
    guard manager === peripheral else { return }
    switch manager.state {
    case .poweredOn: manager.publishL2CAPChannel(withEncryption: false)
    case .unknown, .resetting: break
    default: events?.radioFailed("Bluetooth is unavailable. Check the iPhone’s Bluetooth settings.")
    }
  }

  func peripheralManager(_ manager: CBPeripheralManager, didPublishL2CAPChannel PSM: CBL2CAPPSM, error: Error?) {
    guard manager === peripheral else { return }
    guard error == nil, FipsPsm.range.contains(PSM), psm == nil else { events?.radioFailed("Could not open the FIPS Bluetooth listener."); return }
    psm = PSM
    let service = CBMutableService(type: Self.service, primary: true)
    let value = Data([UInt8(truncatingIfNeeded: PSM), UInt8(PSM >> 8)])
    service.characteristics = [CBMutableCharacteristic(type: Self.psmCharacteristic, properties: .read, value: value, permissions: .readable)]
    manager.add(service)
  }

  func peripheralManager(_ manager: CBPeripheralManager, didAdd service: CBService, error: Error?) {
    guard manager === peripheral, service.uuid == Self.service else { return }
    guard error == nil, let psm else { events?.radioFailed("Could not register the FIPS Bluetooth service."); return }
    publishedService = true
    advertise(advertisement.requested)
    events?.listening(psm: psm)
  }

  func peripheralManagerDidStartAdvertising(_ manager: CBPeripheralManager, error: Error?) {
    guard manager === peripheral else { return }
    let action = advertisement.completed(success: error == nil)
    apply(action, to: manager, error: error)
  }

  func peripheralManager(_ manager: CBPeripheralManager, didOpen socket: CBL2CAPChannel?, error: Error?) {
    guard manager === peripheral, error == nil, let socket, socket.psm == psm,
          let peer = handle(socket.peer.identifier) else { socket?.inputStream.close(); socket?.outputStream.close(); return }
    attach(socket, peer: peer, dial: nil, device: nil)
  }

  func centralManagerDidUpdateState(_ manager: CBCentralManager) {
    guard manager === central else { return }
    switch manager.state {
    case .poweredOn: scan(scanRequested)
    case .unknown, .resetting: break
    default: events?.radioFailed("Bluetooth is unavailable. Check the iPhone’s Bluetooth settings.")
    }
  }

  func centralManager(_ manager: CBCentralManager, didDiscover device: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
    guard manager === central, scanRequested else { return }
    let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
    let advertised = serviceData?[Self.serviceData]
    let port = FipsPsm.decode(advertised)
    guard advertised == nil || port != nil, let peer = handle(device.identifier, device: device) else { return }
    sightings[device.identifier]?.advertised = port
    events?.sighted(peer: peer, psm: port ?? Self.defaultPsm, rssi: rssi.int16Value)
  }

  func centralManager(_ manager: CBCentralManager, didConnect device: CBPeripheral) { if manager === central { beginDial(device) } }
  func centralManager(_ manager: CBCentralManager, didFailToConnect device: CBPeripheral, error: Error?) { if manager === central { failDial(device) } }
  func centralManager(_ manager: CBCentralManager, didDisconnectPeripheral device: CBPeripheral, error: Error?) {
    guard manager === central else { return }
    failDial(device)
    for (id, peer) in Array(outbound) where peer === device { close(id, notify: true) }
  }

  func peripheral(_ device: CBPeripheral, didDiscoverServices error: Error?) {
    guard dials[device.identifier] != nil else { return }
    guard error == nil, let service = device.services?.first(where: { $0.uuid == Self.service }) else { failDial(device); return }
    device.discoverCharacteristics([Self.psmCharacteristic], for: service)
  }

  func peripheral(_ device: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard dials[device.identifier] != nil, service.uuid == Self.service else { return }
    guard error == nil, let port = service.characteristics?.first(where: { $0.uuid == Self.psmCharacteristic && $0.properties.contains(.read) }) else {
      failDial(device); return
    }
    device.readValue(for: port)
  }

  func peripheral(_ device: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard dials[device.identifier] != nil, characteristic.uuid == Self.psmCharacteristic else { return }
    guard error == nil, let port = FipsPsm.decode(characteristic.value) else { failDial(device); return }
    dials[device.identifier]?.psm = port
    device.openL2CAPChannel(port)
  }

  func peripheral(_ device: CBPeripheral, didOpen socket: CBL2CAPChannel?, error: Error?) {
    guard let dial = dials[device.identifier] else { socket?.inputStream.close(); socket?.outputStream.close(); return }
    guard error == nil, let socket, socket.psm == dial.psm else { failDial(device); return }
    dials.removeValue(forKey: device.identifier)
    attach(socket, peer: dial.peer, dial: dial.id, device: device)
  }
}
#endif
