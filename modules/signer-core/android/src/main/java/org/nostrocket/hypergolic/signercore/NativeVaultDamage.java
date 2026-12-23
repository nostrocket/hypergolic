package org.nostrocket.hypergolic.signercore;

import java.util.Arrays;

/** Tells a stored record that can never be opened from one that is only unavailable for now. */
final class NativeVaultDamage {
  private NativeVaultDamage() {}
  static boolean is(RuntimeException failure) {
    if (!(failure instanceof NativeVault.Error)) return false;
    String code = ((NativeVault.Error) failure).code;
    return "RECOVERY_REQUIRED".equals(code) || "CORRUPT_METADATA".equals(code);
  }
  /** Reads the stored record again. Only one that still cannot be opened may be set aside. */
  static void require(NativeVaultFile file) {
    byte[] encoded = null;
    try {
      encoded = file.read();
      if (encoded != null) NativeVaultRecordCodec.decode(encoded).close();
    } catch (RuntimeException failure) {
      if (is(failure)) return;
      throw failure;
    } finally { if (encoded != null) Arrays.fill(encoded, (byte) 0); }
    throw new NativeVault.Error("READBACK_FAILED");
  }
}
