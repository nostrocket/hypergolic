import AVFoundation
import UIKit

/// The renderer is the unit of output revocation, so it can register one owner at a time.
@MainActor final class NativeGuestMedia {
  private final class Session {
    let id = "media-" + UUID().uuidString.lowercased()
    let push: ([String: Any]) -> Void
    var details: NativeMediaMetadata
    var actions: Set<String>
    var status = "paused"
    var output = false
    var outputRevision = 0
    init(details: NativeMediaMetadata, actions: Set<String>, push: @escaping ([String: Any]) -> Void) {
      self.details = details; self.actions = actions; self.push = push
    }
  }
  private final class Weak {
    weak var owner: NativeGuestMedia?
    init(_ owner: NativeGuestMedia) { self.owner = owner }
  }
  private static var instances: [String: Weak] = [:]
  private static let controls = ["play", "pause", "stop"]
  private weak var host: UIView?
  private let generation: String
  private let eligible: () -> Bool
  private let setOutput: (Bool, @escaping @MainActor () -> Void) -> Void
  private var session: Session?
  private var card: UIStackView?, heading: UILabel?, toggleButton: UIButton?
  private var interruption: NSObjectProtocol?, routeChange: NSObjectProtocol?
  private var created = 0

  init(host: UIView, generation: String, eligible: @escaping () -> Bool, setOutput: @escaping (Bool, @escaping @MainActor () -> Void) -> Void) {
    self.host = host; self.generation = generation; self.eligible = eligible; self.setOutput = setOutput
    Self.instances[generation] = Weak(self)
    interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
      guard note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
      MainActor.assumeIsolated { self?.withdrawFocus() }
    }
    routeChange = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
      guard note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
      MainActor.assumeIsolated { self?.withdrawFocus() }
    }
  }

  var hasSession: Bool { session != nil }
  func ownsSession(_ id: String?) -> Bool { id != nil && id == session?.id }

  func receive(_ request: [String: Any], push: @escaping ([String: Any]) -> Void) {
    let type = request["type"] as? String
    if type == "media.session.create" { create(request, push: push); return }
    guard let row = session, request["sessionId"] as? String == row.id else { return }
    if type == "media.session.destroy" { retire("destroyed"); return }
    guard eligible() || type == "media.state" else { return }
    switch type {
    case "media.session.update": row.details.merge(request["metadata"])
    case "media.capabilities": row.actions = Self.actions(request["actions"])
    case "media.state":
      guard let status = request["status"] as? String, ["playing", "buffering", "paused", "stopped"].contains(status) else { return }
      row.status = status
      if isPlaying(row) && !row.output { return }
    default: return
    }
    if isPlaying(row) && !row.actions.contains("pause") { retire("policy"); return }
    refresh(row)
  }

  private func create(_ request: [String: Any], push: @escaping ([String: Any]) -> Void) {
    guard let id = request["id"] as? String, id.range(of: "^[!-~]{1,128}$", options: .regularExpression) != nil else { return }
    func reject(_ message: String) { push(["type": "media.session.create.result", "id": id, "error": message]) }
    guard eligible() else { reject("Napplet playback needs renewed Media access and an active card."); return }
    guard session == nil, created < 64 else { reject("Close this napplet's current player first."); return }
    guard request["owner"] as? String == "napplet",
          Set(request.keys).isSubset(of: ["type", "id", "owner", "metadata", "capabilities"]) else { reject("Unsupported media request."); return }
    let row = Session(details: NativeMediaMetadata(request["metadata"]), actions: Self.actions(request["capabilities"]), push: push)
    guard MediaPlaybackReservation.shared.acquire(row) else { reject(MediaPlaybackReservation.shared.hint); return }
    session = row; created += 1
    row.output = true
    show(row)
    push(["type": "media.session.create.result", "id": id, "sessionId": row.id, "owner": "napplet"])
    push(["type": "media.controls", "sessionId": row.id, "controls": Self.controls])
    setOutput(true) {}
  }

  private func isPlaying(_ row: Session) -> Bool { row.status == "playing" || row.status == "buffering" }
  private func withdrawFocus() { if let row = session { pause(row, reason: "focus-lost") } }

  private func pause(_ row: Session, reason: String) {
    guard row.output else { return }
    guard row.actions.contains("pause") else { retire("policy"); return }
    row.output = false; row.outputRevision += 1
    let revision = row.outputRevision
    setOutput(false) { [weak self, weak row] in
      guard let self, let row, self.session === row, row.outputRevision == revision else { return }
      self.command(row, action: "pause", reason: reason)
    }
    refresh(row)
  }

  private func command(_ row: Session, action: String, reason: String) {
    row.push(["type": "media.command", "sessionId": row.id, "action": action, "reason": reason])
  }

  private func toggle(_ row: Session) {
    guard session === row, eligible() else { return }
    if row.output && isPlaying(row) { pause(row, reason: "user"); return }
    guard row.actions.isSuperset(of: ["play", "pause"]) else { return }
    row.output = true; row.outputRevision += 1
    let revision = row.outputRevision
    setOutput(true) { [weak self, weak row] in
      guard let self, let row, self.session === row, row.outputRevision == revision, self.eligible() else { return }
      self.command(row, action: "play", reason: "user")
    }
    refresh(row)
  }

  private func show(_ row: Session) {
    let heading = UILabel()
    heading.font = .preferredFont(forTextStyle: .subheadline); heading.adjustsFontForContentSizeCategory = true
    heading.textColor = UIColor(named: "ShellText") ?? .label; heading.numberOfLines = 3
    let toggle = UIButton(type: .system)
    toggle.addAction(UIAction { [weak self, weak row] _ in if let row { self?.toggle(row) } }, for: .touchUpInside)
    let close = UIButton(type: .system)
    close.setTitle("Close player", for: .normal)
    close.addAction(UIAction { [weak self, weak row] _ in if self?.session === row { self?.retire("user") } }, for: .touchUpInside)
    let buttons = UIStackView(arrangedSubviews: [toggle, close])
    buttons.axis = .horizontal; buttons.distribution = .fillEqually
    buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    let card = UIStackView(arrangedSubviews: [heading, buttons]); card.axis = .vertical
    card.backgroundColor = UIColor(named: "ShellSurface") ?? .secondarySystemBackground
    card.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    card.isLayoutMarginsRelativeArrangement = true; card.layoutMargins = UIEdgeInsets(top: 8, left: 12, bottom: 4, right: 12)
    host?.addSubview(card)
    self.heading = heading; self.card = card; toggleButton = toggle
    refresh(row)
  }

  private func refresh(_ row: Session) {
    let playing = row.output && isPlaying(row)
    let status = row.output ? row.status.capitalized : "Paused"
    heading?.text = ["Napplet playback · \(status)", row.details.displayText].filter { !$0.isEmpty }.joined(separator: "\n")
    toggleButton?.setTitle(playing ? "Pause" : "Play", for: .normal)
    toggleButton?.isEnabled = playing ? row.actions.contains("pause") : row.actions.isSuperset(of: ["play", "pause"])
    host?.setNeedsLayout()
  }

  func layout() {
    guard let host, let card else { return }
    let area = host.bounds.inset(by: host.safeAreaInsets)
    guard area.width > 0, area.height > 0 else { return }
    let size = card.systemLayoutSizeFitting(CGSize(width: area.width, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
    let height = min(area.height, size.height)
    card.frame = CGRect(x: area.minX, y: area.maxY - height, width: area.width, height: height)
  }

  func focusChanged(visible: Bool) {
    card?.isHidden = !visible
    if !visible { withdrawFocus() }
  }

  private func retire(_ reason: String?) {
    guard let row = session else { return }
    session = nil
    card?.removeFromSuperview(); card = nil; heading = nil; toggleButton = nil
    MediaPlaybackReservation.shared.draining(row)
    setOutput(false) {
      MediaPlaybackReservation.shared.release(row)
      if let reason { row.push(["type": "media.session.ended", "sessionId": row.id, "reason": reason]) }
    }
  }

  func dispose() {
    retire(nil); Self.instances.removeValue(forKey: generation)
    if let interruption { NotificationCenter.default.removeObserver(interruption) }
    if let routeChange { NotificationCenter.default.removeObserver(routeChange) }
    interruption = nil; routeChange = nil
  }

  private static func actions(_ value: Any?) -> Set<String> {
    guard let value = value as? [String], value.count <= 7 else { return [] }
    return Set(value.filter { controls.contains($0) })
  }

  static func revokeGenerations(_ generations: Set<String>) {
    for generation in generations { instances[generation]?.owner?.retire("policy") }
  }
}
