package org.nostrocket.hypergolic.host;

import java.io.ByteArrayInputStream;
import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange;
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.RangeGuard;
import org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.HeaderBlock;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.AddressPolicy;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.Cancellation;
import org.nostrocket.hypergolic.host.PublishedHttpsTransport.ReadProfile;
import static org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.getMediaRange;
import static org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.mediaConnectionCloses;
import static org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.readMediaRange;
import static org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.routed;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.parseHeaders;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.parseLength;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.readExact;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.readHeaders;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.status;
import static org.nostrocket.hypergolic.host.PublishedHttpsResponseReader.uniqueHeader;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.DNS;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.defaultSocketFactory;
import static org.nostrocket.hypergolic.host.PublishedHttpsTransport.fetchWithTransport;

/** Retrieves a bounded M4A prefix and suffix from one approved HTTPS response. */
final class M4aStartupRanges {
  private M4aStartupRanges() {}

  record AudioStart(MediaHttpRange.Response prefix, MediaHttpRange.Response tail) {}
  private static final int M4A_WINDOW = MediaHttpRange.M4A_PREFIX;
  static final String M4A_RANGE_HEADER = "Range: bytes=0-" + (M4A_WINDOW - 1) + ",-" + M4A_WINDOW + "\r\n";

  static AudioStart open(String rawUrl, AddressPolicy policy, Cancellation cancellation, boolean resolved,
      Consumer<MediaHttpRange.Response> onPrefix) throws IOException {
    var active = new RangeGuard(cancellation, true);
    try {
      return fetchWithTransport(rawUrl, policy, active, InetAddress::getAllByName, DNS,
          defaultSocketFactory(), HttpsURLConnection.getDefaultHostnameVerifier(), ReadProfile.RESOURCE,
          active.deadline, active.idleMs, active.idle, M4A_RANGE_HEADER,
          routed(resolved, (input, abort, url) ->
              readResponse(new BufferedInputStream(input), abort::isCancelled, url, onPrefix)));
    } catch (PairRejected unsupported) {
      PublishedHttpsTransport.checkCancellation(cancellation);
      // The final endpoint gets one ordinary range attempt with no additional redirects.
      return new AudioStart(getMediaRange(unsupported.destination, policy, cancellation,
          MediaHttpRange.initial("m4a"), null, true, onPrefix), null);
    } catch (IOException failure) {
      throw active.failure(failure);
    }
  }

  static final class PairRejected extends IOException {
    private static final long serialVersionUID = 1L;
    final String destination;
    PairRejected(String destination) { super("Origin requires a single Media range"); this.destination = destination; }
  }

  // RFC 9110 §§14.6 and 15.3.7.2. Media admits only the bounded binary profile below.
  private static final Pattern BOUNDARY = Pattern.compile(
      "(?i:multipart/byteranges)[ \\t]*;[ \\t]*(?i:boundary)[ \\t]*=[ \\t]*(?:\"([A-Za-z0-9._+:/?=,'()-]{1,70})\"|([A-Za-z0-9._-]{1,70}))");
  private static final int MULTIPART_OVERHEAD = 8192;
  private static final int PART_HEADER_LIMIT = 2048;

  static AudioStart readResponse(InputStream input, Cancellation cancellation, String effectiveUrl,
      Consumer<MediaHttpRange.Response> onPrefix) throws IOException {
    HeaderBlock block = readHeaders(input, PublishedHttpsTransport.MAX_RESPONSE_HEADER_BYTES);
    if (!block.text.startsWith("HTTP/1.1 ")) throw new IOException("Invalid Media response version");
    String[] lines = block.text.split("\r\n", -1);
    int code = status(lines);
    Map<String, List<String>> headers = parseHeaders(lines);
    if ((code == 400 || code == 416) && uniqueHeader(headers, "location") == null) throw new PairRejected(effectiveUrl);
    String type = uniqueHeader(headers, "content-type");
    if (code == 206 && type != null && type.toLowerCase(Locale.ROOT).startsWith("multipart/byteranges")) {
      return readM4aParts(input, headers, type, cancellation, effectiveUrl);
    }
    // An origin may return only the first range or coalesce a short file into one interval.
    MediaHttpRange range = MediaHttpRange.initial("m4a");
    if (code == 206) {
      var reported = MediaHttpRange.ContentRange.parse(uniqueHeader(headers, "content-range"));
      if (reported.start() == 0 && reported.end() == reported.total() - 1 && reported.total() > M4A_WINDOW) {
        if (reported.total() <= 2 * M4A_WINDOW) range = MediaHttpRange.coalescedM4a((int)reported.total());
        else if (reported.total() <= 2 * M4A_WINDOW + MULTIPART_OVERHEAD) throw new PairRejected(effectiveUrl);
      }
    }
    var head = new ByteArrayInputStream((block.text + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
    return new AudioStart(readMediaRange(new SequenceInputStream(head, input), range,
        null, cancellation, effectiveUrl, onPrefix), null);
  }

  private record MediaValidator(String tag, String modified, String url) {
    MediaHttpRange.Response response(long total, byte[] bytes) {
      return new MediaHttpRange.Response(total, tag, bytes, modified, url);
    }
  }

  private static AudioStart readM4aParts(InputStream input, Map<String, List<String>> headers, String type,
      Cancellation cancellation, String effectiveUrl) throws IOException {
    var match = BOUNDARY.matcher(type);
    if (!match.matches()) throw new IOException("Invalid Media boundary");
    String boundary = "--" + (match.group(1) == null ? match.group(2) : match.group(1));
    String lengthValue = uniqueHeader(headers, "content-length");
    String encoding = uniqueHeader(headers, "content-encoding");
    String transfer = uniqueHeader(headers, "transfer-encoding");
    if (headers.containsKey("content-range") || headers.containsKey("location") ||
        encoding != null && !encoding.equalsIgnoreCase("identity") ||
        !mediaConnectionCloses(uniqueHeader(headers, "connection")) ||
        transfer != null && (lengthValue != null || !transfer.equalsIgnoreCase("chunked"))) {
      throw new IOException("Invalid multipart Media framing");
    }
    // A valid origin can offer multipart without an outer length. Use the old
    // bounded single-range path without reading that multipart body.
    if (lengthValue == null) throw new PairRejected(effectiveUrl);
    long length = parseLength(lengthValue);
    if (length < 1 || length > 2 * M4A_WINDOW + MULTIPART_OVERHEAD) throw new IOException("Invalid multipart Media length");

    String tag = uniqueHeader(headers, "etag");
    String modified = MediaHttpRange.strongTag(tag) ? null : MediaHttpRange.strongDate(tag,
        uniqueHeader(headers, "last-modified"), uniqueHeader(headers, "date"));
    if (!MediaHttpRange.strongTag(tag) && modified == null) throw new PairRejected(effectiveUrl);

    // Consume and verify the exact encoded response before handing parts to the decoder.
    var body = new ByteArrayInputStream(readExact(input, (int)length, cancellation));
    if (input.read() != -1) throw new IOException("Trailing multipart Media bytes");
    return splitM4aParts(body, boundary, new MediaValidator(tag, modified, effectiveUrl), cancellation);
  }

  private static AudioStart splitM4aParts(ByteArrayInputStream body, String boundary, MediaValidator validator,
      Cancellation cancellation) throws IOException {
    if (body.available() > 0) {
      body.mark(2);
      if (body.read() == '\r') expect(body, "\n", cancellation);
      else body.reset();
    }
    expect(body, boundary + "\r\n", cancellation);
    var head = partRange(body);
    long total = head.total();
    if (head.start() != 0) throw new IOException("Unexpected first Media part");
    if (head.end() == total - 1 && total <= 2 * M4A_WINDOW) {
      return finishCompletePart(body, boundary, validator, head, cancellation);
    }
    if (head.end() != M4A_WINDOW - 1) throw new IOException("Invalid leading Media part length");
    byte[] prefix = partBytes(body, M4A_WINDOW, boundary, cancellation);
    if (closingPart(body, boundary, cancellation)) {
      finishParts(body, boundary, cancellation);
      return new AudioStart(validator.response(total, prefix), null);
    }
    expect(body, "\r\n" + boundary + "\r\n", cancellation);
    var tail = partRange(body);
    if (tail.total() != total || tail.start() != total - M4A_WINDOW || tail.end() != total - 1) {
      throw new IOException("Invalid trailing Media part range");
    }
    byte[] suffix = partBytes(body, M4A_WINDOW, boundary, cancellation);
    finishParts(body, boundary, cancellation);
    if (total < 2 * M4A_WINDOW) {
      int overlap = 2 * M4A_WINDOW - (int)total;
      if (!matchesAt(prefix, M4A_WINDOW - overlap, suffix, overlap)) throw new IOException("Conflicting overlapping Media parts");
      // Discard both overlapping parts. A short-file retry uses the existing reader.
      throw new PairRejected(validator.url());
    }
    return new AudioStart(validator.response(total, prefix), validator.response(total, suffix));
  }

  private static AudioStart finishCompletePart(ByteArrayInputStream body, String boundary, MediaValidator validator,
      MediaHttpRange.ContentRange head, Cancellation cancellation) throws IOException {
    int total = (int)head.total();
    byte[] complete = partBytes(body, total, boundary, cancellation);
    if (total <= M4A_WINDOW && !closingPart(body, boundary, cancellation)) {
      // For a file this small the requested prefix and suffix describe the same bytes.
      expect(body, "\r\n" + boundary + "\r\n", cancellation);
      if (!partRange(body).equals(head)) throw new IOException("Unexpected duplicate short Media part");
      byte[] duplicate = partBytes(body, total, boundary, cancellation);
      if (!java.util.Arrays.equals(complete, duplicate)) throw new IOException("Conflicting duplicate Media parts");
      finishParts(body, boundary, cancellation);
      throw new PairRejected(validator.url());
    }
    finishParts(body, boundary, cancellation);
    return new AudioStart(validator.response(total, complete), null);
  }

  private static MediaHttpRange.ContentRange partRange(InputStream body) throws IOException {
    var block = readHeaders(body, PART_HEADER_LIMIT);
    var entries = parseHeaders(("part\r\n" + block.text).split("\r\n", -1));
    for (String field : entries.keySet()) {
      if (!field.equals("content-type") && !field.equals("content-range") && !field.equals("content-length")) {
        throw new IOException("Unsupported Media part header");
      }
    }
    uniqueHeader(entries, "content-type");
    var part = MediaHttpRange.ContentRange.parse(uniqueHeader(entries, "content-range"));
    String length = uniqueHeader(entries, "content-length");
    if (length != null && parseLength(length) != part.end() - part.start() + 1) throw new IOException("Invalid Media part length");
    return part;
  }

  private static byte[] partBytes(InputStream body, int length, String boundary, Cancellation cancellation) throws IOException {
    byte[] result = readExact(body, length, cancellation);
    byte[] delimiter = boundary.getBytes(StandardCharsets.US_ASCII);
    for (int offset = 0; offset <= result.length - delimiter.length; offset++) {
      if (result[offset] == '-' && (offset == 0 || offset >= 2 && result[offset - 2] == '\r' && result[offset - 1] == '\n') &&
          matchesAt(result, offset, delimiter, delimiter.length)) {
        throw new IOException("Ambiguous Media part delimiter");
      }
    }
    PublishedHttpsTransport.checkCancellation(cancellation);
    return result;
  }

  private static boolean matchesAt(byte[] bytes, int offset, byte[] expected, int length) {
    for (int i = 0; i < length; i++) if (bytes[offset + i] != expected[i]) return false;
    return true;
  }

  private static boolean closingPart(ByteArrayInputStream body, String boundary, Cancellation cancellation) throws IOException {
    byte[] expected = ("\r\n" + boundary + "--").getBytes(StandardCharsets.US_ASCII);
    if (body.available() < expected.length) return false;
    body.mark(expected.length);
    byte[] actual = readExact(body, expected.length, cancellation);
    body.reset();
    return java.util.Arrays.equals(expected, actual);
  }

  private static void finishParts(InputStream body, String boundary, Cancellation cancellation) throws IOException {
    expect(body, "\r\n" + boundary + "--", cancellation);
    int trailing = body.read();
    if (trailing == -1) return;
    if (trailing != '\r' || body.read() != '\n' || body.read() != -1) throw new IOException("Unexpected Media multipart epilogue");
  }

  private static void expect(InputStream body, String expected, Cancellation cancellation) throws IOException {
    byte[] bytes = expected.getBytes(StandardCharsets.US_ASCII);
    if (!java.util.Arrays.equals(bytes, readExact(body, bytes.length, cancellation))) {
      throw new IOException("Malformed Media part delimiter");
    }
  }

}
