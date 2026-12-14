package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.util.ArrayDeque;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicLong;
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
  private Window current, leading, tail;
  private MediaHttpRange pendingLeading, pendingTail;
  private final AtomicLong charged;
  // Decoder reads are serialized on this. Playback controls and the worker never
  // take the decoder lock, so closing cannot wait behind a network read.
  private final Object guard = new Object();
  private Executor playing;
  // MediaPlayer can request a megabyte in a burst. Keep a burst plus one
  // window ready, with a single serialized worker and the same byte budget.
  private static final int MAX_AHEAD = 5;
  private final ArrayDeque<Window> ready = new ArrayDeque<>();
  // Guarded by the decoder lock. A decoder can cross a window boundary,
  // then immediately reread the end of the previous window.
  private final ArrayDeque<Window> recent = new ArrayDeque<>();
  private Ahead next;
  private Runnable drained;

  private static final class Ahead {
    final MediaHttpRange range;
    final CountDownLatch done = new CountDownLatch(1);
    volatile boolean discarded;
    boolean demanded;
    boolean retried;
    Window result;
    IOException error;
    final long limit;
    Ahead(MediaHttpRange range, long limit) { this.range = range; this.limit = limit; }
  }

  private volatile boolean closed;
  private volatile IOException readFailure;

  ProgressiveAudioWindows(MediaHttpRange.Response initial, PublishedHttpsTransport.Cancellation cancelled, Fetch fetch) {
    this.cancelled = cancelled;
    this.fetch = fetch;
    total = initial.total();
    first = current = new Window(0, initial.bytes());
    charged = new AtomicLong(initial.bytes().length);
  }

  void installTail(MediaHttpRange.Response result) throws IOException {
    int size = result.bytes().length;
    if (total != result.total() || size != 4 * MediaHttpRange.WINDOW || size > total - first.bytes.length || tail != null)
      throw new IOException("Invalid initial tail");
    charged.addAndGet(size);
    tail = new Window(total - size, result.bytes());
  }

  @Override public boolean isCancelled() { return closed || cancelled.isCancelled(); }
  void close() { close(null); }

  // Returns true if a retiring owner must keep the reservation until callback.
  boolean close(Runnable onDrained) {
    synchronized (guard) {
      closed = true;
      playing = null;
      ready.clear();
      if (next == null) return false;
      next.discarded = true;
      if (next.done.getCount() == 0) { next = null; return false; }
      if (onDrained != null) drained = onDrained;
      return true;
    }
  }

  void playback(Executor worker) {
    synchronized (guard) {
      if (closed) return;
      playing = worker;
      if (worker == null) discardAhead();
    }
  }

  void discardAhead() {
    synchronized (guard) {
      ready.clear();
      if (next == null || next.demanded) return;
      next.discarded = true;
      if (next.done.getCount() == 0) next = null;
    }
  }

  // The extractor revisits sample tables throughout playback. Keep a small
  // leading index separate from the rolling audio queue, just like a tail index.
  @Override public void leadingMovieIndex(int start, int end) {
    int prefix = first.bytes.length;
    if (start > prefix || end <= prefix || end > total) return;
    int size = MediaHttpRange.WINDOW;
    long aligned = Math.min(total, ((long)end + size - 1) / size * size);
    if (aligned - prefix <= MediaHttpRange.MAX_TAIL) {
      pendingLeading = new MediaHttpRange(prefix, (int)(aligned - prefix));
    }
  }

  @Override public void afterMediaData(int dataStart, int dataEnd) {
    // A leading movie can still have several padding boxes after mdat.
    // Validate their headers together without displacing the playback window.
    // Include decoder probes just before a trailing index, never the prefix.
    if (dataStart > first.bytes.length || dataEnd < first.bytes.length ||
        total - dataEnd < 8 || total - dataEnd > MediaHttpRange.MAX_TAIL) return;
    long start = Math.max(first.bytes.length, Math.max(dataEnd - 64 * 1024L, total - MediaHttpRange.MAX_TAIL));
    if (tail != null && tail.contains(dataEnd)) return;
    if (tail != null) tail = null;
    pendingTail = new MediaHttpRange(start, (int)(total - start));
  }

  @Override public void read(int position, byte[] buffer, int length) throws IOException {
    for (int copied = 0; copied < length;) {
      int count = copy((long)position + copied, buffer, copied, length - copied, false);
      if (count <= 0) throw new IOException("Truncated M4A");
      copied += count;
    }
  }

  // The original range cache stays byte-exact. Replace only the trak tag
  // in decoder reads, even when a read straddles a four-byte type field.
  private final ArrayDeque<Integer> chapterTags = new ArrayDeque<>();
  private static final byte[] FREE = {'f','r','e','e'};

  @Override public void omitChapterTrack(int typeOffset) { chapterTags.add(typeOffset); }

  int readAt(long position, byte[] buffer, int offset, int size) throws IOException {
    int copied = copy(position, buffer, offset, size, true);
    if (copied <= 0 || chapterTags.isEmpty()) return copied;
    for (int tag : chapterTags) {
      long from = Math.max(tag, position), end = Math.min(tag + 4L, position + copied);
      if (end > from) System.arraycopy(FREE, (int)(from - tag), buffer, offset + (int)(from - position), (int)(end - from));
    }
    return copied;
  }

  private synchronized int copy(long position, byte[] buffer, int offset, int size, boolean decoder) throws IOException {
    // Keep the terminal reason available to the decoder instead of masking
    // failed validation as a cancellation on its next read.
    if (readFailure != null) throw readFailure;
    PublishedHttpsTransport.checkCancellation(this);
    if (position < 0 || offset < 0 || size < 0 || size > buffer.length - offset) throw new IOException("Invalid Media decoder read");
    if (size == 0) return 0;
    if (position >= total) return -1;
    Window window;
    try {
      Window previous = current;
      window = windowAt(position, decoder);
      if (decoder && previous != current && previous != first && previous != leading) {
        if (recent.size() == MAX_AHEAD) recent.removeFirst();
        recent.addLast(previous);
      }
    } catch (IOException failure) {
      close();
      throw failure;
    }
    PublishedHttpsTransport.checkCancellation(this);
    int from = (int)(position - window.start);
    int length = Math.min(size, window.bytes.length - from);
    System.arraycopy(window.bytes, from, buffer, offset, length);
    if (decoder && window == current) readAhead(window);
    return length;
  }

  private Window windowAt(long position, boolean decoder) throws IOException {
    if (first.contains(position)) return first;
    if (leading != null && leading.contains(position)) return leading;
    if (tail != null && tail.contains(position)) return tail;
    if (current.contains(position)) return current;
    if (decoder) {
      for (Window window : recent) if (window.contains(position)) return window;
    }
    long start = position / MediaHttpRange.WINDOW * MediaHttpRange.WINDOW;
    var narrow = ordinary(start);
    try {
      if (pendingLeading != null && position <= pendingLeading.end) {
        var range = pendingLeading;
        pendingLeading = null;
        leading = current = download(range, this);
        return leading;
      }
      if (pendingTail != null && position >= pendingTail.start) {
        var range = pendingTail;
        pendingTail = null;
        tail = download(range, this);
        return tail;
      }
      Window ready = consumeAhead(start);
      current = ready == null ? download(narrow, this) : ready;
    } catch (SocketTimeoutException | SocketException transientFailure) {
      // Retry one bounded decoder window only. Framing and validator failures propagate.
      current = download(narrow, this);
    }
    return current;
  }

  private MediaHttpRange ordinary(long start) {
    long limit = tail == null ? total : tail.start;
    return new MediaHttpRange(start, (int)Math.min(MediaHttpRange.WINDOW, limit - start));
  }

  private void readAhead(Window window) {
    long start = window.start + window.bytes.length;
    synchronized (guard) {
      if (playing == null || closed) return;
      long expected = ready.isEmpty() ? (next == null ? start : next.range.start) : ready.getFirst().start;
      if (expected != start) discardAhead();
      if (current.contains(start)) return;
      fill(start, tail == null ? total : tail.start);
    }
  }

  // Caller holds guard. The worker never needs the decoder lock.
  private void fill(long start, long limit) {
    if (playing == null || closed || next != null || ready.size() >= MAX_AHEAD) return;
    if (!ready.isEmpty()) {
      Window last = ready.getLast();
      start = last.start + last.bytes.length;
    }
    if (start >= limit) return;
    int length = (int)Math.min(MediaHttpRange.WINDOW, limit - start);
    if (charged.get() + length > MediaHttpRange.MAX_TRANSFER) return;
    var pending = new Ahead(new MediaHttpRange(start, length), limit);
    next = pending;
    try { playing.execute(() -> fetchAhead(pending)); }
    catch (RejectedExecutionException unavailable) { next = null; }
  }

  private void fetchAhead(Ahead pending) {
    try {
      PublishedHttpsTransport.Cancellation active = () -> pending.discarded || isCancelled();
      try {
        pending.result = download(pending.range, active);
      } catch (SocketTimeoutException | SocketException transientFailure) {
        // Recover while the decoder still has buffered audio. An empty queue
        // instead leaves the retry for the decoder's next request.
        synchronized (guard) {
          if (ready.isEmpty() || pending.discarded || closed || playing == null) throw transientFailure;
          pending.retried = true;
        }
        pending.result = download(pending.range, active);
      }
    } catch (SocketTimeoutException | SocketException transientFailure) {
      pending.error = transientFailure; // Retry only if the decoder reaches this window.
    } catch (IOException | RuntimeException failure) {
      pending.error = new IOException("Media read-ahead failed", failure);
      synchronized (guard) {
        if (!pending.discarded) {
          readFailure = new IOException("Media read-ahead failed: " + failure.getClass().getSimpleName());
          closed = true;
        }
      }
    } finally {
      Runnable callback;
      synchronized (guard) {
        pending.done.countDown();
        if (pending.discarded) next = null;
        else if (!pending.demanded && pending.result != null && !closed) {
          ready.addLast(pending.result);
          next = null;
          fill(pending.range.end + 1, pending.limit);
        }
        callback = drained;
        drained = null;
      }
      if (callback != null) callback.run();
    }
  }

  private Window consumeAhead(long start) throws IOException {
    Ahead pending;
    synchronized (guard) {
      while (!ready.isEmpty() && ready.getFirst().start < start) ready.removeFirst();
      if (!ready.isEmpty()) {
        if (ready.getFirst().start == start) return ready.removeFirst();
        discardAhead();
        return null;
      }
      pending = next;
      if (pending == null || pending.discarded) return null;
      if (pending.range.start != start) { discardAhead(); return null; }
      pending.demanded = true;
    }
    try {
      pending.done.await();
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      throw new IOException("Media read interrupted", interrupted);
    }
    synchronized (guard) { next = null; }
    PublishedHttpsTransport.checkCancellation(this);
    if (pending.error != null) {
      if (pending.retried) throw new IOException("Media retry exhausted", pending.error);
      throw pending.error;
    }
    return pending.result;
  }

  private Window download(MediaHttpRange range, PublishedHttpsTransport.Cancellation active) throws IOException {
    PublishedHttpsTransport.checkCancellation(active);
    if (charged.addAndGet(range.end - range.start + 1) > MediaHttpRange.MAX_TRANSFER) {
      throw new IOException("Media transfer limit reached");
    }
    byte[] bytes = fetch.read(range, active);
    PublishedHttpsTransport.checkCancellation(active);
    return new Window(range.start, bytes);
  }
}
