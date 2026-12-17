package org.nostrocket.hypergolic.host;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.Arrays;

/** Timestamp-only subset of ID3v2.3/4 CHAP. Never follow byte offsets, links or nested frames. */
final class AudioChapters {
  private static final int LIMIT = 32_768;
  static final AudioChapters EMPTY = new AudioChapters(new int[0]);
  private final int[] ranges;

  private AudioChapters(int[] ranges) { this.ranges = ranges; }

  int endAt(int positionMs, int durationMs) {
    for (int i = 0; i < ranges.length; i += 2) {
      if (positionMs >= ranges[i] && positionMs < ranges[i + 1] && ranges[i + 1] <= durationMs)
        return ranges[i + 1];
    }
    return 0;
  }

  static AudioChapters read(File file) {
    try (var input = new RandomAccessFile(file, "r")) {
      var bytes = new byte[(int) Math.min(input.length(), LIMIT)];
      input.readFully(bytes);
      return parse(bytes);
    } catch (IOException ignored) { return EMPTY; }
  }

  private static int number(byte[] bytes, int pos, boolean syncSafe) {
    int value = 0;
    for (int i = pos; i < pos + 4; i++) {
      if (syncSafe && bytes[i] < 0) return -1;
      value = (value << (syncSafe ? 7 : 8)) | (bytes[i] & 255);
    }
    return value;
  }

  static AudioChapters parse(byte[] b) {
    if (b.length < 10 || b[0] != 'I' || b[1] != 'D' || b[2] != '3' ||
        (b[3] != 3 && b[3] != 4) || b[4] != 0 || b[5] != 0) return EMPTY;
    int end = 10 + number(b, 6, true);
    if (end <= 10 || end > Math.min(LIMIT, b.length)) return EMPTY;
    int[] ranges = new int[256];
    int cursor = 10, count = 0, frames = 0;
    while (cursor < end && b[cursor] != 0) {
      if (++frames > 512 || end - cursor < 10 || b[cursor + 8] != 0 || b[cursor + 9] != 0) return EMPTY;
      for (int i = cursor; i < cursor + 4; i++) {
        if (!(b[i] >= 'A' && b[i] <= 'Z' || b[i] >= '0' && b[i] <= '9')) return EMPTY;
      }
      int size = number(b, cursor + 4, b[3] == 4);
      if (size <= 0 || size > end - cursor - 10) return EMPTY;
      int next = cursor + 10 + size;
      if (b[cursor] == 'C' && b[cursor + 1] == 'H' && b[cursor + 2] == 'A' && b[cursor + 3] == 'P') {
        int id = cursor + 10, pos = id;
        while (pos < next && b[pos] != 0) pos++;
        if (pos == id || pos - id > 128 || next - pos < 17 || count == ranges.length) return EMPTY;
        int start = number(b, pos + 1, false), finish = number(b, pos + 5, false);
        if (start < 0 || start >= finish || finish > 43_200_000 || count > 0 && start < ranges[count - 1] ||
            number(b, pos + 9, false) != -1 || number(b, pos + 13, false) != -1) return EMPTY;
        ranges[count++] = start;
        ranges[count++] = finish;
      }
      cursor = next;
    }
    while (cursor < end) if (b[cursor++] != 0) return EMPTY;
    return count == 0 ? EMPTY : new AudioChapters(Arrays.copyOf(ranges, count));
  }
}
