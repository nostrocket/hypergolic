package org.nostrocket.hypergolic.host;

/** Main-thread, per-session progress for finite media.state messages. */
final class MediaPlaybackPosition {
  private int lastMs = -1;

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
