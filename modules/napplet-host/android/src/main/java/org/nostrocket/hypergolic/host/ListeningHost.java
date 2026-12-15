package org.nostrocket.hypergolic.host;

/** Host eligibility only. Media grants and user approval are checked separately. */
final class ListeningHost {
  private ListeningHost() {}

  static boolean supports(String packageName) {
    return "space.hypergolic".equals(packageName) || "org.nostrocket.hypergolic.dev".equals(packageName);
  }
}
