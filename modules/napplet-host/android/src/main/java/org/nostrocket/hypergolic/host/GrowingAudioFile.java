package org.nostrocket.hypergolic.host;

import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.io.RandomAccessFile;

/** One in-flight, length-delimited MP3 response. Never concatenate independent responses. */
final class GrowingAudioFile implements Closeable {
  private final RandomAccessFile file;
  private final int length;
  private final PublishedHttpsTransport.Cancellation owner;
  private int available;
  private boolean closed;

  GrowingAudioFile(File path, int length, PublishedHttpsTransport.Cancellation owner) throws IOException {
    if (length < 16 || length > MediaHttpsFile.MAX_BYTES) throw new IOException("Invalid MP3 size");
    this.owner = owner;
    this.length = length;
    file = new RandomAccessFile(path, "r");
    try {
      byte[] prefix = new byte[16];
      file.readFully(prefix);
      if (!MediaHttpsFile.detectAudio(prefix).equals("mp3")) throw new IOException("Expected MP3");
    } catch (IOException failure) {
      file.close();
      throw failure;
    }
  }

  // A conservative pre-roll for a resume at up to 320 kbit/s. Only the
  // decoder decides the actual seek offset, and reads still wait for bytes.
  static long preRoll(int resumeMs) {
    if (resumeMs < 0) throw new IllegalArgumentException("Negative MP3 position");
    return 64 * 1024L + 40L * resumeMs;
  }

  // Overlap decoder setup with the last second of an estimated seek.
  // Slow transfers get little lead. A decoder read still blocks for actual bytes.
  static boolean ready(long target, int written, int total, long elapsedMs) {
    if (target >= total || written >= total || written < 32 * 1024) return false;
    long lead = Math.min(16L * 1024 * 1024, written * 1000L / Math.max(250, elapsedMs));
    return target - written <= lead;
  }

  int size() { return length; }

  // Hold back the final byte until the transfer has checked EOF and the file.
  synchronized void publish(int written, boolean complete) throws IOException {
    check();
    if (written < available || written > length || (complete && written != length) || file.length() < written)
      throw new IOException("Invalid MP3 progress");
    available = complete ? length : Math.min(written, length - 1);
    notifyAll();
  }

  synchronized int readAt(long position, byte[] buffer, int offset, int count) throws IOException {
    check();
    if (position < 0 || offset < 0 || count < 0 || count > buffer.length - offset)
      throw new IOException("Invalid decoder read");
    if (count == 0) return 0;
    if (position >= length) return -1;
    while (position >= available) {
      try { wait(200); }
      catch (InterruptedException interrupted) {
        Thread.currentThread().interrupt();
        throw new InterruptedIOException("Interrupted MP3 read");
      }
      check();
    }
    int take = (int)Math.min(count, available - position);
    file.seek(position);
    file.readFully(buffer, offset, take);
    return take;
  }

  private void check() throws IOException {
    if (closed) throw new IOException("Closed MP3");
    PublishedHttpsTransport.checkCancellation(owner);
  }

  @Override public synchronized void close() throws IOException {
    if (closed) return;
    closed = true;
    notifyAll();
    file.close();
  }
}
