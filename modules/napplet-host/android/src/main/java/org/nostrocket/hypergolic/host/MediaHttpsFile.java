package org.nostrocket.hypergolic.host;

import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;

/** One explicitly authorized, strictly framed response written to the owner's private file. */
final class MediaHttpsFile {
  static final int MAX_BYTES = 256 * 1024 * 1024;
  static final int TOTAL_MS = 300_000;
  static final int IDLE_MS = 10_000;
  private static final int HEADROOM_BYTES = 128 * 1024 * 1024;
  private static final int BUFFER_BYTES = 64 * 1024;
  interface Check { void run() throws IOException; }
  interface Progress { void update(int received, int total) throws IOException; }
  enum Request { FULL, PROBE_MP3, RESOLVED }

  private MediaHttpsFile() {}

  static File download(String url, PublishedHttpsTransport.AddressPolicy policy,
      PublishedHttpsTransport.Cancellation cancellation, PublishedHttpsTransport.Deadline deadline,
      File destination, Request request, Progress progress) throws IOException {
    return PublishedHttpsMediaReader.getMedia(url, policy, cancellation, deadline, IDLE_MS,
        PublishedHttpsMediaReader.routed(request == Request.RESOLVED, (input, abort, effectiveUrl) -> {
          readResponse(input, destination, abort::check, progress, request == Request.PROBE_MP3 ? effectiveUrl : null);
          return destination;
        }));
  }

  static void readResponse(InputStream input, File destination, Check check, Progress progress) throws IOException {
    readResponse(input, destination, check, progress, null);
  }

  private static void readResponse(InputStream input, File destination, Check check, Progress progress,
      String mp3Destination) throws IOException {
    int length = PublishedHttpsMediaReader.readMediaLength(input, MAX_BYTES, mp3Destination);
    copy(input, length, destination, check, progress);
  }

  // Queue entries can lack a MIME type. A path suffix only selects the
  // request strategy. It never determines which bytes the decoder may see.
  static String requestHint(String format, String url) throws IOException {
    if (!format.equals("detect")) return format;
    String path = PublishedHttpsTransport.parseUrl(url).getPath().toLowerCase(java.util.Locale.ROOT);
    if (path.endsWith(".mp3")) return "mp3";
    if (path.endsWith(".m4a")) return "m4a";
    return format;
  }

  static String detectFileAudio(File file) throws IOException {
    try (var input = new DataInputStream(new FileInputStream(file))) {
      byte[] prefix = new byte[16];
      input.readFully(prefix);
      return detectAudio(prefix);
    }
  }

  static boolean acceptsAudio(File file, String format, Check check) throws IOException {
    check.run();
    if (format.equals("detect")) format = detectFileAudio(file);
    if (format.equals("m4a")) return FiniteMp4.prepareAudioFile(file, check);
    try (var input = new DataInputStream(new FileInputStream(file))) {
      byte[] prefix = new byte[16];
      input.readFully(prefix);
      return validAudioPrefix(prefix, format);
    } catch (EOFException shortFile) { return false; }
  }

  static String detectAudio(byte[] bytes) throws IOException {
    for (String kind : new String[]{"m4a", "aac", "mp3"}) {
      if (validAudioPrefix(bytes, kind)) return kind;
    }
    throw new IOException("Unsupported audio");
  }

  static boolean validAudioPrefix(byte[] bytes, String format) {
    if (bytes.length < 16) return false;
    int first = bytes[0] & 255, second = bytes[1] & 255;
    return switch (format) {
      case "mp3" -> bytes[0] == 'I' && bytes[1] == 'D' && bytes[2] == '3' || first == 255 && (second & 224) == 224 && (second & 6) != 0;
      case "m4a" -> bytes[4] == 'f' && bytes[5] == 't' && bytes[6] == 'y' && bytes[7] == 'p';
      case "aac" -> first == 255 && (second & 246) == 240;
      default -> false;
    };
  }

  static void copy(InputStream input, int length, File destination, Check check, Progress progress) throws IOException {
    if (length < 1 || length > MAX_BYTES) throw new IOException("Invalid Media body length");
    check.run();
    File parent = destination.getParentFile();
    if (parent == null || parent.getUsableSpace() < (long)length + HEADROOM_BYTES) {
      throw new IOException("Insufficient Media disk space");
    }
    // The caller owns the app-private directory and serializes all writers.
    if (!destination.createNewFile()) throw new IOException("Media file already exists");
    boolean complete = false;
    try {
      try (var output = new FileOutputStream(destination)) {
        byte[] buffer = new byte[BUFFER_BYTES];
        int written = 0;
        progress.update(0, length);
        while (written < length) {
          check.run();
          int count = input.read(buffer, 0, Math.min(buffer.length, length - written));
          if (count <= 0) throw new IOException("Truncated Media body");
          check.run();
          output.write(buffer, 0, count);
          written += count;
          progress.update(written, length);
        }
        check.run();
        if (input.read() != -1) throw new IOException("Trailing Media response bytes");
      }
      check.run();
      complete = true;
    } finally {
      if (!complete && !destination.delete() && destination.exists()) throw new IOException("Media cleanup failed");
    }
  }
}
