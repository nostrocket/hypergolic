package org.nostrocket.hypergolic.host;

final class MediaViewport {
  private MediaViewport() {}

  // Both obstructions start at the same bottom edge.
  static int bottomMargin(int height, int keyboard, int player) {
    return Math.max(0, Math.min(height, Math.max(keyboard, player)));
  }
}
