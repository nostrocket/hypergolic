@preconcurrency import AVFoundation
@preconcurrency import CoreNFC
import ExpoModulesCore
import UIKit

@MainActor private final class NearbyInviteReader: NSObject, NFCNDEFReaderSessionDelegate {
  private struct Operation {
    let id: UUID
    let promise: Promise
  }
  nonisolated override init() { super.init() }

  private var active: Operation?
  private var camera: NearbyQRScanner?
  private var navigation: UINavigationController?
  private var nfc: NFCNDEFReaderSession?

  nonisolated static var hasNfc: Bool {
    Bundle.main.object(forInfoDictionaryKey: "HypergolicNearbyNFCEnabled") as? Bool != false && NFCNDEFReaderSession.readingAvailable
  }

  private func begin(_ promise: Promise, perform: (UUID) -> Void) {
    guard UIApplication.shared.applicationState == .active else {
      promise.reject(InviteReaderError.unavailable.code, InviteReaderError.unavailable.description); return
    }
    guard active == nil && navigation == nil else {
      promise.reject(InviteReaderError.busy.code, InviteReaderError.busy.description); return
    }
    let id = UUID()
    active = Operation(id: id, promise: promise)
    perform(id)
  }

  func cancel() {
    if let id = active?.id { finish(id, .failure(.cancelled)) }
  }

  private func finish(_ id: UUID, _ result: Result<String, InviteReaderError>) {
    guard let job = active, job.id == id else { return }
    active = nil
    let session = nfc
    nfc = nil
    session?.invalidate()
    camera?.stop()
    camera = nil
    let deliver = {
      switch result {
      case .success(let value): job.promise.resolve(value)
      case .failure(let error): job.promise.reject(error.code, error.description)
      }
    }
    if let navigation {
      navigation.dismiss(animated: true) {
        self.navigation = nil
        deliver()
      }
    } else {
      deliver()
    }
  }

  func scanQr(_ promise: Promise) {
    guard var presenter = Utilities.keyWindow()?.rootViewController else {
      promise.reject(InviteReaderError.unavailable.code, InviteReaderError.unavailable.description); return
    }
    while let modal = presenter.presentedViewController, !modal.isBeingDismissed { presenter = modal }
    begin(promise) { id in
      Task { @MainActor in
        let permitted = await AVCaptureDevice.requestAccess(for: .video)
        guard self.active?.id == id else { return }
        guard permitted else { self.finish(id, .failure(.cameraDenied)); return }
        guard presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil,
              UIApplication.shared.applicationState != .background else { self.finish(id, .failure(.unavailable)); return }
        let scanner = NearbyQRScanner { [weak self] result in self?.finish(id, result) }
        let navigation = UINavigationController(rootViewController: scanner)
        navigation.modalPresentationStyle = .fullScreen
        self.camera = scanner
        self.navigation = navigation
        presenter.present(navigation, animated: true)
      }
    }
  }

  func readNfc(_ promise: Promise) {
    guard Self.hasNfc else {
      promise.reject(InviteReaderError.unavailable.code, InviteReaderError.unavailable.description); return
    }
    begin(promise) { _ in
      let session = NFCNDEFReaderSession(delegate: self, queue: .main, invalidateAfterFirstRead: false)
      session.alertMessage = "Hold the top of this iPhone near the phone sharing the invitation."
      nfc = session
      session.begin()
    }
  }

  nonisolated func readerSession(_ session: NFCNDEFReaderSession, didDetectNDEFs messages: [NFCNDEFMessage]) {
    let result = NearbyInvitePayload.ndef(messages)
    Task { @MainActor in
      guard nfc === session, let id = active?.id else { return }
      finish(id, result.map { .success($0) } ?? .failure(.invalid))
    }
  }

  nonisolated func readerSession(_ session: NFCNDEFReaderSession, didInvalidateWithError error: Error) {
    let cancelled = (error as? NFCReaderError)?.code == .readerSessionInvalidationErrorUserCanceled
    Task { @MainActor in
      guard nfc === session, let id = active?.id else { return }
      nfc = nil
      finish(id, .failure(cancelled ? .cancelled : .unavailable))
    }
  }
}

public final class NearbyInvitesModule: Module {
  private let reader = NearbyInviteReader()

  public func definition() -> ModuleDefinition {
    let reader = self.reader
    Name("HypergolicNearbyInvites")
    Function("supportsNfc") { NearbyInviteReader.hasNfc }
    AsyncFunction("qrImage") { (payload: String) in try NearbyInvitePayload.qrImage(payload) }
    AsyncFunction("scanQr") { (promise: Promise) in Task { @MainActor in reader.scanQr(promise) }; return () }
    AsyncFunction("readNfc") { (promise: Promise) in Task { @MainActor in reader.readNfc(promise) }; return () }
    AsyncFunction("cancel") { () async in await reader.cancel() }
    OnAppEntersBackground { Task { @MainActor in reader.cancel() } }
    OnDestroy { Task { @MainActor in reader.cancel() } }
  }

}
