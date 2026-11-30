//! A shell-only compatibility check for a designated Myco v0.13.0 device.
//! Built only in the explicit interop bench. It never asks to join a circle.
use fips::PeerIdentity;
use fips_host::netstack::Netstack;
use std::io;
use std::net::{Ipv6Addr, SocketAddrV6};
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

const IDLE: u8 = 0;
const WAITING: u8 = 1;
const CHECKING: u8 = 2;
const MATCHED: u8 = 3;
const UNAVAILABLE: u8 = 4;
const OTHER_PROFILE: u8 = 5;
const AUTH_PORT: u16 = 4873;
const HEADER_LIMIT: usize = 2048;

#[derive(Clone)]
pub struct Probe {
    target: watch::Sender<Option<PeerIdentity>>,
    status: Arc<AtomicU8>,
}

impl Default for Probe {
    fn default() -> Self {
        Self {
            target: watch::channel(None).0,
            status: Arc::new(AtomicU8::new(IDLE)),
        }
    }
}

impl Probe {
    pub fn arm(&self, npub: &str) -> bool {
        let Ok(target) = PeerIdentity::from_npub(npub) else {
            return false;
        };
        if target.npub() != npub
            || self
                .status
                .compare_exchange(IDLE, WAITING, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return false;
        }
        self.target.send_replace(Some(target));
        true
    }

    pub fn status(&self) -> u8 {
        self.status.load(Ordering::Acquire)
    }

    pub async fn run(self, stack: Netstack, direct: impl Fn() -> Vec<Ipv6Addr>) {
        let mut targets = self.target.subscribe();
        let Ok(target) = targets
            .wait_for(|t| t.is_some())
            .await
            .map(|value| (*value).unwrap())
        else {
            return;
        };
        let address = target.address().to_ipv6();
        let finished = timeout(Duration::from_secs(120), async {
            while !direct().contains(&address) {
                sleep(Duration::from_millis(500)).await;
            }
            self.status.store(CHECKING, Ordering::Release);
            for _ in 0..3 {
                if !direct().contains(&address) {
                    break;
                }
                // FIPS derives this mesh address from the designated npub. The
                // snapshot is populated by the node's authenticated link state.
                let profile = async {
                    let pair = request(&stack, &target, "/pair").await?;
                    if !pair.allows_pair() {
                        return Ok(false);
                    }
                    if !direct().contains(&address) {
                        return Err(io::Error::other("peer gone"));
                    }
                    let nearby = request(&stack, &target, "/nh/nearby").await?;
                    Ok::<_, io::Error>(nearby.code == 404)
                };
                if let Ok(Ok(matches)) = timeout(Duration::from_secs(15), profile).await {
                    return if !direct().contains(&address) {
                        UNAVAILABLE
                    } else if matches {
                        MATCHED
                    } else {
                        OTHER_PROFILE
                    };
                }
                sleep(Duration::from_secs(2)).await;
            }
            UNAVAILABLE
        })
        .await
        .unwrap_or(UNAVAILABLE);
        self.status.store(finished, Ordering::Release);
    }
}

struct Response {
    code: u16,
    allows_post: bool,
}

impl Response {
    fn allows_pair(&self) -> bool {
        self.code == 405 && self.allows_post
    }

    fn parse(header: &[u8]) -> Option<Self> {
        let text = std::str::from_utf8(header).ok()?;
        let mut lines = text.split("\r\n");
        let mut status = lines.next()?.split_ascii_whitespace();
        if status.next()? != "HTTP/1.1" {
            return None;
        }
        let code = status.next()?.parse().ok()?;
        let allows_post = lines
            .filter_map(|line| line.split_once(':'))
            .any(|(key, value)| key.eq_ignore_ascii_case("allow") && value.trim() == "POST");
        Some(Self { code, allows_post })
    }
}

async fn request(stack: &Netstack, peer: &PeerIdentity, path: &str) -> io::Result<Response> {
    let dest = SocketAddrV6::new(peer.address().to_ipv6(), AUTH_PORT, 0, 0);
    let mut socket = stack.connect(dest).await?;
    let options = format!(
        "OPTIONS {path} HTTP/1.1\r\nHost: {}.fips:{AUTH_PORT}\r\nConnection: close\r\n\r\n",
        peer.npub()
    );
    socket.write_all(options.as_bytes()).await?;
    let mut header = [0; HEADER_LIMIT];
    let mut bytes = 0;
    while bytes < header.len() {
        let read = socket.read(&mut header[bytes..]).await?;
        if read == 0 {
            break;
        }
        bytes += read;
        if let Some(end) = header[..bytes].windows(4).position(|b| b == b"\r\n\r\n") {
            return Response::parse(&header[..end])
                .ok_or_else(|| io::Error::other("unexpected HTTP response"));
        }
    }
    Err(io::Error::other("incomplete HTTP header"))
}

#[cfg(test)]
#[path = "myco_service_tests.rs"]
mod tests;
