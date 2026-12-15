package org.nostrocket.hypergolic.host;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;

/** Hosts both hops on disposable sockets without widening the production address policy. */
public final class FeedRedirectTlsProof {
  public static void main(String[] args) throws Exception {
    if (args.length < 2 || args.length > 3) throw new IllegalArgumentException("Expected certificate, PKCS12 and optional feed evidence directory");
    SSLSocketFactory trusted = PublishedHttpsTlsProof.trustedFactory(Path.of(args[0]));
    SSLContext context = PublishedHttpsTlsProof.serverContext(Path.of(args[1]));
    var dns = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(4));
    try {
      redirectedFeed(context, trusted, dns, args.length == 3 ? Path.of(args[2]) : null);
    } finally {
      dns.shutdownNow();
      require(dns.awaitTermination(2, TimeUnit.SECONDS));
    }
    System.out.println("FeedRedirectTlsProof: exact feed and public directory verified through two TLS requests");
  }

  private static final InetAddress LOOPBACK;
  static {
    try { LOOPBACK = InetAddress.getByAddress(new byte[] {127, 0, 0, 1}); }
    catch (IOException impossible) { throw new ExceptionInInitializerError(impossible); }
  }

  private static void redirectedFeed(SSLContext context, SSLSocketFactory trusted,
      ThreadPoolExecutor dns, Path output) throws Exception {
    final String origin = "https://napplets.example.org";
    final String source = origin + "/feed.xml";
    final String destination = origin + "/shows/new/feed.xml";
    final String xml = "<rss><channel><title>Moved</title><item xml:base=\"audio/\"><title>First</title>"
        + "<guid>one</guid><enclosure url=\"ep.mp3\" type=\"audio/mpeg\"/></item></channel></rss>";
    final var connectionCount = new AtomicInteger();
    try (PublishedHttpsTlsProof.LocalServer first = new PublishedHttpsTlsProof.LocalServer(context, redirect(destination), false);
         PublishedHttpsTlsProof.LocalServer last = new PublishedHttpsTlsProof.LocalServer(context, ok(xml), false)) {
      PublishedHttpsTransport.AddressPolicy policy = new PublishedHttpsTransport.AddressPolicy() {
        @Override public boolean isAllowedHost(String host) { return host.equals("napplets.example.org"); }
        @Override public boolean isAllowedAddress(InetAddress address) { return address.isLoopbackAddress(); }
      };
      PublishedHttpsTransport.HostResolver route = new PublishedHttpsTransport.HostResolver() {
        @Override public InetAddress[] resolve(String host) { return new InetAddress[]{LOOPBACK}; }
        @Override public Socket socket() {
          return new Socket() {
            @Override public void connect(SocketAddress endpoint, int timeout) throws IOException {
              if (!new InetSocketAddress(LOOPBACK, 443).equals(endpoint)) throw new IOException("Unexpected fixture address");
              int port = connectionCount.getAndIncrement() == 0 ? first.port() : last.port();
              super.connect(new InetSocketAddress(LOOPBACK, port), timeout);
            }
          };
        }
      };
      final String[] directory = new String[1];
      final byte[] body = PublishedHttpsTransport.fetchWithTransport(
          source, policy, () -> false, route, dns, trusted, PublishedHttpsTlsProof.PROOF_HOSTNAME_VERIFIER,
          PublishedHttpsTransport.ReadProfile.RESOURCE, PublishedHttpsTransport.Deadline.afterMillis(5_000),
          3_000, null, "", (input, abort, target) -> {
            byte[] value = PublishedHttpsResponseReader.readGet(input, () -> false, PublishedHttpsTransport.ReadProfile.RESOURCE);
            directory[0] = ResourceHttpsRequestOwner.publicDirectory(target);
            return value;
          });
      require(first.request.startsWith("GET /feed.xml "));
      require(last.request.startsWith("GET /shows/new/feed.xml "));
      require(2 == connectionCount.get());
      require((origin + "/shows/new/").equals(directory[0]));
      require(xml.equals(new String(body, StandardCharsets.US_ASCII)));
      if (output != null) {
        Files.writeString(output.resolve("feed-source.txt"), source);
        Files.writeString(output.resolve("feed-directory.txt"), directory[0]);
        Files.write(output.resolve("feed-bytes.xml"), body);
      }
    }
  }

  private static String redirect(String location) {
    return "HTTP/1.1 302 Found\r\nLocation: " + location + "\r\nContent-Length: 0\r\n\r\n";
  }

  private static String ok(String body) {
    return "HTTP/1.1 200 OK\r\nContent-Length: " + body.length() + "\r\n\r\n" + body;
  }

  private static void require(boolean condition) {
    if (!condition) throw new AssertionError("Redirected feed proof failed");
  }
}
