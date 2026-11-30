use super::{config, run};
use fips::Node;
use fips::config::{PeerConfig, TcpConfig, TransportInstances, UdpConfig};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, UdpSocket};
use std::sync::mpsc::sync_channel;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::timeout;

// Exercise the same app socketpair and FIPS session stack used on phones, over
// two real loopback UDP underlays. The mobile radio is a separate hardware check.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_apps_exchange_over_udp_and_stop() {
    let sockets = [
        UdpSocket::bind("127.0.0.1:0").unwrap(),
        UdpSocket::bind("127.0.0.1:0").unwrap(),
    ];
    let ports = sockets.each_ref().map(|s| s.local_addr().unwrap());
    drop(sockets);
    let make_config = |i: usize| {
        let mut c = config();
        c.transports.udp = TransportInstances::Single(UdpConfig {
            bind_addr: Some(ports[i].to_string()),
            advertise_on_nostr: Some(false),
            ..Default::default()
        });
        c
    };
    exchange(make_config(0), make_config(1), "udp", ports[0]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_apps_exchange_over_tcp_and_stop() {
    let reserved = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = reserved.local_addr().unwrap();
    let mut server = config();
    server.transports.tcp = TransportInstances::Single(TcpConfig {
        bind_addr: Some(endpoint.to_string()),
        ..Default::default()
    });
    let mut client = config();
    client.transports.tcp = TransportInstances::Single(TcpConfig::default());
    drop(reserved);
    exchange(server, client, "tcp", endpoint).await;
}

async fn exchange(
    server: fips::Config,
    mut c: fips::Config,
    transport: &str,
    endpoint: SocketAddr,
) {
    let server = Node::new(server).unwrap();
    c.peers = vec![PeerConfig::new(
        &server.npub(),
        transport,
        endpoint.to_string(),
    )];
    let client = Node::new(c).unwrap();
    let (tx_a, a) = sync_channel(1);
    let (tx_b, b) = sync_channel(1);
    let (stop, stopping) = watch::channel(false);
    let ta = tokio::spawn(run(
        server,
        tx_a,
        stopping.clone(),
        #[cfg(feature = "myco-interop-probe")]
        Default::default(),
    ));
    let tb = tokio::spawn(run(
        client,
        tx_b,
        stopping,
        #[cfg(feature = "myco-interop-probe")]
        Default::default(),
    ));
    let exchange = tokio::task::spawn_blocking(move || {
        let deadline = Duration::from_secs(30);
        let (mut a, a_is_server) = a.recv_timeout(deadline).expect("first app connection");
        let (mut b, b_is_server) = b.recv_timeout(deadline).expect("second app connection");
        assert_ne!(a_is_server, b_is_server);
        for socket in [&a, &b] {
            socket.set_read_timeout(Some(deadline)).unwrap();
            socket.set_write_timeout(Some(deadline)).unwrap();
        }
        let payload = b"first app";
        let reply = b"second app";
        let mut first = [0; 9];
        let mut second = [0; 10];
        a.write_all(payload).unwrap();
        b.read_exact(&mut first).unwrap();
        assert_eq!(&first, payload);
        b.write_all(reply).unwrap();
        a.read_exact(&mut second).unwrap();
        assert_eq!(&second, reply);
    })
    .await;
    stop.send_replace(true);
    timeout(Duration::from_secs(10), async {
        ta.await.unwrap().unwrap();
        tb.await.unwrap().unwrap();
    })
    .await
    .unwrap();
    exchange.unwrap();
}

#[test]
fn peer_selection_matches_the_lean_model() {
    use super::{Role, app_role};
    use std::net::Ipv6Addr;
    let fixture = include_str!("../../../tools/conformance/neighbor/fips-carrier.txt");
    for line in fixture.lines() {
        let parts: Vec<_> = line.split_whitespace().collect();
        assert_eq!(parts.len(), 3);
        let peer = Ipv6Addr::from(parts[0].parse::<u128>().unwrap());
        let role = app_role(Ipv6Addr::from(2u128), peer, parts[1].parse().unwrap());
        let label = match role {
            Some(Role::Client) => "client",
            Some(Role::Server) => "server",
            None => "none",
        };
        assert_eq!(label, parts[2], "{line}");
    }
    assert_eq!(fixture.lines().count(), 6);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn routed_stream_ends_when_direct_proximity_is_lost() {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    use tokio::io::AsyncReadExt;
    let (to_peer, mut peer) = tokio::io::duplex(256);
    let direct = Arc::new(AtomicBool::new(true));
    let view = Arc::clone(&direct);
    let (tx, rx) = sync_channel(1);
    let task = tokio::spawn(async move {
        super::pump(to_peer, super::Role::Server, &tx, || {
            view.load(Ordering::Acquire)
        })
        .await
    });
    let (_local, _) =
        tokio::task::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(2)).unwrap())
            .await
            .unwrap();
    direct.store(false, Ordering::Release);
    timeout(Duration::from_secs(3), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    // The overlay endpoint stayed open; the direct-peer lease closed the pump.
    assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
}
