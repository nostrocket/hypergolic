package org.nostrocket.hypergolic.signercore;

import android.content.Context;
import android.os.SystemClock;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.function.LongSupplier;
import org.json.JSONArray;
import org.json.JSONObject;
import org.nostrocket.hypergolic.signercore.NativeVaultRecordCodec.Record;
import org.nostrocket.hypergolic.signercore.NativeVaultRecordCodec.State;
import static org.nostrocket.hypergolic.signercore.NativeVaultRecordCodec.*;
import static org.nostrocket.hypergolic.signercore.NativeVaultMetadata.snapshot;

/** Owns the fresh native namespace; only public snapshots and one-use import handles leave this class. */
final class NativeVault implements AutoCloseable {
  static final long MAX_REVISION = 9_007_199_254_740_991L;
  static final int MAX_IDENTITIES = 16;
  static final int NO_METHOD = 0, LOCAL = 1, NIP46 = 2, NIP55 = 3;
  static final class Error extends RuntimeException {
    final String code;
    Error(String code) { super(code); this.code = code; }
  }
  private static final class Candidate {
    final String handle, vault; final long revision, deadline; final Record record;
    Candidate(State state, Record record, long now) {
      this.handle = UUID.randomUUID().toString(); this.vault = state.id; this.revision = state.revision;
      if (now < 0 || now > Long.MAX_VALUE - 120_000L) throw new Error("AUTHORIZATION_DENIED");
      this.record = record; this.deadline = now + 120_000L;
    }
  }
  private final NativeConnectionCandidate.Registry remoteCandidates;
  private final NativeAndroidSignerCandidates androidCandidates = new NativeAndroidSignerCandidates(this);
  private final Object owner;
  private final NativeVaultFile file;
  private final LongSupplier clock;
  private State state;
  private Candidate candidate;
  private boolean poisoned, initialized;
  /** Names an installation that has no identity yet. Nothing is stored until the person chooses one. */
  private String freshId;
  /** The first open found a record it could not use. Restoring an identity keeps that record and stores a new one. */
  private boolean damaged, replacing;
  private long committedWrites;
  private final List<NativeLocalVaultLease> localLeases = new ArrayList<>();
  private Object localLeaseIncarnation = new Object();

  NativeVault(Object owner, Context context) { this(owner, context, SystemClock::elapsedRealtime); }
  /** Native-only deterministic clock seam; the Expo module always uses the OS clock. */
  NativeVault(Object owner, Context context, LongSupplier clock) {
    if (owner == null || context == null || clock == null) throw new Error("NOT_READY");
    this.owner = owner; this.clock = clock; file = new NativeVaultFile(context);
    remoteCandidates = new NativeConnectionCandidate.Registry(this, clock, this::hasCandidate);
  }
  private void owned(Object context) { if (owner != context || poisoned) throw new Error("AUTHORIZATION_DENIED"); }
  private void readFailed(RuntimeException failure) {
    if (!(failure instanceof Error) || !"VAULT_READ_UNAVAILABLE".equals(((Error) failure).code)) poisoned = true;
    close();
  }
  private State opened(Object context) {
    owned(context);
    if (!initialized) throw new Error("NOT_READY");
    if (state == null) {
      try { state=load(); }
      catch(RuntimeException failure) { readFailed(failure); throw failure; }
    }
    return state;
  }
  private State load() {
    if (replacing) return empty();
    byte[] encoded = file.read();
    try {
      if (encoded != null) return decode(encoded);
      if (freshId == null) throw new Error("RECOVERY_REQUIRED");
      return empty();
    } finally { if (encoded != null) Arrays.fill(encoded,(byte)0); }
  }
  private State empty() {
    State empty = new State();
    empty.id = freshId; empty.selected = ""; empty.revision = 1; empty.fresh = true;
    return empty;
  }
  /** Starts restoring after a failed open. Nothing is moved or stored until an identity is committed. */
  synchronized String recover(Object context) {
    if (owner != context || !damaged || initialized) throw new Error("AUTHORIZATION_DENIED");
    NativeVaultDamage.require(file);
    freshId = id(); replacing = true; initialized = true; poisoned = false;
    try { return snapshot(opened(context)); } finally { releaseState(); }
  }
  static long timestamp() {
    long value = System.currentTimeMillis();
    if (value < 0 || value > MAX_REVISION) throw new Error("STORAGE_FAILURE");
    return value;
  }
  private static String id() { byte[] bytes = new byte[16]; new SecureRandom().nextBytes(bytes); return NativeEvent.hex(bytes); }
  static byte[] hex(String value) {
    if (value == null || !value.matches("[0-9a-f]+") || value.length() % 2 != 0) throw new Error("CORRUPT_METADATA");
    byte[] result = new byte[value.length()/2];
    for (int i=0; i<result.length; i++) result[i] = (byte)((Character.digit(value.charAt(2*i),16)<<4) | Character.digit(value.charAt(2*i+1),16));
    return result;
  }
  void persist(State value) {
    retireLocalLeases();
    byte[] clear = null;
    try {
      clear=encode(value);
      if (replacing) { NativeVaultDamage.require(file); file.setAside(); }
      file.write(clear, value.fresh); value.fresh=false; replacing=false; freshId=null; 
      value.persistedHash=hash(clear); committedWrites++;
    }
    catch (RuntimeException failure) { poisoned = true; close(); throw failure; }
    finally { if (clear!=null) Arrays.fill(clear,(byte)0); }
  }
  private String openInternal(Object context) {
    owned(context); if (state != null) { verifyCurrent(); return snapshot(state); }
    try {
      // Only the first open of this process may find nothing stored. Later, a missing record needs recovery.
      if (!initialized) freshId = id();
      state = load();
      if (!state.fresh) freshId = null;
      initialized=true; return snapshot(state);
    } catch (RuntimeException failure) { damaged = !initialized && NativeVaultDamage.is(failure); readFailed(failure); throw failure; }
  }
  /** Creates the first identity. An installation that already has one is refused. */
  synchronized String create(Object context, String vault, long revision) { retireLocalLeases();
    try {
      State current = expected(context, vault, revision);
      if (!current.fresh || replacing || hasCandidate()) throw new Error("AUTHORIZATION_DENIED");
      Record first = new Record(new NativeSigningKey(), timestamp(), 0);
      current.records.add(first); current.selected = first.pubkey;
      persist(current); return snapshot(current);
    } finally { releaseState(); }
  }
  synchronized boolean fresh(Object context, String vault, long revision) {
    try { return expected(context, vault, revision).fresh; } finally { releaseState(); }
  }
  private void verifyCurrent() {
    if (state == null) throw new Error("NOT_READY");
    if (replacing) return;
    byte[] actual = null, expected = null;
    try {
      actual = file.read();
      if (state.fresh) { if (actual != null) throw new Error("READBACK_FAILED"); return; }
      expected=actual==null?null:hash(actual);
      if (actual == null || !MessageDigest.isEqual(state.persistedHash,expected)) throw new Error("READBACK_FAILED");
    } catch (RuntimeException failure) { readFailed(failure); throw failure; }
    finally { if (actual != null) Arrays.fill(actual,(byte)0); if (expected != null) Arrays.fill(expected,(byte)0); }
  }
  State expected(Object context,String vault,long revision) {
    State value=opened(context); verifyCurrent();
    if (!value.id.equals(vault) || value.revision != revision) throw new Error("READBACK_FAILED");
    return value;
  }
  private String snapshotInternal(Object context) { State current=opened(context); verifyCurrent(); return snapshot(current); }
  private String prepareInternal(Object context,NativeSigningKey key,String vault,long revision) {
    State current=expected(context,vault,revision);
    if (hasCandidate()) throw new Error("NOT_READY");
    Record record=new Record(key,timestamp(),1);
    boolean existing=current.records.stream().anyMatch(value -> value.pubkey.equals(record.pubkey));
    if (!existing && current.records.size() >= MAX_IDENTITIES) throw new Error("LIMIT_REACHED");
    candidate=new Candidate(current,record,clock.getAsLong());
    try { return new JSONObject().put("handle",candidate.handle).put("pubkey",record.pubkey).toString(); }
    catch (Exception failure) { cancelImport(context,candidate.handle); throw new Error("STORAGE_FAILURE"); }
  }
  synchronized void cancelImport(Object context,String handle) {
    owned(context);
    if (candidate != null && candidate.handle.equals(handle)) { candidate.record.key.close(); candidate=null; }
  }
  private String commitInternal(Object context,String handle,String vault,long revision) {
    State current=expected(context,vault,revision); Candidate next=candidate;
    if (next!=null && next.handle.equals(handle) && clock.getAsLong()>=next.deadline) {
      next.record.key.close();candidate=null;throw new Error("AUTHORIZATION_DENIED");
    }
    if (next==null || !next.handle.equals(handle) || !next.vault.equals(vault) || next.revision!=revision) throw new Error("AUTHORIZATION_DENIED");
    if (current.revision>=MAX_REVISION) throw new Error("STORAGE_FAILURE");
    candidate=null;
    Record existing = current.records.stream().filter(value -> value.pubkey.equals(next.record.pubkey)).findFirst().orElse(null);
    if (existing != null) {
      boolean changed = !current.selected.equals(existing.pubkey) || existing.method != LOCAL || existing.key == null;
      if (existing.key == null) existing.key = next.record.key;
      else next.record.close();
      existing.method = LOCAL;
      current.selected = existing.pubkey;
      if (changed) { current.revision++; persist(current); }
      return snapshot(current);
    }
    if (current.records.size()>=MAX_IDENTITIES) { next.record.key.close(); throw new Error("LIMIT_REACHED"); }
    current.records.add(next.record); current.selected=next.record.pubkey; current.revision++;
    persist(current); return snapshot(current);
  }
  synchronized String addPublicIdentity(Object context, String pubkey, String vault, long revision) { retireLocalLeases();
    try {
      State current = expected(context, vault, revision);
      if (hasCandidate() || !NativeSigningKey.validPublicKey(pubkey) ||
          current.records.stream().anyMatch(value -> value.pubkey.equals(pubkey))) throw new Error("AUTHORIZATION_DENIED");
      if (current.records.size() >= MAX_IDENTITIES) throw new Error("LIMIT_REACHED");
      advance(current);
      current.records.add(new Record(pubkey, null, null, timestamp(), 3, NO_METHOD));
      current.selected = pubkey;
      persist(current);
      return snapshot(current);
    } finally { releaseState(); }
  }
  private String selectInternal(Object context,String pubkey,String vault,long revision) {
    State current=expected(context,vault,revision);
    if (hasCandidate()) throw new Error("NOT_READY");
    if (current.records.stream().noneMatch(value -> value.pubkey.equals(pubkey))) throw new Error("NOT_FOUND");
    if (current.selected.equals(pubkey)) return snapshot(current);
    if (current.revision>=MAX_REVISION) throw new Error("STORAGE_FAILURE");
    current.selected=pubkey; current.revision++; persist(current); return snapshot(current);
  }
  private void deleteInternal(Object context,String pubkey,String vault,long revision) {
    State current=expected(context,vault,revision);
    if (current.selected.equals(pubkey) || current.records.size()<2) throw new Error("DELETE_SELECTED");
    Record removed=current.records.stream().filter(record -> record.pubkey.equals(pubkey)).findFirst().orElseThrow(() -> new Error("NOT_FOUND"));
    if (current.revision>=MAX_REVISION) throw new Error("STORAGE_FAILURE");
    current.records.remove(removed); current.revision++;
    try { persist(current); } finally { removed.close(); }
  }
  private NativeSigningKey signingInternal(Object context,String pubkey,String vault,long revision) {
    State current=expected(context,vault,revision);
    if (!current.selected.equals(pubkey)) throw new Error("AUTHORIZATION_DENIED");
    Record record=current.records.stream().filter(value -> value.pubkey.equals(pubkey)).findFirst().orElseThrow(() -> new Error("NOT_FOUND"));
    if (record.method != LOCAL) throw new Error("SIGNER_UNAVAILABLE");
    if (record.key == null) throw new Error("LOCAL_KEY_UNAVAILABLE");
    return record.key.copy();
  }
  private byte[] backupInternal(Object context,String pubkey,String vault,long revision) {
    State current=expected(context,vault,revision);
    if (!current.selected.equals(pubkey)) throw new Error("AUTHORIZATION_DENIED");
    Record record=current.records.stream().filter(value -> value.pubkey.equals(pubkey)).findFirst().orElseThrow(() -> new Error("NOT_FOUND"));
    if (record.key == null) throw new Error("LOCAL_KEY_UNAVAILABLE");
    try (NativeSecretBuffer buffer=new NativeSecretBuffer(32)) { record.key.writeScalar(buffer); return buffer.toByteArray(); }
  }
  synchronized String methods(Object context, String pubkey, String vault, long revision) {
    try {
      State current = expected(context, vault, revision);
      return NativeVaultMetadata.methods(current, record(current, pubkey));
    } finally { releaseState(); }
  }
  static void advance(State current) {
    if (current.revision >= MAX_REVISION) throw new Error("STORAGE_FAILURE");
    current.revision++;
  }
  private Record selected(State current, String pubkey) {
    if (!current.selected.equals(pubkey)) throw new Error("AUTHORIZATION_DENIED");
    return record(current, pubkey);
  }
  synchronized String selectMethod(Object context, String pubkey, String method, String vault, long revision) { retireLocalLeases();
    try {
      State current = expected(context, vault, revision);
      Record value = selected(current, pubkey);
      if (hasCandidate()) throw new Error("NOT_READY");
      long previous = current.revision;
      NativeVaultMethods.select(current, value, method);
      if (current.revision != previous) persist(current);
      return snapshot(current);
    } finally { releaseState(); }
  }
  synchronized String disconnect(Object context, String pubkey, String method, String vault, long revision) { retireLocalLeases();
    try {
      State current = expected(context, vault, revision);
      Record value = selected(current, pubkey);
      NativeVaultMethods.disconnect(current, value, method);
      persist(current);
      return snapshot(current);
    } finally { releaseState(); }
  }
  synchronized void deleteLocal(Object context, String pubkey, String vault, long revision) { retireLocalLeases();
    try {
      State current = expected(context, vault, revision);
      Record value = selected(current, pubkey);
      if (value.key == null) throw new Error("LOCAL_KEY_UNAVAILABLE");
      advance(current);
      value.key.close();
      value.key = null;
      if (value.method == LOCAL) value.method = NO_METHOD;
      persist(current);
    } finally { releaseState(); }
  }
  synchronized NativeRemoteBinding remoteSigning(Object context, String pubkey, String vault, long revision) {
    try {
      State current = expected(context, vault, revision);
      Record value = selected(current, pubkey);
      if (value.method != NIP46 || value.remote == null) throw new Error("SIGNER_UNAVAILABLE");
      return value.remote.copy();
    } finally { releaseState(); }
  }
  synchronized NativeRemoteBinding savedRemote(Object context, String pubkey, String vault, long revision) {
    try {
      Record value = selected(expected(context, vault, revision), pubkey);
      if (value.remote == null) throw new Error("SIGNER_UNAVAILABLE");
      return value.remote.copy();
    } finally { releaseState(); }
  }
  synchronized boolean refreshActive(Object context, String handle, String vault, long revision) {
    return remoteActive(context, handle, vault, revision, true);
  }
  synchronized boolean remoteActive(Object context, String handle, String vault, long revision) {
    return remoteActive(context, handle, vault, revision, false);
  }
  private boolean remoteActive(Object context, String handle, String vault, long revision, boolean refresh) {
    try { remote(context, handle, vault, revision, refresh); return true; }
    catch (RuntimeException failure) { return false; }
  }
  synchronized String refreshReview(Object context, String handle, String vault, long revision) {
    return remote(context, handle, vault, revision, true).refreshReview();
  }
  synchronized String remoteReview(Object context, String handle, String vault, long revision) {
    NativeConnectionCandidate value = remote(context, handle, vault, revision, false);
    try { return value.connectReview(expected(context, vault, revision)); }
    finally { releaseState(); }
  }
  synchronized String prepareRemote(Object context, String pubkey, NativeRemoteBinding binding, long deadline, String vault, long revision) {
    try { return remoteCandidates.prepare(expected(context, vault, revision), pubkey, binding, deadline, false); }
    finally { releaseState(); }
  }
  synchronized String prepareRefresh(Object context, String pubkey, NativeRemoteBinding binding, long deadline, String vault, long revision) {
    try { return remoteCandidates.prepare(expected(context, vault, revision), pubkey, binding, deadline, true); }
    finally { releaseState(); }
  }
  private NativeConnectionCandidate remote(Object context, String handle, String vault, long revision, boolean refresh) {
    owned(context);
    return remoteCandidates.current(handle, vault, revision, refresh);
  }
  synchronized String commitRemote(Object context, String handle, String vault, long revision) { retireLocalLeases();
    return commitConnection(context, handle, vault, revision, false);
  }
  synchronized String commitRefresh(Object context, String handle, String vault, long revision) { retireLocalLeases();
    return commitConnection(context, handle, vault, revision, true);
  }
  private String commitConnection(Object context, String handle, String vault, long revision, boolean refresh) {
    try { return remoteCandidates.commit(expected(context, vault, revision), handle, vault, revision, refresh); }
    finally { releaseState(); }
  }
  synchronized void cancelRemote(Object context, String handle) { owned(context); remoteCandidates.cancel(handle, false); }
  synchronized void cancelRefresh(Object context, String handle) { owned(context); remoteCandidates.cancel(handle, true); }
  private boolean hasCandidate() { return candidate != null || remoteCandidates.pending() || androidCandidates.pending(clock.getAsLong()); }
  synchronized String prepareAndroidSigner(Object context, String pubkey, NativeAndroidSignerBinding binding, long deadline, String vault, long revision) {
    try {
      State current = expected(context, vault, revision);
      if (hasCandidate()) throw new Error("NOT_READY");
      return androidCandidates.prepare(current, pubkey, binding, deadline, clock.getAsLong());
    } finally { releaseState(); }
  }
  synchronized String androidSignerReview(Object context, String handle, String vault, long revision) {
    try { return androidCandidates.review(expected(context, vault, revision), handle, clock.getAsLong()); }
    finally { releaseState(); }
  }
  synchronized NativeAndroidSignerBinding androidCandidateBinding(Object context, String handle, String vault, long revision) {
    try { return androidCandidates.binding(expected(context, vault, revision), handle, clock.getAsLong()); }
    finally { releaseState(); }
  }
  synchronized String commitAndroidSigner(Object context, String handle, String vault, long revision) { retireLocalLeases();
    try { return androidCandidates.commit(expected(context, vault, revision), handle, clock.getAsLong()); }
    finally { releaseState(); }
  }
  synchronized void cancelAndroidSigner(Object context, String handle) { owned(context); androidCandidates.cancel(handle); }
  synchronized NativeAndroidSignerBinding androidSigning(Object context, String pubkey, String vault, long revision) {
    try {
      Record value = selected(expected(context, vault, revision), pubkey);
      if (value.method != NIP55 || value.androidSigner == null) throw new Error("SIGNER_UNAVAILABLE");
      return value.androidSigner;
    } finally { releaseState(); }
  }
  synchronized void retireLocalLeases() {
    for(NativeLocalVaultLease lease:localLeases) lease.retire();
    localLeases.clear();
    localLeaseIncarnation = new Object();
  }
  synchronized NativeLocalVaultLease localLease(Object context,long epoch,java.util.function.BooleanSupplier runtimeCurrent) {
    try {
      owned(context); localLeases.removeIf(NativeLocalVaultLease::retired);
      if(epoch<0 || runtimeCurrent==null || !runtimeCurrent.getAsBoolean() || localLeases.size()>=16) throw new Error("AUTHORIZATION_DENIED");
      State value=opened(context); verifyCurrent();
      Record selected=record(value,value.selected);
      if(selected.method!=LOCAL || selected.key==null) throw new Error("LOCAL_KEY_UNAVAILABLE");
      String account=value.selected, vault=value.id; long revision=value.revision;
      if(!runtimeCurrent.getAsBoolean()) throw new Error("AUTHORIZATION_DENIED");
      Object incarnation = localLeaseIncarnation;
      NativeLocalVaultLease lease=NativeLocalVaultLease.issue(account,vault,revision,epoch,
        ()->localLeaseCurrent(context,account,vault,revision,incarnation,runtimeCurrent));
      localLeases.add(lease); return lease;
    } finally { releaseState(); }
  }
  private boolean localLeaseCurrent(Object context,String account,String vault,long revision,Object incarnation,java.util.function.BooleanSupplier runtimeCurrent) {
    if(!runtimeCurrent.getAsBoolean()) return false;
    synchronized(this) {
      // An in-flight check for a retired lease cannot touch a newly opened vault incarnation.
      if(incarnation!=localLeaseIncarnation) return false;
      try {
        State value=expected(context,vault,revision); Record selected=selected(value,account);
        return selected.method==LOCAL && selected.key!=null && runtimeCurrent.getAsBoolean();
      } catch(RuntimeException failure) { retireLocalLeases(); return false; }
      finally { releaseState(); }
    }
  }
  synchronized long committedWrites() { return committedWrites; }
  private void releaseState() { if(state!=null) { state.close();state=null; } }
  synchronized String open(Object context) { try { return openInternal(context); } finally { releaseState(); } }
  synchronized String publicSnapshot(Object context) { try { return snapshotInternal(context); } finally { releaseState(); } }
  synchronized String prepareImport(Object context,NativeSigningKey key,String vault,long revision) { try { return prepareInternal(context,key,vault,revision); } finally { releaseState(); } }
  synchronized String commitImport(Object context,String handle,String vault,long revision) { retireLocalLeases(); try { return commitInternal(context,handle,vault,revision); } finally { releaseState(); } }
  synchronized String select(Object context,String pubkey,String vault,long revision) { retireLocalLeases(); try { return selectInternal(context,pubkey,vault,revision); } finally { releaseState(); } }
  synchronized void delete(Object context,String pubkey,String vault,long revision) { retireLocalLeases(); try { deleteInternal(context,pubkey,vault,revision); } finally { releaseState(); } }
  synchronized NativeSigningKey signingKey(Object context,String pubkey,String vault,long revision) { try { return signingInternal(context,pubkey,vault,revision); } finally { releaseState(); } }
  synchronized byte[] backupScalar(Object context,String pubkey,String vault,long revision) { try { return backupInternal(context,pubkey,vault,revision); } finally { releaseState(); } }
  synchronized String importIdentity(Object context,String handle,String vault,long revision) {
    owned(context);
    if(candidate!=null && clock.getAsLong()>=candidate.deadline) { candidate.record.key.close();candidate=null; }
    if(candidate==null || !candidate.handle.equals(handle) || !candidate.vault.equals(vault) || candidate.revision!=revision)throw new Error("AUTHORIZATION_DENIED");
    return candidate.record.pubkey;
  }
  synchronized boolean importActive(Object context,String handle,String vault,long revision) {
    try { importIdentity(context,handle,vault,revision);return true; } catch(RuntimeException failure) { return false; }
  }
  synchronized void assertRevision(Object context,String vault,long revision) { try { expected(context,vault,revision); } finally { releaseState(); } }
  synchronized void cancelImports(Object context) {
    owned(context);
    androidCandidates.clear();
    if (candidate != null) { candidate.record.close(); candidate = null; }
    remoteCandidates.clear();
  }
  @Override public synchronized void close() {
    retireLocalLeases();
    androidCandidates.clear();
    remoteCandidates.clear();
    if (candidate!=null) { candidate.record.key.close(); candidate=null; }
    if (state!=null) { state.close(); state=null; }
  }
}
