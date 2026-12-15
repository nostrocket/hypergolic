import AVFoundation
import MediaPlayer

/// One native system control surface for the currently approved shell-owned audio session.
@MainActor final class NativeSystemAudio {
  enum Action: Sendable { case play, pause, toggle, stop, seek(Double), skip(Double), rate(Float), sleep(String) }
  private let commands = MPRemoteCommandCenter.shared()
  private let center = MPNowPlayingInfoCenter.default()
  private var targets: [(MPRemoteCommand, Any)] = []

  init(handle: @escaping @MainActor @Sendable (Action) -> Void) throws {
    let audio = AVAudioSession.sharedInstance()
    try audio.setCategory(.playback, mode: .default)
    try audio.setActive(true)
    func register(_ command: MPRemoteCommand, action: Action) {
      command.isEnabled = true
      let target = command.addTarget { _ in
        Task { @MainActor in handle(action) }
        return .success
      }
      targets.append((command, target))
    }
    register(commands.playCommand, action: .play)
    register(commands.pauseCommand, action: .pause)
    register(commands.togglePlayPauseCommand, action: .toggle)
    register(commands.stopCommand, action: .stop)
    for command in [commands.skipBackwardCommand, commands.skipForwardCommand] {
      command.preferredIntervals = [15]
      register(command, action: .skip(command === commands.skipBackwardCommand ? -15 : 15))
      command.isEnabled = false
    }
    let seek = commands.changePlaybackPositionCommand
    seek.isEnabled = false
    let target = seek.addTarget { event in
      guard let event = event as? MPChangePlaybackPositionCommandEvent, event.positionTime.isFinite, event.positionTime >= 0 else { return .commandFailed }
      let time = event.positionTime
      Task { @MainActor in handle(.seek(time)) }
      return .success
    }
    targets.append((seek, target))
  }

  func activate() -> Bool {
    do { try AVAudioSession.sharedInstance().setActive(true); return true }
    catch { return false }
  }

  func update(title: String, status: String, duration: Double?, position: Double?, seekable: Bool, speed: Float) {
    commands.skipBackwardCommand.isEnabled = seekable
    commands.skipForwardCommand.isEnabled = seekable
    commands.changePlaybackPositionCommand.isEnabled = seekable
    var next: [String: Any] = [MPMediaItemPropertyTitle: title, MPNowPlayingInfoPropertyPlaybackRate: status == "playing" ? speed : 0,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue]
    next[MPMediaItemPropertyPlaybackDuration] = duration
    next[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position
    center.nowPlayingInfo = next
  }

  func close() {
    for (command, target) in targets {
      command.removeTarget(target)
      command.isEnabled = false
    }
    targets.removeAll()
    center.nowPlayingInfo = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
