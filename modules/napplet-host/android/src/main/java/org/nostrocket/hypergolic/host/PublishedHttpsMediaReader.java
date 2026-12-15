package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.net.InetAddress;
import javax.net.ssl.HttpsURLConnection;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.AddressPolicy;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.BoundTransfer;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.HostResolver;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.ReadProfile;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.RoutedReader;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.DNS;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.defaultSocketFactory;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.fetchWithTransport;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.HeaderBlock;
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.TransferIdle;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.Cancellation;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.Deadline;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.RequestCancelled;
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.ResourceRedirect;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.parseHeaders;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.parseLength;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.readExact;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.readHeaders;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.status;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.uniqueHeader;

/** Reads bounded HTTP responses for one finite media representation. */
final class PublishedHttpsMediaReader {
  private PublishedHttpsMediaReader() {}

  // Changing between sequential and ranged reads must not grant another
  // redirect chain. The new connection still checks DNS and TLS.
  static <T> RoutedReader<T> routed(boolean resolved, RoutedReader<T> reader) {
    if (!resolved) return reader;
    return (input, abort, destination) -> {
      try { return reader.read(input, abort, destination); }
      catch (ResourceRedirect redirect) { throw new IOException("Resolved Media destination redirected"); }
    };
  }

  static <T> T getMedia(String rawUrl, AddressPolicy policy, Cancellation cancellation, Deadline deadline,
      int idleMs, RoutedReader<T> reader) throws IOException {
    TransferIdle idle = new TransferIdle(idleMs);
    Cancellation active = () -> idle.expired() || (cancellation != null && cancellation.isCancelled());
    HostResolver resolver = cancellation instanceof BoundTransfer bound ? bound : InetAddress::getAllByName;
    return fetchWithTransport(rawUrl, policy, active, resolver, DNS,
        defaultSocketFactory(), HttpsURLConnection.getDefaultHostnameVerifier(), ReadProfile.RESOURCE,
        deadline, idleMs, idle, "",
        (input, abort, destination) -> reader.read(new java.io.BufferedInputStream(input), abort, destination));
  }
  static MediaHttpRange.Response getMediaRange(String rawUrl, AddressPolicy policy, Cancellation cancellation,
      MediaHttpRange range, MediaHttpRange.Response representation, boolean resolved) throws IOException {
    return getMediaRange(rawUrl, policy, cancellation, range, representation, resolved, null);
  }

  static MediaHttpRange.Response getMediaRange(String rawUrl, AddressPolicy policy, Cancellation cancellation,
      MediaHttpRange range, MediaHttpRange.Response representation, boolean resolved,
      java.util.function.Consumer<MediaHttpRange.Response> onPrefix) throws IOException {
    var active = new PublishedHttpsMediaReader.RangeGuard(cancellation, representation != null);
    // Resume at the already validated destination instead of replaying every redirect
    // for the movie index and subsequent windows. DNS and TLS are checked on every read.
    String target = representation != null ? representation.effectiveUrl() : rawUrl;
    try {
      return fetchWithTransport(target, policy, active, InetAddress::getAllByName, DNS,
          defaultSocketFactory(), HttpsURLConnection.getDefaultHostnameVerifier(), ReadProfile.RESOURCE,
          active.deadline, active.idleMs, active.idle, range.header(representation),
          // Avoid one socket timeout update and TLS call per header byte.
          routed(resolved, (input, abort, url) ->
              PublishedHttpsMediaReader.readMediaRange(new java.io.BufferedInputStream(input),
                  range, representation, abort::isCancelled, url, onPrefix)));
    } catch (IOException failure) {
      throw active.failure(failure);
    }
  }

  // The abort monitor can close a stalled TLS socket before read() throws
  // SocketTimeoutException. Remember which signal actually triggered the abort.
  static final class RangeGuard implements Cancellation {
    private final Cancellation owner;
    final TransferIdle idle;
    final Deadline deadline;
    final int idleMs;
    private volatile boolean timedOut;

    RangeGuard(Cancellation owner, boolean conditional) {
      this(owner, conditional, System::nanoTime);
    }

    RangeGuard(Cancellation owner, boolean conditional, java.util.function.LongSupplier clock) {
      idleMs = 10_000;
      idle = new TransferIdle(idleMs, clock);
      deadline = Deadline.afterMillis(conditional ? 15_000 : 10_000);
      this.owner = owner;
    }

    @Override public boolean isCancelled() {
      if (owner != null && owner.isCancelled()) return true;
      if (idle.expired() || deadline.expired()) timedOut = true;
      return timedOut;
    }

    IOException failure(IOException cause) throws IOException {
      PublishedHttpsTransport.checkCancellation(owner);
      if (!timedOut) return cause;
      // A concurrent timeout must never reclassify a rejected response.
      if (!(cause instanceof RequestCancelled || cause instanceof java.net.SocketException ||
          cause.getClass() == javax.net.ssl.SSLException.class)) return cause;
      var timeout = new SocketTimeoutException("Media range timed out");
      timeout.initCause(cause);
      return timeout;
    }
  }

  // Discard the whole response before reading its body if this MP3 origin can
  // support validated random reads. The range reader checks the destination again.
  static final class SeekableCandidate extends IOException {
    private static final long serialVersionUID = 1L;
    final String destination;
    SeekableCandidate(String destination) { this.destination = destination; }
  }

  static int readMediaLength(InputStream input, int maxBytes, String mp3Destination) throws IOException {
    HeaderBlock block = readHeaders(input, PublishedHttpsTransport.MAX_RESPONSE_HEADER_BYTES);
    if (!block.text.startsWith("HTTP/1.1 ")) throw new IOException("Invalid Media response version");
    for (int i = 0; i < block.text.length(); i++) {
      char c = block.text.charAt(i);
      if (c != '\r' && c != '\n' && (c < 32 || c > 126)) throw new IOException("Invalid Media response head");
    }
    String[] lines = block.text.split("\r\n", -1);
    int status = status(lines);
    Map<String, List<String>> headers = parseHeaders(lines);
    String location = uniqueHeader(headers, "location");
    String encoding = uniqueHeader(headers, "content-encoding");
    String connection = uniqueHeader(headers, "connection");
    String rawLength = uniqueHeader(headers, "content-length");
    String transfer = uniqueHeader(headers, "transfer-encoding");
    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
      if (location == null || location.isEmpty() || location.length() > 8192) throw new IOException("Invalid Media redirect");
      throw new ResourceRedirect(location);
    }
    if (status != 200 || location != null || rawLength == null || transfer != null ||
        headers.containsKey("content-range") || encoding != null && !encoding.equalsIgnoreCase("identity") ||
        !mediaConnectionCloses(connection)) {
      throw new IOException("Invalid Media response framing");
    }
    long length = parseLength(rawLength);
    if (length < 1 || length > maxBytes) throw new IOException("Invalid Media body length");
    if (mp3Destination != null && !"none".equalsIgnoreCase(uniqueHeader(headers, "accept-ranges"))) {
      String tag = uniqueHeader(headers, "etag");
      if (MediaHttpRange.strongTag(tag) || MediaHttpRange.strongDate(tag,
          uniqueHeader(headers, "last-modified"), uniqueHeader(headers, "date")) != null) {
        throw new SeekableCandidate(mp3Destination);
      }
    }
    return (int)length;
  }

  /** One bounded byte range in a finite audio representation. */
  static final class MediaHttpRange {
    static final class Unavailable extends IOException {
      private static final long serialVersionUID = 1L;
      final String destination;
      Unavailable(String destination) {
        super("Origin requires a sequential Media download");
        this.destination = destination;
      }
    }
    static final int WINDOW = 256 * 1024;
    static final int M4A_PREFIX = 4 * WINDOW;

    static MediaHttpRange initial(String format) {
      return new MediaHttpRange(0, "m4a".equals(format) ? M4A_PREFIX : WINDOW);
    }
    static final int MAX_TAIL = 2 * 1024 * 1024;
    static final long MAX_LENGTH = 256L * 1024 * 1024;
    static final long MAX_TRANSFER = 2 * MAX_LENGTH;
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes ([0-9]{1,10})-([0-9]{1,10})/([0-9]{1,10})");
    private static final Pattern STRONG_ETAG = Pattern.compile("\"[!#-~]{1,126}\"");
    private static final Pattern UNQUOTED_TOKEN = Pattern.compile("[A-Za-z0-9._-]{1,126}");
    final long start;
    final long end;

    MediaHttpRange(long start) {
      this(start, WINDOW);
    }

    MediaHttpRange(long start, int length) {
      this(start, length, false);
    }

    static MediaHttpRange coalescedM4a(int length) {
      if (length <= M4A_PREFIX) throw new IllegalArgumentException("Invalid coalesced M4A range");
      return new MediaHttpRange(0, length, true);
    }

    private MediaHttpRange(long start, int length, boolean coalesced) {
      if (start < 0 || start >= MAX_LENGTH || length < 1 || length > MAX_TAIL ||
          start == 0 && length > WINDOW && length != M4A_PREFIX && !coalesced) {
        throw new IllegalArgumentException("Invalid Media range");
      }
      this.start = start;
      this.end = Math.min(start + length, MAX_LENGTH) - 1;
    }

    String header(Response previous) {
      String range = "Range: bytes=" + start + "-" + end + "\r\n";
      if (previous == null || previous.modified() == null) return range;
      return range + "If-Range: " + previous.modified() + "\r\n";
    }

    record ContentRange(long start, long end, long total) {
      static ContentRange parse(String value) throws IOException {
        Matcher match = CONTENT_RANGE.matcher(value == null ? "" : value);
        if (!match.matches()) throw new IOException("Invalid Media Content-Range");
        long start = Long.parseLong(match.group(1));
        long end = Long.parseLong(match.group(2));
        long total = Long.parseLong(match.group(3));
        if (start > end || end >= total || total > MAX_LENGTH) throw new IOException("Invalid Media range bounds");
        return new ContentRange(start, end, total);
      }
    }

    long validateLength(String contentRange, long length) throws IOException {
      ContentRange value = ContentRange.parse(contentRange);
      if (value.start != start || value.end != Math.min(end, value.total - 1) || length != value.end - value.start + 1) {
        throw new IOException("Unexpected Media range length");
      }
      return value.total;
    }

    record Response(long total, String tag, byte[] bytes, String modified, String effectiveUrl) {}

    static boolean strongTag(String tag) {
      return tag != null && STRONG_ETAG.matcher(tag).matches();
    }

    // RFC 9110 §§8.8.2.2 and 13.1.5. Allow a conservative clock margin and
    // never interpret a weak or unsupported quoted entity-tag as a missing tag.
    static String strongDate(String tag, String modified, String date) {
      if (tag != null && !UNQUOTED_TOKEN.matcher(tag).matches()) return null;
      if (modified == null || date == null || modified.length() != 29 || date.length() != 29) return null;
      SimpleDateFormat imf = new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US);
      imf.setTimeZone(TimeZone.getTimeZone("GMT"));
      imf.setLenient(false);
      try {
        Date last = imf.parse(modified);
        Date sent = imf.parse(date);
        if (last.getTime() >= 0 && sent.getTime() - last.getTime() >= 60_000 &&
            modified.equals(imf.format(last)) && date.equals(imf.format(sent))) return modified;
      } catch (ParseException invalid) { /* No usable validator. */ }
      return null;
    }
  }

  static MediaHttpRange.Response readMediaRange(InputStream input, MediaHttpRange range,
      MediaHttpRange.Response representation, PublishedHttpsTransport.Cancellation cancellation,
      String effectiveUrl) throws IOException {
    return readMediaRange(input, range, representation, cancellation, effectiveUrl, null);
  }

  static MediaHttpRange.Response readMediaRange(InputStream input, MediaHttpRange range,
      MediaHttpRange.Response representation, PublishedHttpsTransport.Cancellation cancellation,
      String effectiveUrl, java.util.function.Consumer<MediaHttpRange.Response> onPrefix) throws IOException {
    boolean conditional = representation != null;
    if (conditional && !representation.effectiveUrl().equals(effectiveUrl)) throw new IOException("Media range URL changed");
    HeaderBlock block = readHeaders(input, PublishedHttpsTransport.MAX_RESPONSE_HEADER_BYTES);
    if (!block.text.startsWith("HTTP/1.1 ")) throw new IOException("Invalid Media response version");
    String[] lines = block.text.split("\r\n", -1);
    int status = status(lines);
    Map<String, List<String>> headers = parseHeaders(lines);
    String location = uniqueHeader(headers, "location");
    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
      if (conditional) throw new IOException("Conditional Media range redirected");
      if (location == null || location.isEmpty() || location.length() > 8192) throw new IOException("Invalid Media redirect");
      throw new ResourceRedirect(location);
    }
    String encoding = uniqueHeader(headers, "content-encoding");
    String connection = uniqueHeader(headers, "connection");
    String rawLength = uniqueHeader(headers, "content-length");
    String tag = uniqueHeader(headers, "etag");
    if (location != null || rawLength == null || headers.containsKey("transfer-encoding") ||
        encoding != null && !encoding.equalsIgnoreCase("identity") || !mediaConnectionCloses(connection)) {
      throw new IOException("Invalid Media range response framing");
    }
    long length = parseLength(rawLength);
    if (status == 200 && representation == null && range.start == 0 && !headers.containsKey("content-range") &&
        length > 0 && length <= MediaHttpRange.MAX_LENGTH) throw new MediaHttpRange.Unavailable(effectiveUrl);
    if (status != 206) throw new IOException("Origin does not offer bounded Media ranges");
    long total = range.validateLength(uniqueHeader(headers, "content-range"), length);
    String lastModified = uniqueHeader(headers, "last-modified");
    String date = uniqueHeader(headers, "date");
    boolean strongTag = MediaHttpRange.strongTag(tag);
    String modified = strongTag ? null : MediaHttpRange.strongDate(tag, lastModified, date);
    if (representation != null && (representation.total() != total || !Objects.equals(representation.tag(), tag) ||
        !Objects.equals(representation.modified(), modified))) {
      throw new IOException("Media representation changed during playback");
    }
    // A hint for one concurrent conditional read. Never expose the prefix
    // to the decoder until both exact response lengths and EOF are checked.
    if (onPrefix != null && representation == null && range.start == 0 &&
        (strongTag || modified != null) && length == MediaHttpRange.M4A_PREFIX && total >= 4 * length) {
      byte[] prefix = readExact(input, 64, cancellation);
      if (largeLeadingIndex(prefix)) {
        onPrefix.accept(new MediaHttpRange.Response(total, tag, prefix, modified, effectiveUrl));
      }
      input = new java.io.SequenceInputStream(new java.io.ByteArrayInputStream(prefix), input);
    }
    byte[] bytes = readExact(input, (int)length, cancellation);
    if (input.read() != -1) throw new IOException("Trailing Media range bytes");
    if (!strongTag && (modified == null || (representation == null && range.start != 0))) {
      if (range.start == 0 && representation == null) throw new MediaHttpRange.Unavailable(effectiveUrl);
      throw new IOException("Media range requires a strong validator");
    }
    return new MediaHttpRange.Response(total, tag, bytes, modified, effectiveUrl);
  }

  static boolean largeLeadingIndex(byte[] prefix) {
    if (prefix.length < 16 || java.nio.ByteBuffer.wrap(prefix).getInt(4) != 0x66747970) return false;
    var boxes = java.nio.ByteBuffer.wrap(prefix);
    int offset = boxes.getInt(0);
    if (offset < 8 || offset > prefix.length - 8 || boxes.getInt(offset + 4) != 0x6d6f6f76) return false;
    int size = boxes.getInt(offset);
    return size > 2 * MediaHttpRange.WINDOW && size <= MediaHttpRange.M4A_PREFIX - offset;
  }

  static boolean mediaConnectionCloses(String value) {
    if (value == null) return true;
    boolean close = false;
    for (String token : value.split(",", -1)) {
      String normalized = token.trim();
      if (normalized.equalsIgnoreCase("close")) close = true;
      else if (!normalized.equalsIgnoreCase("upgrade")) return false;
    }
    return close;
  }
}
