import UIKit
import UniformTypeIdentifiers

/// Holds one finished encrypted backup until the person saves, shares or copies it. The text needs its
/// password to be useful, so it may outlive the app leaving the foreground. JavaScript only learns whether
/// a delivery happened.
@MainActor final class EncryptedBackupDelivery: NSObject, UIDocumentPickerDelegate {
  private var backup: (text: String, name: String)?
  private var saving: CheckedContinuation<Bool, Never>?
  private var sharing = false

  func hold(_ text: String, pubkey: String) { backup = (text, "hypergolic-backup-\(pubkey.prefix(8)).txt") }
  func discard() { backup = nil }

  func deliver(_ method: String, from host: UIViewController) async throws -> Bool {
    guard let backup, saving == nil, !sharing else { throw NativeVaultFailure.denied }
    switch method {
    case "save": return try await save(backup.text, name: backup.name, from: host)
    case "share": return try await share(backup.text, from: host)
    case "copy":
      UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: backup.text]], options: [.localOnly: true])
      return true
    default: throw NativeVaultFailure.denied
    }
  }

  private func save(_ text: String, name: String, from host: UIViewController) async throws -> Bool {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appending(path: name)
    try Data(text.utf8).write(to: file, options: .completeFileProtection)
    let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
    picker.delegate = self
    return await withCheckedContinuation { reply in saving = reply; host.present(picker, animated: true) }
  }
  private func share(_ text: String, from host: UIViewController) async throws -> Bool {
    let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
    // iPad shows this as a popover and needs a place to point at. An iPhone given one also shows a popover,
    // which has no Close button and stays open when the person taps outside it.
    if UIDevice.current.userInterfaceIdiom == .pad, let popover = sheet.popoverPresentationController {
      popover.sourceView = host.view
      popover.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 0, height: 0)
      popover.permittedArrowDirections = []
    }
    sharing = true; defer { sharing = false }
    return try await withCheckedThrowingContinuation { reply in
      sheet.completionWithItemsHandler = { _, completed, _, error in
        if let error { reply.resume(throwing: error) } else { reply.resume(returning: completed) }
      }
      host.present(sheet, animated: true)
    }
  }
  private func finishSaving(_ saved: Bool) { let reply = saving; saving = nil; reply?.resume(returning: saved) }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { finishSaving(!urls.isEmpty) }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finishSaving(false) }
}
