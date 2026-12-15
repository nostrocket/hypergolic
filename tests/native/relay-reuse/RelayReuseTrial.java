package org.nostrocket.hypergolic.host;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.util.Arrays;
import java.util.Base64;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import org.nostrocket.hypergolic.host.PublishedRelayWssIo.AbortMonitor;
import org.nostrocket.hypergolic.host.PublishedRelayWssIo.DeadlineInput;
import org.nostrocket.hypergolic.host.PublishedRelayWssQuery.Deadline;

/** Controlled public-read microbenchmark. No caller-controlled filters, account or auth. */
public final class RelayReuseTrial {
  private final InetAddress address;
  private final PublishedRelayWssQuery.RelayUrl relay;
  private final SSLSocketFactory factory;
  private final String event;

  private RelayReuseTrial(String[] args) throws Exception {
    address = InetAddress.getByName(args[0]);
    relay = PublishedRelayWssQuery.parseUrl("wss://relay.example.org:" + args[1] + "/fixture");
    var trust = KeyStore.getInstance(KeyStore.getDefaultType());
    trust.load(null, null);
    var der = new ByteArrayInputStream(Base64.getDecoder().decode(args[2]));
    trust.setCertificateEntry("fixture", CertificateFactory.getInstance("X.509").generateCertificate(der));
    var managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
    managers.init(trust);
    var context = SSLContext.getInstance("TLS");
    context.init(null, managers.getTrustManagers(), null);
    factory = context.getSocketFactory();
    event = new String(Base64.getDecoder().decode(args[3]), StandardCharsets.UTF_8);
  }

  private final class Session implements AutoCloseable {
    final Deadline deadline;
    final AbortMonitor abort;
    final PublishedRelayWebSocketFrames decoder = new PublishedRelayWebSocketFrames();
    SSLSocket socket;
    DeadlineInput input;

    Session(Deadline deadline) {
      this.deadline = deadline;
      abort = new AbortMonitor(null, deadline);
    }

    void open() throws IOException {
      var policy = new PublishedHttpsTransport.AddressPolicy() {
        public boolean isAllowedHost(String host) { return relay.host.equals(host); }
        public boolean isAllowedAddress(InetAddress ip) { return address.equals(ip); }
      };
      socket = PublishedRelayWssQuery.connect(relay, new InetAddress[] {address}, policy, abort, deadline,
          factory, (host, session) -> relay.host.equals(host) && host.equals(session.getPeerHost()));
      input = new DeadlineInput(socket.getInputStream(), socket, deadline);
      byte[] nonce = new byte[16];
      PublishedRelayWssQuery.RANDOM.nextBytes(nonce);
      PublishedRelayWssQuery.sendHandshake(socket.getOutputStream(), relay, nonce);
      PublishedRelayWebSocketHandshake.validate(PublishedRelayWssQuery.readHandshake(input, abort), nonce);
    }

    void send(String text) throws IOException {
      abort.check();
      socket.getOutputStream().write(PublishedRelayWebSocketClientFrames.textReq(text));
      socket.getOutputStream().flush();
    }

    // Only empty transport loss can retire a reused socket and authorize a fresh attempt.
    boolean read(String id, String retired) throws IOException {
      byte[] buffer = new byte[PublishedRelayWebSocketFrames.MAX_READ];
      int bytes = 0;
      boolean received = false;
      boolean ended = false;
      while (!ended) {
        int count;
        try {
          if (bytes == 0) send("[\"REQ\",\"" + id + "\",{\"kinds\":[35129],\"limit\":1}]");
          count = input.readWithTimeout(buffer, 0, buffer.length, retired == null ? 3000 : 250);
        } catch (SocketException | SocketTimeoutException disconnected) {
          if (bytes == 0) return false;
          throw disconnected;
        }
        if (count < 0 && bytes == 0) return false;
        if (count < 1 || (bytes += count) > 16_384) throw new IOException("Incomplete or oversized");
        for (var frame : decoder.feed(Arrays.copyOf(buffer, count))) {
          if (!"text".equals(frame.type)) throw new IOException("Unexpected frame");
          String text = frame.text;
          if (retired != null && (text.equals(payload(retired)) || text.equals(eose(retired)))) continue;
          if (!received && text.equals(payload(id))) received = true;
          else if (received && !ended && text.equals(eose(id))) ended = true;
          else throw new IOException("Wrong response");
        }
      }
      send("[\"CLOSE\",\"" + id + "\"]");
      abort.check();
      return true;
    }

    public void close() { abort.close(); }
  }

  private String payload(String id) { return "[\"EVENT\",\"" + id + "\"," + event + "]"; }
  private static String eose(String id) { return "[\"EOSE\",\"" + id + "\"]"; }

  private void sample(String name) {
    long start = System.nanoTime();
    long second = 0;
    int sockets = 1;
    boolean success = false;
    Deadline budget = Deadline.start(name.equals("expiry") ? 600 : 10_000);
    try {
      String next = name + "b";
      try (var session = new Session(budget)) {
        session.open();
        if (!session.read(name + "a", null)) throw new IOException("First read");
        second = System.nanoTime();
        if (!name.startsWith("f")) {
          success = session.read(next, name + "a");
          next = name + "c";
        }
      }
      if (!success && !budget.expired()) {
        sockets++;
        try (var fresh = new Session(budget)) {
          fresh.open();
          success = fresh.read(next, null);
        }
      }
    } catch (IOException failure) {
      if (second == 0) System.err.println("Setup failed: " + failure.getClass().getSimpleName());
      success = false;
    }
    long end = System.nanoTime();
    System.out.println("trial," + name + "," + (success ? 1 : 0) + "," + sockets + ","
        + (end - start) / 1000 + "," + (second == 0 ? -1 : (end - second) / 1000));
  }

  public static void main(String[] args) throws Exception {
    var trial = new RelayReuseTrial(args);
    for (String name : args[4].split(",")) trial.sample(name);
    System.out.flush();
    // The disposable Android app_process can outlive main after TLS provider startup.
    System.exit(0);
  }
}
