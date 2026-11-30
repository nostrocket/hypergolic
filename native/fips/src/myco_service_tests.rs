use super::*;
use fips::Node;
use fips_host::netstack::Config;
use tokio::sync::mpsc;

fn point(address: Ipv6Addr) -> (Netstack, mpsc::Receiver<Vec<u8>>) {
    let (send, recv) = mpsc::channel(32);
    let stack = Netstack::start(
        Config::new(address),
        Box::new(move |packet| {
            let _ = send.try_send(packet);
        }),
        &tokio::runtime::Handle::current(),
    );
    (stack, recv)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_designated_direct_peer_gets_the_two_read_only_requests() {
    let peer = Node::new(crate::overlay::config()).unwrap();
    let other = Node::new(crate::overlay::config()).unwrap();
    let peer_addr = peer.identity().address().to_ipv6();
    let other_addr = other.identity().address().to_ipv6();
    let (client, outgoing_client) = point(other_addr);
    let (server, outgoing_server) = point(peer_addr);
    for (mut outgoing, recipient) in [
        (outgoing_client, server.clone()),
        (outgoing_server, client.clone()),
    ] {
        tokio::spawn(async move {
            while let Some(packet) = outgoing.recv().await {
                let _ = recipient.offer(packet);
            }
        });
    }
    let listener = server.bind(AUTH_PORT).unwrap();
    let probe = Probe::default();
    assert!(!probe.arm("not a device npub"));
    assert!(probe.arm(&peer.npub()));
    assert!(!probe.arm(&other.npub()));
    assert_eq!(probe.status(), WAITING);
    let (direct, observed) = watch::channel(vec![other_addr]);
    let worker = tokio::spawn(probe.clone().run(client, move || observed.borrow().clone()));
    assert!(
        timeout(Duration::from_millis(650), listener.accept())
            .await
            .is_err()
    );
    direct.send_replace(vec![peer_addr]);
    for (path, expected) in [
        ("/pair", "405 Method Not Allowed\r\nallow: POST"),
        ("/nh/nearby", "404 Not Found"),
    ] {
        let (mut stream, from) = timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(*from.ip(), other_addr);
        let mut input = Vec::new();
        while !input.ends_with(b"\r\n\r\n") && input.len() < 256 {
            input.push(stream.read_u8().await.unwrap());
        }
        assert_eq!(
            input,
            format!(
                "OPTIONS {path} HTTP/1.1\r\nHost: {}.fips:4873\r\nConnection: close\r\n\r\n",
                peer.npub()
            )
            .as_bytes()
        );
        stream
            .write_all(format!("HTTP/1.1 {expected}\r\ncontent-length: 0\r\n\r\n").as_bytes())
            .await
            .unwrap();
        stream.shutdown().await.unwrap();
    }
    timeout(Duration::from_secs(5), worker)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(probe.status(), MATCHED);
    assert!(!probe.arm(&peer.npub()));
}

#[test]
fn require_release_route_signature() {
    assert!(
        Response::parse(b"HTTP/1.1 405 Method Not Allowed\r\nAllow: POST")
            .unwrap()
            .allows_pair()
    );
    for response in [
        b"HTTP/1.1 200 OK\r\nAllow: POST".as_slice(),
        b"HTTP/1.1 405 Method Not Allowed\r\nAllow: GET,POST",
        b"HTTP/1.1 405 Method Not Allowed",
    ] {
        assert!(!Response::parse(response).unwrap().allows_pair());
    }
    assert!(Response::parse(b"nonsense\r\nAllow: POST").is_none());
}
