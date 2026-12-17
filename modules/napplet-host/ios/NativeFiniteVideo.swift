import AVFoundation
import CoreFoundation
import UIKit
import Network

/// A real native hit target above the web view. Only the verified HTTPS host
/// identifies the source here, so guest metadata cannot move the Play button.
final class MediaApproval: UIView {
  let notice = UILabel()
  let save = UISwitch()
  private let scroll = UIScrollView()
  private let content = UIStackView()
  private let actions = UIStackView()
  private let arrow = UIView()
  private let surface = UIColor(named: "ShellSurface") ?? UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.17, green: 0.16, blue: 0.15, alpha: 1)
      : UIColor(red: 1, green: 0.99, blue: 0.96, alpha: 1)
  }

  init(source: String, kind: String, disclosure: String, canSave: Bool, play: UIButton, cancel: UIButton, transfer: String? = nil) {
    super.init(frame: .zero)
    layer.shadowColor = UIColor.black.cgColor
    layer.shadowOffset = CGSize(width: 0, height: 4)
    layer.shadowRadius = 10
    layer.shadowOpacity = 0.22
    arrow.backgroundColor = surface
    arrow.bounds.size = CGSize(width: 16, height: 16)
    arrow.transform = CGAffineTransform(rotationAngle: .pi / 4)
    addSubview(arrow)
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.backgroundColor = surface
    scroll.layer.cornerRadius = 18
    scroll.clipsToBounds = true
    addSubview(scroll)
    scroll.addSubview(content)

    let question = UILabel(), policy = UILabel()
    accessibilityViewIsModal = true
    question.text = transfer.map { "\($0) offline audio?" } ?? "Play from \(source)?"
    question.font = UIFontMetrics(forTextStyle: .callout).scaledFont(for: .systemFont(ofSize: 16, weight: .medium))
    question.lineBreakMode = .byWordWrapping
    policy.text = disclosure
    policy.font = .preferredFont(forTextStyle: .footnote)
    policy.textColor = .secondaryLabel
    notice.font = .preferredFont(forTextStyle: .footnote)
    content.axis = .vertical
    content.spacing = 6
    for label in [question, policy, notice] {
      label.adjustsFontForContentSizeCategory = true
      label.numberOfLines = 0
      content.addArrangedSubview(label)
    }
    cancel.accessibilityIdentifier = "\(kind)-cancel"
    cancel.setTitle("Cancel", for: .normal)
    cancel.setTitleColor(.label, for: .normal)
    play.accessibilityIdentifier = "\(kind)-approve"
    play.accessibilityLabel = transfer ?? "Play \(kind)"
    var style = UIButton.Configuration.filled()
    style.title = transfer ?? "Play"
    style.image = transfer == nil ? UIImage(systemName: "play.fill") : nil
    style.imagePadding = 8
    style.cornerStyle = .capsule
    style.baseBackgroundColor = UIColor(named: "ShellAccent") ?? UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? UIColor(red: 0.96, green: 0.63, blue: 0.29, alpha: 1)
        : UIColor(red: 0.67, green: 0.28, blue: 0.03, alpha: 1)
    }
    style.baseForegroundColor = UIColor { $0.userInterfaceStyle == .dark ? .black : .white }
    play.configuration = style
    actions.distribution = .fillEqually
    actions.spacing = 8
    for button in [cancel, play] {
      button.titleLabel?.font = .preferredFont(forTextStyle: .callout)
      button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      actions.addArrangedSubview(button)
    }
    if canSave {
      let label = UILabel()
      label.text = "Save offline"; label.font = .preferredFont(forTextStyle: .body)
      label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0
      label.isAccessibilityElement = false; save.accessibilityLabel = label.text
      let line = UIStackView(arrangedSubviews: [label, save])
      line.spacing = 8; line.alignment = .center
      line.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      content.addArrangedSubview(line)
    }
    content.addArrangedSubview(actions)
    DispatchQueue.main.async { [weak self, weak question] in
      guard self?.window != nil, self?.isHidden == false else { return }
      UIAccessibility.post(notification: .screenChanged, argument: question)
    }
    NotificationCenter.default.addObserver(self, selector: #selector(resize),
      name: UIContentSizeCategory.didChangeNotification, object: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("Use init(source:play:cancel:)") }

  @objc private func resize() { superview?.setNeedsLayout() }

  func place(in host: UIView) {
    let bounds = host.bounds
    guard bounds.width > 48, bounds.height > 24 else { frame = .zero; return }
    let scale = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17
    let width = min(bounds.width - 16, ceil(246 * max(1, scale)))
    let inner = width - 28
    notice.isHidden = notice.text?.isEmpty != false
    actions.axis = inner < 206 * scale ? .vertical : .horizontal
    let size = content.systemLayoutSizeFitting(CGSize(width: inner, height: 0),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
    let height = ceil(size.height) + 22
    frame = CGRect(x: bounds.maxX - width - 8, y: bounds.minY, width: width, height: min(height + 11, bounds.height - 8))
    // Align to the header speaker even when the napplet uses an inset viewport.
    let tip = host.window.map { host.convert(CGPoint(x: $0.bounds.maxX - $0.safeAreaInsets.right - 76, y: 0), from: $0).x }
    arrow.center = CGPoint(x: max(28, min(width - 28, (tip ?? bounds.maxX - 76) - frame.minX)), y: 11)
    scroll.frame = CGRect(x: 0, y: 11, width: width, height: frame.height - 11)
    content.frame = CGRect(x: 14, y: 12, width: inner, height: ceil(size.height))
    scroll.contentSize = CGSize(width: width, height: height)
    scroll.isScrollEnabled = height > scroll.bounds.height
  }
}

/// Only the native offer can start a transfer. The shell can control approved audio.
@MainActor
final class NativeFiniteVideo {
  @MainActor private final class Session {
    let id = "media-" + UUID().uuidString.lowercased()
    var url: String, host: String, format: String?
    var plan: [Entry] = []
    var mode = "play", revision = ""
    var independentSave = false
    var independentSaveID: String?
    var transfer: Bool { mode != "play" }
    var index = 0, retries = 0
    var monitor: NWPathMonitor?
    var waiting = false
    var retry: Task<Void, Never>?
    var progressive: ProgressiveAudioSource?
    var systemAudio: NativeSystemAudio?
    var routeChange: NSObjectProtocol?
    var storageKey: URL?
    var saved: URL?
    var saveOffline = false
    var downloadPercent = -1
    var resumeTime: Double = 0
    var checkpoint: ListeningCheckpoint?
    var lastCheckpoint: (point: ListeningCheckpoint.Point, at: ContinuousClock.Instant)?
    var pendingSeek: UUID?
    var observing = false
    var shellTimer = false
    var speed: Float = 1
    var chapters = AudioChapters()
    var chapterEnd: Double?
    var sleepMode = "off"
    var sleepDeadline: ContinuousClock.Instant?
    var sleepTask: Task<Void, Never>?
    var limit: Double { format == nil ? 3600 : 43200 }
    var kind: String { format == nil ? "video" : "audio" }
    let push: ([String: Any]) -> Void
    var metadata: NativeMediaMetadata
    var reserved = false,networkActive = false,retired = false
    var consent: String?
    var backgroundSave: UIBackgroundTaskIdentifier = .invalid
    var volume: Float = 1
    var fetch: Fetch?
    var operation: PublishedPinnedHTTPS.Operation?
    var file: URL?
    var player: AVPlayer?
    var layer: AVPlayerLayer?
    var observation: NSKeyValueObservation?
    var itemObservation: NSKeyValueObservation?
    var sizeObservation: NSKeyValueObservation?
    var durationObservation: NSKeyValueObservation?
    var seekableObservation: NSKeyValueObservation?
    var publishedActions: [String] = []
    var clock: Any?
    var ended: NSObjectProtocol?
    var interruption: NSObjectProtocol?
    var finished = false
    var playWhenReady = false
    var prepared = false
    var prepareDeadline: Task<Void, Never>?
    init(url: String, host: String, format: String?, metadata: NativeMediaMetadata, push: @escaping ([String: Any]) -> Void) {
      self.url = url; self.host = host; self.format = format; self.metadata = metadata; self.push = push
    }
  }
  private struct Entry {
    let url: String, host: String, details: NativeMediaMetadata, offset: Double, rate: Float
  }

  private func configure(_ row: Session, _ plan: [String: Any]) -> Bool {
    guard ListeningHost.supported, row.format != nil, backgroundPermit(),
          let mode = plan["mode"] as? String, ["play","save","wifi","remove"].contains(mode),
          let revision = plan["revision"] as? String, ListeningCheckpoint.validRevision(revision),
          let items = plan["items"] as? [[String: Any]], (1...4).contains(items.count),
          mode != "remove" || items.count == 1 else { return false }
    if let independent = plan["independent"] {
      guard ["save", "wifi"].contains(mode), let flag = independent as? NSNumber,
            CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue else { return false }
      row.independentSave = true
    }
    for item in items {
      guard let url = item["url"] as? String, url.utf8.count <= 4096,
            let target = try? PublishedPinnedHTTPS.Request(url, resourceProfile: true),
            let parsed = URL(string: url), !parsed.path.lowercased().hasSuffix(".m3u8"),
            !row.plan.contains(where: { $0.url == url }), !row.plan.isEmpty || url == row.url,
            let offset = item["position"] as? Double, (0...43200).contains(offset),
            let rate = item["rate"] as? Double, [1,1.25,1.5,2].contains(rate) else { return false }
      row.plan.append(Entry(url: url, host: target.host, details: NativeMediaMetadata(item), offset: offset, rate: Float(rate)))
    }
    row.mode = mode; row.revision = revision; row.speed = row.plan[0].rate; row.observing = true
    if mode == "play" { row.resumeTime = row.plan[0].offset }
    return true
  }

  private func nextItem(_ row: Session) -> Bool {
    guard session === row, backgroundPermit(), row.index + 1 < row.plan.count else { return false }
    releasePlayer(row)
    if let file = row.file, file != row.saved { try? FileManager.default.removeItem(at: file) }
    row.index += 1
    let next = row.plan[row.index]
    row.url = next.url; row.host = next.host; row.metadata = next.details; row.format = "detect"
    row.file = nil; row.saved = nil; row.storageKey = nil; row.downloadPercent = -1
    row.retries = 0; row.saveOffline = row.transfer; row.resumeTime = next.offset; row.speed = next.rate
    row.prepared = false; row.finished = false; row.playWhenReady = !row.transfer
    locateDownload(row)
    publishCapabilities(row)
    if row.transfer { processTransfer(row) }
    else if let receipt = row.consent { startAudio(row, format: "detect", receipt: receipt) }
    return true
  }

  private func processTransfer(_ row: Session) {
    guard session === row else { return }
    guard (allowed() || row.backgroundSave != .invalid), backgroundPermit(), let receipt = row.consent,
          authorized(row), row.storageKey != nil
      else { retire("policy"); return }
    if row.mode == "remove" {
      if let file = row.saved {
        do { try FileManager.default.removeItem(at: file); row.saved = nil }
        catch { fail(row); return }
      }
    } else if row.saved == nil {
      guard row.fetch == nil else { return }
      if row.mode == "wifi" {
        if row.monitor == nil {
          let monitor = NWPathMonitor(requiredInterfaceType: .wifi)
          row.monitor = monitor
          monitor.pathUpdateHandler = { [weak self, weak row] _ in
            Task { @MainActor in
              guard let self, let row, self.session === row, row.waiting else { return }
              self.processTransfer(row)
            }
          }
          monitor.start(queue: .main)
        }
        if row.monitor?.currentPath.status != .satisfied {
          row.waiting = true; publishState(row); return
        }
      }
      row.waiting = false
      startDownload(row, receipt: receipt)
      return
    }
    publishState(row)
    if !nextItem(row) { retire("ended") }
  }

  private final class Fetch: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var progressPending = false
    private var nextProgress = DispatchTime.now()
    let deadline = DispatchTime.now() + .seconds(MediaHTTPSFile.totalSeconds)
    var active: Bool { lock.withLock { !cancelled } }
    func cancel() { lock.withLock { cancelled = true } }
    func queueProgress() -> Bool {
      lock.withLock {
        let now = DispatchTime.now()
        guard !cancelled, !progressPending, now >= nextProgress else { return false }
        progressPending = true; nextProgress = now + .milliseconds(500)
        return true
      }
    }
    func deliveredProgress() { lock.withLock { progressPending = false } }
  }
  private weak var host: UIView?
  private let config: () -> CapabilityConfiguration?
  private let allowed: () -> Bool
  private let allowProgressive: () -> Bool
  private let backgroundPermit: @Sendable () -> Bool
  private let generation: String
  private let permit: @Sendable () -> String?
  private var session: Session?
  var onAudio: (([String: Any]) -> Void)?
  private var panel: UIView?, picture: UIView?, heading: UILabel?, mediaTitle: UILabel?, play: UIButton?, stop: UIButton?
  private var created = 0
  private static weak var active: NativeFiniteVideo?
  private static var download: Fetch?
  private static let checkpointDisk = DispatchQueue(label: "org.nostrocket.hypergolic.listening-checkpoint", qos: .utility)
  private var recoveryPending = false

  init(host: UIView, generation: String, permit: @escaping @Sendable () -> String?, allowProgressive: @escaping () -> Bool, backgroundPermit: @escaping @Sendable () -> Bool, config: @escaping () -> CapabilityConfiguration?, allowed: @escaping () -> Bool) {
    self.config = config
    self.host = host; self.generation = generation; self.permit = permit; self.allowProgressive = allowProgressive; self.backgroundPermit = backgroundPermit; self.allowed = allowed
  }
  static func revokeGenerations(_ generations: Set<String>) {
    if let active, generations.contains(active.generation) { active.retire("policy") }
  }

  private func checkpoint(revision: String) -> ListeningCheckpoint? {
    guard ListeningHost.supported, backgroundPermit(), let scope = config(),
          let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
    return ListeningCheckpoint(directory: directory.appendingPathComponent("listening-recovery-v1", isDirectory: true),
      user: scope.user, publisher: scope.publisher, app: scope.appId, version: scope.version, revision: revision)
  }

  private func previewLookup(_ request: [String: Any]) -> (id: String, revision: String, approval: String)? {
    guard ListeningHost.supported, allowed(), let approval = permit(),
          Set(request.keys) == ["type", "id", "revision"], let id = request["id"] as? String,
          (1...128).contains(id.utf8.count), id.utf8.allSatisfy({ (33...126).contains($0) }),
          let revision = request["revision"] as? String, ListeningCheckpoint.validRevision(revision) else { return nil }
    return (id, revision, approval)
  }

  private func recover(_ request: [String: Any], push: @escaping ([String: Any]) -> Void) {
    guard !recoveryPending, let (id, revision, receipt) = previewLookup(request),
          let record = checkpoint(revision: revision) else { return }
    recoveryPending = true
    Task { @MainActor [weak self] in
      let point: ListeningCheckpoint.Point? = await withCheckedContinuation { continuation in
        Self.checkpointDisk.async { continuation.resume(returning: record.read(now: ListeningCheckpoint.nowMillis)) }
      }
      guard let self else { return }
      self.recoveryPending = false
      guard self.allowed(), self.backgroundPermit(), self.permit() == receipt else { return }
      if let point {
        push(["type": "media.experimental.recovered", "id": id, "revision": revision,
              "index": point.index, "position": Double(point.millis) / 1000])
      } else {
        push(["type": "media.experimental.unavailable", "id": id])
      }
    }
  }

  private func remember(_ row: Session, force: Bool = false) {
    guard session === row, let record = row.checkpoint, backgroundPermit(), row.prepared, !row.finished,
          row.pendingSeek == nil, let player = row.player, player.currentItem?.status == .readyToPlay else { return }
    let time = player.currentTime().seconds
    guard (0...row.limit).contains(time) else { return }
    let point = ListeningCheckpoint.Point(index: row.index, millis: Int(time * 1000))
    let now = ContinuousClock.now
    if let last = row.lastCheckpoint, last.point == point || !force && last.at.duration(to: now) < .seconds(3) { return }
    row.lastCheckpoint = (point, now)
    Self.checkpointDisk.async { try? record.save(point, now: ListeningCheckpoint.nowMillis) }
  }

  private func rememberOnStop(_ row: Session) {
    if row.lastCheckpoint != nil || row.player?.timeControlStatus == .playing { remember(row, force: true) }
  }

  private func clearCheckpoint(_ row: Session) {
    guard let record = row.checkpoint else { return }
    row.lastCheckpoint = nil
    Self.checkpointDisk.async { record.clear(now: ListeningCheckpoint.nowMillis) }
  }

  private func saveStatus(_ request: [String: Any], cancel: Bool, push: ([String: Any]) -> Void) {
    guard let (id, revision, approval) = previewLookup(request),
          let scope = RoutingTransport.shared.offlineSaveScope(generation, approval: approval) else { return }
    var cancelledReview = false
    if cancel {
      if let row = session, row.independentSave, row.revision == revision, row.consent == nil {
        retire("user")
        cancelledReview = true
      }
      OfflineAudioSave.shared.cancel(scope: scope, revision: revision)
    }
    let status = OfflineAudioSave.shared.receipt(scope: scope, revision: revision)
    guard allowed() else { return }
    RoutingTransport.shared.deliverOfflineSave(generation, scope: scope, approval: approval) {
      if let status {
        var response: [String: Any] = ["type": "media.experimental.saveStatus.result", "id": id, "revision": revision,
                                       "state": status.state.rawValue, "completed": status.completed, "index": status.index]
        if let mask = status.savedMask { response["savedMask"] = mask }
        push(response)
      } else if cancelledReview {
        push(["type": "media.experimental.saveStatus.result", "id": id, "revision": revision,
              "state": "cancelled", "completed": 0, "index": 0])
      } else {
        push(["type": "media.experimental.unavailable", "id": id])
      }
    }
  }

  var hasSession:Bool { session != nil }
  var approvalOverlay: UIView? { panel as? MediaApproval }
  func receive(_ request: [String: Any], push: @escaping ([String: Any]) -> Void) {
    if request["type"] as? String == "media.experimental.recover" { recover(request, push: push); return }
    if let type = request["type"] as? String, ["media.experimental.saveStatus", "media.experimental.cancelSave"].contains(type) {
      saveStatus(request, cancel: type == "media.experimental.cancelSave", push: push); return
    }
    if request["type"] as? String == "media.experimental.feedBase" {
      guard ListeningHost.supported, allowed(), permit() != nil,
        config()?.domains.contains("resource") == true, request.count == 3, let id = request["id"] as? String,
        id.utf8.count <= 128, let url = request["url"] as? String else { return }
      let directory = ResourceHTTPSBridgeOwner.shared.takeFeedBase(generation, url: url)
      push(["type":"media.experimental.feedDirectory", "id":id, "directory":directory ?? ""])
      return
    }
    if request["type"] as? String == "media.session.create" { create(request, push: push); return }
    guard let row = session, request["sessionId"] as? String == row.id else { return }
    if request["type"] as? String == "media.session.update", permit() != nil {
      row.metadata.merge(request["metadata"])
      mediaTitle?.text = row.metadata.displayText; mediaTitle?.isHidden = row.metadata.displayText.isEmpty
      if row.systemAudio != nil { publishState(row) }
      host?.setNeedsLayout(); return
    }
    let fields = Set(request.keys)
    if request["type"] as? String == "media.session.destroy", fields == ["type", "sessionId"] { retire("destroyed"); return }
    if request["type"] as? String == "media.experimental.listening" {
      guard ListeningHost.supported, allowed(), permit() != nil,
            backgroundPermit(), row.format != nil, fields == ["type", "sessionId", "action"],
            let action = request["action"] as? String else { return }
      switch action {
      case "cancel-next": if !row.transfer { row.plan = Array(row.plan.prefix(row.index + 1)) }
      case "observe": row.observing = true; listeningSnapshot(row)
      case "rate-1", "rate-1.25", "rate-1.5", "rate-2":
        if row.observing, let rate = Float(action.dropFirst(5)) { systemCommand(row, action: .rate(rate)) }
      case "sleep-off", "sleep-15", "sleep-30", "sleep-60", "sleep-end":
        if row.observing && !row.shellTimer { systemCommand(row, action: .sleep(String(action.dropFirst(6)))) }
      default: break
      }
      return
    }
    guard allowed(), permit() != nil, request["type"] as? String == "media.command",
      fields.isSubset(of: ["type", "sessionId", "action", "value", "reason"]), let action = request["action"] as? String,
      (request["value"] != nil) == (action == "seek" || action == "volume") else { return }
    let value = (request["value"] as? NSNumber).flatMap { CFGetTypeID($0) != CFBooleanGetTypeID() && $0.doubleValue.isFinite ? $0.doubleValue : nil }
    switch action {
    case "play": if authorized(row), row.player != nil { resume(row) }
    case "pause": pause(row, reason: "user")
    case "stop": retire("user", cancelIndependentSave: true)
    case "seek":
      if let value, row.prepared, authorized(row), seekable(row), (0...row.limit).contains(value) {
        seek(row, to: min(value, duration(row) ?? value), report: true)
      }
    case "volume":
      if let value, (0...1).contains(value) { row.volume = Float(value); row.player?.volume = row.volume; publishState(row) }
    default: break
    }
  }

  private func create(_ request: [String: Any], push: @escaping ([String: Any]) -> Void) {
    guard let id = request["id"] as? String, id.range(of: "^[!-~]{1,128}$", options: .regularExpression) != nil else { return }
    let result = ["type": "media.session.create.result", "id": id]
    guard allowed(), permit() != nil, created < 64 else { push(result.merging(["error":"Media unavailable."]) { _, b in b }); return }
    let format = request["format"] as? String
    if request["format"] != nil && (format.map { !["mp3", "m4a", "aac", "detect"].contains($0) } ?? true || !allowProgressive()) {
      push(result.merging(["error":"Finite audio needs renewed Media access."]) { _, b in b }); return
    }
    guard request["owner"] as? String == "shell",
      Set(request.keys).subtracting(["metadata", "format", "plan"]) == ["type", "id", "owner", "url"], let raw = request["url"] as? String,
      let target = try? PublishedPinnedHTTPS.Request(raw, resourceProfile: true),
      let url = URL(string: raw), !url.path.lowercased().hasSuffix(".m3u8") else {
      push(result.merging(["error":"Unsupported media source."]) { _, b in b }); return
    }
    if let active = Self.active, active !== self, let prior = active.session, prior.systemAudio != nil, !prior.finished {
      push(result.merging(["error":"Stop the current audio player before changing sources."]) { _, b in b }); return
    }
    let row = Session(url: raw, host: target.host, format: format, metadata: NativeMediaMetadata(request["metadata"]), push: push)
    if request["plan"] != nil && !configure(row, request["plan"] as? [String: Any] ?? [:]) {
      push(result.merging(["error":"Unsupported listening plan."]) { _, b in b }); return
    }
    if row.transfer, let prior = Self.active?.session, !prior.finished {
      push(result.merging(["error":"Stop playback before managing downloads."]) { _, b in b }); return
    }
    Self.active?.retire("preempted")
    session = row; Self.active = self; created += 1
    show(row)
    push(result.merging(["sessionId":row.id, "owner":"shell"]) { _, b in b })
    publishState(row)
    publishCapabilities(row)
    row.push(["type":"media.controls", "sessionId":row.id, "controls":["play", "pause", "stop"]])
  }

  static func controlAudio(generation: String, mediaId: String, action: String) {
    guard let owner = active, owner.generation == generation, let row = owner.session,
          row.id == mediaId, row.systemAudio != nil else { return }
    switch action {
    case "play": owner.systemCommand(row, action: .play)
    case "pause": owner.systemCommand(row, action: .pause)
    case "remove-offline":
      guard let saved = row.saved, owner.backgroundPermit() else { return }
      do { try FileManager.default.removeItem(at: saved); owner.retire("user") }
      catch { owner.publishState(row) }
    case "stop": owner.systemCommand(row, action: .stop)
    case "forward", "rewind": owner.systemCommand(row, action: .skip(action == "forward" ? 15 : -15))
    case "rate-1", "rate-1.25", "rate-1.5", "rate-2":
      if let rate = Float(action.dropFirst(5)) { owner.systemCommand(row, action: .rate(rate)) }
    case "sleep-chapter":
      guard owner.backgroundPermit(), row.prepared, !row.finished,
        let end = owner.currentChapterEnd(row) else { return }
      owner.cancelTimer(row)
      row.chapterEnd = end
      row.shellTimer = true
      owner.publishState(row)
    case "sleep-off", "sleep-15", "sleep-30", "sleep-60", "sleep-end":
      owner.systemCommand(row, action: .sleep(String(action.dropFirst(6))))
      row.shellTimer = row.sleepMode != "off"
    default: break
    }
  }

  private func removeCard() {
    if approvalOverlay != nil { UIAccessibility.post(notification: .layoutChanged, argument: host?.subviews.first) }
    panel?.removeFromSuperview()
    panel = nil; picture = nil; heading = nil; mediaTitle = nil; play = nil; stop = nil
    host?.setNeedsLayout()
  }

  private func locateDownload(_ row: Session) {
    if row.format != nil, backgroundPermit(), let scope = config() {
      let owner = OfflineAudioOwner(user: scope.user, publisher: scope.publisher, app: scope.appId)
      row.storageKey = OfflineAudioFiles.key(owner, row.url)
      row.saved = row.storageKey.flatMap(OfflineAudioFiles.saved)
    }
  }

  private func show(_ row: Session) {
    let play = UIButton(type: .system), close = UIButton(type: .system)
    play.addAction(UIAction { [weak self, weak row] _ in if let row { self?.trustedPlay(row) } }, for: .touchUpInside)
    close.addAction(UIAction { [weak self, weak row] _ in if self?.session === row { self?.retire("user") } }, for: .touchUpInside)
    self.play = play; stop = close
    play.isEnabled = false
    locateDownload(row)
    var policy = row.saved != nil ? "Saved offline · Plays while locked" : row.format == nil ? "Downloads video · Up to 256 MiB"
      : backgroundPermit() ? "Plays while locked · Up to 256 MiB" : "Foreground audio · Up to 256 MiB"
    if row.plan.count > 1 || row.transfer {
      policy = row.transfer ? (row.mode == "remove" ? "Remove saved audio" :
        row.mode == "wifi" ? "Save on Wi-Fi only · up to 256 MiB each" : "Save offline · up to 256 MiB each") :
        "Play in order, including while locked · up to 256 MiB each"
      if row.independentSave {
        policy += "\nContinues after closing the napplet while Hypergolic can run. Cancel from Home."
      } else if row.transfer && row.mode != "remove" { policy += "\nMay continue briefly in background" }
      for (index, entry) in row.plan.enumerated() {
        policy += "\n\(index+1). \(entry.host)\n\(entry.details.title.replacingOccurrences(of: #"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]"#, with: " ", options: .regularExpression).prefix(60))"
      }
    }
    let approval = MediaApproval(source: row.host, kind: row.kind, disclosure: policy,
      canSave: row.storageKey != nil && row.saved == nil && !row.transfer && row.plan.count <= 1, play: play, cancel: close,
      transfer: row.transfer ? (row.mode == "remove" ? "Remove" : "Save") : nil)
    panel = approval; heading = approval.notice
    host?.addSubview(approval)
    onAudio?(["mediaId": row.id, "status": "approval", "kind": row.kind])
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self, weak row, weak play] in
      guard let self, let row, self.session === row else { return }
      play?.isEnabled = true
    }
    host?.setNeedsLayout()
  }

  private func showDock(_ row: Session, play: UIButton, close: UIButton) {
    let card = UIView(); card.backgroundColor = UIColor(named: "ShellSurface") ?? .secondarySystemBackground
    card.tintColor = UIColor(named: "ShellAccent") ?? .systemOrange
    card.layer.cornerRadius = 16; card.clipsToBounds = true
    let picture = UIView(); picture.backgroundColor = .black
    let title = UILabel(); title.text = offer(row); title.textColor = UIColor(named: "ShellText") ?? .label; title.font = .preferredFont(forTextStyle: .body); title.adjustsFontForContentSizeCategory = true; title.numberOfLines = 3
    play.setTitle("Play \(row.kind)", for: .normal)
    close.setTitle(closeTitle(row), for: .normal)
    let buttons = UIStackView(arrangedSubviews: [play, close]); buttons.axis = .horizontal; buttons.distribution = .fillEqually
    buttons.spacing = 8
    let details = UILabel()
    details.text = row.metadata.displayText; details.isHidden = row.metadata.displayText.isEmpty
    details.textColor = UIColor(named: "ShellText") ?? .label
    details.font = .preferredFont(forTextStyle: .subheadline); details.adjustsFontForContentSizeCategory = true
    details.numberOfLines = 1
    let content = UIStackView(arrangedSubviews: [title, details, picture, buttons]); content.axis = .vertical; content.spacing = 4
    content.translatesAutoresizingMaskIntoConstraints = false; picture.isHidden = true
    card.addSubview(content); host?.addSubview(card)
    NSLayoutConstraint.activate([content.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
      content.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
      content.topAnchor.constraint(equalTo: card.topAnchor, constant: 8), content.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -4),
      buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)])
    panel = card; self.picture = picture; heading = title; mediaTitle = details
  }

  func layout() {
    guard let host, let panel else { return }
    if let approval = panel as? MediaApproval { approval.place(in: host); return }
    let playing = session?.prepared == true && session?.format == nil
    let detailsHeight = mediaTitle?.isHidden == false ? (mediaTitle?.font.lineHeight ?? 20) + 4 : 0
    let height = 106 + detailsHeight + (playing ? min(host.bounds.width * 9 / 16, host.bounds.height * 0.55) : 0)
    panel.frame = CGRect(x:0, y:max(0, host.bounds.height - height), width:host.bounds.width, height:min(height, host.bounds.height))
    panel.layoutIfNeeded()
    if let picture { session?.layer?.frame = picture.bounds }
  }

  private func trustedPlay(_ row: Session) {
    guard session === row, allowed(), panel?.window != nil, panel?.isHidden == false, play?.isEnabled == true else { return }
    if let status = row.player?.timeControlStatus, status != .paused {
      if row.systemAudio == nil { row.consent = nil }
      pause(row, reason:"user"); return
    }
    if row.fetch != nil { return }
    guard let receipt = permit() else { return }
    if row.independentSave { startIndependentSave(row, approval: receipt); return }
    if row.player == nil && Self.download != nil { heading?.text = "Previous video is stopping. Try Play again."; host?.setNeedsLayout(); return }
    guard MediaPlaybackReservation.shared.acquire(row) else { heading?.text = MediaPlaybackReservation.shared.hint; host?.setNeedsLayout(); return }
    row.reserved = true
    if let approval = panel as? MediaApproval { row.saveOffline = row.storageKey != nil && approval.save.isOn }
    row.consent = receipt; row.playWhenReady = true
    if row.transfer {
      removeCard()
      onAudio?(["mediaId": row.id, "status": "retired"])
      row.saveOffline = true; row.playWhenReady = false
      if row.mode != "remove" {
        row.backgroundSave = UIApplication.shared.beginBackgroundTask(withName: "Offline audio") { [weak self, weak row] in
          MainActor.assumeIsolated {
            guard let self, let row, self.session === row else { return }
            self.retire("focus-lost")
          }
        }
      }
      processTransfer(row)
      return
    }
    if approvalOverlay != nil, row.format == nil || !backgroundPermit(), let play, let stop {
      removeCard()
      play.configuration = nil; play.accessibilityLabel = nil; play.accessibilityIdentifier = nil
      stop.accessibilityIdentifier = nil
      self.play = play; self.stop = stop
      onAudio?(["mediaId": row.id, "status": "retired"])
      showDock(row, play: play, close: stop)
    }
    if row.player != nil { if row.prepared { resume(row) }; return }
    if let format = row.format {
      if row.systemAudio == nil, backgroundPermit() {
        do {
          row.systemAudio = try NativeSystemAudio { [weak self, weak row] action in
            if let self, let row { self.systemCommand(row, action: action) }
          }
          if !row.plan.isEmpty { row.checkpoint = checkpoint(revision: row.revision) }
          removeCard()
        } catch { fail(row); return }
      }
      startAudio(row, format: format, receipt: receipt); return
    }
    startDownload(row, receipt: receipt)
  }

  private func startIndependentSave(_ row: Session, approval: String) {
    guard let scope = RoutingTransport.shared.offlineSaveScope(generation, approval: approval) else { return }
    row.consent = approval
    row.saveOffline = true
    let saveID = OfflineAudioSave.shared.start(generation: generation, approval: approval, scope: scope,
      revision: row.revision, urls: row.plan.map(\.url), wifi: row.mode == "wifi") { [weak self, weak row] update in
        guard let self, let row, self.session === row else { return }
        let delivered = RoutingTransport.shared.deliverOfflineSave(self.generation, scope: scope) {
          row.index = update.index
          row.waiting = update.waiting
          row.downloadPercent = update.progress
          row.saved = OfflineAudioFiles.key(scope.owner, row.plan[update.index].url).flatMap(OfflineAudioFiles.saved)
          self.publishState(row)
          switch update.state {
          case .working: break
          case .completed: self.retire("ended")
          case .cancelled: self.retire("user")
          case .interrupted: self.retire("error")
          }
        }
        if !delivered && update.state != .working { self.retire() }
      }
    guard let saveID else {
      row.consent = nil
      heading?.text = "Offline save unavailable. Check Home for an active save."
      host?.setNeedsLayout()
      return
    }
    if session === row {
      row.independentSaveID = saveID
      removeCard()
      onAudio?(["mediaId": row.id, "status": "retired"])
    }
  }

  private func startDownload(_ row: Session, receipt: String) {
    let job = Fetch(); row.fetch = job; Self.download = job;row.networkActive = true
    play?.isEnabled = false
    heading?.text = "\(row.host) · Connecting"
    stop?.setTitle("Cancel download", for:.normal)
    publishState(row)
    do {
      let permit = self.permit, backgroundPermit = self.backgroundPermit
      let retained = row.systemAudio != nil || row.backgroundSave != .invalid
      let stillActive: @Sendable () -> Bool = { job.active && (retained ? backgroundPermit() : permit() == receipt) }
      let folder = row.format == nil ? "hypergolic-finite-media-file-v1" : "hypergolic-finite-audio-file-v1"
      let directory = FileManager.default.temporaryDirectory.appendingPathComponent(folder, isDirectory: true)
      let sink = MediaHTTPSFile(directory: directory, deadline: job.deadline, active: stillActive, format: row.format, availableWhileLocked: retained) { [weak self] written, total in
        guard job.queueProgress() else { return }
        Task { @MainActor in
          job.deliveredProgress()
          guard let self, let row = self.session, row.fetch === job else { return }
          row.downloadPercent = written * 100 / total
          self.heading?.text = "\(row.host) · Downloading \(row.downloadPercent)%"
          if row.saveOffline { self.publishState(row) }
        }
      }
      row.operation = try PublishedPinnedHTTPS.fetchMediaFile(row.url, wifiOnly: row.mode == "wifi", sink: sink, deadline: job.deadline,
        active: stillActive) { [weak self,row] result in
          let staged = try? result.get()
          Task { @MainActor in
            row.networkActive = false;Self.releaseReservation(row)
            if Self.download === job { Self.download = nil }
            guard let self, let row = self.session, row.fetch === job, self.authorized(row), (self.allowed() || row.systemAudio != nil || row.backgroundSave != .invalid) else {
              if let staged { try? FileManager.default.removeItem(at: staged) }
              return
            }
            if row.mode == "wifi", staged == nil, row.retries < 2 || row.monitor?.currentPath.status != .satisfied {
              if row.monitor?.currentPath.status == .satisfied { row.retries += 1 }
              row.fetch = nil; row.operation = nil; row.downloadPercent = -1
              row.retry = Task { @MainActor [weak self, weak row] in
                try? await Task.sleep(for: .seconds(3))
                if let self, let row, !Task.isCancelled { self.processTransfer(row) }
              }
              return
            }
            if row.saveOffline, let staged {
              do {
                let saved = try self.installDownload(row, staged: staged)
                row.saved = saved; row.downloadPercent = -1
                if row.transfer {
                  row.fetch = nil; row.operation = nil
                  self.processTransfer(row)
                } else { self.complete(row, staged: saved) }
              } catch {
                try? FileManager.default.removeItem(at: staged)
                self.fail(row)
              }
            } else { self.complete(row, staged: staged) }
          }
        }
    } catch {
      Self.download = nil; row.fetch = nil;row.networkActive = false; fail(row)
    }
  }

  private func closeTitle(_ row: Session) -> String { row.format != nil && backgroundPermit() ? "Stop audio" : "Close \(row.kind)" }

  private func offer(_ row: Session) -> String {
    if row.format == nil { return "\(row.host) · Play downloads up to 256 MiB" }
    if backgroundPermit() { return "\(row.host)\nPlays while locked · Up to 256 MiB" }
    return "\(row.host) · Play streams finite audio up to 256 MiB"
  }

  private func installDownload(_ row: Session, staged: URL) throws -> URL {
    guard let key = row.storageKey, backgroundPermit() else { throw MediaHTTPSFile.Failure.storage }
    return try OfflineAudioFiles.install(staged, key: key)
  }

  private func startAudio(_ row: Session, format: String, receipt: String) {
    if let file = row.saved ?? row.file { complete(row, staged: file); return }
    if row.saveOffline { startDownload(row, receipt: receipt); return }
    guard !row.networkActive else { return }
    let permit = self.permit, backgroundPermit = self.backgroundPermit
    let retained = row.systemAudio != nil
    let active: @Sendable () -> Bool = { retained ? backgroundPermit() : permit() == receipt }
    let probe = Fetch()
    row.fetch = probe; row.networkActive = true
    heading?.text = "\(row.host) · Connecting"
    play?.isEnabled = false
    publishState(row)
    do {
      row.operation = try PublishedPinnedHTTPS.fetchMediaRange(row.url, range: MediaHTTPRange.initial(format),
        active: { probe.active && active() }) { [weak self, row] result in
          Task { @MainActor in
            row.networkActive = false; Self.releaseReservation(row)
            guard let self, self.session === row, row.fetch === probe, probe.active, active() else { return }
            row.fetch = nil; row.operation = nil
            switch result {
            case .success(let first):
              guard let format = format == "detect" ? MediaHTTPSFile.detectAudio(first.bytes) : format,
                    MediaHTTPSFile.validAudioPrefix(first.bytes, format: format) else { self.fail(row); return }
              let source = ProgressiveAudioSource(url: row.url, format: format, initial: first, permitted: active)
              if format == "mp3" { row.chapters = AudioChapters.parse(first.bytes) }
              row.progressive = source
              self.heading?.text = row.host
              self.attach(row, asset: source.asset())
            case .failure(PublishedHTTPResponse.Failure.mediaRangesUnavailable):
              self.startDownload(row, receipt: receipt)
            case .failure: self.fail(row)
            }
          }
        }
    } catch { row.networkActive = false; fail(row) }
  }

  private func complete(_ row: Session, staged: URL?) {
    row.fetch = nil; row.operation = nil
    heading?.text = row.host; stop?.setTitle(closeTitle(row), for:.normal)
    guard let staged else { fail(row); return }
    row.file = staged
    // AVPlayer sees an app-private local file and never receives the publisher URL.
    let asset = AVURLAsset(url: staged, options: [AVURLAssetReferenceRestrictionsKey: NSNumber(value: AVAssetReferenceRestrictions.forbidAll.rawValue)])
    attach(row, asset: asset)
    if row.systemAudio != nil, row.format == "mp3" || row.format == "detect" {
      Task { @MainActor [weak self, weak row, weak player = row.player] in
        let chapters = await Task.detached { AudioChapters.read(staged) }.value
        guard let self, let row, let player, self.session === row, row.player === player else { return }
        row.chapters = chapters
        if row.prepared { self.publishState(row) }
      }
    }
  }

  private func attach(_ row: Session, asset: AVURLAsset) {
    let item = AVPlayerItem(asset: asset), player = AVPlayer(playerItem: item)
    if row.progressive != nil { item.preferredForwardBufferDuration = 3 }
    player.allowsExternalPlayback = false; player.volume = row.volume
    row.player = player
    if row.format == nil {
      let layer = AVPlayerLayer(player: player); layer.videoGravity = .resizeAspect; row.layer = layer
      picture?.layer.addSublayer(layer)
    }
    row.observation = player.observe(\.timeControlStatus) { [weak self, weak row] _, _ in
      Task { @MainActor [weak self, weak row] in if let row, self?.session === row { self?.publishState(row) } }
    }
    row.itemObservation = item.observe(\.status, options:[.initial, .new]) { [weak self, weak row] _, _ in
      Task { @MainActor [weak self, weak row] in if let row { self?.checkItem(row) } }
    }
    row.sizeObservation = item.observe(\.presentationSize, options:[.initial, .new]) { [weak self, weak row] _, _ in
      Task { @MainActor [weak self, weak row] in if let row { self?.checkItem(row) } }
    }
    row.durationObservation = item.observe(\.duration, options:[.new]) { [weak self, weak row] _, _ in
      Task { @MainActor [weak self, weak row] in if let row { self?.checkItem(row) } }
    }
    row.seekableObservation = item.observe(\.seekableTimeRanges, options: [.new]) { [weak self, weak row] _, _ in
      Task { @MainActor [weak self, weak row] in
        if let self, let row, self.session === row { self.publishCapabilities(row) }
      }
    }
    // A remote movie index can span several independently bounded range reads.
    let prepareSeconds = row.progressive == nil ? 10 : 45
    row.prepareDeadline = Task { @MainActor [weak self, weak row] in
      try? await Task.sleep(for: .seconds(prepareSeconds))
      guard !Task.isCancelled, let self, let row, self.session === row, !row.prepared else { return }
      self.fail(row)
    }
    row.clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds:0.5, preferredTimescale:600), queue:.main) { [weak self, weak row] _ in
      MainActor.assumeIsolated {
        guard let self, let row, self.session === row, self.checkItem(row) else { return }
        if row.chapterEnd != nil, self.expireSleep(row) { return }
        self.publishState(row)
      }
    }
    row.ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object:item, queue:.main) { [weak self, weak row] _ in
      MainActor.assumeIsolated {
        if let self, let row, self.session === row, row.player?.currentItem === item {
          row.pendingSeek = nil
          self.clearCheckpoint(row)
          let sleeping = row.sleepMode == "end" || row.chapterEnd != nil || self.sleepDue(row)
          if !sleeping && row.playWhenReady && self.nextItem(row) { return }
          self.cancelTimer(row)
          row.finished = true; row.resumeTime = 0; row.playWhenReady = false
          self.play?.setTitle("Play \(row.kind)", for: .normal)
          self.publishState(row, reason: sleeping ? "user" : "ended")
        }
      }
    }
    row.routeChange = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self, weak row] notification in
      guard notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
      MainActor.assumeIsolated {
        if let self, let row, self.session === row, row.systemAudio != nil { self.pause(row, reason: "focus-lost") }
      }
    }
    row.interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self, weak row] notification in
      guard notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
      MainActor.assumeIsolated {
        if let row, self?.session === row {
          if row.systemAudio == nil { row.consent = nil }
          self?.pause(row, reason:"focus-lost")
        }
      }
    }
  }

  @discardableResult
  private func checkItem(_ row: Session) -> Bool {
    guard session === row, let item = row.player?.currentItem else { return false }
    if row.systemAudio != nil && !backgroundPermit() { retire("policy"); return false }
    if item.status == .failed { fail(row); return false }
    guard item.status == .readyToPlay else { return false }
    let duration = item.duration.seconds, size = item.presentationSize
    guard duration.isFinite else {
      if row.prepared { fail(row) }
      return false
    }
    guard duration > 0, duration <= row.limit else { fail(row); return false }
    if row.format == nil {
      guard size.width != 0 || size.height != 0 else { return false }
      guard FiniteMP4.validDimensions(size.width, size.height) else { fail(row); return false }
    } else if size.width != 0 || size.height != 0 { fail(row); return false }
    if !row.prepared {
      row.prepareDeadline?.cancel(); row.prepareDeadline = nil; row.prepared = true
      picture?.isHidden = row.format != nil; host?.setNeedsLayout()
      if row.resumeTime > 0, row.file != nil || seekable(row) {
        seek(row, to: min(row.resumeTime, duration), report: false)
      }
      play?.isEnabled = true
      if row.playWhenReady && authorized(row) && (allowed() || row.systemAudio != nil) { resume(row) } else { publishCapabilities(row) }
    }
    return true
  }

  private func resume(_ row: Session) {
    guard session === row, authorized(row), (allowed() || row.systemAudio != nil), row.prepared, let player = row.player else { return }
    if expireSleep(row) { return }
    if let system = row.systemAudio, !system.activate() { publishState(row, reason: "focus-lost"); return }
    if row.finished { row.finished = false; seek(row, to: 0, report: false) }
    row.playWhenReady = true
    // Progressive audio already has validated bytes at startup. Avoid waiting
    // for several more network windows before playing the available samples.
    if row.progressive != nil {
      player.playImmediately(atRate: row.speed)
      // Ask for more headroom only after starting with the prepared samples.
      player.currentItem?.preferredForwardBufferDuration = 60
    }
    else { player.rate = row.speed }
    play?.setTitle("Pause \(row.kind)", for: .normal); publishState(row); publishCapabilities(row)
  }
  private func pause(_ row: Session, reason: String) {
    if row.transfer { retire("user", cancelIndependentSave: reason == "user"); return }
    rememberOnStop(row)
    row.playWhenReady = false
    row.fetch?.cancel(); row.fetch = nil; row.operation?.cancel(); row.operation = nil
    row.downloadPercent = -1
    if row.format != nil, row.systemAudio == nil, let player = row.player {
      let position = player.currentTime().seconds
      if position.isFinite && position >= 0 { row.resumeTime = position }
      releasePlayer(row)
      row.prepared = false
    } else { row.player?.pause() }
    // A focus change or guest pause cannot bypass the pending offer's tap delay.
    if approvalOverlay == nil {
      play?.isEnabled = true; play?.setTitle("Play \(row.kind)", for: .normal)
      stop?.setTitle(closeTitle(row), for:.normal); heading?.text = row.file == nil ? offer(row) : row.host
    }
    publishState(row, reason: reason); publishCapabilities(row)
  }
  private func seekable(_ row: Session) -> Bool {
    row.format == nil || (row.file != nil || row.progressive != nil) && row.player?.currentItem?.seekableTimeRanges.contains {
      $0.timeRangeValue.duration.seconds.isFinite && $0.timeRangeValue.duration.seconds > 0
    } == true
  }
  private func duration(_ row: Session) -> Double? {
    guard let seconds = row.player?.currentItem?.duration.seconds, seconds.isFinite, seconds >= 0 else { return nil }
    return min(seconds, row.limit)
  }
  private func publishState(_ row: Session, reason: String? = nil) {
    let status: String
    if row.finished || reason == "error" { status = "stopped" }
    else if row.format != nil && !row.playWhenReady { status = "paused" }
    else if row.fetch != nil || row.progressive != nil && !row.prepared || row.player?.timeControlStatus == .waitingToPlayAtSpecifiedRate { status = "buffering" }
    else { status = row.player?.timeControlStatus == .playing ? "playing" : "paused" }
    if status == "playing" {
      remember(row)
    } else if status == "paused", !row.playWhenReady, row.lastCheckpoint != nil {
      remember(row, force: true)
    }
    var state: [String: Any] = ["type":"media.state", "sessionId":row.id, "status":status, "volume":row.volume]
    if let reason { state["reason"] = reason }
    if let duration = duration(row) { state["duration"] = duration }
    if let current = row.player?.currentTime().seconds, current.isFinite, current >= 0 { state["position"] = min(current, row.limit) }
    else if row.resumeTime > 0 { state["position"] = row.resumeTime }
    if let system = row.systemAudio {
      onAudio?(["mediaId": row.id, "host": row.host, "title": row.metadata.title,
                "artist": row.metadata.artist, "status": status,
                "saved": row.saved != nil, "download": row.downloadPercent,
                "speed": row.speed, "sleep": row.chapterEnd == nil ? row.sleepMode : "chapter",
                "chapterAvailable": currentChapterEnd(row) != nil, "seekable": row.prepared && seekable(row),
                "position": state["position"] ?? 0, "duration": state["duration"] ?? 0])
      let title = row.metadata.displayText.isEmpty ? row.host : row.metadata.displayText
      system.update(title: title, status: status, duration: duration(row), position: state["position"] as? Double,
        seekable: row.prepared && seekable(row), speed: row.speed)
    }
    listeningSnapshot(row)
    row.push(state)
  }
  private func listeningSnapshot(_ row: Session) {
    guard row.observing, row.consent != nil, backgroundPermit() else { return }
    var snapshot: [String: Any] = ["type": "media.experimental.snapshot", "sessionId": row.id, "ready": row.prepared && !row.finished,
              "rate": row.speed, "sleep": row.sleepMode, "fast": row.player?.currentItem?.canPlayFastForward == true,
              "saved": row.saved != nil, "download": row.downloadPercent]
    if !row.revision.isEmpty {
      snapshot["revision"] = row.revision; snapshot["index"] = row.index; snapshot["waiting"] = row.waiting
    }
    row.push(snapshot)
  }
  private func publishCapabilities(_ row: Session) {
    var actions = row.prepared && authorized(row) ? ["play", "pause", "stop", "volume"] : ["pause", "stop", "volume"]
    if row.prepared && authorized(row) && seekable(row) { actions.append("seek") }
    if actions != row.publishedActions {
      row.publishedActions = actions
      row.push(["type":"media.capabilities", "sessionId":row.id, "actions":actions])
    }
  }

  func focusChanged(visible: Bool) {
    guard let row = session else { return }
    let focused = visible && allowed(); panel?.isHidden = !focused
    if row.systemAudio != nil || row.backgroundSave != .invalid || row.independentSave && row.consent != nil {
      if !backgroundPermit() { retire("policy") }
      return
    }
    if !focused && row.transfer { retire("focus-lost"); return }
    if !focused { row.consent = nil; pause(row, reason:"focus-lost") }
  }

  private func cancelTimer(_ row: Session) {
    row.sleepTask?.cancel(); row.sleepTask = nil
    row.chapterEnd = nil
    row.sleepDeadline = nil; row.sleepMode = "off"; row.shellTimer = false
  }

  private func currentChapterEnd(_ row: Session) -> Double? {
    guard row.prepared, let duration = duration(row), let position = row.player?.currentTime().seconds else { return nil }
    return row.chapters.endAt(position: position, duration: duration)
  }

  private func sleepDue(_ row: Session) -> Bool {
    if let end = row.chapterEnd, let position = row.player?.currentTime().seconds { return position >= end }
    return row.sleepDeadline.map { ContinuousClock.now >= $0 } ?? false
  }

  @discardableResult
  private func expireSleep(_ row: Session) -> Bool {
    guard session === row, sleepDue(row) else { return false }
    cancelTimer(row)
    pause(row, reason: "user")
    return true
  }

  private func setTimer(_ row: Session, mode: String) {
    cancelTimer(row)
    row.sleepMode = mode
    guard let minutes = Int(mode) else { return }
    let deadline = ContinuousClock.now.advanced(by: .seconds(minutes * 60))
    row.sleepDeadline = deadline
    row.sleepTask = Task { @MainActor [weak self, weak row] in
      do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
      guard let self, let row, row.sleepDeadline == deadline else { return }
      self.expireSleep(row)
    }
  }

  private func systemCommand(_ row: Session, action: NativeSystemAudio.Action) {
    guard session === row, row.systemAudio != nil else { return }
    guard backgroundPermit() else { retire("policy"); return }
    switch action {
    case .play: systemPlay(row)
    case .pause: pause(row, reason: "user")
    case .toggle:
      if row.player?.timeControlStatus == .paused || !row.playWhenReady { systemPlay(row) } else { pause(row, reason: "user") }
    case .stop: retire("user")
    case .rate(let speed):
      guard let player = row.player, row.prepared, speed == 1 || player.currentItem?.canPlayFastForward == true else { return }
      row.speed = speed
      if player.rate > 0 { player.rate = speed }
      publishState(row)
    case .sleep(let mode):
      guard row.prepared, !row.finished else { return }
      setTimer(row, mode: mode)
      publishState(row)
    case .skip(let offset):
      guard let time = row.player?.currentTime().seconds, time.isFinite else { return }
      systemCommand(row, action: .seek(max(0, time + offset)))
    case .seek(let time):
      if row.prepared, seekable(row), let duration = duration(row), time.isFinite {
        seek(row, to: min(max(0, time), duration), report: true)
      }
    }
  }

  private func seek(_ row: Session, to time: Double, report: Bool) {
    guard let player = row.player else { return }
    let id = UUID()
    row.pendingSeek = id
    player.seek(to: CMTime(seconds: time, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self, weak row] completed in
      Task { @MainActor in
        guard let self, let row, self.session === row, row.pendingSeek == id else { return }
        row.pendingSeek = nil
        guard completed, report, self.authorized(row) else { return }
        row.finished = false
        self.remember(row, force: true)
        self.publishState(row)
      }
    }
  }

  private func systemPlay(_ row: Session) {
    row.playWhenReady = true
    if row.prepared { resume(row) }
    else if row.player == nil, row.fetch == nil, let format = row.format, let receipt = row.consent {
      startAudio(row, format: format, receipt: receipt)
    }
  }

  private func authorized(_ row: Session) -> Bool {
    if row.systemAudio != nil || row.backgroundSave != .invalid { return backgroundPermit() }
    return row.consent.map { permit() == $0 } == true
  }
  private func fail(_ row: Session) { publishState(row, reason:"error"); retire("error") }
  func retire(_ reason: String? = nil, cancelIndependentSave: Bool = false) {
    guard let row = session else { return }
    if reason == "policy" { clearCheckpoint(row) }
    else if reason == "user" { rememberOnStop(row) }
    if row.backgroundSave != .invalid {
      UIApplication.shared.endBackgroundTask(row.backgroundSave)
      row.backgroundSave = .invalid
    }
    session = nil;row.retired = true;MediaPlaybackReservation.shared.draining(row); if Self.active === self { Self.active = nil }
    if cancelIndependentSave, let id = row.independentSaveID { OfflineAudioSave.shared.cancel(id: id) }
    row.fetch?.cancel(); row.operation?.cancel()
    row.monitor?.cancel(); row.retry?.cancel()
    releasePlayer(row)
    cancelTimer(row)
    row.systemAudio?.close(); row.systemAudio = nil
    Self.releaseReservation(row)
    if let file = row.file, file != row.saved { try? FileManager.default.removeItem(at:file) }
    removeCard()
    onAudio?(["mediaId": row.id, "status": "retired"])
    if let reason { row.push(["type":"media.session.ended", "sessionId":row.id, "reason":reason]) }
  }
  private func releasePlayer(_ row: Session) {
    row.chapters = AudioChapters()
    if row.chapterEnd != nil { cancelTimer(row) }
    row.pendingSeek = nil
    row.progressive?.close(); row.progressive = nil
    row.prepareDeadline?.cancel(); row.prepareDeadline = nil
    row.observation?.invalidate(); row.itemObservation?.invalidate(); row.sizeObservation?.invalidate(); row.durationObservation?.invalidate(); row.seekableObservation?.invalidate()
    row.seekableObservation = nil
    row.observation = nil; row.itemObservation = nil; row.sizeObservation = nil; row.durationObservation = nil
    if let ended = row.ended { NotificationCenter.default.removeObserver(ended); row.ended = nil }
    if let interruption = row.interruption { NotificationCenter.default.removeObserver(interruption); row.interruption = nil }
    if let routeChange = row.routeChange { NotificationCenter.default.removeObserver(routeChange); row.routeChange = nil }
    if let clock = row.clock { row.player?.removeTimeObserver(clock); row.clock = nil }
    row.player?.pause(); row.player?.replaceCurrentItem(with: nil); row.player = nil
    row.layer?.player = nil; row.layer?.removeFromSuperlayer(); row.layer = nil
  }
  private static func releaseReservation(_ row: Session) {
    if row.reserved && (row.retired || row.fetch == nil) && !row.networkActive && row.player == nil {
      row.reserved=false;MediaPlaybackReservation.shared.release(row)
    }
  }

}
