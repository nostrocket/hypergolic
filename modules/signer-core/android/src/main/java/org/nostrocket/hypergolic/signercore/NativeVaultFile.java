package org.nostrocket.hypergolic.signercore;

import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.system.Os;
import android.system.OsConstants;
import java.io.FileDescriptor;
import java.io.IOException;
import java.io.File;
import java.io.FileOutputStream;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Single app-private authenticated record. A missing key, malformed record or uncertain write never resets it. */
final class NativeVaultFile {
  static final int MAX_CLEAR_BYTES = 131072;
  private static final byte[] HEADER = {'H', 'G', 'S', 'V', 2};
  private static final String ALIAS = "org.nostrocket.hypergolic.native-signing-v2";
  /** Records that could not be opened when an identity was restored. They are never read or changed again. */
  private static final String KEPT = "native-signer-damaged-";
  private final AtomicFile file;
  private final KeyStore keystore;
  // Native-only fault seam; the production constructor always uses checked OS barriers.
  interface Durability {
    void syncFile(FileOutputStream stream) throws Exception;
    void syncDirectory(File directory) throws Exception;
  }
  private final Durability durability;
  static final Durability SYSTEM_DURABILITY = new Durability() {
    public void syncFile(FileOutputStream stream) throws Exception { stream.getFD().sync(); }
    public void syncDirectory(File directory) throws Exception {
      FileDescriptor descriptor = Os.open(directory.getPath(),
        OsConstants.O_RDONLY | OsConstants.O_CLOEXEC | OsConstants.O_NOFOLLOW, 0);
      try {
        if (!OsConstants.S_ISDIR(Os.fstat(descriptor).st_mode)) throw new IOException("Not a directory");
        Os.fsync(descriptor);
      } finally { Os.close(descriptor); }
    }
  };

  NativeVaultFile(Context context) { this(context, SYSTEM_DURABILITY); }
  NativeVaultFile(Context context, Durability durability) {
    try {
      if (durability == null) throw new Exception();
      this.durability = durability;
      File directory = new File(context.getNoBackupFilesDir(), "native-signer");
      if (!directory.isDirectory() && !directory.mkdirs()) throw new Exception();
      file = new AtomicFile(new File(directory, "vault.bin"));
      keystore = KeyStore.getInstance("AndroidKeyStore"); keystore.load(null);
    } catch (Exception failure) { throw new NativeVault.Error("STORAGE_FAILURE"); }
  }
  private boolean exists() throws IOException {
    File base = file.getBaseFile();
    String[] entries = base.getParentFile().list();
    if (entries == null) throw new IOException("Vault directory is unavailable");
    return entries.length != 0;
  }
  private String[] kept() throws IOException {
    String[] entries = file.getBaseFile().getParentFile().getParentFile().list((parent, name) -> name.startsWith(KEPT));
    if (entries == null) throw new IOException("Vault directory is unavailable");
    return entries;
  }
  /**
   * Moves a record that cannot be opened out of the way, byte for byte, with one rename. Its wrapping key stays,
   * unless Android has invalidated it for good. Until a new record is stored, every open still asks for recovery.
   */
  synchronized void setAside() {
    try {
      File directory = file.getBaseFile().getParentFile(), parent = directory.getParentFile();
      // An empty directory moves too: it then marks the missing record, which only the wrapping key showed before.
      if (exists() || kept().length == 0) {
        int next = kept().length + 1;
        while (new File(parent, KEPT + next).exists()) next++;
        if (!directory.renameTo(new File(parent, KEPT + next))) throw new IOException("Record was not moved");
        durability.syncDirectory(parent);
        if (!directory.mkdir()) throw new IOException("Vault directory is unavailable");
      }
      if (keystore.containsAlias(ALIAS)) {
        try { Cipher.getInstance("AES/GCM/NoPadding").init(Cipher.ENCRYPT_MODE, key(false)); }
        catch (android.security.keystore.KeyPermanentlyInvalidatedException lost) { keystore.deleteEntry(ALIAS); }
      }
    } catch (NativeVault.Error error) { throw error; }
    catch (Exception failure) { throw new NativeVault.Error("STORAGE_FAILURE"); }
  }
  private SecretKey key(boolean create) throws Exception {
    if (keystore.containsAlias(ALIAS)) {
      KeyStore.Entry entry = keystore.getEntry(ALIAS, null);
      if (!(entry instanceof KeyStore.SecretKeyEntry)) throw new Exception();
      return ((KeyStore.SecretKeyEntry)entry).getSecretKey();
    }
    if (!create) throw new NativeVault.Error("RECOVERY_REQUIRED");
    if (exists()) throw new NativeVault.Error("RECOVERY_REQUIRED");
    KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
    KeyGenParameterSpec.Builder parameters = new KeyGenParameterSpec.Builder(ALIAS,
      KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
      .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true);
    if (Build.VERSION.SDK_INT >= 28) parameters.setUnlockedDeviceRequired(true);
    generator.init(parameters.build()); return generator.generateKey();
  }
  synchronized byte[] read() {
    byte[] encoded = null;
    try {
      if (!exists()) {
        // The wrapping key outlives its record only when an established record has gone missing.
        if (keystore.containsAlias(ALIAS) || kept().length != 0) throw new NativeVault.Error("RECOVERY_REQUIRED");
        return null;
      }
      try (java.io.FileInputStream input = file.openRead(); NativeSecretBuffer bytes = new NativeSecretBuffer(MAX_CLEAR_BYTES + 34)) {
        byte[] chunk = new byte[1024]; int count;
        while ((count=input.read(chunk)) != -1) {
          if (bytes.size()+count > HEADER.length+12+16+MAX_CLEAR_BYTES) throw new NativeVault.Error("CORRUPT_METADATA");
          bytes.write(chunk,0,count);
        }
        encoded=bytes.toByteArray();
      }
      if (encoded.length < HEADER.length + 12 + 16 || encoded.length > HEADER.length + 12 + 16 + MAX_CLEAR_BYTES) throw new NativeVault.Error("CORRUPT_METADATA");
      for (int i = 0; i < HEADER.length; i++) if (encoded[i] != HEADER[i]) throw new NativeVault.Error("CORRUPT_METADATA");
      byte[] iv = Arrays.copyOfRange(encoded, HEADER.length, HEADER.length + 12);
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv)); cipher.updateAAD(HEADER);
      byte[] clear = cipher.doFinal(encoded, HEADER.length + 12, encoded.length - HEADER.length - 12);
      if (clear.length == 0 || clear.length > MAX_CLEAR_BYTES) { Arrays.fill(clear, (byte)0); throw new NativeVault.Error("CORRUPT_METADATA"); }
      return clear;
    } catch (NativeVault.Error error) { throw error; }
    catch (javax.crypto.BadPaddingException invalidTag) { throw new NativeVault.Error("CORRUPT_METADATA"); }
    catch (android.security.keystore.KeyPermanentlyInvalidatedException lost) { throw new NativeVault.Error("RECOVERY_REQUIRED"); }
    catch (Exception unavailable) { throw new NativeVault.Error("VAULT_READ_UNAVAILABLE"); }
    finally { if (encoded != null) Arrays.fill(encoded, (byte)0); }
  }
  /** A first save that stored nothing must not leave a wrapping key that looks like a lost record. */
  private void abandon(FileOutputStream stream, boolean initialize) {
    if (stream != null) file.failWrite(stream);
    if (!initialize) return;
    try { if (!exists() && kept().length == 0) keystore.deleteEntry(ALIAS); } catch (Exception kept) { /* The next open asks for recovery. */ }
  }
  synchronized void write(byte[] clear, boolean initialize) {
    byte[] encrypted = null, encoded = null, readback = null;
    FileOutputStream stream = null;
    try {
      if (clear == null || clear.length == 0 || clear.length > MAX_CLEAR_BYTES || initialize == exists()) throw new Exception();
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, key(initialize)); cipher.updateAAD(HEADER);
      byte[] iv = cipher.getIV(); if (iv.length != 12) throw new Exception();
      encrypted = cipher.doFinal(clear); encoded = new byte[HEADER.length + 12 + encrypted.length];
      System.arraycopy(HEADER, 0, encoded, 0, HEADER.length); System.arraycopy(iv, 0, encoded, HEADER.length, 12);
      System.arraycopy(encrypted, 0, encoded, HEADER.length + 12, encrypted.length);
      stream = file.startWrite(); stream.write(encoded);
      // AtomicFile's void finishWrite logs sync failures; establish a checked barrier first.
      durability.syncFile(stream);
      file.finishWrite(stream); stream = null;
      // Persist the replacement entry, and the native-signer directory when newly created.
      // A failure after finishWrite is uncertain: do not undo it or report success from readback.
      File directory = file.getBaseFile().getParentFile();
      durability.syncDirectory(directory);
      durability.syncDirectory(directory.getParentFile());
      try { readback = read(); }
      catch (NativeVault.Error unreadable) { throw new NativeVault.Error("READBACK_FAILED"); }
      if (!Arrays.equals(clear, readback)) throw new NativeVault.Error("READBACK_FAILED");
    } catch (NativeVault.Error error) { abandon(stream, initialize); throw error; }
    catch (Exception failure) { abandon(stream, initialize); throw new NativeVault.Error("STORAGE_FAILURE"); }
    finally {
      if (encrypted != null) Arrays.fill(encrypted, (byte)0);
      if (encoded != null) Arrays.fill(encoded, (byte)0);
      if (readback != null) Arrays.fill(readback, (byte)0);
    }
  }
}
