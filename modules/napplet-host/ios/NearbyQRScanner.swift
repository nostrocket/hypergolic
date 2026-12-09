@preconcurrency import AVFoundation
import UIKit

/// Capture is confined to its own queue; the preview, cancel action and result stay on the main actor.
@MainActor final class NearbyQRScanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  private let capture = AVCaptureSession()
  private let queue = DispatchQueue(label: "hypergolic.nearby.invite.camera")
  private let complete: (Result<String, InviteReaderError>) -> Void
  private lazy var preview = AVCaptureVideoPreviewLayer(session: capture)
  private var active = true
  private var started = false

  init(complete: @escaping (Result<String, InviteReaderError>) -> Void) {
    self.complete = complete
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Scan invitation"
    navigationController?.navigationBar.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    view.backgroundColor = .black
    navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in
      self?.complete(.failure(.cancelled))
    })
    preview.videoGravity = .resizeAspectFill
    view.layer.addSublayer(preview)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard active && !started else { return }
    started = true
    let capture = self.capture
    let output = AVCaptureMetadataOutput()
    output.setMetadataObjectsDelegate(self, queue: .main)
    queue.async { [weak self] in
      guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
            let input = try? AVCaptureDeviceInput(device: camera) else {
        DispatchQueue.main.async { [weak self] in self?.complete(.failure(.unavailable)) }; return
      }
      capture.beginConfiguration()
      guard capture.canAddInput(input) && capture.canAddOutput(output) else {
        capture.commitConfiguration()
        DispatchQueue.main.async { [weak self] in self?.complete(.failure(.unavailable)) }; return
      }
      capture.addInput(input)
      capture.addOutput(output)
      guard output.availableMetadataObjectTypes.contains(.qr) else {
        capture.commitConfiguration()
        DispatchQueue.main.async { [weak self] in self?.complete(.failure(.unavailable)) }; return
      }
      output.metadataObjectTypes = [.qr]
      capture.commitConfiguration()
      capture.startRunning()
    }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview.frame = view.bounds
  }

  nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                                  from connection: AVCaptureConnection) {
    let matches = Set(objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }.filter(NearbyInvitePayload.accepts))
    guard matches.count == 1, let value = matches.first else { return }
    Task { @MainActor in if active { complete(.success(value)) } }
  }

  func stop() {
    active = false
    let capture = self.capture
    queue.async { if capture.isRunning { capture.stopRunning() } }
  }
}
