package org.nostrocket.hypergolic.host;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/** A backup-excluded receipt. Only the in-process owner holds the reviewed transfer URLs. */
final class OfflineSaveReceipt {
  enum State { INTERRUPTED, COMPLETED, CANCELLED }
  record Prior(byte[] plan, State state, List<String> keys) {}
  record Progress(State state, int completed, int index, int savedMask) {}

  static Progress reconcile(Prior prior, java.util.function.Predicate<String> saved) {
    int count = prior.keys.size(), savedMask = 0;
    for (int index = 0; index < count; index++) {
      if (saved.test(prior.keys.get(index))) savedMask |= 1 << index;
    }
    int completed = 0;
    while (completed < count && (savedMask & (1 << completed)) != 0) completed++;
    State state = prior.state;
    if (state != State.CANCELLED) state = completed == count ? State.COMPLETED : State.INTERRUPTED;
    return new Progress(state, completed, Math.min(completed, count - 1), savedMask);
  }

  static final long TTL_MS = 24L * 60 * 60 * 1000;
  private final File path;
  private final byte[] scope;

  OfflineSaveReceipt(File directory, String user, String publisher, String app, String version, String revision) {
    if (!revision.matches("[0-9a-f]{32}")) throw new IllegalArgumentException("Invalid save revision");
    path = new File(directory, "offline-save-receipt-v1");
    scope = digest(user, publisher, app, version, revision);
  }

  static byte[] digest(String... values) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      for (String value : values) {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        digest.update(ByteBuffer.allocate(4).putInt(bytes.length).array());
        digest.update(bytes);
      }
      return digest.digest();
    } catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
  }

  void write(byte[] plan, State state, List<String> keys, long now) throws IOException {
    if (plan.length != 32 || !validKeys(keys) || now < 0) throw new IOException("Invalid save receipt");
    File temp = new File(path.getPath() + ".tmp");
    try {
      try (var file = new FileOutputStream(temp); var out = new DataOutputStream(file)) {
        out.write(scope);
        out.write(plan);
        out.writeLong(now);
        out.writeByte(state.ordinal());
        out.writeByte(keys.size());
        for (String key : keys) out.write(key.getBytes(StandardCharsets.US_ASCII));
        file.getFD().sync();
      }
      if (!temp.renameTo(path)) throw new IOException("Save receipt unavailable");
    } finally { temp.delete(); }
  }

  Prior read(long now) {
    try (var in = new DataInputStream(new FileInputStream(path))) {
      byte[] storedScope = new byte[32], plan = new byte[32];
      in.readFully(storedScope);
      in.readFully(plan);
      long saved = in.readLong();
      int state = in.readUnsignedByte();
      if (!MessageDigest.isEqual(storedScope, scope) || saved < 0 || saved > now || now - saved >= TTL_MS ||
          state >= State.values().length) return null;
      int count = in.readUnsignedByte();
      if (count < 1 || count > 4) return null;
      var keys = new ArrayList<String>(count);
      for (int i = 0; i < count; i++) {
        byte[] key = new byte[64];
        in.readFully(key);
        keys.add(new String(key, StandardCharsets.US_ASCII));
      }
      return validKeys(keys) && in.read() == -1 ? new Prior(plan, State.values()[state], java.util.Collections.unmodifiableList(keys)) : null;
    } catch (IOException unreadable) { return null; }
  }

  private static boolean validKeys(List<String> keys) {
    return !keys.isEmpty() && keys.size() <= 4 && new HashSet<>(keys).size() == keys.size() &&
        keys.stream().allMatch(key -> key.matches("[0-9a-f]{64}"));
  }
}
