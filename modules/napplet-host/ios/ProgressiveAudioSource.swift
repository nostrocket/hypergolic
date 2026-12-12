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
  private var first: MediaHTTPRange.Response?, window: MediaHTTPRange.Response?
  private var windowOffset = 0, charged = 0
  private var revision = 0

  init(url: String, format: String, initial: MediaHTTPRange.Response? = nil, permitted: @escaping @Sendable () -> Bool) {
    self.url = url; self.format = format; self.permitted = permitted
    first = initial; charged = initial?.bytes.count ?? 0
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
    guard operation == nil, let request = requests.first else { return }
    guard active() else { fail(PublishedPinnedHTTPS.Failure.cancelled); return }
    guard let first else { fetch(0); return }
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
        let start = offset / MediaHTTPRange.window * MediaHTTPRange.window
        let available = start == 0 ? first : start == windowOffset ? window : nil
        guard let available else { fetch(start); return }
        let from = offset - start
        let length = min(wanted, available.bytes.count - from)
        guard length > 0 else { fail(PublishedHTTPResponse.Failure.invalidResponse); return }
        data.respond(with: available.bytes.subdata(in: from..<(from + length)))
        if length < wanted {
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

  private func fetch(_ start: Int, retry: Bool = true) {
    do {
      let range = try MediaHTTPRange(start: start, previous: first)
      charged += min(MediaHTTPRange.window, (first?.total ?? MediaHTTPRange.maximumLength) - start)
      guard charged <= MediaHTTPRange.maximumTransfer else { throw PublishedHTTPResponse.Failure.tooLarge }
      revision += 1
      let expectedRevision = revision
      operation = try PublishedPinnedHTTPS.fetchMediaRange(url, range: range, active: { [weak self] in self?.active() ?? false }) { [weak self] result in
        guard let self else { return }
        self.queue.async {
          guard self.revision == expectedRevision else { return }
          self.operation = nil
          do {
            guard self.active() else { throw PublishedPinnedHTTPS.Failure.cancelled }
            let response = try result.get()
            if self.first == nil {
              guard MediaHTTPSFile.validAudioPrefix(response.bytes, format: self.format) else { throw PublishedHTTPResponse.Failure.invalidResponse }
              self.first = response
            } else { self.windowOffset = start; self.window = response }
            self.pump()
          } catch PublishedPinnedHTTPS.Failure.connection where retry && self.active() && self.first != nil {
            self.fetch(start, retry: false)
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
    first = nil; window = nil
  }

}
