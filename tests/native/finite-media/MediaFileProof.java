package org.nostrocket.hypergolic.host;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.nostrocket.hypergolic.host.PublishedHttpsMediaReader.MediaHttpRange;

final class MediaFileProof {
  private static final int LARGE = 168_532_851;
  private static final String AUDIO = "https://cdn.example.org/audio.m4a";
  private static final String HEAD = "HTTP/1.1 200 OK\r\n";
  private static final String[] INVALID = {
      HEAD, HEAD + "Content-Length: 3\r\nContent-Length: 3\r\n",
      HEAD + "Content-Length: 0\r\n", HEAD + "Content-Length: 268435457\r\n",
      HEAD + "Content-Length: +3\r\n", HEAD + "Content-Length: 3,3\r\n",
      HEAD + "Transfer-Encoding: chunked\r\n",
      HEAD + "Content-Length: 3\r\nTransfer-Encoding: chunked\r\n",
      HEAD + "Content-Length: 3\r\nContent-Encoding: gzip\r\n",
      HEAD + "Content-Length: 3\r\nContent-Range: bytes 0-2/3\r\n",
      HEAD + "Content-Length: 3\r\nConnection: keep-alive\r\n",
      HEAD + "Content-Length: 3\r\nX-Invalid: \0\r\n",
      "HTTP/1.0 200 OK\r\nContent-Length: 3\r\n",
      "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\n",
      "HTTP/1.1 302 Found\r\nLocation: https://other.example.org/video.mp4\r\nLocation: /other\r\n",
  };

  private static void proveApprovalFocus() {
    require(MediaApprovalFocus.usesGuestPlaybackControl(true, true, false),
        "reviewed background listening must let the guest focus Resume or Pause");
    require(!MediaApprovalFocus.usesGuestPlaybackControl(false, true, false),
        "standard or legacy audio must retain WebView focus");
    require(!MediaApprovalFocus.usesGuestPlaybackControl(true, false, false),
        "background approval withdrawal must retain WebView focus");
    require(!MediaApprovalFocus.usesGuestPlaybackControl(true, true, true),
        "combined Play and Save must retain WebView focus");
    require(!MediaApprovalFocus.usesGuestPlaybackControl(false, true, true),
        "save plans must retain WebView focus");
    require(!MediaApprovalFocus.usesGuestPlaybackControl(false, false, false),
        "video and foreground playback must retain WebView focus");
  }

  private static void proveVideoFit() {
    int[][] pictures = {{1080, 1920}, {1920, 1080}, {1080, 1080}, {2160, 3840}, {3840, 2160}};
    int[][] bounds = {{1080, 1200}, {2340, 500}, {1, 1}, {13, 7}, {Integer.MAX_VALUE, Integer.MAX_VALUE}};
    for (int[] source : pictures) {
      for (int[] maximum : bounds) {
        var fitted = new FiniteVideoSize(source[0], source[1]).fit(maximum[0], maximum[1]);
        require(fitted.width >= 1 && fitted.height >= 1 &&
            fitted.width <= maximum[0] && fitted.height <= maximum[1], "picture escaped bounds");
        long error = Math.abs((long) fitted.width * source[1] - (long) fitted.height * source[0]);
        require(error < Math.max(source[0], source[1]), "picture aspect ratio changed beyond pixel rounding");
      }
    }
    var portrait = new FiniteVideoSize(1080, 1920).fit(1080, 1100);
    require(portrait.width == 618 && portrait.height == 1100, "portrait is still stretched to 16:9");
    var landscape = new FiniteVideoSize(1920, 1080).fit(1080, 1100);
    require(landscape.width == 1080 && landscape.height == 607, "landscape width fit");
  }

  private static void proveGrowingMp3(Path path) throws Exception {
    require(MediaHttpsFile.requestHint("detect", "https://cdn.example.org/item.MP3?id=1").equals("mp3"), "queue MP3 hint");
    require(MediaHttpsFile.requestHint("detect", AUDIO).equals("m4a"), "queue M4A hint");
    require(MediaHttpsFile.requestHint("mp3", AUDIO).equals("mp3"), "overrode declared type");
    require(MediaHttpsFile.requestHint("detect", "https://cdn.example.org/item?x=.mp3").equals("detect"), "query extension");
    require(GrowingAudioFile.preRoll(0) == 65536, "unexpected startup buffer");
    require(GrowingAudioFile.preRoll(30000) == 1265536, "resume pre-roll");
    require(GrowingAudioFile.preRoll(43200000) > MediaHttpsFile.MAX_BYTES, "long resume must wait for full staging");
    require(!GrowingAudioFile.ready(65536, 512, 200000, 1), "tiny prefix");
    require(GrowingAudioFile.ready(65536, 32768, 200000, 600), "fast startup");
    require(!GrowingAudioFile.ready(65536, 32768, 200000, 3000), "slow startup");
    long deep = GrowingAudioFile.preRoll(1860000);
    require(GrowingAudioFile.ready(deep, 68000000, 174819527, 7000), "decoder not overlapped");
    require(!GrowingAudioFile.ready(deep, 68000000, 174819527, 60000), "excessive resume lead");
    require(!GrowingAudioFile.ready(deep, 68000000, 69000000, 7000), "staging required");
    byte[] bytes = new byte[128];
    bytes[0] = 'I'; bytes[1] = 'D'; bytes[2] = '3';
    for (int i = 3; i < bytes.length; i++) bytes[i] = (byte)i;
    Files.write(path, java.util.Arrays.copyOf(bytes, 64));
    var revoked = new AtomicBoolean();
    var worker = Executors.newSingleThreadExecutor();
    try (var audio = new GrowingAudioFile(path.toFile(), bytes.length, revoked::get)) {
      audio.publish(64, false);
      var out = new byte[16];
      require(audio.size() == 128 && audio.readAt(61, out, 4, 8) == 3 && out[6] == 63, "partial MP3 window");
      try { audio.publish(128, false); throw new AssertionError("unwritten bytes"); }
      catch (IOException expected) { /* no speculative file reads */ }
      var waiting = worker.submit(() -> audio.readAt(127, out, 0, 1));
      Files.write(path, java.util.Arrays.copyOfRange(bytes, 64, 128), java.nio.file.StandardOpenOption.APPEND);
      audio.publish(128, false);
      try { waiting.get(100, TimeUnit.MILLISECONDS); throw new AssertionError("unchecked EOF"); }
      catch (java.util.concurrent.TimeoutException expected) { /* final byte still gated */ }
      audio.publish(128, true);
      require(waiting.get(2, TimeUnit.SECONDS) == 1 && out[0] == 127, "final MP3 byte lost");
      require(audio.readAt(128, out, 0, 1) == -1, "MP3 EOF");
      File installed = path.resolveSibling("saved.mp3").toFile();
      require(path.toFile().renameTo(installed) && !Files.exists(path), "offline copy was not published by rename");
      require(audio.readAt(120, out, 0, 4) == 4 && out[0] == 120, "running decoder lost its file after installation");
      require(installed.renameTo(path.toFile()), "restore temporary proof file");
      revoked.set(true);
      try { audio.readAt(0, out, 0, 1); throw new AssertionError("revoked MP3"); }
      catch (IOException expected) { /* cached bytes also require the lease */ }
    } finally { worker.shutdownNow(); }
    var closed = new GrowingAudioFile(path.toFile(), bytes.length, () -> false);
    closed.publish(64, false);
    var pending = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
      try { closed.readAt(65, new byte[1], 0, 1); return false; }
      catch (IOException expected) { return true; }
    });
    closed.close();
    require(pending.get(2, TimeUnit.SECONDS), "closed MP3 read survived");
    System.arraycopy("ftyp".getBytes(StandardCharsets.US_ASCII), 0, bytes, 4, 4);
    Files.write(path, bytes);
    require(MediaHttpsFile.detectFileAudio(path.toFile()).equals("m4a"), "MP3 name bypassed movie detection");
    try { new GrowingAudioFile(path.toFile(), bytes.length, () -> false).close(); throw new AssertionError("container as MP3"); }
    catch (IOException expected) { /* M4A requires complete structural validation */ }
    Files.delete(path);
  }

  private static void proveCheckpoint(File root) throws IOException {
    String token = "a".repeat(32);
    var entry = new ListeningCheckpoint(root, "u", "p", "app", "v", token);
    entry.save(1, 1868078, 100);
    var restart = new ListeningCheckpoint(root, "u", "p", "app", "v", token);
    require(restart.read(101).equals(new ListeningCheckpoint.Point(1, 1868078)), "lost after restart");
    for (var other : new ListeningCheckpoint[]{
        new ListeningCheckpoint(root, "u2", "p", "app", "v", token),
        new ListeningCheckpoint(root, "u", "p2", "app", "v", token),
        new ListeningCheckpoint(root, "u", "p", "app2", "v", token),
        new ListeningCheckpoint(root, "u", "p", "app", "v2", token),
        new ListeningCheckpoint(root, "u", "p", "app", "v", "b".repeat(32))}) {
      require(other.read(102) == null, "foreign playback position");
      other.clear(102);
    }
    require(restart.read(103) != null, "foreign cleanup");
    entry.save(1, 32, 104);
    require(entry.read(105).millis() == 32, "rewind ignored");
    require(entry.read(104 + ListeningCheckpoint.TTL_MS) == null, "expired checkpoint");
    entry.save(0, 123, 200);
    require(entry.read(100) == null, "clock rollback");
    entry.save(2, 28, 400);
    Files.write(new File(root, "listening-checkpoint-v1").toPath(), new byte[]{1});
    require(entry.read(401) == null, "damaged checkpoint");
  }

  private static void proveOfflineSaveReceipt(Path directory) throws Exception {
    String revision = "0".repeat(32);
    List<String> keys = List.of("a".repeat(64), "b".repeat(64), "c".repeat(64));
    var owner = new OfflineSaveReceipt(directory.toFile(), "user", "publisher", "app", "version", revision);
    byte[] plan = OfflineSaveReceipt.digest("wifi", "https://example.org/a.mp3?private-token=test", "mp3");
    long time = 1_000;
    owner.write(plan, OfflineSaveReceipt.State.INTERRUPTED, keys, time);
    var receipt = owner.read(time);
    require(receipt != null && MessageDigest.isEqual(plan, receipt.plan()), "exact approved list lost");
    require(!MessageDigest.isEqual(plan, OfflineSaveReceipt.digest("save", "https://example.org/a.mp3?private-token=test", "mp3")),
        "saved mode no longer affects the independent job");
    require(!MessageDigest.isEqual(plan, OfflineSaveReceipt.digest("wifi", "https://example.org/a.mp3?private-token=test", "m4a")),
        "saved source format no longer affects the independent job");
    require(!new String(Files.readAllBytes(directory.resolve("offline-save-receipt-v1")),
        java.nio.charset.StandardCharsets.ISO_8859_1).contains("private-token"), "save receipt retained URL material");
    for (var other : List.of(
        new OfflineSaveReceipt(directory.toFile(), "other", "publisher", "app", "version", revision),
        new OfflineSaveReceipt(directory.toFile(), "user", "other", "app", "version", revision),
        new OfflineSaveReceipt(directory.toFile(), "user", "publisher", "other", "version", revision),
        new OfflineSaveReceipt(directory.toFile(), "user", "publisher", "app", "other", revision),
        new OfflineSaveReceipt(directory.toFile(), "user", "publisher", "app", "version", "f".repeat(32)))) {
      require(other.read(time) == null, "save receipt crossed a scope boundary");
    }
    require(owner.read(time - 1) == null && owner.read(time + OfflineSaveReceipt.TTL_MS) == null, "stale save receipt");
    var prefix = OfflineSaveReceipt.reconcile(receipt, key -> !key.equals(keys.get(1)));
    require(prefix.state() == OfflineSaveReceipt.State.INTERRUPTED && prefix.completed() == 1 && prefix.index() == 1 &&
        prefix.savedMask() == 0b101, "preserve the later file when the middle one was removed");
    var missingFirst = OfflineSaveReceipt.reconcile(receipt, key -> !key.equals(keys.get(0)));
    require(missingFirst.completed() == 0 && missingFirst.index() == 0 && missingFirst.savedMask() == 0b110,
        "preserve the two later files when the first one was removed");
    var complete = OfflineSaveReceipt.reconcile(receipt, key -> true);
    require(complete.state() == OfflineSaveReceipt.State.COMPLETED && complete.completed() == 3 &&
        complete.savedMask() == 0b111, "validated files finished before final receipt");
    owner.write(plan, OfflineSaveReceipt.State.COMPLETED, keys, time);
    var removed = OfflineSaveReceipt.reconcile(owner.read(time), key -> false);
    require(removed.state() == OfflineSaveReceipt.State.INTERRUPTED && removed.savedMask() == 0,
        "removed copies counted as completed");
    owner.write(plan, OfflineSaveReceipt.State.CANCELLED, keys, time);
    require(OfflineSaveReceipt.reconcile(owner.read(time), key -> true).state() == OfflineSaveReceipt.State.CANCELLED,
        "completed files erased explicit cancellation");
    for (List<String> invalid : List.of(List.of("../outside"), List.of(keys.get(0), keys.get(0)))) {
      try {
        owner.write(plan, OfflineSaveReceipt.State.INTERRUPTED, invalid, time);
        throw new AssertionError("invalid offline path accepted");
      } catch (IOException expected) { /* The installed receipt stays intact. */ }
    }
    Path path = directory.resolve("offline-save-receipt-v1");
    Files.write(path, new byte[]{0}, java.nio.file.StandardOpenOption.APPEND);
    require(owner.read(time) == null, "trailing receipt data accepted");
    Files.delete(path);
  }

  private static void proveChapterSelection(Path root) throws IOException {
    for (int version : new int[]{3, 4}) {
      var file = root.resolve("valid-chapters-" + version);
      byte[] tag = Files.readAllBytes(file);
      var chapters = AudioChapters.parse(tag);
      require(chapters.endAt(0, 3000) == 1500, "first chapter");
      require(chapters.endAt(1499, 3000) == 1500, "before transition");
      require(chapters.endAt(1500, 3000) == 3000, "second chapter");
      require(chapters.endAt(1500, 2999) == 0 && chapters.endAt(3000, 3000) == 0, "past duration");
      require(AudioChapters.read(file.toFile()).endAt(1000, 3000) == 1500, "offline chapter");
      for (int i = 0; i < tag.length; i++)
        require(AudioChapters.parse(java.util.Arrays.copyOf(tag, i)).endAt(0, 3000) == 0, "truncated ID3");
    }
    try (var files = Files.newDirectoryStream(root, "invalid-chapters-*")) {
      for (var file : files) require(AudioChapters.read(file.toFile()).endAt(0, 43_200_000) == 0,
          "unsafe chapter " + file);
    }
    System.out.println("Android ID3 chapter selection, duration, truncation and malformed cases passed.");
  }

  public static void main(String[] args) throws Exception {
    require(ListeningHost.supports("space.hypergolic"), "production listening");
    require(ListeningHost.supports("org.nostrocket.hypergolic.dev"), "development listening");
    require(!ListeningHost.supports("space.hypergolic.other") && !ListeningHost.supports(null), "untrusted listening host");
    proveChapterSelection(Path.of(args[0]));
    M4aStartupProof.run();
    proveCheckpoint(new File(args[0]));
    byte[] sample = new byte[16];
    try {
      MediaHttpsFile.detectAudio(sample);
      throw new AssertionError("unknown audio admitted");
    } catch (IOException expected) { /* unrecognized content */ }
    sample[0] = 'I'; sample[1] = 'D'; sample[2] = '3';
    require(MediaHttpsFile.detectAudio(sample).equals("mp3"), "MP3 detection");
    sample[0] = (byte) 255; sample[1] = (byte) 241;
    require(MediaHttpsFile.detectAudio(sample).equals("aac"), "ADTS detection");
    System.arraycopy("ftyp".getBytes(java.nio.charset.StandardCharsets.US_ASCII), 0, sample, 4, 4);
    require(MediaHttpsFile.detectAudio(sample).equals("m4a"), "MP4 container must go through audio-only validation");
    require(MediaViewport.bottomMargin(808, 0, 130) == 130, "home row behind player");
    require(MediaViewport.bottomMargin(808, 320, 130) == 320, "keyboard covers player");
    require(MediaViewport.bottomMargin(808, 40, 130) == 130, "player covers keyboard");
    require(MediaViewport.bottomMargin(90, 0, 130) == 90, "short viewport");
    require(MediaViewport.bottomMargin(808, 0, 0) == 0, "player closed");
    require(MediaViewport.guestHeight(1308, 0, 172) == 1136, "playing");
    require(MediaViewport.guestHeight(1308, 0, 205) == 1103, "paused heading wraps");
    require(MediaViewport.guestHeight(1308, 0, 295) == 1013, "large text");
    require(MediaViewport.guestHeight(1308, 410, 205) == 898, "keyboard stays above wrapped panel");
    require(MediaViewport.guestHeight(1308, 0, 0) == 1308, "full height after removal");
    proveGrowingMp3(Path.of(args[0], "in-progress.mp3"));
    proveOfflineSaveReceipt(Path.of(args[0]));
    proveIdleClock();
    proveVideoFit();
    proveApprovalFocus();
    proveMp3Selection();
    proveRanges();
    proveConditionalRanges();
    proveLeadingIndex(Files.readAllBytes(Path.of(args[0], "audio-ok-long-with-cover")));
    proveTrailingPadding(Files.readAllBytes(Path.of(args[0], "audio-ok-long-with-cover")));
    proveTrailingIndex(Files.readAllBytes(Path.of(args[0], "audio-ok-long-with-cover")));
    proveWindowLimits();
    proveReadAhead();
    proveFailureProgress();
    File destination = Path.of(args[0], "java-video.mp4").toFile();
    for (int i = 1; i < args.length; i++) {
      File file = new File(args[i]);
      int[] windows = {0};
      boolean valid = FiniteMp4.accepts(file, () -> windows[0]++);
      require(valid == file.getName().startsWith("ok-"), file.getName());
      if (file.getName().startsWith("audio-")) {
        require(FiniteMp4.acceptsAudio(file, () -> {}) == file.getName().startsWith("audio-ok-"), file.getName());
      }
      if (file.getName().equals("audio-ok-chapters")) {
        byte[] input = Files.readAllBytes(file.toPath());
        var first = new MediaHttpRange.Response(input.length, "\"v1\"", input, null, AUDIO);
        var cache = new ProgressiveAudioWindows(first, () -> false, (r, c) -> { throw new IOException(); });
        require(FiniteMp4.acceptsAudio(input.length, cache, () -> {}), "chapter references rejected");
        byte[] decoder = new byte[input.length];
        for (int j = 0; j < input.length; j++) require(cache.readAt(j, decoder, j, 1) == 1, "partial tag read");
        Path staged = file.toPath().resolveSibling("staged.m4a");
        Files.copy(file.toPath(), staged);
        require(FiniteMp4.prepareAudioFile(staged.toFile(), () -> {}), "private M4A rejected");
        require(java.util.Arrays.equals(decoder, Files.readAllBytes(staged)), "different offline representation");
        require(!java.util.Arrays.equals(input, decoder), "chapter track reached decoder");
        require(FiniteMp4.acceptsAudio(staged.toFile(), () -> {}), "staged file lost its sound track");
        require(new String(decoder, java.nio.charset.StandardCharsets.ISO_8859_1).split("free", -1).length == 3, "missing chapter mask");
        Files.delete(staged);
      }
      if (file.getName().equals("ok-mdat-before-moov")) require(windows[0] <= 3, "large mdat was not skipped");
    }

    for (String head : INVALID) reject(response(head, new PatternInput(3)), destination, () -> {});
    reject(response(HEAD + "Content-Length: 3\r\n", new PatternInput(2)), destination, () -> {});
    reject(response(HEAD + "Content-Length: 3\r\n", new PatternInput(4)), destination, () -> {});
    var expired = PublishedHttpsTransport.Deadline.afterMillis(0);
    reject(response(HEAD + "Content-Length: 3\r\n", new PatternInput(3)), destination, () -> expired.timeoutMs(1000));

    try {
      MediaHttpsFile.readResponse(response("HTTP/1.1 302 Found\r\nLocation: /target\r\n", new PatternInput(0)),
          destination, () -> {}, (n, total) -> { throw new AssertionError("redirect began a file"); });
      throw new AssertionError("Expected redirect");
    } catch (PublishedHttpsResponseReader.ResourceRedirect redirect) {
      require(redirect.location.equals("/target") && !destination.exists(), "redirect must not stage a file");
    }
    var body = new PatternInput(LARGE);
    reject(response(HEAD + "Content-Length: " + LARGE + "\r\n", body), destination, () -> {
      if (body.remaining < LARGE - 32768) throw new IOException("revoked");
    });
    require(body.remaining > 0, "revocation checked only after receiving all bytes");

    var last = new int[]{-1};
    MediaHttpsFile.readResponse(response(HEAD + "Content-Length: " + LARGE + "\r\nContent-Encoding: identity\r\n",
        new PatternInput(LARGE)), destination, () -> {}, (n, total) -> {
      require(total == LARGE && n > last[0], "invalid progress");
      last[0] = n;
    });
    require(destination.length() == LARGE && last[0] == LARGE, "short or missing large staging file");
    try {
      MediaHttpsFile.readResponse(response(HEAD + "Content-Length: 3\r\n", new PatternInput(3)), destination, () -> {}, (n, total) -> {});
      throw new AssertionError("overwrote staged file");
    } catch (IOException expected) {
      require(destination.length() == LARGE, "overlapping stage damaged the existing file");
    }
    Files.delete(destination.toPath());
    System.out.println("Android bounded 161 MiB copy passed on a 24 MiB Java heap, with malformed, expiry and cancellation cases.");
  }

  private static void proveMp3Selection() throws IOException {
    for (boolean resolved : new boolean[]{true, false}) {
      var redirect = PublishedHttpsMediaReader.routed(resolved, (input, abort, destination) -> {
        throw new PublishedHttpsResponseReader.ResourceRedirect("/next");
      });
      try {
        redirect.read(null, null, AUDIO);
        throw new AssertionError("redirect ignored");
      } catch (IOException failure) {
        require((failure instanceof PublishedHttpsResponseReader.ResourceRedirect) != resolved,
            "switching read mode must not renew redirect allowance");
      }
    }
    String ok = HEAD + "Content-Length: 128\r\n";
    String tag = "ETag: \"episode-v1\"\r\n";
    String dates = "Last-Modified: Wed, 21 Oct 2015 07:28:00 GMT\r\nDate: Wed, 21 Oct 2015 07:30:00 GMT\r\n";
    for (String probe : new String[]{ok, ok + tag + "Accept-Ranges: none\r\n",
        ok + "ETag: W/\"episode-v1\"\r\n" + dates}) {
      var input = response(probe, new PatternInput(128));
      require(PublishedHttpsMediaReader.readMediaLength(input, 128, AUDIO) == 128, "single MP3 response");
    }
    for (String probe : new String[]{ok + tag, ok + dates, ok + "Accept-Ranges: bytes\r\n" + tag}) {
      var body = new PatternInput(128);
      try {
        PublishedHttpsMediaReader.readMediaLength(response(probe, body), 128, AUDIO);
        throw new AssertionError("missed seekable MP3");
      } catch (PublishedHttpsMediaReader.SeekableCandidate candidate) {
        require(AUDIO.equals(candidate.destination) && body.remaining == 128, "wrong MP3 destination or consumed bytes");
      }
    }
    for (String invalid : new String[]{ok + tag + tag, ok + "Transfer-Encoding: chunked\r\n" + tag,
        HEAD + "Content-Length: 129\r\n" + tag, ok + "Content-Range: bytes 0-127/128\r\n" + tag}) {
      try {
        PublishedHttpsMediaReader.readMediaLength(response(invalid, new PatternInput(128)), 128, AUDIO);
        throw new AssertionError("invalid MP3 framing");
      } catch (PublishedHttpsMediaReader.SeekableCandidate candidate) {
        throw new AssertionError("bad framing selected ranges", candidate);
      } catch (IOException expected) { /* framing must pass first */ }
    }
  }

  private static void proveRanges() throws IOException {
    var index = java.nio.ByteBuffer.allocate(64).putInt(36).putInt(0x66747970);
    index.putInt(36, 886410).putInt(40, 0x6d6f6f76);
    require(PublishedHttpsMediaReader.largeLeadingIndex(index.array()), "missed leading index");
    index.putInt(36, 0x7fffffff);
    require(!PublishedHttpsMediaReader.largeLeadingIndex(index.array()), "oversized index hint");
    index.putInt(0, -1);
    require(!PublishedHttpsMediaReader.largeLeadingIndex(index.array()), "negative index hint");
    var prefix = new MediaHttpRange.Response(5L << 20, "v1", new byte[1 << 20], null, AUDIO);
    var warm = new ProgressiveAudioWindows(prefix, () -> false, (r, c) -> { throw new AssertionError("tail fetched again"); });
    byte[] padding = new byte[1 << 20];
    padding[32] = 65;
    warm.installTail(new MediaHttpRange.Response(prefix.total(), prefix.tag(), padding, null, AUDIO));
    warm.afterMediaData(900000, (4 << 20) + 32);
    byte[] cached = new byte[1];
    warm.read((4 << 20) + 32, cached, 1);
    require(cached[0] == 65, "unavailable cached padding");
    warm.close();
    var range = new MediaHttpRange(0);
    String head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\n";
    String matching = head + "ETag: \"episode-v1\"\r\nConnection: Upgrade, close\r\n";
    var first = PublishedHttpsMediaReader.readMediaRange(response(matching, new PatternInput(3)), range, null, () -> false, AUDIO);
    require(first.total() == 3 && first.bytes().length == 3, "bounded range body mismatch");
    String sequential = "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n";
    try {
      PublishedHttpsMediaReader.readMediaRange(response(sequential, new PatternInput(3)), range, null, () -> false, AUDIO);
      throw new AssertionError("Sequential origin must select the file fallback");
    } catch (MediaHttpRange.Unavailable expected) { /* Initial request only. */ }
    String unquoted = head + "ETag: episode-v1\r\n";
    String[] noValidator = {head, head + "ETag:\r\n", head + "ETag: \"\"\r\n",
        head + "ETag: W/\"episode-v1\"\r\n", unquoted};
    for (String probe : noValidator) {
      try {
        PublishedHttpsMediaReader.readMediaRange(response(probe, new PatternInput(3)), range, null, () -> false, AUDIO);
        throw new AssertionError("Initial range without a strong validator must restart as one whole file");
      } catch (MediaHttpRange.Unavailable expected) { /* Discard the range. */ }
    }
    for (String probe : new String[] {unquoted.replace("0-2/3", "1-2/3"), unquoted.replace("Length: 3", "Length: 2"),
        unquoted.replace("0-2/3", "0-3/4").replace("Length: 3", "Length: 4"),
        unquoted.replace("0-2/3", "0-1/2").replace("Length: 3", "Length: 2")}) {
      try {
        PublishedHttpsMediaReader.readMediaRange(response(probe, new PatternInput(3)), range, null, () -> false, AUDIO);
        throw new AssertionError("Invalid initial range accepted");
      } catch (MediaHttpRange.Unavailable unexpected) { throw new AssertionError(unexpected); }
      catch (IOException expected) { /* Only a correctly framed initial range can select the fallback. */ }
    }
    for (String invalid : new String[] {sequential, head, unquoted, head + "ETag: W/\"episode-v1\"\r\n", head + "ETag: \"episode-v2\"\r\n",
        matching.replace("0-2/3", "1-2/3"), matching.replace("0-2/3", "0-2/*"), matching.replace("206", "200"),
        matching + "ETag: \"episode-v1\"\r\n", matching.replace("Upgrade, close", "keep-alive, close")}) {
      try {
        PublishedHttpsMediaReader.readMediaRange(response(invalid, new PatternInput(3)), range, first, () -> false, AUDIO);
        throw new AssertionError("Invalid range accepted");
      } catch (MediaHttpRange.Unavailable unexpected) { throw new AssertionError(unexpected); }
      catch (IOException expected) { /* No bytes cross a failing range boundary. */ }
    }
  }

  private static void proveConditionalRanges() throws IOException {
    var probe = new MediaHttpRange(0);
    var tail = new MediaHttpRange(MediaHttpRange.WINDOW);
    String head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-262143/262147\r\nContent-Length: 262144\r\n";
    String next = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 262144-262146/262147\r\nContent-Length: 3\r\n";
    String modified = "Wed, 22 Jul 2026 22:57:23 GMT";
    String dates = "Last-Modified: " + modified + "\r\nDate: Wed, 22 Jul 2026 22:58:23 GMT\r\n";
    String tag = "ETag: audio-v1\r\n";
    String later = dates.replace("22:58:23", "22:58:30");
    require(probe.header(null).equals("Range: bytes=0-262143\r\n"), "Probe must be unconditional");
    for (String token : new String[]{"", tag}) {
      var first = PublishedHttpsMediaReader.readMediaRange(response(head + dates + token,
          new ByteArrayInputStream(new byte[MediaHttpRange.WINDOW])), probe, null, () -> false, AUDIO);
      require(AUDIO.equals(first.effectiveUrl()) && modified.equals(first.modified()), "Lost effective URL or modification date");
      require(tail.header(first).equals("Range: bytes=262144-524287\r\nIf-Range: " + modified + "\r\n"),
          "Use only the strong date in the conditional request");
      var last = PublishedHttpsMediaReader.readMediaRange(response(next + later + token,
          new PatternInput(3)), tail, first, () -> false, AUDIO);
      require(last.total() == 262147 && last.bytes().length == 3, "Expected bounded final window");
      String valid = next + later + token;
      for (String invalid : new String[] {HEAD + "Content-Length: 3\r\n", next + token,
          valid.replace("22:57:23", "22:57:24"), valid.replace("22:58:30", "22:58:22"),
          valid.replace("262147", "262148"), valid.replace("262144-", "262143-"),
          valid + "Date: " + modified + "\r\n", valid + "Last-Modified: " + modified + "\r\n",
          next + later + "ETag: audio-v2\r\n", next + later + (token.isEmpty() ? tag : ""),
          "HTTP/1.1 302 Found\r\nLocation: https://redirect.example.org/track\r\n"}) {
        rejectConditional(invalid, tail, first, AUDIO, 3);
      }
      rejectConditional(valid, tail, first, AUDIO + "?other", 3);
      rejectConditional(valid, tail, first, AUDIO, 2);
      rejectConditional(valid, tail, first, AUDIO, 4);
    }
    String tiny = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\n";
    for (String invalid : new String[] {dates.replace("22:58:23", "22:58:22"), dates.replace("22:57:23", "22:59:23"),
        dates.replace("Wed", "Thu"), dates.replace("Jul", "jul"), dates.replace("GMT", "UTC"),
        dates.replace("22 Jul", "32 Jul"), dates + "ETag: W/\"weak\"\r\n", dates + "ETag: \"\"\r\n",
        dates + "ETag: malformed tag\r\n", dates + "ETag:\r\n", "Last-Modified: " + modified + "\r\n"}) {
      try {
        PublishedHttpsMediaReader.readMediaRange(response(tiny + invalid, new PatternInput(3)), probe, null, () -> false, AUDIO);
        throw new AssertionError("Invalid date validator accepted");
      } catch (MediaHttpRange.Unavailable expected) { /* Whole-file fallback is still required. */ }
    }
    var quoted = PublishedHttpsMediaReader.readMediaRange(response(tiny + dates + "ETag: \"v1\"\r\n",
        new PatternInput(3)), probe, null, () -> false, AUDIO);
    rejectConditional("HTTP/1.1 302 Found\r\nLocation: /changed\r\n", tail, quoted, AUDIO, 0);
    rejectConditional(tiny + dates + "ETag: \"v1\"\r\n", probe, quoted, AUDIO + "?different", 3);
    require(quoted.modified() == null && !tail.header(quoted).contains("If-Range"), "Strong ETag must take precedence");
  }

  private static void rejectConditional(String headers, MediaHttpRange tail, MediaHttpRange.Response first,
      String url, int size) throws IOException {
    try {
      PublishedHttpsMediaReader.readMediaRange(response(headers, new PatternInput(size)), tail, first, () -> false, url);
      throw new AssertionError("Invalid conditional response accepted");
    } catch (MediaHttpRange.Unavailable | PublishedHttpsResponseReader.ResourceRedirect error) {
      throw new AssertionError("Conditional ranges cannot redirect or fall back", error);
    } catch (IOException expected) { /* No replacement bytes delivered. */ }
  }

  private static void proveLeadingIndex(byte[] audio) throws IOException {
    int size = MediaHttpRange.WINDOW, padding = 3 * size;
    byte[] prefix = new byte[size];
    int movieLength = audio.length - 20 - 14;
    ByteBuffer.wrap(prefix).put(audio, 0, 20).putInt(movieLength + padding).putInt(0x6d6f6f76)
        .putInt(padding).putInt(0x66726565);
    byte[] index = new byte[padding];
    ByteBuffer.wrap(index, 2 * size + 28, movieLength).put(audio, 28, movieLength - 8)
        .putInt(13 * size - 20 - padding - movieLength).putInt(0x6d646174);
    var initial = new MediaHttpRange.Response(13L * size, "\"v1\"", prefix, null, AUDIO);
    var calls = new AtomicInteger();
    var windows = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
      calls.incrementAndGet();
      if (range.start == size && range.end == 4L * size - 1) return index;
      require(range.start >= 4L * size, "refetched leading index");
      return new byte[size];
    });
    require(FiniteMp4.acceptsAudio(initial.total(), windows, () -> {}), "leading movie rejected");
    byte[] sample = new byte[1];
    for (int i = 4; i <= 11; i++) windows.readAt((long)i * size, sample, 0, 1);
    int before = calls.get();
    for (int i : new int[]{3, 1, 2, 11}) windows.readAt((long)i * size, sample, 0, 1);
    require(before == 9 && calls.get() == before, "index probe displaced active audio");
  }

  private static void proveTrailingPadding(byte[] audio) throws IOException {
    int size = MediaHttpRange.WINDOW, dataEnd = 13 * size, padding = 3 * size;
    int total = dataEnd + padding + 60;
    byte[] bytes = java.util.Arrays.copyOf(audio, total);
    ByteBuffer boxes = ByteBuffer.wrap(bytes);
    boxes.putInt(audio.length - 14, dataEnd - (audio.length - 14));
    boxes.position(dataEnd);
    boxes.putInt(padding).putInt(0x66726565);
    var initial = new MediaHttpRange.Response(total, "\"v1\"", java.util.Arrays.copyOf(bytes, 4 * size), null, AUDIO);
    for (boolean valid : new boolean[]{true, false}) {
      boxes.position(dataEnd + padding);
      boxes.putInt(60).putInt(valid ? 0x66726565 : 0x70737368); // free or forbidden pssh
      var calls = new AtomicInteger();
      var windows = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
        calls.incrementAndGet();
        require(range.start <= dataEnd && range.end == total - 1, "split padding requests");
        return java.util.Arrays.copyOfRange(bytes, (int)range.start, total);
      });
      require(FiniteMp4.acceptsAudio(total, windows, () -> {}) == valid, "unchecked trailing box");
      require(calls.get() == 1, "repeated padding read");
      windows.close();
    }
  }

  private static void proveTrailingIndex(byte[] audio) throws IOException {
    // Move the existing fixture's moov behind a sparse extended-size mdat and padding.
    int index = 32 * 1024 * 1024 + 123, padding = 5 * MediaHttpRange.WINDOW;
    int movieLength = audio.length - 20 - 14; // Exclude ftyp and the original small mdat.
    byte[] prefix = new byte[MediaHttpRange.WINDOW];
    ByteBuffer.wrap(prefix).put(audio, 0, 20).putInt(1).putInt(0x6d646174).putLong(index - 20L);
    int probe = 64 * 1024;
    byte[] suffix = new byte[probe + padding + movieLength];
    ByteBuffer.wrap(suffix, probe, padding).putInt(padding).putInt(0x66726565);
    System.arraycopy(audio, 20, suffix, probe + padding, movieLength);
    int total = index + padding + movieLength;
    String date = "Wed, 22 Jul 2026 22:57:23 GMT";
    var initial = new MediaHttpRange.Response(total, null, prefix, date, AUDIO);
    int[] requests = {0};
    boolean[] revoked = {false};
    var windows = new ProgressiveAudioWindows(initial, () -> revoked[0], (range, cancelled) -> {
      ++requests[0];
      require(range.header(initial).equals("Range: bytes=" + (index - probe) + "-" + (total - 1) +
          "\r\nIf-Range: " + date + "\r\n"), "tail range or condition changed");
      String headers = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + range.start + "-" + range.end +
          "/" + total + "\r\nContent-Length: " + suffix.length + "\r\nLast-Modified: " + date +
          "\r\nDate: Wed, 22 Jul 2026 22:58:23 GMT\r\n";
      try {
        PublishedHttpsMediaReader.readMediaRange(response(headers.replace("22:57:23", "22:57:22"),
            new ByteArrayInputStream(suffix)), range, initial, cancelled, AUDIO);
        throw new AssertionError("changed index validator accepted");
      } catch (MediaHttpRange.Unavailable unexpected) { throw new AssertionError(unexpected); }
      catch (IOException expected) { /* Never splice a replacement index into a session. */ }
      return PublishedHttpsMediaReader.readMediaRange(response(headers, new ByteArrayInputStream(suffix)),
          range, initial, cancelled, AUDIO).bytes();
    });
    require(FiniteMp4.acceptsAudio(total, windows, () -> {}), "extended mdat with a trailing movie rejected");
    byte[] sample = new byte[8];
    windows.read(index - probe, sample, 8);
    windows.read(0, sample, 8);
    windows.read(index + padding, sample, 8);
    require(ByteBuffer.wrap(sample).getInt(4) == 0x6d6f6f76 && requests[0] == 1, "decoder refetched validated index");
    require(windows.readAt(total - 1L, sample, 0, 8) == 1 && windows.readAt(total, sample, 0, 8) == -1, "short final read");
    revoked[0] = true;
    try { windows.read(index, sample, 8); throw new AssertionError("revoked cached read"); }
    catch (IOException expected) { require(requests[0] == 1, "revocation triggered a new request"); }

    var malformed = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
      throw new AssertionError("malformed mdat triggered a tail request");
    });
    ByteBuffer.wrap(prefix).putLong(28, total);
    require(!FiniteMp4.acceptsAudio(total, malformed, () -> {}), "out-of-file mdat accepted");
  }

  private static void proveWindowLimits() throws IOException {
    int size = MediaHttpRange.WINDOW;
    byte[] body = new byte[size], sample = new byte[1];
    var initial = new MediaHttpRange.Response(20L * size, "\"v1\"", body, null, AUDIO);
    int[] requests = {0};
    var windows = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
      if (++requests[0] == 1) {
        require(range.end - range.start + 1 == MediaHttpRange.MAX_TAIL, "tail exceeded bound");
        throw new SocketTimeoutException("slow tail");
      }
      require(range.end - range.start + 1 == size, "expected ordinary window");
      return body;
    });
    windows.afterMediaData(32, 12 * size);
    windows.read(12 * size, sample, 1);
    require(requests[0] == 2, "failed tail did not retry as one small window");
    int remaining = (int)((MediaHttpRange.MAX_TRANSFER - MediaHttpRange.MAX_TAIL) / size) - 2;
    for (int i = 0; i < remaining; i++) windows.read((1 + i % 2) * size, sample, 1);
    try { windows.read(3 * size, sample, 1); throw new AssertionError("retry not charged"); }
    catch (IOException expected) { require(requests[0] == remaining + 2, "over-budget fetch"); }

    var oversized = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
      require(range.start == 11 * size && range.end == 12 * size - 1, "oversized tail coalesced");
      return body;
    });
    oversized.afterMediaData(32, 11 * size);
    oversized.read(11 * size, sample, 1);
    oversized.close();
    try { oversized.read(0, sample, 1); throw new AssertionError("cached prefix after close"); }
    catch (IOException expected) { /* Closing invalidates every window. */ }

    requests[0] = 0;
    var invalid = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
      require(++requests[0] == 1, "retried invalid tail");
      throw new IOException("representation changed");
    });
    invalid.afterMediaData(32, 12 * size);
    try { invalid.read(12 * size, sample, 1); throw new AssertionError("accepted invalid tail"); }
    catch (IOException expected) { require(invalid.isCancelled(), "invalid representation still readable"); }
  }

  private static void await(CountDownLatch gate) throws IOException {
    try {
      if (!gate.await(5, TimeUnit.SECONDS)) throw new AssertionError("read-ahead did not settle");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IOException("interrupted proof", e);
    }
  }

  private static void proveFailureProgress() {
    require(MediaHttpRange.initial("m4a").end == 1048575, "M4A prefix fragmented");
    for (String format : new String[]{"mp3", "aac", "detect"}) {
      require(MediaHttpRange.initial(format).end == 262143, "oversized generic audio probe");
    }
    var progress = new MediaPlaybackPosition();
    var normal = MediaPlaybackPosition.Motion.NORMAL;
    require(progress.motion(true, 61357, 0) == normal, "early stall");
    require(progress.motion(true, 61357, 4999) == normal, "short jitter");
    require(progress.motion(true, 61357, 5000) == MediaPlaybackPosition.Motion.WAITING, "false playing state");
    require(progress.motion(true, 61357, 30000) == MediaPlaybackPosition.Motion.STALLED, "stuck clock");
    require(progress.motion(false, 61357, 30001) == normal, "pause did not reset clock");
    require(progress.motion(true, 61357, 100000) == normal, "resume inherited stall");
    require(progress.motion(true, 46357, 135000) == normal, "remote rewind ignored");
    require(progress.motion(true, 46358, 145000) == normal, "advancing clock stalled");
    int limit = 43_200_000;
    require(progress.seconds(null, -1, limit, 0, true) == null, "invented progress before preparation");
    require(progress.seconds(null, -1, limit, 93000, true) == 93.0, "lost resume before preparation");
    progress.seconds(99881, 3000000, limit, 93000, false);
    progress.seconds(1510615, 3000000, limit, 93000, false);
    progress.seconds(-1, 3000000, limit, 93000, false);
    progress.seconds(4000000, 3000000, limit, 93000, false);
    require(progress.seconds(null, -1, limit, 93000, true) == 1510.615, "final state lost locked progress");
    progress.seconds(45000, 3000000, limit, 93000, false);
    require(progress.seconds(null, -1, limit, 93000, true) == 45.0, "backward seek used high-water mark");
    progress.seconds(0, 3000000, limit, 93000, false);
    require(progress.seconds(null, -1, limit, 93000, true) == 0.0, "seek to zero lost");
    require(new MediaPlaybackPosition().seconds(null, -1, limit, 0, true) == null, "cross-session progress");
  }

  private static void proveReadAhead() throws Exception {
    int size = MediaHttpRange.WINDOW;
    byte[] prefix = new byte[size], sample = new byte[1];
    var initial = new MediaHttpRange.Response(size + 17L, "\"v1\"", prefix, null, AUDIO);
    var attempts = new AtomicInteger();
    var worker = Executors.newSingleThreadExecutor();
    try {
      var began = new CountDownLatch(1);
      var finish = new CountDownLatch(1);
      var source = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
        attempts.incrementAndGet();
        require(range.start == size && range.end == size + 16L, "speculated outside representation");
        began.countDown();
        await(finish);
        byte[] bytes = new byte[17];
        bytes[0] = 42;
        return bytes;
      });
      source.readAt(0, sample, 0, 1); // Decoder preparation.
      source.playback(worker);
      source.read(0, sample, 1); // MP4 validation.
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      require(attempts.get() == 0, "read-ahead before a playing decoder read");
      source.readAt(0, sample, 0, 1);
      await(began);
      require(source.readAt(size - 1, sample, 0, 1) == 1, "current window waited for network");
      finish.countDown();
      require(source.readAt(size, sample, 0, 1) == 1 && sample[0] == 42, "prefetched bytes lost");
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      require(attempts.get() == 1, "duplicate fetch or read-ahead beyond EOF");
      source.close();

      // A decoder burst can consume four windows before another connection
      // completes. Make a timeout on the second one recover before the burst.
      var burstCalls = new AtomicInteger();
      var filled = new CountDownLatch(1);
      var burst = new ProgressiveAudioWindows(
          new MediaHttpRange.Response(10L * size, "\"v1\"", prefix, null, AUDIO),
          () -> false, (range, cancelled) -> {
            if (range.start == 9L * size) return new byte[size];
            int call = burstCalls.incrementAndGet();
            if (call == 2) throw new SocketTimeoutException("slow second window");
            byte[] bytes = new byte[size];
            bytes[0] = (byte)(range.start / size);
            if (call == 6) filled.countDown();
            return bytes;
          });
      burst.afterMediaData(32, 9 * size + 65536);
      burst.read(9 * size + 65536, sample, 1);
      burst.playback(worker);
      burst.readAt(0, sample, 0, 1);
      await(filled);
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      require(burstCalls.get() == 6, "unbounded speculative work");
      var blocked = new CountDownLatch(1);
      worker.submit(() -> { await(blocked); return null; });
      try {
        for (int i = 1; i <= 3; i++) {
          require(burst.readAt((long)i * size, sample, 0, 1) == 1 && sample[0] == i, "wrong burst bytes");
        }
        require(burst.readAt(9L * size, sample, 0, 1) == 1, "index probe failed");
        // Crossing a boundary can trigger a look-back to the previous sample.
        // The worker is blocked, so any refetch or lost queue is observable.
        for (int i : new int[]{2, 0, 1, 3, 4}) {
          require(burst.readAt((long)i * size, sample, 0, 1) == 1, "decoder look-back failed");
          require(sample[0] == (i == 0 ? prefix[0] : i), "wrong cached sample");
        }
        require(burstCalls.get() == 6, "decoder needed synchronous network");
        burst.playback(null);
      } finally { blocked.countDown(); }
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      burst.readAt(5L * size, sample, 0, 1);
      require(burstCalls.get() == 7, "paused session reused speculative bytes");
      burst.close();

      var longer = new MediaHttpRange.Response(5L * size, "\"v1\"", prefix, null, AUDIO);
      for (String action : new String[]{"pause", "seek", "close", "revoke"}) {
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var drained = new CountDownLatch(1);
        var revoked = new AtomicBoolean();
        var observed = new AtomicBoolean();
        var windows = new ProgressiveAudioWindows(longer, revoked::get, (range, cancelled) -> {
          if (range.start == 3L * size) return prefix;
          require(range.start == size, "unexpected extra fetch");
          started.countDown();
          await(release);
          observed.set(cancelled.isCancelled());
          return prefix;
        });
        windows.playback(worker);
        windows.readAt(0, sample, 0, 1);
        await(started);
        switch (action) {
          case "pause" -> windows.playback(null);
          case "seek" -> windows.readAt(3L * size, sample, 0, 1);
          case "close" -> require(windows.close(drained::countDown) && drained.getCount() == 1, "early reservation release");
          case "revoke" -> revoked.set(true);
          default -> throw new AssertionError(action);
        }
        release.countDown();
        worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
        require(observed.get(), action + " did not cancel read-ahead");
        if (action.equals("close")) await(drained);
        if (action.equals("pause") || action.equals("seek")) {
          require(!windows.isCancelled(), "obsolete fetch retired the player");
          windows.playback(null);
          windows.readAt(0, sample, 0, 1);
        } else {
          try { windows.readAt(0, sample, 0, 1); throw new AssertionError("cached read after " + action); }
          catch (IOException expected) { /* No stale or cached data after teardown. */ }
        }
        windows.close();
      }

      attempts.set(0);
      var changed = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
        attempts.incrementAndGet();
        throw new IOException("representation changed");
      });
      changed.playback(worker);
      changed.readAt(0, sample, 0, 1);
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      try { changed.readAt(size, sample, 0, 1); throw new AssertionError("changed prefetch accepted"); }
      catch (IOException expected) { require(attempts.get() == 1 && changed.isCancelled(), "changed prefetch retried"); }

      attempts.set(0);
      var slow = new ProgressiveAudioWindows(initial, () -> false, (range, cancelled) -> {
        if (attempts.incrementAndGet() == 1) throw new SocketTimeoutException("slow read-ahead");
        return new byte[17];
      });
      slow.playback(worker);
      slow.readAt(0, sample, 0, 1);
      worker.submit(() -> {}).get(5, TimeUnit.SECONDS);
      require(attempts.get() == 1, "retried unused window");
      slow.readAt(size, sample, 0, 1);
      require(attempts.get() == 2, "missing on-demand retry");
      slow.close();
    } finally {
      worker.shutdownNow();
      require(worker.awaitTermination(5, TimeUnit.SECONDS), "leaked read-ahead worker");
    }
  }

  private static void proveIdleClock() throws IOException {
    long[] time = {0};
    var idle = new PublishedHttpsResponseReader.TransferIdle(MediaHttpsFile.IDLE_MS, () -> time[0]);
    var cancelled = new AtomicBoolean();
    var guard = new PublishedHttpsMediaReader.RangeGuard(cancelled::get, true, () -> time[0]);
    var invalid = new IOException("invalid validator");
    require(guard.failure(invalid) == invalid, "generic failure became retryable");
    time[0] += 9_000_000_000L;
    require(!idle.expired(), "idle expired before first body progress");
    require(!guard.isCancelled(), "slow range cancelled before idle limit");
    guard.idle.progress();
    idle.progress();
    time[0] += 9_000_000_000L;
    require(!idle.expired(), "valid progress did not extend idle time");
    time[0] += 1_000_000_000L;
    require(idle.expired(), "no progress left idle open past the limit");
    require(guard.failure(invalid) == invalid, "late clock reclassified validation failure");
    require(guard.isCancelled(), "idle transfer was not aborted");
    require(guard.failure(invalid) == invalid, "concurrent timeout hid a rejected response");
    try {
      PublishedHttpsTransport.checkCancellation(guard);
      throw new AssertionError("stalled range stayed active");
    } catch (IOException abort) {
      require(guard.failure(abort) instanceof SocketTimeoutException, "idle abort lost retry");
    }
    var closed = new javax.net.ssl.SSLException("TLS socket closed");
    var failure = guard.failure(closed);
    require(failure instanceof SocketTimeoutException && failure.getCause() == closed, "idle close lost timeout");
    cancelled.set(true);
    try { guard.failure(failure); throw new AssertionError("timeout retried after cancellation"); }
    catch (IOException stopped) { require(!(stopped instanceof SocketTimeoutException), "retry after revocation"); }
    try { idle.progress(); throw new AssertionError("late data revived idle transfer"); }
    catch (java.net.SocketTimeoutException expected) { require(idle.expired(), "expired transfer revived"); }
  }

  private static InputStream response(String head, InputStream body) {
    return new SequenceInputStream(new ByteArrayInputStream((head + "\r\n").getBytes(StandardCharsets.US_ASCII)), body);
  }

  private static void reject(InputStream input, File destination, MediaHttpsFile.Check check) throws Exception {
    try {
      MediaHttpsFile.readResponse(input, destination, check, (n, total) -> {});
      throw new AssertionError("Invalid body was accepted");
    } catch (IOException expected) {
      require(!destination.exists(), "failed transfer retained its file");
    }
  }

  private static void require(boolean value, String description) {
    if (!value) throw new AssertionError(description);
  }

  private static final class PatternInput extends InputStream {
    int remaining;
    PatternInput(int remaining) { this.remaining = remaining; }
    @Override public int read() { return remaining-- > 0 ? 42 : -1; }
    @Override public int read(byte[] buffer, int offset, int length) {
      require(buffer.length <= 64 * 1024, "unbounded transfer buffer");
      int n = Math.min(length, remaining);
      if (n <= 0) return -1;
      java.util.Arrays.fill(buffer, offset, offset + n, (byte)42);
      remaining -= n;
      return n;
    }
  }
}
