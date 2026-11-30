package org.nostrocket.hypergolic.host;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.spec.*;
import java.util.Arrays;
import java.util.HexFormat;
import org.json.JSONArray;
import org.json.JSONObject;

/** Host-JVM replay against the Android pairing, record, and Outbox implementations. */
public final class NeighborProof {
  static void check(boolean ok, String reason) {
    if (!ok) throw new AssertionError(reason);
  }
  @FunctionalInterface interface Attempt { void run() throws Exception; }
  static void denied(Attempt operation) throws Exception {
    try { operation.run(); } catch (Exception expected) { return; }
    throw new AssertionError("Expected refusal");
  }
  static String read(String path) throws Exception { return Files.readString(Path.of(path)); }
  static byte[] hex(String value) { return HexFormat.of().parseHex(value); }
  static byte[] text(String value) { return value.getBytes(StandardCharsets.UTF_8); }

  static void records(JSONObject vector) throws Exception {
    JSONObject local = vector.getJSONObject("android"), peer = vector.getJSONObject("ios");
    var params = AlgorithmParameters.getInstance("EC");
    params.init(new ECGenParameterSpec("secp256r1"));
    var curve = params.getParameterSpec(ECParameterSpec.class);
    var factory = KeyFactory.getInstance("EC");
    // Scalar 1's public point is the curve's generator.
    var pair = new KeyPair(factory.generatePublic(new ECPublicKeySpec(curve.getGenerator(), curve)),
        factory.generatePrivate(new ECPrivateKeySpec(BigInteger.ONE, curve)));
    var keys = new NeighborBleKeys(pair, hex(local.getString("nonce")));
    check(keys.getPublicHex().equals(local.getString("publicKey")), "public key");
    check(keys.getCommitment().equals(local.getString("commitment")), "commitment");
    String publicKey = peer.getString("publicKey"), nonce = peer.getString("nonce"), commit = peer.getString("commitment");
    denied(() -> keys.finish(commit, publicKey, local.getString("nonce")));
    denied(() -> keys.finish(NeighborBleKeys.Companion.commitment("ios", keys.getPublicHex(), nonce), keys.getPublicHex(), nonce));
    var records = keys.finish(commit, publicKey, nonce);
    check(records.getCode().equals(vector.getString("code")), "comparison");
    byte[] first = hex(peer.getString("approvalRecord")), second = hex(peer.getString("messageRecord"));
    denied(() -> records.open(second));
    byte[] bad = first.clone();
    bad[bad.length - 1] ^= 1;
    denied(() -> records.open(bad));
    denied(() -> records.open(hex(local.getString("approvalRecord"))));
    for (String field : new String[]{"approval", "message"}) {
      check(Arrays.equals(records.seal(text(local.getString(field))), hex(local.getString(field + "Record"))), "seal " + field);
      byte[] record = hex(peer.getString(field + "Record"));
      check(Arrays.equals(records.open(record), text(peer.getString(field))), "open " + field);
      denied(() -> records.open(record));
    }
    records.destroy();
    denied(() -> records.seal(text("closed")));
  }

  static void trace(JSONArray rows, JSONObject plan) throws Exception {
    NeighborBleApproval approval = null;
    boolean discovered = false, closed = false;
    NativeOutboxPlan pending = null;
    for (int i = 0; i < rows.length(); i++) {
      var row = rows.getJSONObject(i);
      String action = row.getString("action");
      boolean changed;
      switch (action) {
        case "discover" -> { changed = !closed && !discovered; if (changed) discovered = true; }
        case "verify" -> {
          changed = discovered && !closed && approval == null;
          if (changed) approval = new NeighborBleApproval();
        }
        case "local" -> changed = approval != null && approval.local();
        case "remote" -> changed = approval != null && approval.remote();
        case "close" -> { changed = !closed; closed = true; if (approval != null) approval.revoke(); }
        default -> throw new AssertionError(action);
      }
      check(changed == row.getBoolean("changed"), "transition " + action);
      boolean actual = approval != null && approval.ready();
      check(actual == row.getBoolean("canSend"), "approval " + action);
      NativeOutboxPlan.Companion.setCurrentNeighbor(() -> actual ? "test-channel" : null);
      String snapshot = plan.getString("snapshot"), raw = plan.getString("plan");
      String event = plan.getString("event"), address = plan.getString("address");
      if (actual) {
        var publication = NativeOutboxPlan.Companion.capture(snapshot, raw);
        check(publication.reserve("primary", event, address, 1).getNeighbor().equals("test-channel"), "private route");
        pending = NativeOutboxPlan.Companion.capture(snapshot, raw);
      } else {
        denied(() -> NativeOutboxPlan.Companion.capture(snapshot, raw));
        var stale = pending;
        if (stale != null) denied(() -> stale.reserve("primary", event, address, 1));
      }
    }
    NativeOutboxPlan.Companion.setCurrentNeighbor(() -> null);
  }

  public static void main(String[] args) throws Exception {
    var traces = new JSONArray(read(args[0]));
    var plan = new JSONObject(read(args[2]));
    for (int i = 0; i < traces.length(); i++) trace(traces.getJSONArray(i), plan);
    records(new JSONObject(read(args[1])));
    System.out.println("Android approved-session trace, Outbox reservations, and record vectors passed");
  }
}
