use fips::Node;
use fips_host::netstack::{Config as StackConfig, Netstack};
use std::io;
use std::net::{Ipv6Addr, SocketAddrV6};
use std::os::unix::net::UnixStream as LocalStream;
use std::sync::mpsc::SyncSender;
use std::time::Duration;
use tokio::io::copy_bidirectional;
use tokio::net::UnixStream;
use tokio::sync::watch;

// Private Hypergolic Neighbor stream over FIPS. Myco has its own HTTP services.
const NEIGHBOR_PORT: u16 = 49381;
pub type Attached = (LocalStream, bool);

pub fn config() -> fips::Config {
    let mut c = fips::Config::new();
    c.tun.enabled = false;
    c.dns.enabled = false;
    c.node.control.enabled = false;
    c.node.native_api.enabled = false;
    c.node.netmon.enabled = false;
    c.node.rendezvous.nostr.enabled = false;
    c.node.rendezvous.lan.enabled = false;
    c.node.limits.max_peers = 4;
    c.node.drain_timeout_secs = Some(0);
    c
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Client,
    Server,
}

fn app_role(local: Ipv6Addr, peer: Ipv6Addr, direct: bool) -> Option<Role> {
    use std::cmp::Ordering;
    match (direct, local.cmp(&peer)) {
        (true, Ordering::Less) => Some(Role::Client),
        (true, Ordering::Greater) => Some(Role::Server),
        _ => None,
    }
}

async fn pump(
    mut remote: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    role: Role,
    ready: &SyncSender<Attached>,
    still_direct: impl Fn() -> bool,
) -> io::Result<()> {
    if !still_direct() {
        return Ok(());
    }
    let (native, local) = LocalStream::pair()?;
    local.set_nonblocking(true)?;
    let mut local = UnixStream::from_std(local)?;
    ready
        .try_send((native, role == Role::Server))
        .map_err(|_| io::Error::other("Neighbor stream busy"))?;
    // Routing may outlive a particular radio link. Nearby authorizes this
    // application stream only while its peer appears in the direct-peer view.
    tokio::select! {
        result = copy_bidirectional(&mut local, &mut remote) => { result?; }
        _ = async { while still_direct() { tokio::time::sleep(Duration::from_secs(1)).await; } } => {}
    }
    Ok(())
}

async fn service(
    stack: Netstack,
    peers: impl Fn() -> Vec<Ipv6Addr>,
    ready: SyncSender<Attached>,
) -> io::Result<()> {
    let listener = stack.bind(NEIGHBOR_PORT)?;
    let local = stack.addr();
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut cursor = 0usize;
    loop {
        tokio::select! {
            arrival = listener.accept() => {
                let (stream, source) = arrival?;
                let peer = *source.ip();
                if app_role(local, peer, peers().contains(&peer)) == Some(Role::Server) {
                    let _ = pump(stream, Role::Server, &ready, || peers().contains(&peer)).await;
                }
            }
            _ = tick.tick() => {
                // Only one endpoint dials. Select from directly authenticated
                // peers so either BLE central/peripheral role can initiate.
                let mut candidates: Vec<_> = peers().into_iter().filter(|p| app_role(local, *p, true) == Some(Role::Client)).collect();
                candidates.sort_unstable();
                if !candidates.is_empty() {
                    let dest = SocketAddrV6::new(candidates[cursor % candidates.len()], NEIGHBOR_PORT, 0, 0);
                    cursor = cursor.wrapping_add(1);
                    if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_secs(5), stack.connect(dest)).await {
                        let _ = pump(stream, Role::Client, &ready, || peers().contains(dest.ip())).await;
                    }
                }
            }
        }
    }
}

pub async fn run(
    mut node: Node,
    ready: SyncSender<Attached>,
    mut stop: watch::Receiver<bool>,
    #[cfg(feature = "myco-room")] room: crate::myco_room::Room,
) -> io::Result<()> {
    let direct = node.app_direct_addresses();
    let address = node.identity().address().to_ipv6();
    let (tx, rx) = node.enable_app_owned_tun();
    let mut cfg = StackConfig::new(address);
    cfg.max_sockets = 12;
    cfg.dial_reserve = 2;
    cfg.backlog = 2;
    #[cfg(feature = "myco-room")]
    let room_packets = room.clone();
    let stack = Netstack::start(
        cfg,
        Box::new(move |packet| {
            #[cfg(feature = "myco-room")]
            let packet = {
                let mut packet = packet;
                room_packets.limit_room_syn(&mut packet);
                packet
            };
            let _ = tx.try_send(packet);
        }),
        &tokio::runtime::Handle::current(),
    );
    let inbound = stack.clone();
    let worker = std::thread::Builder::new()
        .name("fips-ip".into())
        .spawn(move || {
            for packet in rx {
                let _ = inbound.offer(packet);
            }
        })?;
    node.start().await.map_err(io::Error::other)?;
    #[cfg(feature = "myco-room")]
    let room_task = tokio::spawn(room.run(stack.clone(), node.app_direct_addresses()));
    let mut app = tokio::spawn(service(stack, direct, ready));
    let result = node
        .run_rx_loop_with_shutdown(async {
            tokio::select! {
                _ = stop.wait_for(|stopped| *stopped) => {}
                _ = &mut app => {}
            }
        })
        .await;
    app.abort();
    #[cfg(feature = "myco-room")]
    room_task.abort();
    node.finish_shutdown().await;
    drop(node);
    let _ = worker.join();
    result.map_err(io::Error::other)
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
