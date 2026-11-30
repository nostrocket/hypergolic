#if HYPERGOLIC_FIPS
import CoreBluetooth
import Foundation

/// CoreBluetooth exposes L2CAP as byte streams. FMP owns packet boundaries.
@MainActor
final class FipsCocPipe: NSObject, @preconcurrency StreamDelegate {
  static let maxQueued = 64 * 1024
  let channel: CBL2CAPChannel
  private let received: (Data) -> Bool
  private let ended: () -> Void
  private var closed = false
  private var outgoing = Data()
  private var pendingRead = Data()

  init(_ channel: CBL2CAPChannel, received: @escaping (Data) -> Bool, ended: @escaping () -> Void) {
    self.channel = channel
    self.received = received
    self.ended = ended
  }

  func start() {
    for stream: Stream in [channel.inputStream, channel.outputStream] {
      stream.delegate = self
      stream.schedule(in: .main, forMode: .common)
      stream.open()
    }
  }

  func close() {
    guard !closed else { return }
    closed = true
    for stream: Stream in [channel.inputStream, channel.outputStream] {
      stream.delegate = nil
      stream.close()
      stream.remove(from: .main, forMode: .common)
    }
    pendingRead.removeAll()
    outgoing.removeAll()
  }

  var writableBytes: Int { closed ? 0 : Self.maxQueued - outgoing.count }

  func send(_ data: Data) -> Bool {
    guard !closed, !data.isEmpty, data.count <= writableBytes else { return false }
    outgoing.append(data)
    flush()
    return !closed
  }

  func pump() {
    guard !closed else { return }
    if !pendingRead.isEmpty {
      guard received(pendingRead) else { return }
      pendingRead.removeAll(keepingCapacity: true)
    }
    // Bound the work per callback so a busy peer cannot starve the UI or other links.
    guard let input = channel.inputStream else { ended(); return }
    guard input.hasBytesAvailable else { return }
    var bytes = [UInt8](repeating: 0, count: 4096)
    for _ in 0..<8 where !closed && input.hasBytesAvailable {
      let count = input.read(&bytes, maxLength: bytes.count)
      guard count > 0 else { ended(); return }
      let part = Data(bytes.prefix(count))
      guard received(part) else { pendingRead = part; return }
    }
  }

  private func flush() {
    guard let output = channel.outputStream else { ended(); return }
    while !closed && !outgoing.isEmpty && output.hasSpaceAvailable {
      let count = outgoing.withUnsafeBytes { bytes in
        output.write(bytes.bindMemory(to: UInt8.self).baseAddress!, maxLength: bytes.count)
      }
      if count < 0 { ended(); return }
      if count == 0 { return }
      outgoing.removeFirst(count)
    }
  }

  func stream(_ stream: Stream, handle event: Stream.Event) {
    guard !closed else { return }
    switch event {
    case .hasBytesAvailable: pump()
    case .hasSpaceAvailable: flush()
    case .errorOccurred, .endEncountered: ended()
    default: break
    }
  }
}
#endif
