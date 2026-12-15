package org.nostrocket.hypergolic.host;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.nostrocket.hypergolic.host.M4aStartupRanges.AudioStart;
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange;
import org.nostrocket.hypergolic.host.M4aStartupRanges.PairRejected;

final class M4aStartupProof {
  private static final String URL = "https://media.example.org/example.m4a";
  private static final int PART = 1024 * 1024, TOTAL = 4 * PART;
  private static final String BOUNDARY = "controlled-m4a";
  private static final String TYPE = "multipart/byteranges; boundary=" + BOUNDARY;
  private static final String TYPE_QUOTED = "Multipart/ByteRanges; boundary=\"" + BOUNDARY + "\"";
  private static final String TAG = "ETag: \"representation-v1\"\r\n";
  private static final String HEAD = "HTTP/1.1 206 Partial Content\r\n";

  private record Part(String fields, int length, int value) {}

  private static Part range(long start, long end, long total, int length, int value) {
    return new Part("Content-Type: audio/mp4\r\nContent-Range: bytes " + start + "-" + end + "/" + total + "\r\n", length, value);
  }
  private static Part first() { return range(0, PART - 1, TOTAL, PART, 23); }
  private static Part last() { return range(3L * PART, TOTAL - 1, TOTAL, PART, 37); }
  private static InputStream ascii(String s) { return new ByteArrayInputStream(s.getBytes(StandardCharsets.US_ASCII)); }

  private static byte[] bytes(Part piece) {
    byte[] data = new byte[piece.length()];
    java.util.Arrays.fill(data, (byte)piece.value());
    return data;
  }

  private static InputStream multipart(String type, String headers, String end, int lengthAdjustment, Part... parts) {
    String delimiter = "\r\n--" + BOUNDARY + "\r\n";
    var body = new java.util.ArrayList<InputStream>();
    int size = end.length();
    for (Part part : parts) {
      String prefix = delimiter + part.fields() + "\r\n";
      size += prefix.length() + part.length();
      body.add(ascii(prefix));
      body.add(new ByteArrayInputStream(bytes(part)));
    }
    body.add(ascii(end));
    String response = HEAD + "Content-Type: " + type + "\r\nContent-Length: " + (size + lengthAdjustment)
        + "\r\n" + headers + "\r\n";
    body.add(0, ascii(response));
    return new SequenceInputStream(Collections.enumeration(body));
  }

  private static String end() { return "\r\n--" + BOUNDARY + "--\r\n"; }
  private static AudioStart read(InputStream input) throws IOException {
    return M4aStartupRanges.readResponse(input, () -> false, URL, null);
  }
  private static void require(boolean value, String message) {
    if (!value) throw new AssertionError(message);
  }
  private static void reject(InputStream input, String message) throws IOException {
    try { read(input); throw new AssertionError(message); }
    catch (PairRejected | MediaHttpRange.Unavailable incorrectlyRetried) {
      throw new AssertionError("Rejected multipart input became retryable: " + message, incorrectlyRetried);
    } catch (IOException expected) { /* Malformed responses cannot reach the decoder. */ }
  }

  private static void validParts() throws IOException {
    require(M4aStartupRanges.M4A_RANGE_HEADER.equals("Range: bytes=0-1048575,-1048576\r\n"), "unexpected request ranges");
    for (String type : List.of(TYPE, TYPE_QUOTED)) {
      var result = read(multipart(type, TAG, end(), 0, first(), last()));
      require(result.prefix().total() == TOTAL && result.tail().total() == TOTAL &&
          result.prefix().bytes().length == PART && result.tail().bytes().length == PART, "wrong Media representation bounds");
      require(result.prefix().bytes()[PART - 1] == 23 && result.tail().bytes()[0] == 37 &&
          result.tail().effectiveUrl().equals(URL) && result.tail().tag().equals("\"representation-v1\""), "different Media bytes or validator");
    }
    var single = read(multipart(TYPE, TAG, end(), 0, first()));
    require(single.prefix().bytes().length == PART && single.tail() == null, "valid single-part prefix lost");
    int shortLength = PART + 160;
    var merged = range(0, shortLength - 1, shortLength, shortLength, 19);
    var complete = read(multipart(TYPE, TAG, end().stripTrailing(), 0, merged));
    require(complete.prefix().bytes().length == shortLength, "coalesced short multipart lost");
    var windows = new ProgressiveAudioWindows(complete.prefix(), () -> false, (r, c) -> {
      throw new AssertionError("coalesced short file attempted a new read");
    });
    byte[] sample = new byte[2];
    require(windows.readAt(PART - 1L, sample, 0, sample.length) == 2 && sample[1] == 19, "lost bytes across the normal prefix boundary");
    require(windows.readAt(shortLength, sample, 0, sample.length) == -1, "incorrect coalesced EOF");
    windows.close();
    for (Part part : List.of(first(), merged)) {
      var simple = new SequenceInputStream(ascii(HEAD + TAG + part.fields() + "Content-Length: " + part.length()
          + "\r\n\r\n"), new ByteArrayInputStream(bytes(part)));
      require(read(simple).prefix().bytes().length == part.length(), "valid scalar range lost");
    }
  }

  private static void validateRejectedResponses() throws IOException {
    reject(multipart(TYPE, TAG, end(), 0, last(), first()), "reversed parts");
    reject(multipart(TYPE, TAG, end(), 0, first(), first()), "duplicate/overlapping parts");
    int shortLength = PART + PART / 2;
    reject(multipart(TYPE, TAG, end(), 0, range(0, PART - 1, shortLength, PART, 0),
        range(shortLength - PART, shortLength - 1, shortLength, PART, 1)), "conflicting overlap");
    reject(multipart(TYPE, TAG + "Transfer-Encoding: chunked\r\n", end(), 0, first(), last()), "ambiguous outer length");
    reject(multipart(TYPE, TAG, end(), 0, first(), range(3L * PART - 1, TOTAL - 2, TOTAL, PART, 1)), "different tail offset");
    reject(multipart(TYPE, TAG, end(), 0, first(), range(4L * PART, 5L * PART - 1, 5L * PART, PART, 1)), "different totals");
    reject(multipart(TYPE, TAG, end(), 0, range(0, PART - 1, 1_000_000_001L, PART, 1), last()), "oversized representation");
    reject(multipart(TYPE, TAG, end(), 0, first(), new Part(last().fields() + "Content-Length: 42\r\n", PART, 1)), "inconsistent part length");
    reject(multipart(TYPE, TAG, end(), 0, new Part(first().fields() + "Content-Encoding: gzip\r\n", PART, 1), last()), "encoded part");
    reject(multipart(TYPE, TAG + "Content-Range: bytes 0-1/4\r\n", end(), 0, first(), last()), "outer range");
    reject(multipart(TYPE, TAG + "Content-Encoding: gzip\r\n", end(), 0, first(), last()), "encoded response");
    reject(multipart(TYPE, TAG, "\r\n--wrong-token--", 0, first(), last()), "malformed closing marker");
    reject(multipart(TYPE, TAG, end() + "trailing", 0, first(), last()), "epilogue accepted");
    reject(multipart(TYPE, TAG, end(), 1, first(), last()), "truncated body");
    reject(multipart(TYPE, TAG, end(), -1, first(), last()), "excess outer body");
    reject(multipart(TYPE, TAG, end(), 1_000_000, first(), last()), "outer cap exceeded");
    reject(multipart(TYPE + "; boundary=second", TAG, end(), 0, first(), last()), "ambiguous MIME parameter");
  }

  private static void boundedFallbacks() throws IOException {
    try { read(multipart(TYPE, "ETag: W/\"weak\"\r\n", end(), 0, first(), last())); throw new AssertionError("Weak validator"); }
    catch (PairRejected expected) { require(expected.destination.equals(URL), "wrong scalar endpoint for absent validator"); }
    for (String header : List.of("", "Transfer-Encoding: chunked\r\n")) {
      try {
        read(ascii(HEAD + "Content-Type: " + TYPE + "\r\n" + header + TAG + "\r\n"));
        throw new AssertionError("Unbounded multipart accepted");
      } catch (PairRejected expected) { require(expected.destination.equals(URL), "wrong scalar endpoint for unknown length"); }
    }
    try { read(ascii("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\n\r\n")); throw new AssertionError("Rejected multi-range"); }
    catch (PairRejected expected) { require(expected.destination.equals(URL), "wrong scalar endpoint"); }
    int shortLength = PART + PART / 2;
    try {
      read(multipart(TYPE, TAG, end(), 0, range(0, PART-1, shortLength, PART, 0),
          range(shortLength-PART, shortLength-1, shortLength, PART, 0)));
      throw new AssertionError("Overlapping short response reached decoder");
    } catch (PairRejected expected) { require(expected.destination.equals(URL), "wrong short endpoint"); }
    Part tiny = range(0, 31, 32, 32, 7);
    try {
      read(multipart(TYPE, TAG, end(), 0, tiny, tiny));
      throw new AssertionError("Duplicate short parts reached decoder");
    } catch (PairRejected expected) { require(expected.destination.equals(URL), "wrong duplicate short endpoint"); }
    reject(multipart(TYPE, TAG, end(), 0, tiny, range(0, 31, 32, 32, 8)), "conflicting duplicate short parts");
    try { read(ascii("HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\n")); throw new AssertionError("Expected whole-file fallback"); }
    catch (MediaHttpRange.Unavailable expected) { require(expected.destination.equals(URL), "wrong full response endpoint"); }
    var probes = new AtomicInteger();
    try {
      M4aStartupRanges.readResponse(multipart(TYPE, TAG, end(), 0, first(), last()), () -> probes.incrementAndGet() >= 2, URL, null);
      throw new AssertionError("Cancelled multipart parts exposed to decoder");
    } catch (PublishedHttpsTransport.RequestCancelled expected) { /* No result escapes. */ }
  }

  static void run() throws IOException {
    validParts();
    validateRejectedResponses();
    boundedFallbacks();
    System.out.println("Android M4A multi-range start passed strict framing, validator, coalescing and fallback checks.");
  }
}
