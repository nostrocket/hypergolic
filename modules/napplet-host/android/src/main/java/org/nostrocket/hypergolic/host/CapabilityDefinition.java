package org.nostrocket.hypergolic.host;

import java.util.Map;
import java.util.Set;

/** Generated from config/capabilities.json by scripts/generate-capabilities.mjs. Do not edit. */
final class CapabilityDefinition {
  record Profile(Set<String> values, Set<String> allOf, Set<String> anyOf, Set<String> fixtures) { }

  static final Set<String> DOMAINS = Set.of(
      "identity", "storage", "theme", "relay", "resource", "upload", "link", "intent", "inc", "notify",
      "config", "outbox", "keys", "media", "common", "cvm", "lists", "fs", "gamepad", "neighbor", "count",
      "catalog", "system");
  static final Map<String, Set<String>> REQUIRED_DOMAINS = Map.ofEntries(
      Map.entry("lists", Set.of("relay")));
  static final Map<String, String> REQUIRED_PROFILES = Map.ofEntries(
      Map.entry("cvm", "cvmProfile"));
  static final Map<String, Profile> PROFILES = Map.ofEntries(
      Map.entry("dataAccessProfile", new Profile(
          Set.of("reviewed-data-v1"),
          Set.of(), Set.of("identity", "lists", "outbox", "relay"), Set.of("published"))),
      Map.entry("commonProfile", new Profile(
          Set.of("social-v1"),
          Set.of("common", "identity"), Set.of("outbox", "relay"), Set.of("published"))),
      Map.entry("cvmProfile", new Profile(
          Set.of("free-foreground-v1", "directory-free-v2"),
          Set.of("cvm"), Set.of(), Set.of("published"))),
      Map.entry("mediaProfile", new Profile(
          Set.of("finite-live-mp3-v1", "owners-foreground-v1", "owners-progressive-audio-v1", "owners-background-audio-v1"),
          Set.of("media"), Set.of(), Set.of("published"))),
      Map.entry("fsProfile", new Profile(
          Set.of("documents-tree-v1"),
          Set.of("fs"), Set.of(), Set.of("published"))),
      Map.entry("resourceProfile", new Profile(
          Set.of("hashtree-read-v1"),
          Set.of("resource"), Set.of(), Set.of("published", "resource-lab"))));
  static final Map<String, Set<String>> FIXTURES = Map.ofEntries(
      Map.entry("napplet-discovery", Set.of("relay", "resource", "theme", "link", "lists")),
      Map.entry("nap-support", Set.of("link", "theme")),
      Map.entry("keyboard-lab", Set.of("keys")),
      Map.entry("catalog-lab", Set.of("catalog", "intent")),
      Map.entry("system-lab", Set.of("storage", "system")),
      Map.entry("close-lab", Set.of("theme")),
      Map.entry("ux-lab", Set.of("theme")),
      Map.entry("state-lab", Set.of("identity", "storage", "theme")),
      Map.entry("state-lab-peer", Set.of("identity", "storage", "theme")),
      Map.entry("state-lab-v1", Set.of("identity", "storage", "theme")),
      Map.entry("state-lab-peer-v1", Set.of("identity", "storage", "theme")),
      Map.entry("approval-lab", Set.of("identity", "relay", "theme")),
      Map.entry("approval-lab-v1", Set.of("identity", "relay", "theme")),
      Map.entry("approval-lab-v2", Set.of("identity", "relay", "theme")),
      Map.entry("approval-lab-v3", Set.of("identity", "relay", "theme")),
      Map.entry("upload-lab", Set.of("upload", "theme")),
      Map.entry("upload-queue-lab", Set.of("upload", "theme")),
      Map.entry("resource-lab", Set.of("resource", "link", "theme")),
      Map.entry("resource-lab-v1", Set.of("resource", "link", "theme")),
      Map.entry("routing-lab", Set.of("intent", "inc", "notify", "config", "theme")),
      Map.entry("routing-lab-peer", Set.of("intent", "inc", "notify", "config", "theme")),
      Map.entry("routing-lab-v1", Set.of("intent", "inc", "notify", "config", "theme")),
      Map.entry("routing-lab-peer-v1", Set.of("intent", "inc", "notify", "config", "theme")),
      Map.entry("feed-lab", Set.of("identity", "outbox", "relay", "theme")),
      Map.entry("feed-lab-v1", Set.of("identity", "outbox", "relay", "theme")),
      Map.entry("feed-lab-v2", Set.of("identity", "outbox", "relay", "theme")));

  static final int CONFIGURATION_BYTES = 8192;
  static final int MESSAGE_BYTES = 2097152;
  static final int SESSION_REQUESTS = 1024;
  static final int OPEN_SESSIONS = 64;
  static final int ACTIVE_REQUESTS = 8;
  static final int ACTIVE_REQUESTS_PER_SESSION = 4;
  static final int ACTIVE_REQUESTS_FOR_FOCUSED = 2;
  static final int WAITING_REQUESTS = 16;
  static final int WAITING_REQUESTS_PER_SESSION = 8;
  static final int WAITING_REQUESTS_FOR_FOCUSED = 4;
  static final int REQUEST_SECONDS = 25;
  static final int USER_SELECTION_SECONDS = 120;
  static final int NEIGHBOR_RESOURCE_SECONDS = 310;

  private CapabilityDefinition() { }
}
