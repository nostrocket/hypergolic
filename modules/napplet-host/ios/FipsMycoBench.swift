#if HYPERGOLIC_MYCO_PROBE
import Foundation
import UIKit
@_implementationOnly import HypergolicFipsC

/// Exists only in the bench binary. Consumes one owner-selected target from the app's temporary directory.
@MainActor
final class FipsMycoBench {
  private weak var sheet: UIAlertController?
  private var generation: UInt64 = 0
  private var phase: Int32 = 0
  private var armed = false
  private let update: (String) -> Void
  init(update: @escaping (String) -> Void) { self.update = update }

  func offer(node: UInt64) {
    guard Bundle.main.bundleIdentifier == "org.nostrocket.hypergolic.dev" else { return }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("hypergolic-myco-target.txt")
    guard let attrs = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
          attrs.isRegularFile == true, attrs.isSymbolicLink == false, let size = attrs.fileSize, size == 63 || size == 64 else { return }
    let target = (try? String(contentsOf: file, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    try? FileManager.default.removeItem(at: file)
    guard let target, target.utf8.count == 63, target.hasPrefix("npub1"),
          let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
          var presenter = scene.keyWindow?.rootViewController else { return }
    while let next = presenter.presentedViewController { presenter = next }
    generation = node
    let prompt = UIAlertController(title: "Check the nearby Myco app?", message: "Check the local service of the test phone selected over USB.", preferredStyle: .alert)
    prompt.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    prompt.addAction(UIAlertAction(title: "Check Myco service", style: .default) { [weak self] _ in
      guard let self, self.generation == node else { return }
      let accepted = Array(target.utf8).withUnsafeBufferPointer { hg_fips_myco_probe_arm(node, $0.baseAddress, UInt32($0.count)) }
      if accepted == 1 { self.armed = true; self.poll(node) }
      else { self.update("Could not start the Myco service check.") }
    })
    sheet = prompt; presenter.present(prompt, animated: true)
  }

  func poll(_ node: UInt64) {
    guard generation == node, armed else { return }
    let result = hg_fips_myco_probe_status(node)
    guard result != phase else { return }
    phase = result
    switch result {
    case 1: update("Waiting for the selected Myco phone over FIPS…")
    case 2: update("Checking the selected phone’s local Myco service…")
    case 3: update("Verified the nearby Myco service over FIPS.")
    case 5: update("The selected FIPS peer serves a different local HTTP API.")
    default: update("The local Myco service could not be verified.")
    }
    if result < 1 || result >= 3 { armed = false }
  }

  func stop() { generation = 0; armed = false; sheet?.dismiss(animated: false); sheet = nil }
}
#endif
