package org.nostrocket.hypergolic.host;

final class MediaApprovalFocus {
  private MediaApprovalFocus() {}

  // An approved development listening play plan can focus its Resume or Pause control.
  static boolean usesGuestPlaybackControl(boolean playPlan, boolean backgroundAudio, boolean saveOffline) {
    return playPlan && backgroundAudio && !saveOffline;
  }
}
