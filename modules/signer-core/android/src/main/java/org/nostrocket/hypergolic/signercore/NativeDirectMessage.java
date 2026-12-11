package org.nostrocket.hypergolic.signercore;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import android.util.Base64;
import org.json.JSONArray;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

final class NativeDirectMessage {
  private static final int PLAINTEXT_BYTES = 8192;
  private static final int EVENT_BYTES = 25_000;
  private static final SecureRandom RANDOM = new SecureRandom();

  private NativeDirectMessage() {}

  static String decrypt(NativeSigningKey key, String user, String json) {
    if (json.length() > EVENT_BYTES) throw invalid();
    JSONObject object = NativeRpcJson.object(json);
    String sender = object.optString("pubkey");
    NativeEvent event = NativeSignedEvent.verify(object, sender, EVENT_BYTES).event;
    if (event.kind != 4) throw invalid();
    int recipients = 0;
    JSONArray tags = object.optJSONArray("tags");
    if (tags == null) throw invalid();
    for (int index = 0; index < tags.length(); index++) {
      JSONArray tag = tags.optJSONArray(index);
      if (tag != null && "p".equals(tag.optString(0))) {
        recipients++;
        if (tag.length() < 2 || !user.equals(tag.optString(1))) throw invalid();
      }
    }
    if (recipients != 1) throw invalid();
    return transform(key, sender, event.content, false, event.content.contains("?iv="));
  }

  static String encrypt(NativeSigningKey key, String recipient, String content, boolean legacy) {
    return transform(key, recipient, content, true, legacy);
  }

  private static String transform(NativeSigningKey key, String peer, String input, boolean encrypt, boolean legacy) {
    if (input.length() > EVENT_BYTES) throw invalid();
    byte[] source = input.getBytes(StandardCharsets.UTF_8), result = null;
    try {
      if (source.length == 0 || source.length > (encrypt ? PLAINTEXT_BYTES : EVENT_BYTES)) throw invalid();
      result = legacy ? nip04(key, peer, input, source, encrypt) : key.transport(peer, source, encrypt);
      if (result.length == 0 || result.length > (encrypt ? EVENT_BYTES : PLAINTEXT_BYTES)) throw invalid();
      return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(result)).toString();
    } catch (Exception error) { throw invalid(); }
    finally {
      Arrays.fill(source, (byte)0);
      if (result != null) Arrays.fill(result, (byte)0);
    }
  }

  private static byte[] nip04(NativeSigningKey key, String peer, String input, byte[] source, boolean encrypt) throws Exception {
    byte[] secret = key.nip04Key(peer);
    byte[] transformed = null;
    try {
      Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
      SecretKeySpec aes = new SecretKeySpec(secret, "AES");
      if (encrypt) {
        byte[] iv = new byte[16];
        RANDOM.nextBytes(iv);
        cipher.init(Cipher.ENCRYPT_MODE, aes, new IvParameterSpec(iv));
        transformed = cipher.doFinal(source);
        return (Base64.encodeToString(transformed, Base64.NO_WRAP) + "?iv=" + Base64.encodeToString(iv, Base64.NO_WRAP))
          .getBytes(StandardCharsets.US_ASCII);
      }
      String[] fields = input.split("\\?iv=", -1);
      if (fields.length != 2) throw invalid();
      byte[] ciphertext = canonicalBase64(fields[0]), iv = canonicalBase64(fields[1]);
      if (iv.length != 16 || ciphertext.length < 16 || ciphertext.length % 16 != 0 ||
          ciphertext.length > PLAINTEXT_BYTES + 16) throw invalid();
      cipher.init(Cipher.DECRYPT_MODE, aes, new IvParameterSpec(iv));
      return cipher.doFinal(ciphertext);
    } finally {
      Arrays.fill(secret, (byte)0);
      if (transformed != null) Arrays.fill(transformed, (byte)0);
    }
  }

  private static byte[] canonicalBase64(String field) {
    byte[] value = Base64.decode(field, Base64.NO_WRAP);
    if (!Base64.encodeToString(value, Base64.NO_WRAP).equals(field)) throw invalid();
    return value;
  }
  private static NativeVault.Error invalid() { return new NativeVault.Error("SIGNER_RESPONSE_INVALID"); }
}
