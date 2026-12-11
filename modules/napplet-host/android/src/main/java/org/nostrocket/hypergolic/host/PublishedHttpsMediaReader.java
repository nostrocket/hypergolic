package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.HeaderBlock;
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

  static int readMediaLength(InputStream input, int maxBytes) throws IOException {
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
    return (int)length;
  }

  /** One bounded byte range in a finite audio representation. */
  static final class MediaHttpRange {
    static final class Unavailable extends IOException {
      private static final long serialVersionUID = 1L;
      Unavailable() { super("Origin requires a sequential Media download"); }
    }
    static final int WINDOW = 256 * 1024;
    static final long MAX_LENGTH = 256L * 1024 * 1024;
    static final long MAX_TRANSFER = 2 * MAX_LENGTH;
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes ([0-9]{1,10})-([0-9]{1,10})/([0-9]{1,10})");
    private static final Pattern STRONG_ETAG = Pattern.compile("\"[!#-~]{1,126}\"");
    final long start;
    final long end;

    MediaHttpRange(long start) {
      if (start < 0 || start >= MAX_LENGTH) throw new IllegalArgumentException("Invalid Media range");
      this.start = start;
      this.end = Math.min(start + WINDOW, MAX_LENGTH) - 1;
    }

    String header() { return "Range: bytes=" + start + "-" + end + "\r\n"; }

    long validateLength(String contentRange, long length) throws IOException {
      Matcher match = CONTENT_RANGE.matcher(contentRange == null ? "" : contentRange);
      if (!match.matches()) throw new IOException("Invalid Media Content-Range");
      long start = Long.parseLong(match.group(1));
      long end = Long.parseLong(match.group(2));
      long total = Long.parseLong(match.group(3));
      if (start != this.start || total <= start || total > MAX_LENGTH || end != Math.min(this.end, total - 1) || length != end - start + 1) {
        throw new IOException("Unexpected Media range length");
      }
      return total;
    }

    record Response(long total, String tag, byte[] bytes) {}
  }

  static MediaHttpRange.Response readMediaRange(InputStream input, MediaHttpRange range,
      MediaHttpRange.Response representation, PublishedHttpsTransport.Cancellation cancellation) throws IOException {
    HeaderBlock block = readHeaders(input, PublishedHttpsTransport.MAX_RESPONSE_HEADER_BYTES);
    if (!block.text.startsWith("HTTP/1.1 ")) throw new IOException("Invalid Media response version");
    String[] lines = block.text.split("\r\n", -1);
    int status = status(lines);
    Map<String, List<String>> headers = parseHeaders(lines);
    String location = uniqueHeader(headers, "location");
    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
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
        length > 0 && length <= MediaHttpRange.MAX_LENGTH) throw new MediaHttpRange.Unavailable();
    if (status != 206) throw new IOException("Origin does not offer bounded Media ranges");
    long total = range.validateLength(uniqueHeader(headers, "content-range"), length);
    if (representation != null && (representation.total() != total || !representation.tag().equals(tag))) {
      throw new IOException("Media representation changed during playback");
    }
    byte[] bytes = readExact(input, (int)length, cancellation);
    if (input.read() != -1) throw new IOException("Trailing Media range bytes");
    if (tag == null || !MediaHttpRange.STRONG_ETAG.matcher(tag).matches()) {
      if (range.start == 0 && representation == null) throw new MediaHttpRange.Unavailable();
      throw new IOException("Media range requires a strong ETag");
    }
    return new MediaHttpRange.Response(total, tag, bytes);
  }

  private static boolean mediaConnectionCloses(String value) {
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
