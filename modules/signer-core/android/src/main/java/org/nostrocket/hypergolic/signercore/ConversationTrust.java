package org.nostrocket.hypergolic.signercore;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only the native signer writes grants. Each account has a bounded, non-backup file. */
final class ConversationTrust {
  private static AtomicFile file(Context context, String user) {
    if (!user.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
    return new AtomicFile(new File(context.getNoBackupFilesDir(), "conversation-trust-" + user));
  }
  private static JSONArray rows(AtomicFile file) throws Exception {
    if (!file.getBaseFile().exists()) return new JSONArray();
    if (file.getBaseFile().length() > 1_048_576) throw new IllegalStateException();
    JSONArray rows = new JSONArray(new String(file.readFully(), StandardCharsets.UTF_8));
    if (rows.length() > 128) throw new IllegalStateException();
    return rows;
  }
  private static void save(AtomicFile file, JSONArray rows) throws Exception {
    byte[] data = rows.toString().getBytes(StandardCharsets.UTF_8);
    if (data.length > 1_048_576) throw new IllegalStateException();
    FileOutputStream output = file.startWrite();
    try {
      output.write(data);
      NativeVaultFile.SYSTEM_DURABILITY.syncFile(output);
      file.finishWrite(output);
    }
    catch (Exception error) { file.failWrite(output); throw error; }
    NativeVaultFile.SYSTEM_DURABILITY.syncDirectory(file.getBaseFile().getParentFile());
    if (!Arrays.equals(data, file.readFully())) throw new IOException("Conversation permission write failed");
  }
  private static int find(JSONArray rows, String scope) throws Exception {
    for (int i = 0; i < rows.length(); i++) if (scope.equals(rows.getString(i))) return i;
    return -1;
  }
  static synchronized boolean has(Context context, String scope) {
    try { return find(rows(file(context, new JSONArray(scope).getString(0))), scope) >= 0; }
    catch (Exception invalid) { return false; }
  }
  static synchronized boolean grant(Context context, String scope) {
    try {
      JSONArray fields = new JSONArray(scope);
      if (fields.length() != 8) return false;
      AtomicFile file = file(context, fields.getString(0));
      JSONArray rows = rows(file);
      if (find(rows, scope) >= 0) return true;
      if (rows.length() >= 128) return false;
      save(file, rows.put(scope));
      return true;
    } catch (Exception unavailable) { return false; }
  }
  static synchronized String list(Context context, String user) throws Exception {
    JSONArray rows = rows(file(context, user)), result = new JSONArray();
    for (int i = 0; i < rows.length(); i++) {
      String scope = rows.getString(i);
      JSONArray fields = new JSONArray(scope);
      if (fields.length() != 8 || !user.equals(fields.getString(0))) throw new IllegalStateException();
      result.put(new JSONObject().put("id",scope).put("publisher",fields.getString(1)).put("appId",fields.getString(2))
        .put("version",fields.getString(3)).put("room",fields.getString(5)).put("kind",fields.getInt(6)).put("group",fields.getString(7)));
    }
    return result.toString();
  }
  static synchronized void revoke(Context context, String user, String id) throws Exception {
    AtomicFile file = file(context,user);
    JSONArray rows = rows(file);
    int index = find(rows,id);
    if (index >= 0) { rows.remove(index); save(file,rows); }
  }
  static synchronized void clear(Context context, String user) throws Exception {
    AtomicFile file = file(context,user);
    if (file.getBaseFile().exists()) save(file, new JSONArray());
  }
  private ConversationTrust() {}
}
