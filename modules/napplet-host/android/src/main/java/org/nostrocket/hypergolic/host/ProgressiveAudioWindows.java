package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange;

/** One playback attempt. The MP4 validator and decoder share the same validated bytes. */
final class ProgressiveAudioWindows implements FiniteMp4.ReadWindow, PublishedHttpsTransport.Cancellation {
  interface Fetch {
    byte[] read(MediaHttpRange range, PublishedHttpsTransport.Cancellation cancellation) throws IOException;
  }

  private record Window(long start, byte[] bytes) {
    boolean contains(long position) { return position >= start && position < start + bytes.length; }
  }

  private final PublishedHttpsTransport.Cancellation cancelled;
  private final Fetch fetch;
  private final long total;
  private final Window first;
  private Window current, tail;
  private MediaHttpRange pendingTail;
  private long charged;
  private volatile boolean closed;

  ProgressiveAudioWindows(MediaHttpRange.Response initial, PublishedHttpsTransport.Cancellation cancelled, Fetch fetch) {
    this.cancelled = cancelled;
    this.fetch = fetch;
    total = initial.total();
    first = current = new Window(0, initial.bytes());
    charged = initial.bytes().length;
  }

  @Override public boolean isCancelled() { return closed || cancelled.isCancelled(); }
  void close() { closed = true; }

  @Override public void beforeMovieIndex(int dataStart, int dataEnd) {
    // Only plan a tail when the first window contains the mdat header. Leave
    // room for decoder probes just before the movie index, without rereading the prefix.
    if (dataStart > first.bytes.length || dataEnd < first.bytes.length ||
        total - dataEnd < 8 || total - dataEnd > MediaHttpRange.MAX_TAIL) return;
    long start = Math.max(first.bytes.length, Math.max(dataEnd - 64 * 1024L, total - MediaHttpRange.MAX_TAIL));
    pendingTail = new MediaHttpRange(start, (int)(total - start));
  }

  @Override public void read(int position, byte[] buffer, int length) throws IOException {
    for (int copied = 0; copied < length;) {
      int count = readAt((long)position + copied, buffer, copied, length - copied);
      if (count <= 0) throw new IOException("Truncated M4A");
      copied += count;
    }
  }

  synchronized int readAt(long position, byte[] buffer, int offset, int size) throws IOException {
    PublishedHttpsTransport.checkCancellation(this);
    if (position < 0 || offset < 0 || size < 0 || size > buffer.length - offset) throw new IOException("Invalid Media decoder read");
    if (size == 0) return 0;
    if (position >= total) return -1;
    Window window;
    try {
      window = windowAt(position);
    } catch (IOException failure) {
      close();
      throw failure;
    }
    PublishedHttpsTransport.checkCancellation(this);
    int from = (int)(position - window.start);
    int length = Math.min(size, window.bytes.length - from);
    System.arraycopy(window.bytes, from, buffer, offset, length);
    return length;
  }

  private Window windowAt(long position) throws IOException {
    if (first.contains(position)) return first;
    if (tail != null && tail.contains(position)) return tail;
    if (current.contains(position)) return current;
    long start = position / MediaHttpRange.WINDOW * MediaHttpRange.WINDOW;
    long limit = tail == null ? total : tail.start;
    var narrow = new MediaHttpRange(start, (int)Math.min(MediaHttpRange.WINDOW, limit - start));
    try {
      if (pendingTail != null && position >= pendingTail.start) {
        var range = pendingTail;
        pendingTail = null;
        tail = download(range);
        return tail;
      }
      current = download(narrow);
    } catch (SocketTimeoutException | SocketException transientFailure) {
      // Retry one bounded decoder window only. Framing and validator failures propagate.
      current = download(narrow);
    }
    return current;
  }

  private Window download(MediaHttpRange range) throws IOException {
    PublishedHttpsTransport.checkCancellation(this);
    charged += range.end - range.start + 1;
    if (charged > MediaHttpRange.MAX_TRANSFER) throw new IOException("Media transfer limit reached");
    return new Window(range.start, fetch.read(range, this));
  }
}
