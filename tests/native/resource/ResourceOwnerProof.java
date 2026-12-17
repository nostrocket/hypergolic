package org.nostrocket.hypergolic.host;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicLong;

public final class ResourceOwnerProof {
  private static int checks;
  private static void check(boolean value) { checks++; if (!value) throw new AssertionError("Check " + checks); }
  private static void denied(Action action, String code) throws Exception {
    try { action.run(); throw new AssertionError("Expected " + code); }
    catch (ResourceHttpsRequestOwner.Failure failure) { check(code.equals(failure.code)); }
  }
  private interface Action { void run() throws Exception; }
  private static void neighborResourceLease() {
    String hash = "b".repeat(64), address = "neighborhood://" + "a".repeat(64);
    String url = "blossom:sha256:" + hash + "?xs=neighborhood%3A%2F%2F" + "a".repeat(64);
    check(NeighborResourceTarget.matches(url, address, hash));
    check(NeighborResourceTarget.matches("blossom:" + hash + ".html?x%73=" + address, address, hash));
    check(!NeighborResourceTarget.matches(url + "#ignored", address, hash));
    check(!NeighborResourceTarget.matches(url + "&xs=neighborhood%3Ainvalid", address, hash));
    check(!NeighborResourceTarget.matches(url, address, "c".repeat(64)));
    check(!NeighborResourceTarget.matches(url, "neighborhood://" + "b".repeat(64), hash));
    check(!NeighborResourceTarget.matches("blossom:" + hash + "?xs=public.example", address, hash));
    AtomicLong clock = new AtomicLong(100);
    CapabilityLeaseRegistry leases = new CapabilityLeaseRegistry(clock::get);
    leases.register("view");
    String token = leases.admit("view", 1, "reviewed");
    check(!leases.extendNeighborResource(token, "reviewed"));
    leases.take(token);
    check(!leases.extendNeighborResource(token, "foreign"));
    clock.addAndGet(24_999);
    check(leases.extendNeighborResource(token, "reviewed"));
    check(leases.remaining(token) == 285_001);
    clock.addAndGet(285_000);
    check(leases.extendNeighborResource(token, "reviewed") && leases.remaining(token) == 1);
    clock.incrementAndGet();
    check(!leases.extendNeighborResource(token, "reviewed") && !leases.finish(token));
    String denied = leases.admit("view", 2, "reviewed");
    leases.take(denied); leases.setForeground(false);
    check(!leases.extendNeighborResource(denied, "reviewed"));
  }
  private static void feedDirectories() {
    var feeds = new ResourceHttpsRequestOwner.FeedDirectories();
    String url = "https://cdn.example/show/rss", other = "https://cdn.example/show/atom";
    String base = "https://cdn.example/show/";
    check(ResourceHttpsRequestOwner.publicDirectory("https://cdn.example/show/../feed") == null);
    feeds.store("a", url, base, 0);
    feeds.store("a", other, base, 0);
    feeds.store("b", url, base, 0);
    check(feeds.take("c", url, 0) == null);
    check(base.equals(feeds.take("a", url, 1)));
    check(feeds.take("a", url, 1) == null);
    feeds.revoke("b");
    check(feeds.take("b", url, 2) == null);
    check(base.equals(feeds.take("a", other, 9_999_999_999L)));
    feeds.store("a", url, base, 0);
    check(feeds.take("a", url, 10_000_000_000L) == null);
    for (int n = 0; n < 5; n++) feeds.store("a", url + n, base, 1);
    check(feeds.take("a", url + 0, 2) == null);
    feeds.store("a", url + 1, null, 2);
    check(feeds.take("a", url + 1, 2) == null);
    feeds.clear();
    check(feeds.take("a", url + 4, 2) == null);
  }

  public static void main(String[] args) throws Exception {
    feedDirectories();
    neighborResourceLease();
    AtomicLong time = new AtomicLong(100);
    CapabilityLeaseRegistry leases = new CapabilityLeaseRegistry(time::get);
    check(leases.register("generation"));
    String token = leases.admit("generation",1,"immutable");
    check(leases.borrowedSnapshot(token) == null); check("immutable".equals(leases.take(token)));
    check("immutable".equals(leases.borrowedSnapshot(token))); check(leases.take(token) == null);
    byte[] body = new byte[3 * 1024 * 1024]; body[body.length-1]=73;
    check("https://cdn.example.org/show/".equals(ResourceHttpsRequestOwner.publicDirectory("https://cdn.example.org/show/feed.xml")));
    for (String url : new String[]{"http://bad.example/x","https://user:password@cdn.example/rss","https://cdn.example/private/rss",
        "https://cdn.example/secret/rss","https://cdn.example/a?query","https://cdn.example/show/0123456789abcdef0123456789abcdef/rss",
        "https://cdn.example/show/%3F/","https://cdn.example/show/feed#id"}) {
      check(ResourceHttpsRequestOwner.publicDirectory(url) == null);
    }
    ResourceHttpsRequestOwner owner = new ResourceHttpsRequestOwner((url,cancel)->body.clone());
    String id = NativeTransportTickets.issue();
    denied(()->owner.fetch(id,token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true),"blocked-by-policy");
    owner.setForeground(true);
    check(owner.fetch(id,token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true)==body.length);
    denied(()->owner.read(id,"foreign",0),"blocked-by-policy");
    denied(()->owner.read(id,token,1),"invalid-request");
    for(int offset=0;offset<body.length;offset+=ResourceHttpsRequestOwner.CHUNK_BYTES) {
      byte[] chunk=owner.read(id,token,offset);check(chunk.length==ResourceHttpsRequestOwner.CHUNK_BYTES);
      if(offset+chunk.length==body.length)check(chunk[chunk.length-1]==73);
    }
    denied(()->owner.read(id,token,0),"blocked-by-policy");
    denied(()->owner.fetch(id,token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true),"invalid-request");
    String cancelled=NativeTransportTickets.issue();owner.cancel(cancelled);
    denied(()->owner.fetch(cancelled,token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true),"invalid-request");
    String[] ids=new String[4];
    for(int i=0;i<4;i++){ids[i]=NativeTransportTickets.issue();check(owner.fetch(ids[i],token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true)==body.length);}
    denied(()->owner.fetch(NativeTransportTickets.issue(),token,"generation","https://cdn.example.com/a",()->leases.isActive(token),()->true),"quota-exceeded");
    leases.revoke("generation");owner.revokeGeneration("generation");
    for(String value:ids)denied(()->owner.read(value,token,0),"blocked-by-policy");
    check(leases.borrowedSnapshot(token)==null);check(leases.register("next"));
    String next=leases.admit("next",1,"next-snapshot");check(leases.take(next)!=null);
    String waiting=NativeTransportTickets.issue();owner.fetch(waiting,next,"next","https://cdn.example.com/a",()->leases.isActive(next),()->true);
    time.addAndGet(25_000);check(leases.borrowedSnapshot(next)==null);
    denied(()->owner.read(waiting,next,0),"blocked-by-policy");
    byte[] header=("HTTP/1.1 200 OK\r\nContent-Length: "+body.length+"\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
    byte[] wire=new byte[header.length+body.length];System.arraycopy(header,0,wire,0,header.length);System.arraycopy(body,0,wire,header.length,body.length);
    try { PublishedHttpsResponseReader.read(new ByteArrayInputStream(wire),()->false);throw new AssertionError("Published ceiling changed"); }
    catch(PublishedHttpsResponseReader.ResourceFailure failure){check("too-large".equals(failure.code));}
    check(PublishedHttpsResponseReader.readBounded(new ByteArrayInputStream(wire),()->false,ResourceHttpsRequestOwner.MAX_BYTES).length==body.length);
    byte[] huge="HTTP/1.1 200 OK\r\nContent-Length: 10485761\r\n\r\n".getBytes(StandardCharsets.US_ASCII);
    try{PublishedHttpsResponseReader.readBounded(new ByteArrayInputStream(huge),()->false,ResourceHttpsRequestOwner.MAX_BYTES);throw new AssertionError("Oversize accepted");}
    catch(PublishedHttpsResponseReader.ResourceFailure failure){check("too-large".equals(failure.code));}
    byte[] repeated="HTTP/1.1 200 OK\r\nContent-Length: 1\r\nX-Goog-Hash: crc32c=fixture\r\nX-Goog-Hash: md5=fixture\r\n\r\na".getBytes(StandardCharsets.US_ASCII);
    check(PublishedHttpsResponseReader.readBounded(new ByteArrayInputStream(repeated),()->false,ResourceHttpsRequestOwner.MAX_BYTES).length==1);
    for(String extra : new String[]{"", "Connection: close\r\n", "Content-Length: 1\r\n", "Transfer-Encoding: chunked\r\n"}) {
      byte[] feed=("HTTP/1.1 200 OK\r\nConnection: close\r\nConnection: Transfer-Encoding\r\nTransfer-Encoding: chunked\r\n"
          +extra+"\r\n1\r\na\r\n0\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
      try {
        byte[] decoded=PublishedHttpsResponseReader.readGet(new ByteArrayInputStream(feed),()->false,PublishedHttpsTransport.ReadProfile.RESOURCE);
        check(extra.isEmpty() && java.util.Arrays.equals(decoded,new byte[]{97}));
      } catch(java.io.IOException failure) { check(!extra.isEmpty()); }
      try { PublishedHttpsResponseReader.readGet(new ByteArrayInputStream(feed),()->false,PublishedHttpsTransport.ReadProfile.ARTIFACT); throw new AssertionError("Artifact profile changed"); }
      catch (java.io.IOException expected) { check(true); }
    }
    for(String name:new String[]{"Content-Length","Transfer-Encoding","Content-Encoding","Connection"}) {
      byte[] duplicate=("HTTP/1.1 200 OK\r\nContent-Length: 1\r\n"+name+": one\r\n"+name+": two\r\n\r\na").getBytes(StandardCharsets.US_ASCII);
      try{PublishedHttpsResponseReader.readBounded(new ByteArrayInputStream(duplicate),()->false,ResourceHttpsRequestOwner.MAX_BYTES);throw new AssertionError("Ambiguous header accepted");}
      catch(java.io.IOException expected){check(true);}
    }
    byte[] duplicateRedirect="HTTP/1.1 302 Redirect\r\nLocation: https://one.example.com/a\r\nLocation: https://one.example.com/a\r\nContent-Length: 0\r\n\r\n".getBytes(StandardCharsets.US_ASCII);
    try{PublishedHttpsResponseReader.readBounded(new ByteArrayInputStream(duplicateRedirect),()->false,ResourceHttpsRequestOwner.MAX_BYTES);throw new AssertionError("Duplicate redirect accepted");}
    catch(PublishedHttpsResponseReader.ResourceRedirect invalid){throw new AssertionError("Ambiguous redirect followed");}
    catch(java.io.IOException expected){check(true);}
    System.out.println("{\"language\":\"Java\",\"resourceOwnerChecks\":"+checks+",\"failed\":0}");
  }
}
