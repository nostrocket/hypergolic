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
    var centralPoint = NeighborBleKeys.Companion.decodePoint(publicKey,curve);
    var centralPair = new KeyPair(centralPoint,factory.generatePrivate(new ECPrivateKeySpec(BigInteger.TWO,curve)));
    var central = new NeighborBleKeys(centralPair,hex(nonce),NeighborBleRole.CENTRAL);
    check(central.getCommitment().equals(commit),"Android in central role commitment");
    var reverse = central.finish(local.getString("commitment"),keys.getPublicHex(),keys.getSaltHex());
    check(reverse.getCode().equals(vector.getString("code")),"Android central comparison");
    check(Arrays.equals(reverse.seal(text(peer.getString("approval"))),hex(peer.getString("approvalRecord"))),"Android central sends");
    check(Arrays.equals(reverse.open(hex(local.getString("approvalRecord"))),text(local.getString("approval"))),"Android central receives");
    var centralIdentity = new NeighborBleIdentity(centralPair);
    var serverID = local.getJSONObject("identity");
    check(centralIdentity.verify(reverse,serverID.getString("publicKey"),serverID.getString("signature")).equals(serverID.getString("peerKey")),"central verifies server identity");
    reverse.destroy();
    var records = keys.finish(commit, publicKey, nonce);
    check(records.getCode().equals(vector.getString("code")), "comparison");
    var identity = new NeighborBleIdentity(pair);
    var remoteID = peer.getJSONObject("identity");
    String identityPoint = remoteID.getString("publicKey"), signature = remoteID.getString("signature");
    check(identity.verify(records, identityPoint, signature).equals(remoteID.getString("peerKey")), "remote known identity");
    denied(() -> identity.verify(records, identityPoint, signature.substring(0, signature.length()-2) + "00"));
    var reflected = local.getJSONObject("identity");
    denied(() -> identity.verify(records, reflected.getString("publicKey"), reflected.getString("signature")));
    var next = new NeighborBleKeys(pair, new byte[32]).finish(commit, publicKey, nonce);
    denied(() -> identity.verify(next, identityPoint, signature));
    next.destroy();
    var localSignature = java.security.Signature.getInstance("SHA256withECDSA");
    localSignature.initVerify(pair.getPublic());
    localSignature.update(records.identityChallenge("android",identity.getPublicHex()));
    check(localSignature.verify(hex(identity.sign(records))), "signed local challenge");
    check(!NeighborBleIdentity.Companion.accountAlias("a".repeat(64)).equals(
      NeighborBleIdentity.Companion.accountAlias("b".repeat(64))), "account separation");
    denied(() -> NeighborBleIdentity.Companion.accountAlias("wrong-account"));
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
    var registration = new JSONObject(plan.getString("snapshot")).getJSONObject("registration");
    String address = plan.getString("address");
    var live = new NeighborRoutes.Peer(registration.getString("user"), "d".repeat(64), "test-channel", false);
    var peer = new JSONObject().put("peerKey", live.getPeerKey()).put("session", live.getSession());
    var route = new JSONObject().put("address", address).put("wireKey","nearby").put("peers",new JSONArray().put(peer));
    NeighborRoutes.INSTANCE.replace(registration.toString(),new JSONArray().put(route).toString());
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
        case "identify" -> changed = approval != null && approval.identify();
        case "close" -> { changed = !closed; closed = true; if (approval != null) approval.revoke(); }
        default -> throw new AssertionError(action);
      }
      check(changed == row.getBoolean("changed"), "transition " + action);
      boolean actual = approval != null && approval.canSend();
      check(actual == row.getBoolean("canSend"), "approval " + action);
      NeighborRoutes.INSTANCE.setCurrentPeer(() -> actual ? live : null);
      String snapshot = plan.getString("snapshot"), raw = plan.getString("plan");
      String event = plan.getString("event");
      if (actual) {
        var publication = NativeOutboxPlan.Companion.capture(snapshot, raw);
        check(publication.reserve("primary", event, address, 1).getNeighbor().getPeer().equals(live), "private route");
        pending = NativeOutboxPlan.Companion.capture(snapshot, raw);
      } else {
        denied(() -> NativeOutboxPlan.Companion.capture(snapshot, raw));
        var stale = pending;
        if (stale != null) denied(() -> stale.reserve("primary", event, address, 1));
      }
    }
    NeighborRoutes.INSTANCE.setCurrentPeer(() -> null);
    NeighborRoutes.INSTANCE.clear();
  }

  static void forwardingProvenance() throws Exception {
    var verified = new NeighborVerifiedEvents();
    var original = new NeighborRoutes.Peer("a".repeat(64),"d".repeat(64),"session-1",false);
    var target = new NeighborRoutes.Peer(original.getUser(),"e".repeat(64),"session-2",false);
    var key = new NeighborDelivery("nearby","neighborhood","c".repeat(64));
    var event = new JSONObject().put("id",key.getId()).put("sig","a".repeat(128)).put("content","verified");
    denied(() -> verified.forPeer(key,target,event,2));
    verified.remember(key,original,event.toString(),1);
    denied(() -> verified.forPeer(key,original,event,2));
    denied(() -> verified.forPeer(key,new NeighborRoutes.Peer("f".repeat(64),target.getPeerKey(),target.getSession(),false),event,2));
    var mutated = new JSONObject(event.toString()).put("content","substitution");
    check(verified.forPeer(key,target,mutated,2).getString("content").equals("verified"),"forward captured bytes");
    denied(() -> verified.forPeer(key,target,event,3));
    denied(() -> verified.forPeer(new NeighborDelivery("nearby","peer",key.getId()),target,event,2));
    denied(() -> verified.forPeer(key,target,event,120_001));
    verified.clear();
    denied(() -> verified.forPeer(key,target,event,2));
  }

  static void pairingWithRadioOff() {
    var states = new java.util.ArrayList<String>();
    kotlin.jvm.functions.Function1<String, kotlin.Unit> reportIdle = reason -> {
      states.add(reason);
      return kotlin.Unit.INSTANCE;
    };
    try {
      NeighborBlePairingWindow.Companion.requireRadioPower(false, reportIdle);
      throw new AssertionError("powered-off pairing started");
    } catch (IllegalStateException expected) {
      check(states.equals(java.util.List.of(expected.getMessage())), "pairing publishes its rejection before returning");
      check("Bluetooth is off.".equals(expected.getMessage()), "power failure remains actionable");
    }
    NeighborBlePairingWindow.Companion.requireRadioPower(true, reportIdle);
    check(states.size() == 1, "restored radio starts without another failure");
  }

  static void firstPairInterruption() {
    var invitation = new NeighborBlePairingWindow("first", 180);
    check(!invitation.waitForBond(true, false, 12), "no pending system bond");
    check(!invitation.waitForBond(false, true, 12), "foreground-only after handshaking");
    check(invitation.waitForBond(true, true, 12), "same first-pair prompt may cover shell");
    var waiting = invitation.getReturnToApp();
    check(invitation.waitForBond(true, true, 13) && invitation.getReturnToApp() == waiting, "duplicate lifecycle signal");
    check(!waiting.isDone() && !invitation.matches("first", "042011", "042011", 13), "no confirmation offscreen");
    invitation.wake();
    check(waiting.isDone() && invitation.getReturnToApp() == null, "resume the pending handshake");
    check(invitation.matches("first", "042011", "042011", 14), "displayed code and exact session");
    check(!invitation.matches("old", "042011", "042011", 14), "same digits from stale session");
    check(!invitation.matches("first", "052012", "042011", 14), "old digits from current session");
    check(!invitation.matches("first", "", null, 14), "absent comparison");
    check(!invitation.matches("first", "", "", 14), "empty comparison");
    check(!invitation.waitForBond(true, true, 180) &&
        !invitation.matches("first", "042011", "042011", 180), "original expiry while away");
    check(NeighborBlePairingWindow.Companion.supportsShell("org.nostrocket.hypergolic.dev") &&
        NeighborBlePairingWindow.Companion.supportsShell("space.hypergolic") &&
        !NeighborBlePairingWindow.Companion.supportsShell("com.example.app"), "known shell identities");
  }

  public static void main(String[] args) throws Exception {
    var traces = new JSONArray(read(args[0]));
    var plan = new JSONObject(read(args[2]));
    for (int i = 0; i < traces.length(); i++) trace(traces.getJSONArray(i), plan);
    records(new JSONObject(read(args[1])));
    pairingWithRadioOff();
    firstPairInterruption();
    var psm = FipsPsm.INSTANCE;
    check(Arrays.equals(psm.encode(133), new byte[]{(byte) 133, 0}), "standard FIPS PSM service-data octets");
    check(psm.decode(new byte[]{(byte) 133, 0, 1, 2, 3, 4}) == 133, "FIPS PSM ignores trailing service data");
    for (var invalid : new byte[][]{null, {}, {42}, {0, 0}, {0, 1}}) {
      check(psm.decode(invalid) == null, "absent or invalid BLE PSM");
    }
    forwardingProvenance();
    System.out.println("Android first-pair recovery, approved-session trace, Outbox reservations, and record vectors passed");
  }
}
