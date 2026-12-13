package org.nostrocket.hypergolic.signercore;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONArray;

final class NativeBookmarkContent {
  private static final int MAX_BYTES = 65_536;
  private NativeBookmarkContent() {}

  private static String transform(NativeSigningKey key, String user, String input, boolean encrypt) {
    byte[] bytes = input.getBytes(StandardCharsets.UTF_8);
    byte[] output = null;
    try {
      if (bytes.length > MAX_BYTES) throw new NativeVault.Error("SIGNER_RESPONSE_INVALID");
      output = key.transport(user, bytes, encrypt);
      if (output.length > MAX_BYTES) throw new NativeVault.Error("SIGNER_RESPONSE_INVALID");
      return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(output)).toString();
    } catch (Exception error) { throw new NativeVault.Error("SIGNER_RESPONSE_INVALID"); }
    finally {
      Arrays.fill(bytes, (byte)0);
      if (output != null) Arrays.fill(output, (byte)0);
    }
  }

  static String decrypt(NativeSigningKey key, String user, String input) {
    if (input.length() > MAX_BYTES) throw new NativeVault.Error("SIGNER_RESPONSE_INVALID");
    NativeEvent event = NativeSignedEvent.verify(NativeRpcJson.object(input), user, MAX_BYTES).event;
    if (event.kind != 10003 || event.content.isEmpty()) throw new NativeVault.Error("SIGNER_RESPONSE_INVALID");
    return transform(key, user, event.content, false);
  }

  static String encrypt(NativeSigningKey key, String user, String input) {
    try {
      if (input.length() > MAX_BYTES) throw new IllegalArgumentException();
      JSONArray tags = new JSONArray(input);
      if (tags.length() > 256) throw new IllegalArgumentException();
      for (int index = 0; index < tags.length(); index++) {
        JSONArray tag = tags.getJSONArray(index);
        if (tag.length() == 0) throw new IllegalArgumentException();
        for (int field = 0; field < tag.length(); field++) {
          if (!(tag.get(field) instanceof String)) throw new IllegalArgumentException();
        }
      }
    } catch (Exception error) { throw new NativeVault.Error("SIGNER_RESPONSE_INVALID"); }
    return transform(key, user, input, true);
  }
}
