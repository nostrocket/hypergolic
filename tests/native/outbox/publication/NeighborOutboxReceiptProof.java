package org.nostrocket.hypergolic.host;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import kotlin.jvm.functions.Function0;
import org.json.JSONArray;
import org.json.JSONObject;

/** The peer holds a positive acknowledgement until the test has applied the selected live transition. */
public final class NeighborOutboxReceiptProof {
  private static final String ADDRESS = "neighborhood://" + "c".repeat(64);
  private static final NeighborRoutes ROUTES = NeighborRoutes.INSTANCE;
  private static final OutboxPublicationOwner OWNER = OutboxPublicationOwner.INSTANCE;

  private enum Scenario {
    LIVE("accepted", true),
    LIVE_ROUTE_REFRESH("accepted", true),
    ACK_UNAVAILABLE("unknown", true),
    ROUTE_REVOKED("unknown", true),
    ROUTE_REGRANTED("unknown", true),
    APPROVAL_REVOKED("unknown", true),
    JOB_CANCELLED("unknown", true),
    PEER_REPLACED("unknown", true),
    BEFORE_HANDOFF("cancelled-before-send", false);

    final String outcome;
    final boolean dispatched;

    Scenario(String outcome, boolean dispatched) {
      this.outcome = outcome;
      this.dispatched = dispatched;
    }
  }

  private static final class ControlledPeer {
    final CountDownLatch received = new CountDownLatch(1);
    final CompletableFuture<Boolean> acknowledgement = new CompletableFuture<>();
    final AtomicInteger frames = new AtomicInteger();
    final AtomicReference<NeighborRoutes.Lease> lease = new AtomicReference<>();
    final JSONObject event;

    ControlledPeer(JSONObject event) {
      this.event = event;
    }

    CompletableFuture<Boolean> enqueue(NeighborRoutes.Lease captured, String id, String frame) {
      check(id.equals(event.getString("id")), "exact reviewed event id");
      JSONArray packet = new JSONArray(frame);
      check(packet.length() == 2 && packet.getString(0).equals("EVENT"), "canonical EVENT frame");
      JSONObject carried = packet.getJSONObject(1);
      check(carried.length() == event.length(), "exact signed fields");
      for (var keys = event.keys(); keys.hasNext();) {
        String key = keys.next();
        check(carried.get(key).toString().equals(event.get(key).toString()), "exact signed field " + key);
      }
      check(frames.incrementAndGet() == 1 && lease.compareAndSet(null, captured), "one peer handoff");
      received.countDown();
      return acknowledgement;
    }
  }

  private static void check(boolean value, String reason) {
    if (!value) throw new AssertionError(reason);
  }

  private static JSONObject run(Scenario scenario, JSONObject fixture) throws Exception {
    String generation = "receipt-" + scenario.name();
    JSONObject snapshot = new JSONObject(fixture.getString("snapshot"));
    JSONObject owner = snapshot.getJSONObject("registration")
        .put("epoch", 1).put("fixture", "published").put("sessionId", "receipt-session")
        .put("generation", generation).put("instanceId", "receipt-instance")
        .put("publisher", "a".repeat(64)).put("appId", "neighbor-receipt").put("version", "b".repeat(64));
    owner.getJSONArray("domains").put("neighbor");
    JSONObject request = new JSONObject(snapshot.getString("request"));
    JSONArray relays = new JSONArray().put(ADDRESS);
    request.put("options", new JSONObject().put("relays", relays).put("toOutbox", false));
    snapshot.put("request", request.toString());
    JSONObject plan = new JSONObject(fixture.getJSONObject("plan").toString());
    plan.getJSONObject("event").put("destinations", relays);
    plan.put("ownSource", "skipped").put("requiredInboxes", new JSONArray()).put("ancillary", JSONObject.NULL);
    plan.put("destinations", new JSONArray().put(new JSONObject().put("relay", ADDRESS)));
    JSONObject event = fixture.getJSONObject("primary");

    NeighborRoutes.Peer peer = new NeighborRoutes.Peer(owner.getString("user"), "d".repeat(64), "peer-session", false);
    JSONObject endpoint = new JSONObject().put("peerKey", peer.getPeerKey()).put("session", peer.getSession());
    String routes = new JSONArray().put(new JSONObject().put("address", ADDRESS).put("wireKey", "nearby")
        .put("peers", new JSONArray().put(endpoint))).toString();
    AtomicReference<NeighborRoutes.Peer> connected = new AtomicReference<>(peer);
    ROUTES.setCurrentPeer(connected::get);
    ROUTES.replace(owner.toString(), routes);

    ApprovalLeaseRegistry registry = ApprovalTransport.INSTANCE.getLeases();
    check(registry.register(generation), "approval generation registered");
    registry.foreground(true);
    registry.focus(generation, true);
    String token = registry.admit(generation, snapshot.toString(), true);
    check(token != null && snapshot.toString().equals(registry.take(token)), "approval captured from the owner");
    check(registry.prepare(token, NativeOutboxPlan.Companion.capture(snapshot.toString(), plan.toString())) &&
        registry.approve(token), "the exact event and route were reviewed");

    ControlledPeer carrier = new ControlledPeer(event);
    AtomicBoolean jobActive = new AtomicBoolean(true);
    AtomicInteger successCallbacks = new AtomicInteger();
    AtomicReference<Map<String, String>> success = new AtomicReference<>();
    OWNER.setEnqueueNearby(carrier::enqueue);
    OWNER.setOnNeighborPublished(message -> {
      successCallbacks.incrementAndGet();
      success.set(Map.copyOf(message));
      return kotlin.Unit.INSTANCE;
    });
    Function0<Boolean> job = () -> {
      if (scenario == Scenario.BEFORE_HANDOFF) ROUTES.replace(owner.toString(), "[]");
      return jobActive.get();
    };
    CompletableFuture<String> result = new CompletableFuture<>();
    Thread worker = new Thread(() -> {
      try {
        result.complete(OWNER.publish(token, "primary", event.toString(), ADDRESS, job));
      } catch (Throwable error) {
        result.completeExceptionally(error);
      }
    }, "neighbor-receipt-owner");
    worker.setDaemon(true);
    worker.start();
    try {
      if (scenario.dispatched) {
        check(carrier.received.await(3, TimeUnit.SECONDS), "peer received the exact EVENT");
        check(registry.isApproved(token), "handoff left an approved operation pending");
        check(!result.isDone() && successCallbacks.get() == 0, "no success before peer acknowledgement");
        switch (scenario) {
          case LIVE_ROUTE_REFRESH -> ROUTES.replace(owner.toString(), routes);
          case ROUTE_REVOKED -> ROUTES.remove(owner.toString(), ADDRESS);
          case ROUTE_REGRANTED -> {
            ROUTES.remove(owner.toString(), ADDRESS);
            ROUTES.replace(owner.toString(), routes);
            check(ROUTES.capture(owner, ADDRESS).getEntry() != carrier.lease.get().getEntry(),
                "identical regrant made a new route lease");
          }
          case APPROVAL_REVOKED -> registry.cancel(token);
          case JOB_CANCELLED -> jobActive.set(false);
          case PEER_REPLACED -> connected.set(new NeighborRoutes.Peer(peer.getUser(), peer.getPeerKey(), "new-session", false));
          default -> { }
        }
        check(carrier.acknowledgement.complete(scenario != Scenario.ACK_UNAVAILABLE),
            "controlled peer settled the pending acknowledgement");
      } else {
        // Releases a broken implementation as well, so the pre-handoff assertion fails promptly.
        carrier.acknowledgement.complete(true);
      }
      JSONObject receipt = new JSONObject(result.get(4, TimeUnit.SECONDS));
      check(receipt.getString("relay").equals(ADDRESS) && receipt.getString("eventId").equals(event.getString("id")),
          "receipt correlates to the reviewed route and event");
      boolean accepted = scenario.outcome.equals("accepted");
      check(receipt.getString("status").equals(scenario.outcome) && successCallbacks.get() == (accepted ? 1 : 0),
          scenario + " expected " + scenario.outcome + " with " + (accepted ? "one callback" : "no callback") +
              ", got " + receipt + " with " + successCallbacks.get() + " callback(s)");
      check(carrier.frames.get() == (scenario.dispatched ? 1 : 0), "handoff count");
      String reason = accepted ? "paired phone accepted the event" :
          scenario == Scenario.ACK_UNAVAILABLE ? "peer acknowledgement unavailable" : "revoked";
      check(receipt.getString("reason").equals(reason), scenario + " receipt reason: " + receipt);
      if (accepted) {
        check(success.get().equals(Map.of("session", peer.getSession(), "peerKey", peer.getPeerKey(), "user", peer.getUser(),
            "wireKey", "nearby", "scope", "neighborhood", "event", event.toString())), "exact success delivery projection");
      }
      return new JSONObject().put("scenario", scenario.name()).put("receipt", receipt)
          .put("handoffs", carrier.frames.get()).put("successCallbacks", successCallbacks.get());
    } finally {
      carrier.acknowledgement.complete(false);
      worker.join(1000);
      registry.revoke(generation);
      OWNER.setEnqueueNearby(null);
      OWNER.setOnNeighborPublished(null);
      ROUTES.clear();
      ROUTES.setCurrentPeer(() -> null);
    }
  }

  public static void main(String[] args) throws Exception {
    if ("Dalvik".equals(System.getProperty("java.vm.name"))) {
      Class.forName("android.os.Looper").getMethod("prepareMainLooper").invoke(null);
    }
    JSONObject fixture = new JSONObject(new String(Files.readAllBytes(Paths.get(args[0])), StandardCharsets.UTF_8));
    JSONArray observations = new JSONArray();
    for (Scenario test : Scenario.values()) observations.put(run(test, fixture));
    System.out.println(new JSONObject().put("runtime", System.getProperty("java.vm.name")).put("cases", observations));
  }
}
