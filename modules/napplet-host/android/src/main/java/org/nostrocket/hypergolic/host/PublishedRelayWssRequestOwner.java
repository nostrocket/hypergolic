package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.nostrocket.hypergolic.host.PublishedRelayResponseClassifier.ResponseProfile;

/** Process-scoped owner for trusted-shell initial relay lookups. */
public final class PublishedRelayWssRequestOwner {
  private static final int MAX_CONCURRENT = 4;
  private static final PublishedHttpsTransport.AddressPolicy POLICY = PublishedHttpsRequestOwner.addressPolicy();
  public static final PublishedRelayWssRequestOwner INSTANCE = new PublishedRelayWssRequestOwner();

  interface Query { List<String> run(String url, String request, String subscriptionId, ResponseProfile profile,
      PublishedHttpsTransport.Cancellation cancellation) throws IOException; }
  public interface JobState { boolean isActive(); }

  private final Object lock = new Object();
  private final Map<String, Operation> active = new HashMap<>();
  private final Query query;
  private volatile boolean foreground;

  public PublishedRelayWssRequestOwner() { this((url, request, subscriptionId, profile, cancellation) ->
      PublishedRelayWssQuery.query(url, request, POLICY, cancellation,
          new PublishedRelayResponseClassifier(subscriptionId, profile))); }
  PublishedRelayWssRequestOwner(Query query) {
    if (query == null) throw new IllegalArgumentException("Missing relay query");
    this.query = query;
  }

  public void setForeground(boolean value) {
    synchronized (lock) {
      foreground = value;
      if (!value) cancelActiveLocked();
    }
  }

  public List<String> query(String operationId, String url, String request, String subscriptionId, JobState job)
      throws IOException {
    return query(operationId, url, request, subscriptionId, ResponseProfile.STANDARD, PublishedRelayWssQuery.TOTAL_TIMEOUT_MS, job, null);
  }

  public Map<String, Object> queryMeasured(String operationId, String url, String request, String subscriptionId, JobState job)
      throws IOException {
    PublishedRelayWssQuery.Timings timings = new PublishedRelayWssQuery.Timings();
    List<String> frames = query(operationId, url, request, subscriptionId, ResponseProfile.STANDARD,
        PublishedRelayWssQuery.TOTAL_TIMEOUT_MS, job, timings);
    Map<String, Object> result = new HashMap<>();
    result.put("frames", frames);
    result.put("connectedMs", timings.connectedMs);
    if (timings.firstEventMs >= 0) result.put("firstEventMs", timings.firstEventMs);
    result.put("eoseMs", timings.eoseMs);
    return result;
  }

  List<String> queryOutbox(String operationId, String url, String request, String subscriptionId, int timeoutMs, JobState job)
      throws IOException {
    if (!isJobActive(job)) throw new IOException("Inactive Outbox query");
    return query(operationId, url, request, subscriptionId, ResponseProfile.OUTBOX, timeoutMs, job, null);
  }

  List<String> count(String operationId, String url, String request, String subscriptionId, JobState job)
      throws IOException {
    return query(operationId, url, request, subscriptionId, ResponseProfile.COUNT, PublishedRelayWssQuery.TOTAL_TIMEOUT_MS, job, null);
  }

  private List<String> query(String operationId, String url, String request, String subscriptionId,
      ResponseProfile profile, int timeoutMs, JobState job, PublishedRelayWssQuery.Timings timings) throws IOException {
    if (timeoutMs < 1 || timeoutMs > PublishedRelayWssQuery.TOTAL_TIMEOUT_MS) throw new IOException("Invalid relay deadline");
    if (!isCanonicalUuid(operationId)) throw new IOException("Invalid relay operation id");
    if (subscriptionId == null || !subscriptionId.matches("[A-Za-z0-9_-]{1,64}")) {
      throw new IOException("Invalid relay subscription id");
    }
    PublishedRelayResponseClassifier.validateRequest(request, subscriptionId, profile);
    // The app generates this correlation id only for a scoped own-kind-3 read.
    if (profile != ResponseProfile.COUNT && subscriptionId.matches("follow_[0-9a-f]{32}")) profile = ResponseProfile.FOLLOW;
    Operation operation = new Operation();
    synchronized (lock) {
      if (!foreground) throw new IOException("Published relay transport is inactive");
      if (active.size() >= MAX_CONCURRENT) throw new IOException("Too many published relay requests");
      if (!NativeTransportTickets.consume(operationId)) throw new IOException("Invalid or used operation id");
      active.put(operationId, operation);
    }
    try {
      List<String> result = query.run(url, request, subscriptionId, profile, new PublishedRelayWssQuery.TimedRead() {
        @Override public int timeoutMs() { return timeoutMs; }
        @Override public PublishedRelayWssQuery.Timings timings() { return timings; }
        @Override public boolean isCancelled() { return operation.cancelled || !foreground || !isJobActive(job); }
      });
      ensureLive(operationId, operation, job);
      if (result == null || result.isEmpty() || result.size() > profile.frames) {
        throw new IOException("Invalid published relay result");
      }
      return Collections.unmodifiableList(result);
    } finally {
      synchronized (lock) { active.remove(operationId, operation); }
    }
  }

  public boolean cancel(String operationId) {
    if (!isCanonicalUuid(operationId)) return false;
    synchronized (lock) {
      Operation operation = active.get(operationId);
      if (operation != null) { operation.cancelled = true; return true; }
      return NativeTransportTickets.consume(operationId);
    }
  }

  public void revokeAll() { synchronized (lock) { cancelActiveLocked(); } }

  public static boolean isCanonicalUuid(String value) {
    if (value == null || value.length() != 36) return false;
    try { return UUID.fromString(value).toString().equals(value); }
    catch (IllegalArgumentException ignored) { return false; }
  }

  private void ensureLive(String id, Operation operation, JobState job) throws IOException {
    synchronized (lock) {
      if (!foreground || active.get(id) != operation || operation.cancelled || !isJobActive(job)) {
        throw new IOException("Published relay result was revoked");
      }
    }
  }
  private static boolean isJobActive(JobState job) {
    if (job == null) return false;
    try { return job.isActive(); } catch (RuntimeException unavailable) { return false; }
  }
  private void cancelActiveLocked() { for (Operation operation : active.values()) operation.cancelled = true; }
  private static final class Operation { volatile boolean cancelled; }
}
