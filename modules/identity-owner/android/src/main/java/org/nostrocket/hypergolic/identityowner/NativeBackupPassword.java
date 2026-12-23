package org.nostrocket.hypergolic.identityowner;

import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.Arrays;

/** Rules and NIP-49 encoding for a backup password. */
public final class NativeBackupPassword {
  static final int MIN_CHARACTERS = 12;
  public static final int MAX_CHARACTERS = 256;
  static final String EXPLANATION = "Use at least 12 characters. A few unrelated words work well.\n\n"
      + "You need this password to restore the backup. Nobody can recover it for you, including Hypergolic.";
  private NativeBackupPassword() {}

  static String problem(CharSequence first, CharSequence second) {
    if (Character.codePointCount(first, 0, first.length()) < MIN_CHARACTERS) return "Use at least 12 characters.";
    return CharSequence.compare(first, second) == 0 ? null : "The passwords do not match.";
  }

  /** NFKC-normalized UTF-8, so the same password works on every keyboard. The caller clears the result. */
  public static byte[] bytes(CharSequence value) {
    // Normalizer can only return a String, which cannot be cleared. Plain ASCII never needs one.
    boolean ascii = true;
    for (int index = 0; index < value.length(); index++) if (value.charAt(index) > 127) { ascii = false; break; }
    CharSequence source = ascii ? value : Normalizer.normalize(value, Normalizer.Form.NFKC);
    char[] characters = new char[source.length()];
    for (int index = 0; index < characters.length; index++) characters[index] = source.charAt(index);
    ByteBuffer encoded = StandardCharsets.UTF_8.encode(CharBuffer.wrap(characters));
    byte[] result = new byte[encoded.remaining()];
    encoded.get(result);
    Arrays.fill(encoded.array(), (byte) 0);
    Arrays.fill(characters, '\0');
    return result;
  }
}
