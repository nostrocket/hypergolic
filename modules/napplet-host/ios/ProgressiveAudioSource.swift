import AVFoundation
import Foundation
import UniformTypeIdentifiers

/// AVFoundation sees only a private loader URL and its approved range windows.
final class ProgressiveAudioSource: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
  private let queue = DispatchQueue(label: "org.nostrocket.hypergolic.finite-audio")
  private let lock = NSLock()
  private var closed = false
  private let url: String, format: String
  private let permitted: @Sendable () -> Bool
  private var requests: [AVAssetResourceLoadingRequest] = []
  private var operation: PublishedPinnedHTTPS.Operation?
  private var windows: ProgressiveAudioWindows?
  private var revision = 0

  init(url: String, format: String, initial: MediaHTTPRange.Response, permitted: @escaping @Sendable () -> Bool) {
    self.url = url; self.format = format; self.permitted = permitted
    windows = ProgressiveAudioWindows(first: initial, format: format)
  }

  func asset() -> AVURLAsset {
    let local = URL(string: "hypergolic-audio://session.\(UUID().uuidString.lowercased())/track.\(format)")!
    let result = AVURLAsset(url: local, options: [AVURLAssetReferenceRestrictionsKey: NSNumber(value: AVAssetReferenceRestrictions.forbidAll.rawValue)])
    result.resourceLoader.setDelegate(self, queue: queue)
    return result
  }

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
    guard active(), requests.count < 8 else { return false }
    requests.append(request); pump()
    return true
  }

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
    requests.removeAll { $0 === request }
    // AVFoundation replaces overlapping reads while probing or seeking. Let the
    // bounded window already in flight finish before admitting another lookup.
    pump()
  }

  func close() {
    lock.withLock { closed = true }
    queue.async { self.fail(PublishedPinnedHTTPS.Failure.cancelled) }
  }

  private func active() -> Bool { lock.withLock { !closed } && permitted() }

  private func pump() {
    // A replacement probe or seek may already be satisfied by validated bytes,
    // even while an older request is finishing on the network.
    guard let request = requests.first else { return }
    guard active() else { fail(PublishedPinnedHTTPS.Failure.cancelled); return }
    guard let first = windows?.first else { return }
    if windows?.rejectedPrefix == true { fail(MediaHTTPSFile.Failure.invalidVideo); return }
    if windows?.needsPrefix == true {
      if operation == nil { fetch(first.bytes.count) }
      return
    }
    if let info = request.contentInformationRequest {
      info.contentType = format == "m4a" ? UTType.mpeg4Audio.identifier : format == "mp3" ? UTType.mp3.identifier : "public.aac-audio"
      info.contentLength = Int64(first.total)
      info.isByteRangeAccessSupported = true
    }
    if let data = request.dataRequest {
      let requested = data.requestedOffset
      let current = data.currentOffset
      guard requested >= 0, requested <= Int64(first.total), current >= requested, current <= Int64(first.total) else {
        fail(PublishedHTTPResponse.Failure.invalidResponse); return
      }
      let offset = Int(current)
      let remaining = first.total - offset
      let wanted = data.requestsAllDataToEndOfResource ? remaining : min(remaining, data.requestedLength - Int(current - requested))
      if wanted > 0 {
        guard let bytes = windows?.bytes(at: offset, wanted: wanted) else {
          if operation == nil { fetch(offset) }
          return
        }
        data.respond(with: bytes)
        if bytes.count < wanted {
          // AVFoundation often replaces an open-ended probe with an index read
          // just after respond(). Let its cancellation reach this serial queue
          // before spending a network window on the superseded offset.
          if data.requestsAllDataToEndOfResource {
            queue.asyncAfter(deadline: .now() + .milliseconds(20)) { self.pump() }
          } else {
            queue.async { self.pump() }
          }
          return
        }
      }
    }
    requests.removeFirst()
    request.finishLoading()
    queue.async { self.pump() }
  }

  private func fetch(_ offset: Int, retry: Bool = true) {
    do {
      guard let range = try windows?.request(at: offset) else { return }
      revision += 1
      let expectedRevision = revision
      operation = try PublishedPinnedHTTPS.fetchMediaRange(url, range: range, active: { [weak self] in self?.active() ?? false }) { [weak self] result in
        guard let self else { return }
        self.queue.async {
          guard self.revision == expectedRevision else { return }
          self.operation = nil
          do {
            guard self.active() else { throw PublishedPinnedHTTPS.Failure.cancelled }
            self.windows?.store(try result.get(), for: range)
            self.pump()
          } catch PublishedPinnedHTTPS.Failure.connection where retry && self.active() {
            // A large index can time out on a slow origin. Retry at the
            // decoder's actual offset using the ordinary bounded window.
            self.windows?.connectionFailed(range)
            if self.windows?.needsPrefix == true, !self.requests.isEmpty {
              self.fetch(offset, retry: false)
            } else if let data = self.requests.first?.dataRequest, data.currentOffset == Int64(offset) {
              self.fetch(offset, retry: false)
            } else {
              self.pump()
            }
          } catch { self.fail(error) }
        }
      }
    } catch { fail(error) }
  }

  private func fail(_ error: Error) {
    revision += 1; operation?.cancel(); operation = nil
    lock.withLock { closed = true }
    for request in requests { request.finishLoading(with: error) }
    requests.removeAll()
    windows = nil
  }

}
