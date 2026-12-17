package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** App-only resource reads. Native lease guards remain authoritative during fetch and chunk delivery. */
public final class ResourceHttpsRequestOwner {
  public static final int MAX_BYTES = 10 * 1024 * 1024;
  public static final int CHUNK_BYTES = 256 * 1024;
  public interface Active { boolean isActive(); }
  interface Fetcher { byte[] fetch(String url, PublishedHttpsTransport.Cancellation cancellation) throws IOException; }
  public static final class Failure extends IOException {
    private static final long serialVersionUID = 1L;
    public final String code;
    Failure(String code) { super(code); this.code = code; }
  }
  public static final ResourceHttpsRequestOwner INSTANCE = new ResourceHttpsRequestOwner(
      (url, cancelled) -> PublishedHttpsTransport.getResource(url, PublishedHttpsRequestOwner.addressPolicy(), cancelled));
  private static final class Operation {
    final String token, generation;
    final Active lease;
    volatile boolean cancelled;
    byte[] bytes;
    int cursor;
    String feedURL, feedBase;
    Operation(String token, String generation, Active lease) { this.token = token; this.generation = generation; this.lease = lease; }
  }
  private final Object lock = new Object();
  private final Map<String, Operation> operations = new HashMap<>();
  private final Fetcher fetcher;
  private boolean foreground;
  private record Base(String generation, String url, String directory, long saved) {}
  // Scoped to the renderer. Concurrent shows must not consume each other's receipt.
  static final class FeedDirectories {
    private final ArrayDeque<Base> values = new ArrayDeque<>();
    void store(String generation, String url, String directory, long now) {
      values.removeIf(item -> item.generation.equals(generation) && item.url.equals(url));
      if (directory == null) return;
      if (values.size() == 4) values.removeFirst();
      values.addLast(new Base(generation, url, directory, now));
    }
    String take(String generation, String url, long now) {
      values.removeIf(item -> now - item.saved >= 10_000_000_000L);
      for (var entries = values.iterator(); entries.hasNext();) {
        Base item = entries.next();
        if (item.generation.equals(generation) && item.url.equals(url)) {
          entries.remove();
          return item.directory;
        }
      }
      return null;
    }
    void revoke(String generation) { values.removeIf(item -> item.generation.equals(generation)); }
    void clear() { values.clear(); }
  }
  private final FeedDirectories feeds = new FeedDirectories();

  // The listening extension exposes only a conservative public directory, never the
  // redirected filename, credentials, query, fragment or redirect chain.
  static String publicDirectory(String url) {
    if (url == null || url.length() > 1024 || !url.matches("https://[A-Za-z0-9.-]+(?::443)?/[A-Za-z0-9._/-]*") ||
        url.matches("(?i).*(token|secret|private|member|patreon|premium|signed|auth|passkey|access.key|[a-f0-9]{24}|[a-z0-9_-]{35}|/[.]{1,2}(/|$)).*")) return null;
    return url.substring(0, url.lastIndexOf('/') + 1);
  }

  String takeFeedBase(String generation, String url) {
    synchronized (lock) {
      return foreground ? feeds.take(generation, url, System.nanoTime()) : null;
    }
  }
  ResourceHttpsRequestOwner(Fetcher fetcher) { this.fetcher = fetcher; }
  public void setForeground(boolean value) {
    synchronized (lock) { foreground = value; if (!value) revokeAllLocked(); }
  }
  record ReadAuthority(Active lease, Active job) {}
  public int fetch(String id, String token, String generation, String url, Active lease, Active job) throws IOException {
    return fetch(id, token, generation, url, new ReadAuthority(lease, job), false);
  }
  int fetch(String id, String token, String generation, String url, ReadAuthority authority, boolean allowFeedBase) throws IOException {
    Active lease = authority.lease(), job = authority.job();
    if (!validId(id) || token == null || generation == null || lease == null || job == null) throw new Failure("invalid-request");
    final Operation operation = new Operation(token, generation, lease);
    synchronized (lock) {
      pruneLocked();
      if (!foreground || !lease.isActive()) throw new Failure("blocked-by-policy");
      if (operations.size() >= 4) throw new Failure("quota-exceeded");
      if (!NativeTransportTickets.consume(id)) throw new Failure("invalid-request");
      if (allowFeedBase) feeds.store(generation, url, null, 0);
      operations.put(id, operation);
    }
    try {
      PublishedHttpsTransport.Cancellation guard = () -> operation.cancelled || !lease.isActive() || !job.isActive();
      boolean capture = allowFeedBase && publicDirectory(url) != null;
      byte[] body = capture ? PublishedHttpsTransport.getResource(url, PublishedHttpsRequestOwner.addressPolicy(), guard,
          target -> operation.feedBase = publicDirectory(target)) : fetcher.fetch(url, guard);
      if (capture && body != null && body.length <= 2 * 1024 * 1024 &&
          new String(body, 0, Math.min(4096, body.length), java.nio.charset.StandardCharsets.UTF_8)
            .matches("(?s).*<(rss|feed)[ >\\t\\r\\n].*")) operation.feedURL = url;
      synchronized (lock) {
        if (!foreground || operations.get(id) != operation || operation.cancelled || !lease.isActive() || !job.isActive()) throw new Failure("timeout");
        if (body == null || body.length > MAX_BYTES) throw new Failure("too-large");
        operation.bytes = body;
        return body.length;
      }
    } catch (IOException error) {
      cancel(id);
      if (error instanceof Failure) throw error;
      if (error instanceof PublishedHttpsResponseReader.ResourceFailure) throw new Failure(((PublishedHttpsResponseReader.ResourceFailure) error).code);
      if (error instanceof SocketTimeoutException) throw new Failure("timeout");
      if (!lease.isActive() || !job.isActive()) throw new Failure("timeout");
      // Native URL and address policy is independently checked before any connection.
      throw new Failure("network-error");
    }
  }
  /** Exact cursor plus captured lease; chunks cannot be reordered, replayed or borrowed by another request. */
  public byte[] read(String id, String token, int offset) throws IOException {
    synchronized (lock) {
      pruneLocked();
      Operation operation = operations.get(id);
      if (!foreground || operation == null || !operation.token.equals(token) || operation.cancelled ||
          !operation.lease.isActive()) throw new Failure("blocked-by-policy");
      if (operation.bytes == null || offset != operation.cursor || offset < 0 || offset >= operation.bytes.length) throw new Failure("invalid-request");
      int end = Math.min(operation.bytes.length, offset + CHUNK_BYTES);
      byte[] chunk = Arrays.copyOfRange(operation.bytes, offset, end);
      operation.cursor = end;
      if (end == operation.bytes.length) {
        if (operation.feedURL != null) feeds.store(operation.generation, operation.feedURL, operation.feedBase, System.nanoTime());
        operations.remove(id); operation.bytes = null;
      }
      return chunk;
    }
  }
  public void cancel(String id) {
    if (!validId(id)) return;
    synchronized (lock) {
      NativeTransportTickets.consume(id);
      Operation operation = operations.remove(id);
      if (operation != null) { operation.cancelled = true; operation.bytes = null; }
    }
  }
  public void revokeGeneration(String generation) {
    synchronized (lock) {
      feeds.revoke(generation);
      operations.entrySet().removeIf(entry -> {
        Operation value = entry.getValue();
        if (!value.generation.equals(generation)) return false;
        value.cancelled = true; value.bytes = null; return true;
      });
    }
  }
  public void revokeAll() { synchronized (lock) { revokeAllLocked(); } }
  private void revokeAllLocked() {
    for (Operation operation : operations.values()) { operation.cancelled = true; operation.bytes = null; }
    feeds.clear();
    operations.clear();
  }
  private void pruneLocked() {
    operations.entrySet().removeIf(entry -> {
      Operation value = entry.getValue();
      if (value.lease.isActive()) return false;
      value.cancelled = true; value.bytes = null; return true;
    });
  }
  private static boolean validId(String id) {
    if (id == null || !id.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")) return false;
    try { return UUID.fromString(id).toString().equals(id); } catch (IllegalArgumentException invalid) { return false; }
  }
}
