package org.nostrocket.hypergolic.signercore;

import java.util.Arrays;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Platform HMAC callback for the reviewed native NIP-44 and NIP-49 implementations. Never registered with Expo. */
final class NativeTransportCrypto {
  private static final int MAX_KEY_BYTES = 1024; // The longest NIP-49 password.
  private NativeTransportCrypto() {}
  static byte[] hmac(byte[] key, byte[] message) {
    try {
      if (key == null || message == null || key.length < 1 || key.length > MAX_KEY_BYTES) return null;
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(key, "HmacSHA256"));
      return mac.doFinal(message);
    } catch (Exception failure) { return null; }
    finally {
      if (key != null) Arrays.fill(key, (byte)0);
      if (message != null) Arrays.fill(message, (byte)0);
    }
  }
}
