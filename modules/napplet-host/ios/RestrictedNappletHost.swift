import CoreFoundation
import CryptoKit
import UIKit
import WebKit

/// One native generation, one bundled host, one opaque napplet frame.
/// The iOS 18.4 deployment candidate enables public file-picker denial.
@MainActor
final class RestrictedNappletHost: UIView, WKNavigationDelegate, WKUIDelegate {
  private static let rulePrefix = "hypergolic-host-v1-"
  private static let processRulePrefix = rulePrefix + UUID().uuidString.lowercased() + "-"
  private static var sweptRules = false
  static func removeAbandonedRules() {
    guard !sweptRules else { return }
    sweptRules = true
    let store = WKContentRuleListStore.default()!
    store.getAvailableContentRuleListIdentifiers { ids in
      for id in ids ?? [] where id.hasPrefix(rulePrefix) && !id.hasPrefix(processRulePrefix) {
        store.removeContentRuleList(forIdentifier: id) { _ in }
      }
    }
  }

  var onEvent: (@MainActor ([String: Any]) -> Void)?
  // Native-only observation, absent in production. Never exposed through Expo.
  private let onWebViewCreated: (@MainActor (WKWebView) -> Void)?
  private static let views = NSMapTable<NSString, RestrictedNappletHost>.strongToWeakObjects()
  private let generation = UUID().uuidString.lowercased()

  // Shell layout hint for diagnostics only. It does not change WebKit visibility.
  var covered = false
  static func readyViewCounts() -> (Int, Int) {
    let hosts = views.objectEnumerator()?.allObjects.compactMap { $0 as? RestrictedNappletHost } ?? []
    let readyViews = hosts.filter { $0.live && $0.ready && !$0.disposed && $0.webView != nil }
    return (readyViews.count, readyViews.filter { $0.covered }.count)
  }

  static func getMediaSessionCount(_ sessionId: String, generation: String) -> Int? {
    guard CapabilityTransport.leases.sessionActive(generation), let view = views.object(forKey: generation as NSString),
          view.configuration?.sessionId == sessionId, view.live, view.ready, !view.disposed else { return nil }
    return view.finiteVideo.hasSession || view.liveRadio.hasSession || view.guestMedia.hasSession ? 1 : 0
  }
  private let bridgeWorld = WKContentWorld.world(name: "org.nostrocket.hypergolic.diagnostics.v1")
  private let bridgeName = "HypergolicDiagnostic"
  private var configuration: CapabilityConfiguration?
  private var configurationSource: String?
  private var publishedSource: String?
  private var publishedReader: PublishedArtifactReadOwner?
  private var sessionId: String?
  private var expectedURL: URL?
  private var webView: WKWebView?
  private var receiver: DiagnosticReceiver?
  private var deadline: DispatchWorkItem?
  private var live = false
  private var closeCheckId: String?
  private var zoomResetSequence = 0
  private var zoomResetInterruptedAt: TimeInterval = 0
  private var closeCheckDeadline: TimeInterval = 0
  private var restoredEditorArmed = false
  private var guestFrame: WKFrameInfo?
  private var verifiedJournal = false
  private var editingAtDeparture = false
  private var keyboardDismissed = false
  private var keyboardVisible = false
  private var requestEditorInput: Bool?
  private var focusEpoch: UInt64 = 0
  private var settledFocusEpoch: UInt64?
  private var focusEvaluationPending = false
  private var focusRetry: DispatchWorkItem?
  private var focusRetryUntil: TimeInterval = 0
  private var pendingNativeReplies: [String: TimeInterval] = [:]
  private var closeUnsafeUntil: TimeInterval = 0
  private var ready = false
  private var loaded = false
  private var initialNavigationAllowed = false
  private var disposed = false
#if HYPERGOLIC_NETWORK_PROOF
  private var pickerFaultProof: String?
#endif
  // A newly mounted hidden host cannot claim focus before the trusted active prop.
  private var active = false
  private var gameControls = false
  private var inputBlocked = false
  private lazy var finiteVideo: NativeFiniteVideo = {
    let generation = self.generation
    let player = NativeFiniteVideo(host:self, generation:generation, permit:{ RoutingTransport.shared.mediaRevision(generation) },
      allowProgressive: { [weak self] in ["owners-progressive-audio-v1", "owners-background-audio-v1"].contains(self?.configuration?.mediaProfile ?? "") },
      backgroundPermit: { RoutingTransport.shared.backgroundMediaAllowed(generation) },
      config: { [weak self] in self?.configuration }) { [weak self] in
      guard let self else { return false }
      return self.live && self.ready && self.loaded && !self.disposed && self.active && self.publishedSource != nil &&
        self.configuration?.domains.contains("media") == true && self.webView?.url == self.expectedURL &&
        UIApplication.shared.applicationState == .active
    }
    player.onAudio = { [weak self] state in
      guard let self, let sessionId = self.configuration?.sessionId else { return }
      self.onEvent?(["type": "shell-audio", "generation": generation, "sessionId": sessionId, "audio": state])
    }
    return player
  }()
  private lazy var liveRadio: NativeLiveRadio = {
    let generation = self.generation
    let player = NativeLiveRadio(host:self,generation:generation,profile:{ [weak self] in self?.configuration?.mediaProfile == nil ? nil : LiveMP3Owner.profile },scope:{ [weak self] in self?.configuration?.snapshot },
      permit:{ RoutingTransport.shared.liveMediaRevision(generation) }) { [weak self] in
      guard let self else { return false }
      return self.live && self.ready && self.loaded && !self.disposed && self.active && self.publishedSource != nil &&
        self.configuration?.domains.contains("media") == true && UIApplication.shared.applicationState == .active && self.webView?.url == self.expectedURL
    }
    player.onAudio = finiteVideo.onAudio
    return player
  }()

  private var guestOutputAllowed = true
  private var guestOutputManaged = false
  private var guestOutputRevision = 0
  private lazy var guestMedia = NativeGuestMedia(host: self, generation: generation, eligible: { [weak self] in
    guard let self else { return false }
    return self.live && self.ready && self.loaded && !self.disposed && self.active && self.publishedSource != nil &&
      ["owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1"].contains(self.configuration?.mediaProfile ?? "") && self.webView?.url == self.expectedURL &&
      UIApplication.shared.applicationState == .active && RoutingTransport.shared.mediaRevision(self.generation) != nil
  }, setOutput: { [weak self] allowed, done in
    guard let self else { done(); return }
    self.guestOutputAllowed = allowed; self.guestOutputManaged = true
    self.applyGuestMediaOutput(done: done)
  })

  private lazy var selectedFilePicker = SelectedFilePicker(live: { [weak self] in self?.maySelectFile() == true })
  private func maySelectFile() -> Bool {
    live && ready && loaded && !disposed && active && configuration?.domains.contains("upload") == true && UploadTransport.leases.isRegistered(generation)
  }

  init(onWebViewCreated: (@MainActor (WKWebView) -> Void)? = nil) {
    self.onWebViewCreated = onWebViewCreated
    super.init(frame: .zero)
    Self.views.setObject(self, forKey: generation as NSString)
    NotificationCenter.default.addObserver(self, selector: #selector(mediaBackground), name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(editorWindowBecameKey), name: UIWindow.didBecomeKeyNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(windowResignedKey), name: UIWindow.didResignKeyNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(mediaForeground), name: UIApplication.didBecomeActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(editorKeyboardShown), name: UIResponder.keyboardDidShowNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(editorKeyboardHidden), name: UIResponder.keyboardWillHideNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(editorKeyboardDidHide), name: UIResponder.keyboardDidHideNotification, object: nil)
    clipsToBounds = true
    // The opaque shell surface supplies the active palette until the guest paints.
    backgroundColor = .clear
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("Use init(onWebViewCreated:)") }

  override func layoutSubviews() {
    super.layoutSubviews()
    finiteVideo.layout(); liveRadio.layout(); guestMedia.layout()
    guard let webView else { return }
    // Only docked players reserve space. Hiding a pending approval on blur
    // must leave both the guest height and the positions of its controls intact.
    let approval = finiteVideo.approvalOverlay ?? liveRadio.approvalOverlay
    let cards = subviews.filter { $0 !== webView && $0 !== approval }.map(\.frame)
    webView.frame = Self.guestViewport(in: bounds, cards: cards)
  }

  static func guestViewport(in bounds: CGRect, cards: [CGRect]) -> CGRect {
    let top = cards.filter { !$0.isEmpty }.map(\.minY).min() ?? bounds.maxY
    return CGRect(x: bounds.minX, y: bounds.minY, width: bounds.width,
      height: max(0, min(bounds.maxY, top) - bounds.minY))
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateInputActivity()
  }

  override func willMove(toSuperview newSuperview: UIView?) {
    // Loaded napplets must stay mounted when merely backgrounded/overviewed.
    // Actual unmount is destruction; this view is never recycled as a new session.
    if superview != nil && newSuperview == nil { destroySession() }
    super.willMove(toSuperview: newSuperview)
  }

  func setCloseCheck(_ raw: String) {
    closeCheckId = nil
    guard live, ready, loaded, !disposed, UIApplication.shared.applicationState == .active,
      raw.utf8.count <= 256, let data = raw.data(using: .utf8),
      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      value["generation"] as? String == generation,
      let id = value["id"] as? String, id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil,
      let view = webView, let expectedURL, view.url == expectedURL else { return }
    let hasEditing = value["editing"] != nil
    guard Set(value.keys) == (hasEditing ? ["id", "generation", "editing"] : ["id", "generation"]),
      !hasEditing || (verifiedJournal && (id.hasPrefix("restore-") || id.hasPrefix("resume-")) && (value["editing"] as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() } == true) else { return }
    requestEditorInput = value["editing"] as? Bool
    closeCheckId = id
    if id.hasPrefix("resume-"), active || !RoutingTransport.shared.armCheckpoint(generation, id: id) { return }
    let timeout = id.hasPrefix("restore-") ? 16.0 : id.hasPrefix("resume-") || id.hasPrefix("idle-") ? 2.0 : 0.5
    closeCheckDeadline = ProcessInfo.processInfo.systemUptime + timeout
    let script = "if(location.href===" + jsString(expectedURL.absoluteString) + "){window.postMessage({type:'hypergolic.close-check.request',id:" + jsString(id) + "},'*')}"
    view.evaluateJavaScript(script, completionHandler: nil)
  }

  func setZoomReset(_ raw: String) {
    guard let request = NativeZoomReset.accept(raw, sessionId: sessionId, generation: generation,
      lastSequence: &zoomResetSequence, interruptedAt: zoomResetInterruptedAt) else { return }
    let ok = resetZoom(request.sessionId, generation: request.generation)
    onEvent?(["type": "zoom-reset", "sessionId": request.sessionId, "generation": request.generation,
      "sequence": request.sequence, "ok": ok])
  }

  private func resetZoom(_ sessionId: String, generation: String) -> Bool {
    guard let view = webView else { return false }
    return NativeZoomReset.reset(view, sessionId: sessionId, generation: generation, context: .init(
      sessionId: self.sessionId, generation: self.generation, expectedURL: expectedURL,
      live: live, ready: ready, loaded: loaded, disposed: disposed, active: active,
      foreground: UIApplication.shared.applicationState == .active))
  }

  private func receiveCloseCheck(_ value: [String: Any]) {
    guard ready, UIApplication.shared.applicationState == .active,
      Set(value.keys) == ["type", "sessionId", "id", "state"],
      let id = value["id"] as? String, id == closeCheckId,
      ProcessInfo.processInfo.systemUptime < closeCheckDeadline,
      let state = value["state"] as? String, ["clean", "dirty", "unknown"].contains(state) else { return }
    closeCheckId = nil
    let now = ProcessInfo.processInfo.systemUptime
    pendingNativeReplies = pendingNativeReplies.filter { $0.value > now }
    var guarded = state
    if id.hasPrefix("idle-") {
      // A background view is kept while the app still owes it work, whatever its guest says.
      if !pendingNativeReplies.isEmpty || closeUnsafeUntil > now || active || !RoutingTransport.shared.finishIdle(generation, id: id) { guarded = "dirty" }
    } else if state == "clean", !id.hasPrefix("restore-") {
      if !pendingNativeReplies.isEmpty || closeUnsafeUntil > now { guarded = "dirty" }
      else if id.hasPrefix("resume-"), active || !RoutingTransport.shared.finishCheckpoint(generation, id: id) { guarded = "unknown" }
    }
    var receipt: [String: Any] = ["type": "close-check", "sessionId": sessionId ?? "", "generation": generation, "id": id, "state": guarded]
    if guarded == "clean", verifiedJournal {
      if id.hasPrefix("resume-") {
        let intent = requestEditorInput ?? editingAtDeparture
        receipt["editing"] = intent
        traceEditor("saved editing=\(intent) navigation=\(requestEditorInput != nil)")
      } else if id.hasPrefix("restore-") {
        traceEditor("restored editing=\(requestEditorInput == true)")
        if requestEditorInput == true {
          restoredEditorArmed = true
          focusRetryUntil = ProcessInfo.processInfo.systemUptime + 3
          focusRestoredEditor()
        }
      }
    }
    onEvent?(receipt)
  }

  func setGameControls(_ enabled: Bool) {
    gameControls = enabled
    updateInputActivity()
  }
  private func traceEditor(_ message: String) {
    if ProcessInfo.processInfo.environment["HYPERGOLIC_JOURNAL_FOCUS_TRACE"] == "1" {
      FileHandle.standardError.write(Data(("Journal editor " + message + "\n").utf8))
    }
  }

  @objc private func editorKeyboardShown() {
    guard active, !inputBlocked, window?.isKeyWindow == true, let view = webView, Self.textResponder(in: view) else { return }
    keyboardVisible = true
    keyboardDismissed = false
  }
  @objc private func editorKeyboardHidden() {
    if active && !inputBlocked && keyboardVisible { keyboardDismissed = true }
    keyboardVisible = false
  }
  @objc private func editorKeyboardDidHide() {
    // UIKit also hides its keyboard when the native review covers the guest.
    // A stable, uncovered editor whose user dismissed the keyboard must stay dismissed.
    if keyboardDismissed && active && !RoutingTransport.shared.coversInput(generation, blocked: inputBlocked) && settledFocusEpoch == focusEpoch &&
        window?.rootViewController?.presentedViewController == nil {
      cancelRestoredFocus("dismissed")
    }
  }
  private static func responder(in view: UIView) -> UIView? {
    if view.isFirstResponder { return view }
    for child in view.subviews { if let found = responder(in: child) { return found } }
    return nil
  }
  private static func textResponder(in view: WKWebView) -> Bool { responder(in: view) is UITextInput }
  private func captureEditing() {
    if verifiedJournal && active && !inputBlocked, let view = webView {
      editingAtDeparture = !keyboardDismissed && (keyboardVisible || Self.textResponder(in: view))
      traceEditor("departure editing=\(editingAtDeparture) keyboard=\(keyboardVisible) responder=\(Self.textResponder(in: view))")
    }
  }

  func setInputBlocked(_ blocked: Bool) {
    guard inputBlocked != blocked else { return }
    if blocked { captureEditing() }
    if verifiedJournal { traceEditor("gate blocked=\(blocked) armed=\(restoredEditorArmed) active=\(active)") }
    focusEpoch &+= 1
    inputBlocked = blocked
    if blocked { webView?.endEditing(true) }
    updateInputActivity()
    if !blocked, restoredEditorArmed {
      focusRetryUntil = ProcessInfo.processInfo.systemUptime + 3
      focusRestoredEditor()
    }
  }
  @objc private func editorWindowBecameKey(_ notification: Notification) {
    guard let key = notification.object as? UIWindow, key === window else { return }
    updateInputActivity()
    focusRestoredEditor()
  }
  @objc private func windowResignedKey(_ notification: Notification) {
    guard let previous = notification.object as? UIWindow, previous === window else { return }
    updateInputActivity(keyWindow: false)
  }

  // An AX-focused field or document.activeElement alone can survive a UIKit dismissal.
  // Reacquire both responders, only for the exact field still marked by the verified restore.
  private func focusRestoredEditor() {
    guard restoredEditorArmed, live, ready, loaded, !disposed, active, !inputBlocked,
      settledFocusEpoch != focusEpoch, UIApplication.shared.applicationState == .active,
      let view = webView, view.url == expectedURL else { return }
    guard let window = view.window, window.isKeyWindow else { scheduleRestoredFocus(); return }
    if RoutingTransport.shared.coversInput(generation, blocked: false) || window.rootViewController?.presentedViewController != nil { scheduleRestoredFocus(); return }
    guard !focusEvaluationPending, let frame = guestFrame, frame.webView === view else { scheduleRestoredFocus(); return }
    if let responder = Self.responder(in: window), !responder.isDescendant(of: view),
      responder is UITextInput || responder is UIControl { scheduleRestoredFocus(); return }
    let epoch = focusEpoch
    focusEvaluationPending = true
    view.evaluateJavaScript(Self.editorScript(focus: false), in: frame, in: .defaultClient) { [weak self, weak view] result in
      guard let self, let view, self.webView === view else { return }
      let marked: Bool
      if case let .success(value) = result { marked = value as? Bool == true } else { marked = false }
      self.traceEditor("marker found=\(marked)")
      guard self.canContinueEditor(epoch, view: view), marked else {
        self.finishEditorAttempt(epoch, view: view, focused: false)
        return
      }
      if !Self.textResponder(in: view) { _ = view.becomeFirstResponder() }
      view.evaluateJavaScript(Self.editorScript(focus: true), in: frame, in: .defaultClient) { [weak self, weak view] result in
        guard let self, let view, self.webView === view else { return }
        let focused: Bool
        if case let .success(value) = result { focused = value as? Bool == true } else { focused = false }
        self.finishEditorAttempt(epoch, view: view, focused: focused)
      }
    }
  }
  private func canContinueEditor(_ epoch: UInt64, view: WKWebView) -> Bool {
    if let window = view.window, let other = Self.responder(in: window), !other.isDescendant(of: view),
      other is UITextInput || other is UIControl { return false }
    return verifiedJournal && epoch == focusEpoch && restoredEditorArmed && live && ready && loaded && !disposed &&
      active && !RoutingTransport.shared.coversInput(generation, blocked: inputBlocked) && view.url == expectedURL && UIApplication.shared.applicationState == .active &&
      view.window?.isKeyWindow == true && view.window?.rootViewController?.presentedViewController == nil
  }
  private func finishEditorAttempt(_ epoch: UInt64, view: WKWebView, focused: Bool) {
    focusEvaluationPending = false
    guard restoredEditorArmed else { return }
    let native = Self.textResponder(in: view)
    traceEditor("handoff dom=\(focused) responder=\(native) current=\(canContinueEditor(epoch, view: view))")
    if canContinueEditor(epoch, view: view), focused && native {
      // More than one unrelated startup sheet can cover the same restore. Stop
      // polling this transition, but keep the exact marker eligible for the next.
      settledFocusEpoch = epoch
    } else { scheduleRestoredFocus() }
  }
  private static func editorScript(focus: Bool) -> String {
    """
    (() => {
      const field = document.querySelector('[role="group"][aria-label="Entry editor"] [data-hypergolic-restored-editor=""]');
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
        !field.matches('input[aria-label="Entry title"],textarea[aria-label="Entry body"],input[aria-label="Links to notes, people or relays"]')) return false;
      const current = document.activeElement;
      if (current && current !== field && current !== document.body && current !== document.documentElement) return false;
      if (!\(focus)) return true;
      const {selectionStart, selectionEnd, selectionDirection} = field;
      if (selectionStart === null || selectionEnd === null) return false;
      field.blur();
      field.focus({preventScroll:true});
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection || 'none');
      return document.hasFocus() && document.activeElement === field;
    })()
    """
  }
  private func scheduleRestoredFocus() {
    guard !inputBlocked, focusRetry == nil, ProcessInfo.processInfo.systemUptime < focusRetryUntil else { return }
    let retry = DispatchWorkItem { [weak self] in
      self?.focusRetry = nil
      self?.focusRestoredEditor()
    }
    focusRetry = retry
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: retry)
  }
  private func cancelRestoredFocus(_ reason: String) {
    if restoredEditorArmed { traceEditor("cancel reason=" + reason) }
    focusEpoch &+= 1
    settledFocusEpoch = nil
    restoredEditorArmed = false
    focusRetry?.cancel()
    focusRetry = nil
  }
  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    if active && !inputBlocked { cancelRestoredFocus("press") }
    super.pressesBegan(presses, with: event)
  }
  private func updateInputActivity(foreground: Bool? = nil, keyWindow: Bool? = nil) {
    guard loaded, !disposed, let view = webView else { return }
    let allowed = active && !inputBlocked && (foreground ?? (UIApplication.shared.applicationState == .active))
    let gamepadFocused = allowed && (keyWindow ?? (window?.isKeyWindow == true))
    NativeGamepad.shared.setFocus(generation, focused: gamepadFocused)
    view.evaluateJavaScript("window.__hypergolicInputActive?.(\(allowed), \(gameControls), \(gamepadFocused))", completionHandler: nil)
  }

  func setActive(_ isActive: Bool) {
    guard active != isActive else { return }
    if !isActive { captureEditing() }
    active = isActive
    if !isActive { cancelRestoredFocus("departure") }
    if !isActive {zoomResetInterruptedAt = ProcessInfo.processInfo.systemUptime; selectedFilePicker.cancel()}
    if configuration != nil { CapabilityTransport.focus(generation, active: isActive); ApprovalTransport.setFocused(generation, active: isActive); UploadTransport.focus(generation, active: isActive); LinkTransport.focus(generation, isActive); RoutingTransport.shared.focus(generation, isActive) }
    updateMediaPlayback()
    // Dismiss only this retained view's editor; keep its loaded document and position.
    if !isActive { webView?.endEditing(true) } else { focusRestoredEditor() }
  }

  @objc private func mediaBackground() {
    zoomResetInterruptedAt = ProcessInfo.processInfo.systemUptime
    cancelRestoredFocus("background")
    closeCheckId = nil; selectedFilePicker.background(); updateMediaPlayback(foreground: false)
  }
  @objc private func mediaForeground() {
    updateMediaPlayback(foreground: true)
    let deliveries = deferredMedia; deferredMedia.removeAll()
    for delivery in deliveries { delivery.send() }
  }
  private func updateMediaPlayback(foreground: Bool? = nil) {
    guard let view = webView, !disposed else { return }
    let allowed = active && (foreground ?? (UIApplication.shared.applicationState == .active))
    finiteVideo.focusChanged(visible: allowed);liveRadio.focusChanged(visible: allowed)
    guestMedia.focusChanged(visible: allowed)
    updateInputActivity(foreground: foreground)
    if loaded { view.evaluateJavaScript("window.__hypergolicMediaActive?.(\(allowed))", completionHandler: nil) }
    applyGuestMediaOutput(foreground: foreground, pauseFirst: true)
  }

  private func applyGuestMediaOutput(foreground: Bool? = nil, pauseFirst: Bool = false, done: @escaping @MainActor () -> Void = {}) {
    guard let view = webView else { done(); return }
    guestOutputRevision += 1
    let revision = guestOutputRevision
    let allowed = !disposed && active && guestOutputAllowed && (foreground ?? (UIApplication.shared.applicationState == .active))
    if loaded && !disposed { view.evaluateJavaScript("window.__hypergolicGuestOutput?.(\(allowed),\(guestOutputManaged))", completionHandler: nil) }
    if !allowed {
      view.setAllMediaPlaybackSuspended(true, completionHandler: done)
    } else if pauseFirst {
      // Lifting focus suspension must not restart the previous playback automatically.
      view.pauseAllMediaPlayback { [weak self, weak view] in
        guard let self, let view, self.guestOutputRevision == revision else { done(); return }
        view.setAllMediaPlaybackSuspended(false, completionHandler: done)
      }
    } else {
      view.setAllMediaPlaybackSuspended(false, completionHandler: done)
    }
  }

  /// Compile-gated fault injection into the actual captured native host lifetime.
  func armPickerFaultProof(_ action: String) {
#if HYPERGOLIC_NETWORK_PROOF
    pickerFaultProof = ["close", "replace", "identity", "renderer"].contains(action) ? action : nil
#endif
  }
  private func schedulePickerFaultProof() {
#if HYPERGOLIC_NETWORK_PROOF
    guard let action = pickerFaultProof else {return}; pickerFaultProof = nil
    scheduleHostFaultProof(action, delay: 12)
#endif
  }
  func armUploadFaultProof(_ action: String) {
#if HYPERGOLIC_NETWORK_PROOF
    guard ["close", "replace", "identity", "renderer"].contains(action) else {return}
    scheduleHostFaultProof(action, delay: 2)
#endif
  }
  private func scheduleHostFaultProof(_ action: String, delay: Int) {
#if HYPERGOLIC_NETWORK_PROOF
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      guard let self, !self.disposed, self.live else {return}
      if action == "close" {self.fail("proof-close"); return}
      if action == "renderer" {
#if targetEnvironment(simulator)
        // Upstream WebKit test SPI; compiled only in isolated Simulator proof products.
        // Invoke the actual process termination, never the termination delegate directly.
        let selector = NSSelectorFromString("_killWebContentProcess")
        guard let view = self.webView, view.responds(to: selector) else {self.fail("proof-renderer-unavailable"); return}
        _ = view.perform(selector)
#else
        self.fail("proof-renderer-unavailable")
#endif
        return
      }
      guard let raw = self.configurationSource, var next = try? UploadWire.object(raw) else {return}
      if action == "replace" {next["epoch"] = (next["epoch"] as? Int ?? 0) + 1}
      else {next["user"] = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"}
      guard let encoded = try? UploadWire.json(next) else {return}
      self.startConfiguredSession(encoded)
    }
#endif
  }

  func startConfiguredSession(_ raw: String) {
    guard !disposed else { return }
    if sessionId != nil {
      guard raw != configurationSource else { return }
      fail("session-reuse-blocked"); return
    }
    do { configuration = try CapabilityConfiguration(raw, generation: generation) }
    catch { fail("invalid-session"); return }
    configurationSource = raw
    startSession(configuration!.sessionId)
  }

  func startPublishedArtifact(_ raw: String) {
    guard !disposed else { return }
    if sessionId != nil {
      guard raw == publishedSource else { fail("session-reuse-blocked"); return }
      return
    }
    guard let input = PublishedArtifactHostInput(raw) else { fail("invalid-published-artifact"); return }
    let publishedConfiguration: CapabilityConfiguration?
    if let rawConfiguration = input.configuration {
      guard let parsed = try? CapabilityConfiguration(rawConfiguration, generation: generation, expectedSnapshot: input.claims.snapshot?.wire, expectedRoot: input.claims.root?.wire),
        parsed.matchesPublishedClaims(sessionId: input.claims.sessionId,
          publisher: input.claims.publisher, appId: input.claims.identifier,
          version: input.claims.aggregateHash),
        parsed.legacyReadOnly?.matches(event: input.claims.eventId, hash: input.claims.htmlHash) != false else {
        fail("invalid-published-configuration"); return
      }
      publishedConfiguration = parsed
    } else {
      publishedConfiguration = nil
    }
    guard let claimed = PublishedArtifactTransfer.shared.registry.claim(
      input.handle, claims: input.claims, viewGeneration: generation) else {
      sessionId = input.claims.sessionId
      fail("artifact-claim-denied")
      return
    }
    configuration = publishedConfiguration
    configurationSource = input.configuration
    verifiedJournal = publishedConfiguration?.domains.contains("storage") == true &&
      input.claims.identifier == "workspace-journal" &&
      input.claims.publisher == "b902388aa1e557a54b91081dfaf431fffd22739c1eac2502f3bdc9b3e6522278" &&
      input.claims.eventId == "54ae23083f1dccfaecf88e0df7281d6c9f1502dc31f288c127379169a36f53e2" &&
      input.claims.aggregateHash == "4b916fa338865a96e18ff1c4d9468eb6de8040a2bae4d2b90b65fccaa3819573"
    publishedReader = PublishedArtifactReadOwner(claimed: claimed, domains: publishedConfiguration?.domains ?? ["theme"], manifestFormat: input.manifestFormat, appData: publishedConfiguration?.appData, legacyReadOnly: publishedConfiguration?.legacyReadOnly?.metadata, cvmProfile: publishedConfiguration?.cvmProfile)
    publishedSource = raw
    // Loaded verified read views survive suspension. Native stream/approval/transfer
    // owners independently stop network work and sensitive authority on inactivity.
    startSession(input.claims.sessionId)
  }

  func startSession(_ id: String) {
    guard !disposed else { return }
    if sessionId == id { return }
    guard sessionId == nil else { fail("session-reuse-blocked"); return }
    sessionId = id
    guard id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else {
      fail("invalid-session"); return
    }
    do {
      let assets = try verifiedAssets()
      var components = URLComponents(url: assets.index, resolvingAgainstBaseURL: false)!
      components.queryItems = [URLQueryItem(name: "sessionId", value: generation)]
      if publishedReader != nil {
        components.queryItems?.append(URLQueryItem(name: "source", value: "published"))
      }
      if let configuration {
        if publishedReader == nil {
          components.queryItems?.append(URLQueryItem(name: "fixture", value: configuration.fixture))
        }
        guard CapabilityTransport.leases.register(generation) else { fail("capability-unavailable"); return }
        guard ApprovalTransport.register(generation) else {
          CapabilityTransport.leases.revoke(generation)
          fail("capability-unavailable"); return
        }
        guard RoutingTransport.shared.register(generation, config: configuration) else { fail("routing-unavailable"); return }
        RoutingTransport.shared.focus(generation, active)
        CapabilityTransport.focus(generation, active: active)
        guard LinkTransport.register(generation, config: configuration) else { fail("link-unavailable"); return }
        guard UploadTransport.register(generation, config: configuration) else { fail("upload-unavailable"); return }
        UploadTransport.focus(generation, active: active); LinkTransport.focus(generation, active)
        // React props may set focus before configuration; replay the current native view state.
        ApprovalTransport.setFocused(generation, active: active)
      }
      guard let url = components.url else { fail("invalid-session"); return }
      expectedURL = url
      live = true
      let timeout = DispatchWorkItem { [weak self] in
        guard let self, self.live, !self.ready else { return }
        self.fail("readiness-timeout")
      }
      deadline = timeout
      DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
      let rules = try resourceRules(index: url, script: assets.script)
      let ruleIdentifier = Self.processRulePrefix + generation
      WKContentRuleListStore.default().compileContentRuleList(
        forIdentifier: ruleIdentifier,
        encodedContentRuleList: rules
      ) { [weak self] list, error in
        guard let self, !self.disposed, self.live else {
          WKContentRuleListStore.default().removeContentRuleList(forIdentifier: ruleIdentifier) { _ in }
          return
        }
        guard error == nil, let list else { self.fail("content-rules-unavailable"); return }
        self.mount(url: url, readAccess: assets.directory, rules: list)
      }
    } catch {
      fail("bundled-runtime-integrity")
    }
  }

  private func verifiedAssets() throws -> (index: URL, script: URL, directory: URL) {
    enum AssetError: Error { case missing, mismatch }
    let moduleBundle = Bundle(for: RestrictedNappletHost.self)
    guard let resourceURL = moduleBundle.url(forResource: "HypergolicNappletHostAssets", withExtension: "bundle")
      ?? Bundle.main.url(forResource: "HypergolicNappletHostAssets", withExtension: "bundle"),
      let bundle = Bundle(url: resourceURL),
      let index = bundle.url(forResource: "index", withExtension: "html"),
      let script = bundle.url(forResource: "host", withExtension: "js"),
      let manifestURL = bundle.url(forResource: "assets-manifest", withExtension: "json"),
      let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: manifestURL)) as? [String: Any],
      let assets = manifest["assets"] as? [String: [String: Any]],
      Set(assets.keys) == Set(["index.html", "host.js"]) else { throw AssetError.missing }
    for (name, url) in [("index.html", index), ("host.js", script)] {
      let data = try Data(contentsOf: url)
      let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      guard let record = assets[name], record["sha256"] as? String == digest,
        (record["bytes"] as? NSNumber)?.intValue == data.count else { throw AssetError.mismatch }
    }
    let directory = index.deletingLastPathComponent().resolvingSymlinksInPath()
    guard script.deletingLastPathComponent().resolvingSymlinksInPath() == directory else { throw AssetError.mismatch }
    return (index, script, directory)
  }

  private func resourceRules(index: URL, script: URL) throws -> String {
    func exact(_ url: URL) -> String { "^" + NSRegularExpression.escapedPattern(for: url.absoluteString) + "$" }
    let rules: [[String: Any]] = [
      ["trigger": ["url-filter": ".*"], "action": ["type": "block"]],
      ["trigger": ["url-filter": exact(index), "url-filter-is-case-sensitive": true, "resource-type": ["document"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": exact(script), "url-filter-is-case-sensitive": true, "resource-type": ["script"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": "^about:blank$", "resource-type": ["document"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": "^about:srcdoc$", "resource-type": ["document"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": "^data:", "resource-type": ["image"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": "^blob:", "resource-type": ["image", "raw", "media"]], "action": ["type": "ignore-previous-rules"]],
      ["trigger": ["url-filter": ".*"], "action": ["type": "block-cookies"]]
    ]
    return String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
  }

  private func mount(url: URL, readAccess: URL, rules: WKContentRuleList) {
    guard live, !disposed, webView == nil else { return }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.defaultWebpagePreferences.allowsContentJavaScript = true
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    configuration.allowsInlineMediaPlayback = true
    configuration.allowsAirPlayForMediaPlayback = false
    configuration.allowsPictureInPictureMediaPlayback = false
    configuration.dataDetectorTypes = []
    let controller = configuration.userContentController
    controller.add(rules)
    controller.addUserScript(WKUserScript(source: """
      if (window.parent !== window.top) window.top.postMessage({type: 'hypergolic.nested-document'}, '*');
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport']) {
        Object.defineProperty(globalThis, name, {value: undefined, writable: false, configurable: false});
      }
      """, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    let receiver = DiagnosticReceiver(owner: self)
    self.receiver = receiver
    controller.addScriptMessageHandler(receiver, contentWorld: bridgeWorld, name: bridgeName)
    controller.addUserScript(WKUserScript(source: isolatedDiagnosticSource(url: url),
      injectionTime: .atDocumentStart, forMainFrameOnly: true, in: bridgeWorld))
    controller.addUserScript(WKUserScript(source: pageDiagnosticSource(url: url),
      injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
    let view = WKWebView(frame: bounds, configuration: configuration)
    if verifiedJournal {
      let touch = JournalDirectTouch { [weak self] in
        guard let self, self.active, !self.inputBlocked else { return }
        self.cancelRestoredFocus("touch")
      }
      view.addGestureRecognizer(touch)
    }
    view.navigationDelegate = self
    view.uiDelegate = self
    view.isOpaque = false
    view.backgroundColor = backgroundColor
    view.scrollView.backgroundColor = backgroundColor
    view.allowsBackForwardNavigationGestures = false
    view.allowsLinkPreview = false
    #if DEBUG
    view.isInspectable = true
    #endif
    webView = view
    addSubview(view)
    if !active { view.endEditing(true) }
    onWebViewCreated?(view)
    view.loadFileURL(url, allowingReadAccessTo: readAccess)
  }

  private func jsString(_ text: String) -> String {
    // JSON literal, never source interpolation of a raw path or user value.
    let data = try! JSONSerialization.data(withJSONObject: [text])
    let array = String(decoding: data, as: UTF8.self)
    return String(array.dropFirst().dropLast())
  }

  private func isolatedDiagnosticSource(url: URL) -> String {
    """
    (() => {
      'use strict';
      if (window !== window.top || location.href !== \(jsString(url.absoluteString))) return;
      const native = window.webkit.messageHandlers.HypergolicDiagnostic;
      window.addEventListener('message', event => {
        if (!event.isTrusted || event.source !== window || location.href !== \(jsString(url.absoluteString))) return;
        const value = event.data;
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            Object.keys(value).length !== 2 || value.type !== 'hypergolic.native-diagnostic' ||
            typeof value.message !== 'string' || new TextEncoder().encode(value.message).length > 2097152) return;
        void native.postMessage(value.message).then(response => {
          if (typeof response === 'string' && location.href === \(jsString(url.absoluteString))) {
            window.postMessage({type:'hypergolic.native-response',message:response}, '*');
          }
        }).catch(() => {});
      });
    })();
    """
  }

  private func pageDiagnosticSource(url: URL) -> String {
    """
    (() => {
      'use strict';
      if (window !== window.top || location.href !== \(jsString(url.absoluteString))) return;
      const post = window.postMessage.bind(window);
      const adapter = Object.freeze({postMessage(message) {
        if (typeof message !== 'string' || new TextEncoder().encode(message).length > 2097152) return;
        post({type:'hypergolic.native-diagnostic',message}, '*');
      }});
      Object.defineProperty(window, '__hypergolicNativeGamepad', {value:true});
      Object.defineProperty(window, 'HypergolicHost', {value:adapter,writable:false,configurable:false});
      if (!window.isSecureContext || !window.crypto || typeof crypto.getRandomValues !== 'function' ||
          !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
        adapter.postMessage(JSON.stringify({type:'error',sessionId:\(jsString(generation)),code:'webcrypto-unavailable'}));
      }
    })();
    """
  }

  fileprivate func receive(_ message: WKScriptMessage, reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard live, !disposed, message.name == bridgeName, message.world.name == bridgeWorld.name,
      message.webView === webView, message.frameInfo.webView === webView,
      message.frameInfo.isMainFrame, let expectedURL,
      message.frameInfo.request.url?.absoluteString == expectedURL.absoluteString,
      webView?.url?.absoluteString == expectedURL.absoluteString,
      message.frameInfo.securityOrigin.protocol == "file",
      message.frameInfo.securityOrigin.host.isEmpty, message.frameInfo.securityOrigin.port == 0,
      let text = message.body as? String, text.utf8.count <= CapabilityLeaseRegistry.maxBytes,
      let data = text.data(using: .utf8),
      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      value["sessionId"] as? String == generation else {
        if publishedSource != nil { fail("artifact-read-rejected") }
        reply(nil, "Diagnostic rejected"); return
      }
    if value["type"] as? String == "identity.retired", value.count == 2 {
      ShellUserIdentity.shared.acknowledge(generation)
      reply(nil,nil); return
    }
    if value["type"] as? String == "gamepad.observe" {
      guard Set(value.keys) == ["type", "sessionId", "active"],
        let flag = value["active"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID()
      else { reply(nil, "Invalid Gamepad subscription"); return }
      if !flag.boolValue {
        NativeGamepad.shared.stop(generation)
      } else {
        let focused = active && !inputBlocked && window?.isKeyWindow == true && UIApplication.shared.applicationState == .active
        NativeGamepad.shared.observe(generation, focused: focused) { [weak self] snapshot in
          guard let self, self.live, !self.disposed, let view = self.webView, view.url == self.expectedURL else { return }
          view.evaluateJavaScript("window.__hypergolicGamepadState?.(" + snapshot + ")", completionHandler: nil)
        }
      }
      reply(nil, nil)
      return
    }
    if value["type"] as? String != "close-check.result", !RoutingTransport.shared.allowGuestWork(generation) {
      reply(nil, "Session suspended"); return
    }
    if publishedSource != nil && value["type"] as? String == "artifact.read" {
      receiveArtifactRead(value, textLength: text.utf8.count, reply: reply)
      return
    }
    if value["type"] as? String == "relay-stream-ack" {
      receiveStreamAck(value)
      reply(nil, nil)
      return
    }
    if value["type"] as? String == "relay-stream" {
      receiveSubscription(value)
      // Admission uses WebKit's reply exactly once. Persistent pushes use the captured content world.
      reply(nil, nil)
      return
    }
    if value["type"] as? String == "media" {
      receiveFiniteVideo(value, text: text)
      reply(nil, nil)
      return
    }
    if value["type"] as? String == "cvm" {
      receiveCvm(value, reply: reply); return
    }
    if value["type"] as? String == "capability" {
      receiveCapability(value, reply: reply)
      return
    }
    if value["type"] as? String == "keys.binding" {
      let response = text.utf8.count <= 512 ? receiveKeyBinding(value) : nil
      reply(response, nil)
      return
    }
    if value["type"] as? String == "routing-ack" {
      guard ready, Set(value.keys) == ["type", "sessionId", "sequence", "delivery"],
        let sequence = streamInteger(value["sequence"]), CapabilityTransport.leases.consumeSequence(generation, sequence: sequence),
        text.utf8.count <= 2048, let delivery = streamInteger(value["delivery"]) else { reply(nil, "Routing acknowledgement rejected"); return }
      RoutingTransport.shared.acknowledge(generation, delivery: delivery)
      reply(nil, nil); return
    }
    guard text.utf8.count <= 2048 else { reply(nil, "Diagnostic rejected"); return }
    switch value["type"] as? String {
    case "neighbor-busy" where value.count == 2:
      if ready, publishedSource != nil, configuration?.domains.contains("neighbor") == true { emit("neighbor-busy") }
      reply(nil, nil)
    case "close-check.result":
      receiveCloseCheck(value)
      reply(nil, nil)
    case "ready" where value.count == 2 && !ready:
      ready = true
      RoutingTransport.shared.ready(generation)
      deadline?.cancel()
      if let configuration, configuration.domains.contains("identity"), let view = webView {
        let publicKey = ShellUserIdentity.shared.register(generation,user:configuration.user,epoch:configuration.epoch) { [weak self,weak view] key in
          guard let self, let view, self.live, !self.disposed, self.webView === view, view.url == self.expectedURL,
            let bytes = try? JSONSerialization.data(withJSONObject:["type":"identity.retire","sessionId":self.generation,"pubkey":key]) else { return }
          let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(String(decoding:bytes,as:UTF8.self)) + "}, '*')"
          view.evaluateJavaScript(script,in:nil,in:self.bridgeWorld) { _ in }
        }
        let bytes = try? JSONSerialization.data(withJSONObject:["type":"identity.snapshot","sessionId":generation,"pubkey":publicKey])
        reply(bytes.map { String(decoding:$0,as:UTF8.self) },nil)
      } else {
        reply(nil, nil)
      }
      emit("ready")
    case "error" where value.count == 3:
      guard let code = value["code"] as? String,
        code.range(of: "^[a-z-]{1,80}$", options: .regularExpression) != nil else {
        reply(nil, "Diagnostic rejected"); return
      }
      reply(nil, nil)
      fail(code)
    default:
      reply(nil, "Diagnostic rejected")
    }
  }

  private func receiveArtifactRead(_ value: [String: Any], textLength: Int,
      reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard textLength <= 2048, Set(value.keys) == Set(["type", "sessionId", "sequence"]),
      let number = value["sequence"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, number.doubleValue >= 0,
      number.doubleValue <= 9_007_199_254_740_991,
      number.doubleValue.rounded(.towardZero) == number.doubleValue,
      let response = publishedReader?.read(sequence: number.intValue) else {
        reply(nil, "Artifact read rejected")
        fail("artifact-read-rejected")
        return
      }
    reply(response, nil)
  }

  private func streamInteger(_ value: Any?) -> UInt64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, number.doubleValue >= 1, number.doubleValue <= 9_007_199_254_740_991,
      number.doubleValue.rounded(.towardZero) == number.doubleValue else { return nil }
    return number.uint64Value
  }
  private func receiveStreamAck(_ value: [String: Any]) {
    guard ready, Set(value.keys) == Set(["type", "sessionId", "sequence", "streamSequence", "delivery"]),
      let sequence = streamInteger(value["sequence"]), CapabilityTransport.leases.consumeSequence(generation, sequence: sequence),
      let stream = streamInteger(value["streamSequence"]), let delivery = streamInteger(value["delivery"]) else { return }
    RelaySubscriptionTransport.shared.acknowledge(generation, streamSequence: stream, delivery: delivery)
  }
  private func receiveSubscription(_ value: [String: Any]) {
    guard ready, let configuration,
      Set(value.keys) == Set(["type", "sessionId", "sequence", "message"]),
      let counter = streamInteger(value["sequence"]),
      CapabilityTransport.leases.consumeSequence(generation, sequence: counter),
      let message = value["message"] as? String, message.utf8.count <= 16 * 1024,
      let request = try? JSONSerialization.jsonObject(with: Data(message.utf8)) as? [String: Any],
      let type = request["type"] as? String,
      ((type == "legacy.subscribe" && publishedSource != nil && configuration.legacyReadOnly?.allowsSubscribe(request) == true) || ((type == "relay.subscribe" || type == "outbox.subscribe") && configuration.allowsRelayOperation(type))), let subId = request["subId"] as? String,
      (1...128).contains(subId.utf8.count), !subId.utf8.contains(where: { $0 < 32 || $0 == 127 }),
      let id = request["id"] as? String, (1...128).contains(id.utf8.count),
      let snapshot = try? configuration.request(message), let capturedView = webView, let capturedURL = expectedURL else { return }
    RelaySubscriptionTransport.shared.foreground(UIApplication.shared.applicationState == .active)
    guard let token = RelaySubscriptionTransport.shared.admit(generation, sequence: counter, snapshot: snapshot, subId: subId, outbox: type == "outbox.subscribe",
      push: { [weak self, weak capturedView] envelope in
        guard let self, let capturedView, self.webView === capturedView, self.live, !self.disposed,
          capturedView.url?.absoluteString == capturedURL.absoluteString else { return }
        let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(envelope) + "}, '*')"
        capturedView.evaluateJavaScript(script, in: nil, in: self.bridgeWorld) { [weak self] result in
          if case .failure(let error) = result { self?.deliveryFailed(error) }
        }
      }) else { return }
    onEvent?(["type": "capability", "lane": type == "legacy.subscribe" ? "legacy-subscription" : type == "outbox.subscribe" ? "outbox-subscription" : "subscription", "sessionId": configuration.sessionId,
      "generation": generation, "token": token])
  }

  private func receiveCvm(_ value: [String: Any], reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard ready, Set(value.keys) == ["type","sessionId","sequence","message"],
      let sequence = streamInteger(value["sequence"]), CapabilityTransport.leases.consumeSequence(generation, sequence: sequence),
      publishedSource != nil, let configuration, configuration.cvmProfile != nil,
      configuration.domains.contains("cvm"), let message = value["message"] as? String,
      let capturedView = webView, let capturedURL = expectedURL else { reply(nil, "CVM request denied"); return }
    let deliver: @MainActor @Sendable (String?) -> Void = { [weak self, weak capturedView] response in
      guard let self, let capturedView, self.live, !self.disposed, self.webView === capturedView,
        capturedView.url?.absoluteString == capturedURL.absoluteString else { reply(nil, "Session unavailable"); return }
      let result: [String: Any] = ["type":"cvm.response","sessionId":self.generation,"sequence":sequence,"response":response as Any? ?? NSNull()]
      guard let data = try? JSONSerialization.data(withJSONObject: result) else { reply(nil,"CVM request denied"); return }
      reply(String(decoding:data,as:UTF8.self),nil)
    }
    let token = CvmTransport.shared.receive(generation, config: configuration, raw: message, push: { [weak self, weak capturedView] response in
      guard let self, let capturedView, self.live, !self.disposed, self.webView === capturedView,
        capturedView.url?.absoluteString == capturedURL.absoluteString else { return }
      let envelope: [String: Any] = ["type":"cvm.event","sessionId":self.generation,"message":response]
      guard let data = try? JSONSerialization.data(withJSONObject:envelope) else { return }
      let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(String(decoding:data,as:UTF8.self)) + "}, '*')"
      capturedView.evaluateJavaScript(script,in:nil,in:self.bridgeWorld) { [weak self] result in if case .failure(let error) = result { self?.deliveryFailed(error) } }
    }, reply: deliver)
    guard let token else { deliver(nil); return }
    if !token.isEmpty { onEvent?(["type":"capability","lane":"cvm","sessionId":configuration.sessionId,"generation":generation,"token":token]) }
  }

  private struct DeferredMedia {
    let sessionId: String
    let type: String
    let send: () -> Void
  }
  private var deferredMedia: [DeferredMedia] = []

  private func receiveFiniteVideo(_ value: [String: Any], text: String) {
    guard ready, Set(value.keys) == ["type", "sessionId", "sequence", "message"],
      let sequence = streamInteger(value["sequence"]), CapabilityTransport.leases.consumeSequence(generation, sequence: sequence),
      publishedSource != nil, configuration?.domains.contains("media") == true,
      UploadWire.boundedJSON(text, limit: 32 * 1024),
      let request = value["message"] as? [String: Any], let capturedView = webView, let capturedURL = expectedURL else { return }
    let send: ([String:Any]) -> Void = { [weak self, weak capturedView] message in
      guard let self, let capturedView, self.live, !self.disposed, self.webView === capturedView,
        capturedView.url?.absoluteString == capturedURL.absoluteString,
        let data = try? JSONSerialization.data(withJSONObject: ["type":"media.event", "sessionId":self.generation, "message":message]) else { return }
      let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(String(decoding:data, as:UTF8.self)) + "}, '*')"
      capturedView.evaluateJavaScript(script, in:nil, in:self.bridgeWorld) { [weak self] result in
        if case .failure(let error) = result { self?.deliveryFailed(error) }
      }
    }
    let deliver: ([String: Any]) -> Void = { [weak self] message in
      guard let self, self.live, !self.disposed else { return }
      guard UIApplication.shared.applicationState != .active,
            let type = message["type"] as? String, let id = message["sessionId"] as? String,
            ["media.state", "media.capabilities", "media.experimental.snapshot", "media.session.ended"].contains(type) else { send(message); return }
      self.deferredMedia.removeAll { $0.sessionId == id && $0.type == type }
      self.deferredMedia.append(DeferredMedia(sessionId: id, type: type, send: { send(message) }))
    }
    let creating = request["type"] as? String == "media.session.create",radio = request["live"] as? Bool == true
    let guestOwner = request["owner"] as? String == "napplet", target = request["sessionId"] as? String
    if creating && ((guestOwner && (finiteVideo.hasSession || liveRadio.hasSession)) ||
      (!guestOwner && guestMedia.hasSession) || (radio && finiteVideo.hasSession) || (!radio && liveRadio.hasSession)) {
      if let id=request["id"] as? String,id.range(of:"^[!-~]{1,128}$",options:.regularExpression) != nil {
        deliver(["type":"media.session.create.result","id":id,"error":"Close this napplet's current player before creating another."])
      }
    } else if guestOwner || guestMedia.ownsSession(target) { guestMedia.receive(request, push: deliver) }
    else if radio || liveRadio.ownsSession(target) { liveRadio.receive(request,push:deliver) }
    else { finiteVideo.receive(request,push:deliver) }
  }

  private func mayDeferCapability(_ message: String, configuration: CapabilityConfiguration) -> Bool {
    guard let request = try? UploadWire.object(message, limit: CapabilityLeaseRegistry.maxBytes, maximumDepth: 40),
      let type = request["type"] as? String, let id = request["id"] as? String, (1...128).contains(id.utf8.count) else { return false }
    switch type {
    case "identity.getPublicKey", "identity.getProfile", "identity.getRelays", "identity.getFollows", "identity.getBadges":
      return configuration.domains.contains("identity") && request.count == 2
    case "common.getProfile":
      return configuration.domains.contains("common") &&
        request.count == 3 &&
        (request["target"] as? String).map { (1...5000).contains($0.utf8.count) } == true
    case "common.follows": return configuration.domains.contains("common") && request.count == 2
    case "count.query": return configuration.domains.contains("count")
    case "relay.query": return configuration.domains.contains("relay")
    case "outbox.query", "outbox.getEvent", "outbox.resolveRelays": return configuration.domains.contains("outbox")
    case "storage.get", "storage.keys", "storage.set", "storage.remove": return configuration.domains.contains("storage")
    default: return false
    }
  }

  private func receiveKeyBinding(_ value: [String: Any]) -> String? {
    guard ready, configuration?.domains.contains("keys") == true,
      Set(value.keys) == ["type", "sessionId", "sequence", "message"],
      let sequence = streamInteger(value["sequence"]),
      CapabilityTransport.leases.consumeSequence(generation, sequence: sequence),
      let message = value["message"] as? [String: Any], Set(message.keys) == ["key", "lease", "claim"],
      let key = message["key"] as? String,
      key.range(of: #"\A(?:[A-Z0-9 ]|Arrow(?:Left|Right|Up|Down))\z"#, options: .regularExpression) != nil,
      let lease = message["lease"] as? String,
      lease.range(of: #"\A[0-9a-f-]{36}\z"#, options: .regularExpression) != nil,
      let claim = message["claim"] as? NSNumber, CFGetTypeID(claim) == CFBooleanGetTypeID() else { return nil }
    if !claim.boolValue {
      KeyboardBindings.release(key, generation: generation, lease: lease)
      return nil
    }
    let bound = KeyboardBindings.claim(key, generation: generation, lease: lease)
    let result: [String: Any] = ["type": "keys.binding.result", "id": lease, "bound": bound]
    guard let bytes = try? JSONSerialization.data(withJSONObject: result) else { return nil }
    let envelope: [String: Any] = ["type": "capability.result", "sessionId": generation,
      "sequence": sequence, "response": String(decoding: bytes, as: UTF8.self)]
    guard let encoded = try? JSONSerialization.data(withJSONObject: envelope) else { return nil }
    return String(decoding: encoded, as: UTF8.self)
  }

  private func receiveCapability(_ value: [String: Any],
      reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    let marker = value["deferred"] as? NSNumber
    let deferred = marker.map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
    let fields: Set<String> = ["type", "sessionId", "sequence", "message"]
    guard ready, let configuration,
      Set(value.keys) == (deferred ? fields.union(["deferred"]) : fields),
      let counter = streamInteger(value["sequence"]) else { reply(nil, "Capability rejected"); return }
    guard let message = value["message"] as? String, let snapshot = try? configuration.request(message) else {
      _ = CapabilityTransport.leases.consumeSequence(generation, sequence: counter)
      reply(nil, "Capability rejected"); return
    }
    let operation = UUID().uuidString
    let now = ProcessInfo.processInfo.systemUptime
    pendingNativeReplies = pendingNativeReplies.filter { $0.value > now }
    if pendingNativeReplies.count < 64 { pendingNativeReplies[operation] = now + 660 }
    else { closeUnsafeUntil = now + 660 }
    let respond: @MainActor @Sendable (String?) -> Void = { [weak self] response in
      self?.pendingNativeReplies.removeValue(forKey: operation)
      guard let self, self.live, !self.disposed,
        self.webView?.url?.absoluteString == self.expectedURL?.absoluteString else { reply(nil, "Session unavailable"); return }
      let result: [String: Any] = ["type": "capability.result", "sessionId": self.generation,
        "sequence": counter, "response": response as Any? ?? NSNull()]
      guard let bytes = try? JSONSerialization.data(withJSONObject: result) else { reply(nil, "Capability rejected"); return }
      reply(String(decoding: bytes, as: UTF8.self), nil)
    }
    if let request = try? UploadWire.object(message, limit: 16 * 1024), let type = request["type"] as? String, type.hasPrefix("legacy.") {
      let image = configuration.legacyReadOnly?.allowsImage(request) == true
      guard !deferred, publishedSource != nil, (image || configuration.legacyReadOnly?.allowsClose(request) == true),
        let token = CapabilityTransport.admit(generation, sequence: counter, snapshot: snapshot, reply: respond) else {
        _ = CapabilityTransport.leases.consumeSequence(generation, sequence: counter); respond(nil); return
      }
      onEvent?(["type": "capability", "lane": image ? "legacy-image" : "legacy", "sessionId": configuration.sessionId, "generation": generation, "token": token])
      return
    }
    if configuration.legacyReadOnly != nil { _ = CapabilityTransport.leases.consumeSequence(generation, sequence: counter); respond(nil); return }
    if deferred {
      guard mayDeferCapability(message, configuration: configuration) else {
        _ = CapabilityTransport.leases.consumeSequence(generation, sequence: counter)
        respond(nil)
        return
      }
      let session = configuration.sessionId
      CapabilityTransport.enqueue(generation, sequence: counter, snapshot: snapshot, reply: respond) { [weak self] token in
        guard let self, self.live, !self.disposed else { return }
        self.onEvent?(["type": "capability", "sessionId": session, "generation": self.generation, "token": token])
      }
      return
    }
    if let request = try? UploadWire.object(message, limit: 36 * 1024, maximumDepth: 40), request["type"] as? String == "routing.call" {
      guard let capturedView = webView, let capturedURL = expectedURL,
        let token = RoutingTransport.shared.receive(generation, sequence: counter, raw: message,
          push: { [weak self, weak capturedView] envelope in
            guard let self, let capturedView, self.webView === capturedView, self.live, !self.disposed,
              capturedView.url?.absoluteString == capturedURL.absoluteString else { return }
            let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(envelope) + "}, '*')"
            capturedView.evaluateJavaScript(script, in: nil, in: self.bridgeWorld) { [weak self] result in
              if case .failure(let error) = result { self?.deliveryFailed(error) }
            }
          }, reply: respond) else { return }
      let type = (request["message"] as? [String: Any])?["type"] as? String
      let lane: String
      switch type {
      case "link.open": lane = "napplet-link"
      case let type? where type.hasPrefix("notify."): lane = "presentation"
      case let type? where type.hasPrefix("config."): lane = "configuration"
      default: lane = "routing"
      }
      onEvent?(["type": "capability", "lane": lane, "sessionId": configuration.sessionId, "generation": generation, "token": token])
      return
    }
    if let request = try? UploadWire.object(message, limit: 16 * 1024), request["type"] as? String == "link.open" {
      guard CapabilityTransport.leases.consumeSequence(generation, sequence: counter) else {respond(nil); return}
      LinkTransport.receive(generation, config: configuration, raw: message, view: self, reply: respond)
      return
    }
    if let request = try? UploadWire.object(message, limit: 400 * 1024),
      let type = request["type"] as? String, type.hasPrefix("upload.") {
      guard CapabilityTransport.leases.consumeSequence(generation, sequence: counter), configuration.domains.contains("upload"),
        let capturedView = webView, let capturedURL = expectedURL else { respond(nil); return }
      UploadTransport.receive(generation, sequence: counter, raw: message, request: request,
        push: { [weak self, weak capturedView] envelope in
          guard let self, let capturedView, self.webView === capturedView, self.live, !self.disposed,
            capturedView.url?.absoluteString == capturedURL.absoluteString else { return }
          let script = "window.postMessage({type:'hypergolic.native-response',message:" + self.jsString(envelope) + "}, '*')"
          capturedView.evaluateJavaScript(script, in: nil, in: self.bridgeWorld) { [weak self] result in
            if case .failure(let error) = result { self?.deliveryFailed(error) }
          }
        }, onReview: { [weak self] token in
          guard let self, self.live, !self.disposed else { return }
          self.onEvent?(["type": "capability", "lane": "upload", "sessionId": configuration.sessionId, "generation": self.generation, "token": token])
        }, reply: respond)
      return
    }
    let approval = configuration.approvalWireId(message)
    if approval.recognized {
      guard CapabilityTransport.leases.consumeSequence(generation, sequence: counter),
        let wireId = approval.wireId,
        let token = ApprovalTransport.admit(generation, snapshot: snapshot, wireId: wireId, reply: respond) else { respond(nil); return }
      onEvent?(["type": "capability", "sessionId": configuration.sessionId,
        "generation": generation, "token": token, "lane": "approval"])
      return
    }
    let ordinary = try? UploadWire.object(message, limit: 16 * 1024)
    if let ordinary, ordinary["type"] as? String == "cvm.directory",
      publishedSource == nil || !configuration.allowsCvmDirectory(ordinary) {
      _ = CapabilityTransport.leases.consumeSequence(generation, sequence: counter)
      respond(nil)
      return
    }
    let fileSelection = configuration.domains.contains("fs") && ordinary?["type"] as? String == "fs.pickFile"
    let ordinaryReply: @MainActor @Sendable (String?) -> Void
    if let type = ordinary?["type"] as? String, ["neighbor.poll", "neighbor.outboxPoll"].contains(type),
      let id = ordinary?["id"] as? String, (1...128).contains(id.utf8.count) {
      let leases = CapabilityTransport.leases, revision = leases.pollRevision(), document = generation
      ordinaryReply = { response in
        guard response == nil, leases.pollInterrupted(document, revision: revision),
          let bytes = try? JSONSerialization.data(withJSONObject: ["type": type + ".result", "id": id, "events": []] as [String: Any])
        else { respond(response); return }
        respond(String(decoding: bytes, as: UTF8.self))
      }
    } else { ordinaryReply = respond }
    guard let token = CapabilityTransport.admit(generation, sequence: counter, snapshot: snapshot, userSelection: fileSelection, reply: ordinaryReply) else {
      ordinaryReply(nil); return
    }
    onEvent?(["type": "capability", "sessionId": configuration.sessionId, "generation": generation, "token": token])
  }

  private func emit(_ type: String, code: String? = nil, rendererExited: Bool = false) {
    var event: [String: Any] = ["type": type, "sessionId": sessionId ?? ""]
    if type == "ready" || type == "neighbor-busy" || rendererExited { event["generation"] = generation }
    if rendererExited { event["rendererExit"] = "terminated" }
    if let code { event["code"] = code }
    onEvent?(event)
  }

  // A pending JavaScript delivery can report process death before WKNavigationDelegate.
  private func deliveryFailed(_ error: Error) {
    if (error as? WKError)?.code == .webContentProcessTerminated {
      fail("renderer-stopped", rendererExited: true)
    } else {
      fail("response-delivery-failed")
    }
  }

  private func fail(_ code: String, rendererExited: Bool = false) {
    ShellUserIdentity.shared.remove(generation)
    guard !disposed else { return }
    live = false
    CvmTransport.shared.revoke(generation)
    UploadTransport.revoke(generation)
    LinkTransport.revoke(generation)
    ApprovalTransport.revoke(generation)
    CapabilityTransport.leases.revoke(generation)
    emit("error", code: code, rendererExited: rendererExited)
    destroySession()
  }

  func destroySession() {
    guard !disposed else { return }
    disposed = true
    deferredMedia.removeAll()
    Self.views.removeObject(forKey: generation as NSString)
    NativeGamepad.shared.stop(generation)
    KeyboardBindings.retire(generation)
    finiteVideo.retire();liveRadio.dispose();guestMedia.dispose()
    closeCheckId = nil
    guestFrame = nil
    cancelRestoredFocus("destroy")
    pendingNativeReplies.removeAll()
    selectedFilePicker.cancel()
    NotificationCenter.default.removeObserver(self)
    webView?.setAllMediaPlaybackSuspended(true, completionHandler: nil)
    live = false
    publishedReader?.clear()
    publishedReader = nil
    CvmTransport.shared.revoke(generation)
    UploadTransport.revoke(generation)
    LinkTransport.revoke(generation)
    ApprovalTransport.revoke(generation)
    ShellUserIdentity.shared.remove(generation)
    CapabilityTransport.revoke(generation)
    deadline?.cancel()
    deadline = nil
    receiver?.owner = nil
    receiver = nil
    WKContentRuleListStore.default().removeContentRuleList(forIdentifier: Self.processRulePrefix + generation) { _ in }
    guard let view = webView else { return }
    view.configuration.userContentController.removeScriptMessageHandler(forName: bridgeName, contentWorld: bridgeWorld)
    view.configuration.userContentController.removeAllUserScripts()
    view.stopLoading()
    view.navigationDelegate = nil
    view.uiDelegate = nil
    view.removeFromSuperview()
    webView = nil
    // Keep content rules attached until this WKWebView is released. Revoking a
    // session must never create an unfiltered interval in a surviving renderer.
  }

  func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
    guard view === webView, live, !disposed, let url = action.request.url,
      let frame = action.targetFrame else { decisionHandler(.cancel); return }
    if frame.isMainFrame {
      guard !initialNavigationAllowed, action.navigationType == .other,
        url.absoluteString == expectedURL?.absoluteString,
        action.request.httpMethod == nil || action.request.httpMethod == "GET" else {
        decisionHandler(.cancel); fail("navigation-blocked"); return
      }
      initialNavigationAllowed = true
      decisionHandler(.allow)
    } else if !ready && action.navigationType == .other && ["about:blank", "about:srcdoc"].contains(url.absoluteString) {
      if url.absoluteString == "about:srcdoc", frame.webView === view { guestFrame = frame }
      decisionHandler(.allow)
    } else {
      decisionHandler(.cancel)
      // Any later attempted document navigation ends this bound generation.
      if ready { fail("frame-navigation") }
    }
  }

  func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
    guard view === webView, live, response.canShowMIMEType else { decisionHandler(.cancel); return }
    if response.isForMainFrame && response.response.url?.absoluteString != expectedURL?.absoluteString {
      decisionHandler(.cancel); fail("navigation-blocked"); return
    }
    decisionHandler(.allow)
  }

  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    if view !== webView || !live || loaded { fail("navigation-blocked") }
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    guard view === webView, live, view.url?.absoluteString == expectedURL?.absoluteString else { return }
    loaded = true
    updateMediaPlayback()
  }
  func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if view === webView && live { fail("host-load-failed") }
  }
  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if view === webView && live { fail("host-load-failed") }
  }
  func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
    if view === webView { fail("renderer-stopped", rendererExited: true) }
  }
  func webView(_ view: WKWebView, didReceive challenge: URLAuthenticationChallenge,
               completionHandler: @escaping @MainActor @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    completionHandler(.cancelAuthenticationChallenge, nil)
  }
  func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
  func webViewDidClose(_ view: WKWebView) { if view === webView { fail("window-closed") } }
  func webView(_ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) { completionHandler() }
  func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) { completionHandler(false) }
  func webView(_ view: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
               defaultText: String?, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping @MainActor @Sendable (String?) -> Void) { completionHandler(nil) }
  func webView(_ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
               decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  func webView(_ view: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  @available(iOS 18.4, *)
  func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    guard view === webView, maySelectFile(), !frame.isMainFrame, !parameters.allowsDirectories,
      ["about:srcdoc", "about:blank"].contains(frame.request.url?.absoluteString ?? "") else { completionHandler(nil); return }
    var responder: UIResponder? = self
    while let current = responder, !(current is UIViewController) {responder = current.next}
    guard let presenter = responder as? UIViewController else {completionHandler(nil); return}
    selectedFilePicker.choose(from: presenter, completion: completionHandler)
    schedulePickerFaultProof()
  }
}

@MainActor
private final class DiagnosticReceiver: NSObject, WKScriptMessageHandlerWithReply {
  weak var owner: RestrictedNappletHost?
  init(owner: RestrictedNappletHost) { self.owner = owner }
  func userContentController(_ userContentController: WKUserContentController,
                             didReceive message: WKScriptMessage,
                             replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard let owner else { replyHandler(nil, "Session unavailable"); return }
    owner.receive(message, reply: replyHandler)
  }
}


/// Hit testing can visit a covered view without delivering the modal's tap to it.
@MainActor private final class JournalDirectTouch: UIGestureRecognizer {
  let began: () -> Void
  init(_ began: @escaping () -> Void) {
    self.began = began
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("Use init(_:)") }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    began()
    state = .failed
  }
}
