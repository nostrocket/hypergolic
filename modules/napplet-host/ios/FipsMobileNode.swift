#if HYPERGOLIC_FIPS
import Darwin
import Foundation
@_implementationOnly import HypergolicFipsC

/// Owns one opt-in node and its process-private, authenticated service socket.
@MainActor
final class FipsMobileNode: NSObject, FipsBleRadioEvents {
  private lazy var radio = FipsBleRadio(events: self)
  private var node: UInt64 = 0
  private var timer: Timer?
  private var socket: Int32 = -1
  private var reads: [Int64: DispatchQueue] = [:]
  private var reading = Set<Int64>()
  private var sendBuffer = [UInt8](repeating: 0, count: 65_536)
  private let appOpened: (Bool) -> Void, appReceived: (Data) -> Void
  #if HYPERGOLIC_MYCO_ROOM
  var room: FipsMycoRoom?
  #endif
  private var progressStage = 0
  private let progress: (String) -> Void
  private let writable: () -> Void, failure: (String) -> Void

  init(opened: @escaping (Bool) -> Void, received: @escaping (Data) -> Void,
       writable: @escaping () -> Void, progress: @escaping (String) -> Void, failed: @escaping (String) -> Void) {
    appOpened = opened; appReceived = received; self.writable = writable; self.progress = progress; failure = failed
  }

  private func advanced(_ next: Int, _ message: String) {
    guard next > progressStage else { return }
    progressStage = next
    progress(message)
  }

  func start() { radio.start() }
  var hasStream: Bool { socket >= 0 }

  func stop() {
    #if HYPERGOLIC_MYCO_ROOM
    room?.close(); room = nil
    #endif
    timer?.invalidate(); timer = nil
    let previous = node
    node = 0
    if socket >= 0 { Darwin.close(socket); socket = -1 }
    for id in radio.channels { hg_fips_closed(previous, id) }
    radio.stop()
    reads.removeAll(); reading.removeAll()
    if previous != 0 { DispatchQueue.global(qos: .utility).async { hg_fips_stop(previous) } }
  }

  func listening(psm: UInt16) {
    guard node == 0 else { return }
    node = hg_fips_start(psm)
    guard node != 0 else { failure("Could not start the FIPS node."); return }
    #if HYPERGOLIC_MYCO_ROOM
    if let room, !room.begin(node) { failure("Could not start the selected Myco room."); return }
    #endif
    advanced(1, "Searching for a nearby phone over FIPS…")
    let clock = Timer(timeInterval: 0.02, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
    timer = clock
    RunLoop.main.add(clock, forMode: .common)
    tick()
  }

  func sighted(peer: UInt64, psm: UInt16, rssi: Int16) {
    guard node != 0 else { return }
    advanced(2, "Found a nearby FIPS radio. Connecting…")
    hg_fips_seen(node, peer, psm, rssi)
  }
  func opened(peer: UInt64, dial: Int64?) -> Int64 {
    guard node != 0 else { return 0 }
    // CoreBluetooth's stream hides the negotiated SDU MTU. The shim handles fragmentation.
    let channel = hg_fips_opened(node, dial ?? 0, peer, 1500, 1500)
    if channel > 0 {
      advanced(3, "Bluetooth channel open. Waiting for the private FIPS service…")
      reads[channel] = DispatchQueue(label: "org.nostrocket.hypergolic.fips.channel-input", qos: .userInitiated)
    }
    return channel
  }

  func dialFailed(_ dial: Int64, peer: UInt64) { if node != 0 { hg_fips_dial_failed(node, dial, peer) } }

  func received(channel: Int64, bytes: Data) -> Bool {
    guard node != 0, let worker = reads[channel], !reading.contains(channel) else { return false }
    let handle = node
    reading.insert(channel)
    worker.async { [weak self] in
      let accepted = bytes.withUnsafeBytes {
        hg_fips_received(handle, channel, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count))
      }
      Task { @MainActor [weak self] in
        guard let self, self.node == handle, self.reads[channel] != nil else { return }
        self.reading.remove(channel)
        if accepted <= 0 { self.radio.close(channel, notify: true) }
      }
    }
    return true
  }

  func closed(channel: Int64) {
    reads.removeValue(forKey: channel)
    reading.remove(channel)
    if node != 0 { hg_fips_closed(node, channel) }
  }

  func radioFailed(_ message: String) { failure(message) }

  @objc private func tick() {
    guard node != 0 else { return }
    for _ in 0..<32 {
      var cmd = HgFipsCommand()
      let result = hg_fips_poll(node, &cmd)
      if result < 0 { failure("The FIPS node stopped."); return }
      if result == 0 { break }
      switch UInt32(cmd.kind) {
      case HG_FIPS_DIAL.rawValue: radio.dial(cmd.id, peer: cmd.peer, psm: cmd.psm)
      case HG_FIPS_ADVERTISE.rawValue: radio.advertise(true)
      case HG_FIPS_STOP_ADVERTISE.rawValue: radio.advertise(false)
      case HG_FIPS_SCAN.rawValue: radio.scan(true)
      case HG_FIPS_STOP_SCAN.rawValue: radio.scan(false)
      case HG_FIPS_CLOSE_CHANNEL.rawValue:
        reads.removeValue(forKey: cmd.id); reading.remove(cmd.id); radio.close(cmd.id)
      default: failure("The FIPS node returned an invalid radio command."); return
      }
    }
    radio.pump()
    for id in radio.channels where radio.writable(id) == FipsCocPipe.maxQueued {
      let n = sendBuffer.withUnsafeMutableBufferPointer { hg_fips_next_send(node, id, $0.baseAddress, UInt32($0.count)) }
      if n < 0 { radio.close(id, notify: true) }
      else if n > 0 && (n > sendBuffer.count || !radio.send(id, Data(sendBuffer.prefix(Int(n))))) { radio.close(id, notify: true) }
    }
    guard node != 0 else { return }
    var role: Int32 = 0
    let stream = hg_fips_take_stream(node, &role)
    #if HYPERGOLIC_MYCO_ROOM
    if let room {
      if stream >= 0 { Darwin.close(stream) }
      room.poll(node)
      return
    }
    #endif
    if stream >= 0 {
      if socket >= 0 { Darwin.close(stream) }
      else {
        let flags = fcntl(stream, F_GETFL)
        var noSignal: Int32 = 1
        guard flags >= 0, fcntl(stream, F_SETFL, flags | O_NONBLOCK) == 0,
              setsockopt(stream, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout.size(ofValue: noSignal))) == 0 else {
          Darwin.close(stream); failure("Could not open the private FIPS stream."); return
        }
        socket = stream
        appOpened(role != 0)
      }
    }
    guard socket >= 0 else { return }
    writable()
    var bytes = [UInt8](repeating: 0, count: 4096)
    for _ in 0..<8 where socket >= 0 {
      let n = bytes.withUnsafeMutableBytes { Darwin.recv(socket, $0.baseAddress, $0.count, 0) }
      if n > 0 { appReceived(Data(bytes.prefix(n))); continue }
      if n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) { break }
      failure("The nearby FIPS connection closed."); return
    }
  }

  func write(_ bytes: Data) -> Int {
    guard socket >= 0 else { return -1 }
    let sent = bytes.withUnsafeBytes { Darwin.send(socket, $0.baseAddress, $0.count, 0) }
    if sent < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) { return 0 }
    return sent
  }
}
#endif
