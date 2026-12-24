package org.nostrocket.hypergolic.host;

import java.util.Collection;
import java.util.HashSet;
import java.util.Set;

/** Small host-side binding rules shared by the Android parser and its JVM proof. */
final class PublishedCapabilityBinding {
  private PublishedCapabilityBinding() { }

  static boolean validDomains(Collection<String> domains) {
    return domains != null && new HashSet<>(domains).size() == domains.size() &&
        domains.stream().allMatch(domain -> CapabilityDefinition.DOMAINS.contains(domain) &&
            domains.containsAll(CapabilityDefinition.REQUIRED_DOMAINS.getOrDefault(domain, Set.of())));
  }

  /** A profile is never accepted on its own. Its fixture and grants must allow it. */
  static boolean validProfile(String name, String value, String fixture, Collection<String> domains) {
    CapabilityDefinition.Profile profile = CapabilityDefinition.PROFILES.get(name);
    return profile != null && profile.values().contains(value) && profile.fixtures().contains(fixture) &&
        domains.containsAll(profile.allOf()) &&
        (profile.anyOf().isEmpty() || domains.stream().anyMatch(profile.anyOf()::contains));
  }

  /** Some grants are only meaningful with the profile that the person reviewed. */
  static boolean hasRequiredProfiles(Collection<String> domains, Collection<String> profiles) {
    return CapabilityDefinition.REQUIRED_PROFILES.entrySet().stream()
        .allMatch(rule -> !domains.contains(rule.getKey()) || profiles.contains(rule.getValue()));
  }

  static boolean matches(String fixture, String configSession, String configPublisher,
      String configAppId, String configVersion, String claimSession, String claimPublisher,
      String claimAppId, String claimVersion) {
    return "published".equals(fixture) && equal(configSession, claimSession) &&
        equal(configPublisher, claimPublisher) && equal(configAppId, claimAppId) &&
        equal(configVersion, claimVersion);
  }

  private static boolean equal(String left, String right) {
    return left != null && right != null && left.equals(right);
  }
}
