import CoreBluetooth
import Foundation

/// Hosts an encrypted LE credit-based channel without opening an IP listener.
@MainActor
final class NeighborBlePeripheral: NSObject, @preconcurrency CBPeripheralManagerDelegate {
  private var manager: CBPeripheralManager?
  private var port: CBL2CAPPSM?
  private var reader: UUID?
  private var protectedRead = false, accepted = false
  private let available: () -> Void, selected: () -> Void
  private let opened: (CBL2CAPChannel) -> Void, failed: (String) -> Void

  init(available: @escaping () -> Void, selected: @escaping () -> Void,
       opened: @escaping (CBL2CAPChannel) -> Void, failed: @escaping (String) -> Void) {
    self.available = available; self.selected = selected; self.opened = opened; self.failed = failed
    super.init()
    manager = CBPeripheralManager(delegate: self, queue: .main, options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
  }

  func stop() {
    guard let manager else { return }
    manager.delegate = nil
    if manager.state == .poweredOn {
      manager.stopAdvertising()
      manager.removeAllServices()
      if let port { manager.unpublishL2CAPChannel(port) }
    }
    self.manager = nil; port = nil; reader = nil
  }

  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    guard peripheral === manager else { return }
    switch peripheral.state {
    case .unknown, .resetting: break
    case .poweredOn: peripheral.publishL2CAPChannel(withEncryption: true)
    case .unauthorized: failed("Allow Hypergolic to use Bluetooth in Settings.")
    case .poweredOff: failed("Turn on Bluetooth to pair a phone.")
    default: failed("Bluetooth advertising is unavailable.")
    }
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didPublishL2CAPChannel PSM: CBL2CAPPSM, error: Error?) {
    guard peripheral === manager else { return }
    guard error == nil, (0x80...0xff).contains(PSM), port == nil else { failed("Could not open the encrypted Bluetooth service."); return }
    port = PSM
    let service = CBMutableService(type: NeighborBluetooth.service, primary: true)
    service.characteristics = [
      CBMutableCharacteristic(type: NeighborBluetooth.hello, properties: .read, value: nil, permissions: .readable),
      CBMutableCharacteristic(type: NeighborBluetooth.characteristic, properties: .read, value: nil, permissions: .readEncryptionRequired)
    ]
    peripheral.add(service)
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
    guard peripheral === manager, service.uuid == NeighborBluetooth.service else { return }
    guard error == nil else { failed("Could not register the Bluetooth service."); return }
    peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [NeighborBluetooth.service]])
  }

  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    guard peripheral === manager else { return }
    if error == nil { available() } else { failed("Could not advertise this phone over Bluetooth.") }
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
    guard peripheral === manager, let port else { return }
    let central = request.central.identifier
    guard !accepted, request.offset == 0 else { peripheral.respond(to: request, withResult: .invalidOffset); return }
    guard reader == nil || reader == central else { peripheral.respond(to: request, withResult: .insufficientAuthorization); return }
    if request.characteristic.uuid == NeighborBluetooth.hello {
      if reader == nil { reader = central; selected() }
      request.value = Data([2])
    } else if request.characteristic.uuid == NeighborBluetooth.characteristic, reader == central {
      request.value = Data([UInt8(truncatingIfNeeded: port), UInt8(port >> 8)])
      protectedRead = true
    } else { peripheral.respond(to: request, withResult: .readNotPermitted); return }
    peripheral.respond(to: request, withResult: .success)
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didOpen channel: CBL2CAPChannel?, error: Error?) {
    guard peripheral === manager else { return }
    guard error == nil, let channel else { if reader != nil { failed("The nearby Bluetooth channel could not open.") }; return }
    guard !accepted, protectedRead, channel.psm == port, channel.peer.identifier == reader else {
      channel.inputStream.close(); channel.outputStream.close(); return
    }
    accepted = true
    peripheral.stopAdvertising()
    opened(channel)
  }
}
