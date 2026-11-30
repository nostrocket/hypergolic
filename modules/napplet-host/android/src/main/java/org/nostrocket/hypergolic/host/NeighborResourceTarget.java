package org.nostrocket.hypergolic.host;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Matches the digest and one exact, decoded private source in an immutable Blossom request. */
final class NeighborResourceTarget {
  private static final Pattern BLOB = Pattern.compile("blossom:(?:sha256:([a-f0-9]{64})|([a-f0-9]{64})(?:\\.[A-Za-z0-9]{1,12})?)\\?([^#]*)");
  private static final Pattern ADDRESS = Pattern.compile("neighborhood://[a-f0-9]{64}");

  static boolean matches(String url, String address, String hash) {
    if (!ADDRESS.matcher(address).matches() || url.length() > 8192) return false;
    Matcher blob = BLOB.matcher(url);
    if (!blob.matches() || !(hash.equals(blob.group(1)) || hash.equals(blob.group(2)))) return false;
    boolean found = false;
    int count = 0;
    for (String field : blob.group(3).split("&", -1)) {
      int equals = field.indexOf('=');
      String key = equals < 0 ? field : field.substring(0, equals);
      String source = equals < 0 ? "" : field.substring(equals + 1);
      try {
        if (!"xs".equals(decode(key))) continue;
        if (++count > 16) return false;
        String decoded = decode(source);
        if (decoded.regionMatches(true, 0, "neighborhood:", 0, 13) && !ADDRESS.matcher(decoded).matches()) return false;
        if (address.equals(decoded)) found = true;
      } catch (IllegalArgumentException invalidEncoding) { return false; }
    }
    return found;
  }
  private static String decode(String value) {
    try { return URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8.name()); }
    catch (java.io.UnsupportedEncodingException impossible) { throw new IllegalStateException(impossible); }
  }
  private NeighborResourceTarget() {}
}
