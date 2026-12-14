package org.nostrocket.hypergolic.host;

/** Main-thread, per-session progress for finite media.state messages. */
final class MediaPlaybackPosition {
  private int lastMs = -1;
  private int observedMs = -1;
  private long changedAt;

  // On some devices the mixer pauses a track while MediaPlayer.isPlaying()
  // stays true. Never extrapolate progress or force sound back on.
  enum Motion { NORMAL, WAITING, STALLED }

  Motion motion(boolean playing, Integer sampleMs, long nowMs) {
    if (!playing || sampleMs == null || sampleMs < 0) {
      observedMs = -1;
      return Motion.NORMAL;
    }
    if (sampleMs != observedMs || nowMs < changedAt) {
      observedMs = sampleMs;
      changedAt = nowMs;
      return Motion.NORMAL;
    }
    long elapsed = nowMs - changedAt;
    if (elapsed >= 30_000) return Motion.STALLED;
    return elapsed >= 5_000 ? Motion.WAITING : Motion.NORMAL;
  }

  // A terminal error replaces queued progress while the guest is suspended.
  // Never ask a failed decoder for a fresh sample or infer time from the clock.
  Double seconds(Integer sampleMs, int durationMs, int limitMs, int resumeMs, boolean failed) {
    if (!failed && sampleMs != null && sampleMs >= 0 && sampleMs <= limitMs &&
        (durationMs <= 0 || sampleMs <= durationMs)) {
      lastMs = sampleMs;
    }
    if (failed && lastMs >= 0) return lastMs / 1000.0;
    if (sampleMs == null) return resumeMs > 0 ? resumeMs / 1000.0 : null;
    return lastMs >= 0 ? lastMs / 1000.0 : null;
  }
}
