package org.nostrocket.hypergolic.host;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** One short-lived position. No URL, title, account name, grant or playable source. */
final class ListeningCheckpoint {
  static final long TTL_MS = 24L * 60 * 60 * 1000;
  record Point(int index, int millis) {
    boolean valid() { return index >= 0 && index < 4 && millis >= 0 && millis <= 43_200_000; }
  }

  private final File path;
  private final byte[] key;

  ListeningCheckpoint(File directory, String user, String publisher, String app, String version, String revision) {
    if (!revision.matches("[0-9a-f]{32}")) throw new IllegalArgumentException();
    path = new File(directory, "listening-checkpoint-v1");
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      for (String value : new String[]{user, publisher, app, version, revision}) {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        digest.update((byte)(bytes.length >>> 8));
        digest.update((byte)bytes.length);
        digest.update(bytes);
      }
      key = digest.digest();
    } catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
  }

  // All operations are ordered on the same private disk executor.
  void save(int index, int millis, long now) throws IOException {
    if (!new Point(index, millis).valid()) throw new IOException("Invalid position");
    File temp = new File(path.getPath() + ".tmp");
    try {
      try (var file = new FileOutputStream(temp); var out = new DataOutputStream(file)) {
        out.write(key);
        out.writeLong(now);
        out.writeInt(index);
        out.writeInt(millis);
        file.getFD().sync();
      }
      if (!temp.renameTo(path)) throw new IOException("Position unavailable");
    } finally { temp.delete(); }
  }

  Point read(long now) {
    if (!path.isFile()) return null;
    try (var in = new DataInputStream(new FileInputStream(path))) {
      byte[] scope = new byte[key.length];
      in.readFully(scope);
      long saved = in.readLong();
      Point point = new Point(in.readInt(), in.readInt());
      if (saved >= 0 && saved <= now && now - saved < TTL_MS && point.valid() && in.read() == -1)
        return MessageDigest.isEqual(key, scope) ? point : null;
    } catch (IOException unavailable) { /* Never infer a position from incomplete bytes. */ }
    path.delete();
    return null;
  }

  void clear(long now) {
    if (read(now) != null) path.delete();
  }
}
