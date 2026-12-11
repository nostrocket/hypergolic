package org.nostrocket.hypergolic.host;
import org.json.JSONObject;
import java.nio.file.Files;
import java.nio.file.Path;

/** Real compiled native plan; signed fixture inputs are public. No device/signing/network claim. */
public final class PlanProof {
  private static int assertions;
  private static void check(boolean value) { assertions++; if (!value) throw new AssertionError("Plan assertion " + assertions); }
  private static void denied(Runnable work) { assertions++; try { work.run(); } catch (Exception expected) { return; } throw new AssertionError("Expected denial"); }
  private static String ackWire(String id, boolean accepted, String reason) {
    return new org.json.JSONArray().put("OK").put(id).put(accepted).put(reason).toString();
  }
  private static void deniedAck(String id, String wire) {
    OutboxAcknowledgement ack = new OutboxAcknowledgement(id);
    denied(() -> { try { ack.classify(wire); } catch (Exception error) { throw new IllegalArgumentException(error); } });
    check(ack.getResult() == null);
  }
  private static void acknowledgementBounds(String id) throws Exception {
    for (String reason : new String[] {"", "x".repeat(4096), "😀".repeat(1024)}) {
      OutboxAcknowledgement ack = new OutboxAcknowledgement(id);
      check(ack.classify(ackWire(id, false, reason)) == PublishedRelayWssQuery.TextKind.EOSE);
      check(!ack.getResult().getAccepted()); check(ack.getResult().getReason().equals(reason));
    }
    deniedAck(id, ackWire(id, true, "x".repeat(4097)));
    deniedAck(id, ackWire(id, true, "😀".repeat(1025)));
    deniedAck(id, new org.json.JSONArray().put("OK").put(id).put(true).toString());
    deniedAck(id, new org.json.JSONArray().put("OK").put(id).put(true).put("stored").put("extra").toString());
    deniedAck(id, new org.json.JSONArray().put("OK").put(id).put(true).put(JSONObject.NULL).toString());
    deniedAck(id, "[".repeat(13) + "0" + "]".repeat(13));
    String valid = ackWire(id, true, "stored");
    String exact = " ".repeat(2 * 1024 * 1024 - valid.getBytes(java.nio.charset.StandardCharsets.UTF_8).length) + valid;
    OutboxAcknowledgement maximum = new OutboxAcknowledgement(id);
    check(maximum.classify(exact) == PublishedRelayWssQuery.TextKind.EOSE); check(maximum.getResult().getAccepted());
    deniedAck(id, " " + exact);
    deniedAck(id, valid + " trailing data");
    deniedAck(id, valid + "\u0000");
    deniedAck(id, valid + "\u0000 trailing data");
    deniedAck(id, valid + ackWire(id, false, "second response"));
    acknowledgementGrammar(id);
  }
  private static void acknowledgementGrammar(String id) {
    String valid = ackWire(id, true, "stored");
    for (String wire : new String[] {
      "['OK','" + id + "',true,'stored']",
      "[OK,\"" + id + "\",true,stored]",
      "[\"OK\",\"" + id + "\",TRUE,\"stored\"]",
      "[\"OK\";\"" + id + "\";true;\"stored\"]",
      "/* comment */ " + valid,
      "// comment\n" + valid,
      "[\"OK\",\"" + id + "\",true,\"sto\tred\"]"
    }) deniedAck(id, wire);
    for (String wire : new String[] {
      "[\"NOTICE\",{key:1}]",
      "[\"NOTICE\",{\"key\"=1}]",
      "[\"NOTICE\",{\"key\":01}]",
      "[\"NOTICE\",{\"key\":1.}]",
      "[\"NOTICE\",{\"key\":1e+}]",
      "[\"NOTICE\",{\"key\":+1}]",
      "[\"NOTICE\",,true]",
      "[\"NOTICE\",{\"key\":1,}]"
    }) deniedAck(id, wire);
    String reason = "tab\tline\nquote\"backslash\\slash/😀";
    OutboxAcknowledgement escaped = new OutboxAcknowledgement(id);
    try {
      check(escaped.classify(" \t\r\n" + ackWire(id, false, reason) + " \n") == PublishedRelayWssQuery.TextKind.EOSE);
      check(!escaped.getResult().getAccepted()); check(escaped.getResult().getReason().equals(reason));
      for (String wire : new String[] {
        "[\"NOTICE\",\"ordinary\"]",
        "[\"UNKNOWN\",{\"nested\":[null,true,false,0,-0,1.5,1e-5],\"escaped\":\"\\u0041\"}]"
      }) {
        OutboxAcknowledgement other = new OutboxAcknowledgement(id);
        check(other.classify(wire) == PublishedRelayWssQuery.TextKind.OTHER); check(other.getResult() == null);
      }
    } catch (Exception error) { throw new AssertionError("Valid JSON denied", error); }
  }
  static void acknowledgementGrammarProof() throws Exception {
    acknowledgementGrammar("0".repeat(64));
    System.out.println(new JSONObject().put("status", "passed").put("proof", "ack-grammar").put("assertions", assertions));
  }
  private static void neighborPlans(JSONObject fixture) throws Exception {
    JSONObject snapshot = new JSONObject(fixture.getString("snapshot"));
    JSONObject registration = snapshot.getJSONObject("registration");
    String user = registration.getString("user"), publisher = "a".repeat(64), app = "test", session = "local-session";
    String address = "neighborhood://" + "c".repeat(64);
    registration.put("publisher",publisher).put("appId",app).put("fixture","published")
      .put("epoch",1).put("generation","gen").put("version","b".repeat(64)).put("sessionId","app-session").put("instanceId","instance");
    registration.getJSONArray("domains").put("neighbor");
    JSONObject options = new JSONObject().put("toOutbox",false).put("relays",new org.json.JSONArray().put(address));
    JSONObject request = new JSONObject(snapshot.getString("request")).put("options", options);
    snapshot.put("request",request.toString());
    JSONObject plan = new JSONObject(fixture.getJSONObject("plan").toString());
    plan.getJSONObject("event").put("destinations",new org.json.JSONArray().put(address));
    plan.put("ownSource","skipped").put("requiredInboxes",new org.json.JSONArray()).put("ancillary",JSONObject.NULL);
    plan.getJSONArray("destinations").remove(1);
    plan.getJSONArray("destinations").getJSONObject(0).put("relay",address);
    var live = new NeighborRoutes.Peer(user,"d".repeat(64),session,false);
    var endpoint = new JSONObject().put("peerKey",live.getPeerKey()).put("session",session);
    var route = new JSONObject().put("address",address).put("wireKey","nearby").put("peers",new org.json.JSONArray().put(endpoint));
    var second = new NeighborRoutes.Peer(user,"e".repeat(64),"second-channel",false);
    route.getJSONArray("peers").put(new JSONObject().put("peerKey",second.getPeerKey()).put("session",second.getSession()));
    String routes = new org.json.JSONArray().put(route).toString();
    NeighborRoutes.INSTANCE.replace(registration.toString(),routes);
    NeighborRoutes.INSTANCE.setCurrentPeer(()->live);
    NativeOutboxPlan captured = NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString());
    options.put("toInboxes", new org.json.JSONArray());
    snapshot.put("request", request.toString());
    check(NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()) != null);
    options.put("toInboxes", new org.json.JSONArray().put(user));
    snapshot.put("request", request.toString());
    denied(()->NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()));
    options.remove("toInboxes");
    snapshot.put("request", request.toString());
    String primary = fixture.getJSONObject("primary").toString();
    check(captured.reserve("primary",primary,address,1).getNeighbor().getPeer().equals(live));
    NativeOutboxPlan prior = NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString());
    NeighborRoutes.INSTANCE.setCurrentPeer(()->new NeighborRoutes.Peer(user,live.getPeerKey(),"repaired-session",false));
    denied(()->prior.reserve("primary",primary,address,2));
    denied(()->NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()));
    NeighborRoutes.INSTANCE.setCurrentPeer(()->live);
    NeighborRoutes.INSTANCE.replace(registration.toString(),"[]");
    NeighborRoutes.INSTANCE.replace(registration.toString(),routes);
    denied(()->prior.reserve("primary",primary,address,3));
    NeighborRoutes.INSTANCE.setCurrentPeer(()->second);
    check(NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()).reserve("primary",primary,address,4).getNeighbor().getPeer().equals(second));
    NeighborRoutes.INSTANCE.setCurrentPeer(()->live);
    var same = NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString());
    NeighborRoutes.INSTANCE.replace(registration.toString(),routes);
    check(same.reserve("primary",primary,address,4).getNeighbor().getWireKey().equals("nearby"));
    registration.put("appId","another-app");
    denied(()->NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()));
    registration.put("appId",app);
    options.put("toOutbox",true); snapshot.put("request",request.toString());
    denied(()->NativeOutboxPlan.Companion.capture(snapshot.toString(),plan.toString()));
    NeighborRoutes.INSTANCE.setCurrentPeer(()->null);
    NeighborRoutes.INSTANCE.clear();
  }
  public static void main(String[] args) throws Exception {
    JSONObject fixture = new JSONObject(Files.readString(Path.of(args[0])));
    neighborPlans(fixture);
    var vectors = new org.json.JSONArray(Files.readString(Path.of(args[0]).resolveSibling("conversation-cases.json")));
    JSONObject conversationRegistration = new JSONObject().put("user","user").put("publisher","publisher").put("appId","app").put("version","version");
    for (int i = 0; i < vectors.length(); i++) {
      JSONObject vector = vectors.getJSONObject(i), event = vector.getJSONObject("event");
      String scope = NativeApprovalSigningDataKt.conversationEventScope(conversationRegistration,event,"address","Room");
      check((scope != null) == vector.getBoolean("allowed"));
      if (scope != null) {
        var fields = new org.json.JSONArray(scope);
        check(fields.length() == 8 && fields.getString(0).equals("user") && fields.getInt(6) == event.getInt("kind"));
        var tags = event.getJSONArray("tags");
        check(fields.getString(7).equals(tags.length() == 0 ? "" : tags.toString()));
      }
    }
    org.json.JSONArray appData = fixture.getJSONArray("appData");
    for (int i = 0; i < appData.length(); i++) {
      JSONObject row = appData.getJSONObject(i), envelope = new JSONObject(row.getString("snapshot"));
      JSONObject request = new JSONObject(envelope.getString("request"));
      check(NativeAppDataPolicy.INSTANCE.claims(request));
      if (row.getBoolean("accepted")) {
        NativeOutboxPlan captured = NativeOutboxPlan.Companion.capture(row.getString("snapshot"), row.getJSONObject("plan").toString());
        check(captured.getDestinations().size() == 2);
        NativeOutboxPlan.Send sent = captured.reserve("primary", row.getJSONObject("primary").toString(), captured.getDestinations().get(0), 10);
        check(sent.getDeadline() == 15010);
        denied(() -> captured.reserve("primary", row.getJSONObject("primary").toString(), captured.getDestinations().get(0), 11));
      } else denied(() -> NativeOutboxPlan.Companion.capture(row.getString("snapshot"), row.getJSONObject("plan").toString()));
    }
    org.json.JSONArray markers = fixture.getJSONArray("appDataMarkers");
    for (int i = 0; i < markers.length(); i++) {
      JSONObject row = markers.getJSONObject(i), source = new JSONObject(row.getString("snapshot"));
      check(NativeAppDataPolicy.INSTANCE.claims(new JSONObject(source.getString("request"))));
      denied(() -> NativeApprovalSigningData.Companion.capture(row.getString("snapshot"), row.getJSONObject("signing").toString(), null));
    }
    JSONObject marker = new JSONObject(appData.getJSONObject(0).getString("snapshot"));
    JSONObject markerRequest = new JSONObject(marker.getString("request"));
    org.json.JSONArray onlyD = new org.json.JSONArray().put(markerRequest.getJSONObject("event").getJSONArray("tags").getJSONArray(0));
    markerRequest.getJSONObject("event").put("tags", onlyD);
    check(NativeAppDataPolicy.INSTANCE.claims(markerRequest));
    String snapshot = fixture.getString("snapshot"), raw = fixture.getJSONObject("plan").toString();
    String primary = fixture.getJSONObject("primary").toString(), list = fixture.getJSONObject("list").toString();
    NativeOutboxPlan plan = NativeOutboxPlan.Companion.capture(snapshot, raw);
    check(plan.getDestinations().size() == 2);
    String relay = plan.getDestinations().get(0);
    NativeOutboxPlan.Send send = plan.reserve("primary", primary, relay, 1);
    check(send.getEventId().equals(fixture.getJSONObject("primary").getString("id")));
    check(send.getFrame().startsWith("[\"EVENT\",")); check(!send.getAttempted()); check(send.getDeadline() == 15001);
    denied(() -> plan.reserve("primary", primary, relay, 2));
    JSONObject secondEvent = new JSONObject(raw).put("ancillary", fixture.getJSONObject("list"));
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, secondEvent.toString()));
    denied(() -> plan.reserve("primary", list, plan.getDestinations().get(1), 2));
    denied(() -> plan.reserve("relay-list", list, relay, 3));
    denied(() -> plan.reserve("primary", primary, "wss://elsewhere.org/", 3));
    denied(() -> plan.reserve("unknown", primary, plan.getDestinations().get(1), 3));
    JSONObject changed = new JSONObject(primary).put("content", "changed");
    final String changedContent = changed.toString();
    denied(() -> plan.reserve("primary", changedContent, plan.getDestinations().get(1), 3));
    changed = new JSONObject(primary).put("sig", "0".repeat(128)); final String changedSignature = changed.toString();
    denied(() -> plan.reserve("primary", changedSignature, plan.getDestinations().get(1), 3));
    check(plan.reserve("primary", primary, plan.getDestinations().get(1), 4).getDeadline() == 15001);
    JSONObject mutation = new JSONObject(raw); mutation.getJSONObject("event").put("selectedPubkey", "0".repeat(64));
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, mutation.toString()));
    JSONObject template = new JSONObject(raw); template.getJSONObject("event").getJSONObject("event").put("content", "changed");
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, template.toString()));
    JSONObject hash = new JSONObject(raw); hash.getJSONObject("event").put("hash", "0".repeat(64));
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, hash.toString()));
    JSONObject sources = new JSONObject(raw); sources.getJSONArray("destinations").getJSONObject(0).put("relay", "wss://elsewhere.org/");
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, sources.toString()));
    JSONObject skipped = new JSONObject(snapshot); JSONObject request = new JSONObject(skipped.getString("request"));
    request.put("options", new JSONObject().put("toOutbox", false)); skipped.put("request", request.toString());
    denied(() -> NativeOutboxPlan.Companion.capture(skipped.toString(), raw));
    JSONObject noGrant = new JSONObject(snapshot); noGrant.getJSONObject("registration").put("domains", new org.json.JSONArray().put("relay"));
    denied(() -> NativeOutboxPlan.Companion.capture(noGrant.toString(), raw));
    JSONObject relayRequest = new JSONObject(noGrant.getString("request")).put("type", "relay.publish");
    relayRequest.remove("options");
    noGrant.put("request", relayRequest.toString());
    denied(() -> NativeOutboxPlan.Companion.capture(noGrant.toString(), raw));
    JSONObject relayPlan = new JSONObject(raw).put("ancillary", JSONObject.NULL).put("requiredInboxes", new org.json.JSONArray());
    NativeOutboxPlan rawOwner = NativeOutboxPlan.Companion.capture(noGrant.toString(), relayPlan.toString());
    check(rawOwner.reserve("primary", primary, relay, 10).getEventId().equals(send.getEventId()));
    JSONObject credential = new JSONObject(raw); credential.getJSONObject("event").getJSONArray("destinations").put(0, "wss://user:secret@relay.damus.io/");
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, credential.toString()));
    denied(() -> NativeOutboxPlan.Companion.capture(snapshot, "[".repeat(30) + "0" + "]".repeat(30)));
    JSONObject tooLarge = new JSONObject(raw); JSONObject largeTemplate = tooLarge.getJSONObject("event").getJSONObject("event").put("content", "x".repeat(8192));
    String canonical = new org.json.JSONArray().put(0).put(fixture.getJSONObject("primary").getString("pubkey")).put(largeTemplate.getLong("created_at")).put(largeTemplate.getInt("kind")).put(largeTemplate.getJSONArray("tags")).put(largeTemplate.getString("content")).toString();
    String largeHash = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    tooLarge.getJSONObject("event").put("hash", largeHash);
    JSONObject largeSnapshot = new JSONObject(snapshot); JSONObject largeRequest = new JSONObject(largeSnapshot.getString("request")).put("event", largeTemplate); largeSnapshot.put("request", largeRequest.toString());
    denied(() -> NativeOutboxPlan.Companion.capture(largeSnapshot.toString(), tooLarge.toString()));
    String id = send.getEventId(); OutboxAcknowledgement ack = new OutboxAcknowledgement(id);
    check(ack.classify("[\"NOTICE\",\"ordinary\"]") == PublishedRelayWssQuery.TextKind.OTHER); check(ack.getResult() == null);
    check(ack.classify("[\"OK\",\"wrong-id\",true,\"other\"]") == PublishedRelayWssQuery.TextKind.OTHER); check(ack.getResult() == null);
    denied(() -> { try { ack.classify("[\"OK\",\""+id+"\",1,\"bad\"]"); } catch (Exception error) { throw new IllegalArgumentException(error); } }); check(ack.getResult() == null);
    check(ack.classify("[\"OK\",\""+id+"\",true,\"accepted\"]") == PublishedRelayWssQuery.TextKind.EOSE);
    check(ack.getResult().getAccepted()); check(ack.getResult().getReason().equals("accepted"));
    denied(() -> { try { ack.classify("invalid JSON"); } catch (Exception error) { throw new IllegalArgumentException(error); } }); check(ack.getResult().getAccepted());
    ack.classify("[\"OK\",\""+id+"\",false,\"later contradictory response\"]"); check(ack.getResult().getAccepted());
    OutboxAcknowledgement rejected = new OutboxAcknowledgement(id);
    rejected.classify("[\"OK\",\""+id+"\",false,\"blocked\"]"); check(!rejected.getResult().getAccepted()); check(rejected.getResult().getReason().equals("blocked"));
    acknowledgementBounds(id);
    System.out.println("{\"status\":\"passed\",\"assertions\":" + assertions + ",\"scope\":\"native plan only\"}");
  }
}
