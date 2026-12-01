//! A user-reviewed Myco named room over a specific direct FIPS neighbor.
mod invite;
mod session;
mod wire;

use fips_host::netstack::Netstack;
use futures_util::{SinkExt, StreamExt};
use invite::Invite;
use nostr::prelude::{Event, Keys};
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};
use std::net::Ipv6Addr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::time::{interval, sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use wire::Failure;

const WAITING: i32 = 1;
const JOINING: i32 = 2;
const OPEN: i32 = 3;
const FAILED: i32 = 4;
const CLOSED: i32 = 5;

#[derive(Default)]
struct State {
    status: i32,
    metadata: Vec<u8>,
    output: VecDeque<Vec<u8>>,
    outstanding: HashSet<String>,
}
enum Command {
    Join(Invite),
    Publish(Event),
}
#[derive(Clone)]
pub struct Room {
    state: Arc<Mutex<State>>,
    endpoint: Arc<OnceLock<Ipv6Addr>>,
    send: mpsc::Sender<Command>,
    receive: Arc<Mutex<Option<mpsc::Receiver<Command>>>>,
    stop: watch::Sender<bool>,
}
impl Default for Room {
    fn default() -> Self {
        let (send, receive) = mpsc::channel(8);
        Self {
            state: Default::default(),
            endpoint: Default::default(),
            send,
            receive: Arc::new(Mutex::new(Some(receive))),
            stop: watch::channel(false).0,
        }
    }
}
impl Room {
    pub fn join(&self, raw: &[u8]) -> bool {
        let Some(invite) = Invite::parse(raw) else {
            return false;
        };
        let endpoint = invite.peer.address().to_ipv6();
        let Ok(mut s) = self.state.lock() else {
            return false;
        };
        if s.status != 0 || self.send.try_send(Command::Join(invite)).is_err() {
            return false;
        }
        let _ = self.endpoint.set(endpoint);

        s.status = WAITING;
        true
    }
    pub fn status(&self) -> i32 {
        self.state.lock().map_or(FAILED, |state| state.status)
    }
    pub fn send(&self, raw: &[u8]) -> bool {
        if raw.len() > 32768 || self.status() != OPEN {
            return false;
        }
        let Ok(e) = serde_json::from_slice::<Event>(raw) else {
            return false;
        };
        if e.verify().is_err() {
            return false;
        }
        let id = e.id.to_hex();
        let Ok(mut s) = self.state.lock() else {
            return false;
        };
        if s.status != OPEN
            || s.outstanding.len() >= 4
            || s.outstanding.contains(&id)
            || self.send.try_send(Command::Publish(e)).is_err()
        {
            return false;
        }
        s.outstanding.insert(id);
        true
    }
    pub fn output(&self, meta: bool, buf: &mut [u8]) -> i32 {
        let Ok(mut s) = self.state.lock() else {
            return -1;
        };
        if s.status != OPEN {
            return 0;
        }
        let data = if meta {
            &s.metadata
        } else if let Some(first) = s.output.front() {
            first
        } else {
            return 0;
        };
        let n = data.len();
        if n > buf.len() {
            return -1;
        }
        buf[..n].copy_from_slice(data);
        if !meta {
            s.output.pop_front();
        }
        n as i32
    }
    fn finish(&self, phase: i32) {
        if let Ok(mut s) = self.state.lock() {
            if s.status != CLOSED {
                s.status = phase;
            }
            s.metadata.clear();
            s.outstanding.clear();
            s.output.clear();
        }
    }
    pub fn leave(&self) {
        self.finish(CLOSED);
        self.stop.send_replace(true);
    }
    fn incoming(&self, v: Value) -> Option<()> {
        let mut s = self.state.lock().ok()?;
        let value = match v[0].as_str()? {
            "EVENT" if v[1] == "room" => {
                let Ok(e) = serde_json::from_value::<Event>(v[2].clone()) else {
                    return Some(());
                };
                if e.verify().is_err() {
                    return Some(());
                }
                json!({"type":"event","event":e})
            }
            "OK" => {
                let (Some(id), Some(ok)) = (v[1].as_str(), v[2].as_bool()) else {
                    return Some(());
                };
                if !s.outstanding.remove(id) {
                    return Some(());
                }
                json!({"type":"ack","id":id,"ok":ok})
            }
            "CLOSED" if v[1] == "room" => return None,
            _ => return Some(()),
        };
        if s.output.len() >= 64 {
            return None;
        }
        let bytes = serde_json::to_vec(&value).ok()?;
        if bytes.len() <= 65536 {
            s.output.push_back(bytes);
        }
        Some(())
    }
    pub async fn run(self, stack: Netstack, direct: impl Fn() -> Vec<Ipv6Addr>) {
        let Some(mut receiver) = self.receive.lock().ok().and_then(|mut r| r.take()) else {
            return;
        };
        let mut stopping = self.stop.subscribe();
        let invite = tokio::select! {cmd=receiver.recv()=>match cmd{Some(Command::Join(i))=>i,_=>return},_=async{let _=stopping.wait_for(|s|*s).await;}=>return};
        let mut invite = invite;
        let addr = invite.peer.address().to_ipv6();
        let in_range = || direct().contains(&addr);
        let present = timeout(Duration::from_secs(120), async {
            while !in_range() {
                sleep(Duration::from_millis(250)).await;
            }
        });
        tokio::select! {r=present=>if r.is_err(){self.finish(Failure::DiscoveryTimeout as i32);return},_=async{let _=stopping.wait_for(|s|*s).await;}=>return}
        if let Ok(mut s) = self.state.lock() {
            if s.status != WAITING {
                return;
            }

            s.status = JOINING;
        }
        let keys = Keys::generate();
        let session = self.negotiate(&stack, &mut invite, &keys);
        let lost = async {
            while in_range() {
                sleep(Duration::from_millis(250)).await;
            }
        };
        let opened = tokio::select! {
            result=session=>result,
            _=lost=>Err(Failure::PeerLeft),
            _=async{let _=stopping.wait_for(|s|*s).await;}=>return,
        };
        let (meta, mut ws) = match opened {
            Ok(pair) => pair,
            Err(reason) => {
                self.finish(reason as i32);
                return;
            }
        };
        if !in_range() {
            self.finish(Failure::PeerLeft as i32);
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            if s.status != JOINING {
                return;
            }
            s.metadata = meta;

            s.status = OPEN;
        }
        let mut tick = interval(Duration::from_millis(250));
        loop {
            tokio::select! {
                biased;
                _=async{let _=stopping.wait_for(|s|*s).await;}=>break,
                _=tick.tick()=>if !in_range(){break},
                frame=ws.next()=>{
                    let Some(Ok(frame))=frame else{break};
                    if frame.is_close() || !in_range(){break}
                    if !frame.is_text(){continue}
                    if let Ok(raw)=frame.to_text() {
                        let Ok(value)=serde_json::from_str(raw) else{break};
                        if self.incoming(value).is_none(){break}
                    }
                }
                cmd=receiver.recv()=>{
                    let Some(Command::Publish(e))=cmd else{break};
                    if !in_range() || ws.send(Message::text(json!(["EVENT",e]).to_string())).await.is_err(){break}
                }
            }
        }
        self.finish(CLOSED);
        drop(ws);
        if in_range() {
            let change = json!({"remove":[invite.id],"add":[]});
            let _ = timeout(
                Duration::from_secs(5),
                wire::post(&stack, &invite, "neighborhoods", &change, Some(&keys)),
            )
            .await;
        }
    }
}
