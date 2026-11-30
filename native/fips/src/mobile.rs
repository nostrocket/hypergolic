//! Process-private FIPS bridge for the foreground Nearby screen.

use crate::overlay::{self, Attached};
use crate::radio::{Command, Radio, address};
use fips::config::{BleConfig, TransportInstances};
use fips::transport::ble::io_radio::BleRadioBridge;
use std::collections::HashMap;
use std::os::fd::IntoRawFd;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, mpsc};
use std::time::Duration;
use tokio::sync::watch;

struct Instance {
    bridge: Arc<BleRadioBridge>,
    commands: Mutex<mpsc::Receiver<Command>>,
    streams: Mutex<mpsc::Receiver<Attached>>,
    stop: watch::Sender<bool>,
    #[cfg(feature = "myco-interop-probe")]
    probe: crate::myco_service::Probe,
}

// Numeric generations ensure a callback from a stopped radio cannot affect a new one.
static INSTANCES: LazyLock<Mutex<HashMap<u64, Arc<Instance>>>> = LazyLock::new(Mutex::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn instance(id: u64) -> Option<Arc<Instance>> {
    INSTANCES
        .lock()
        .ok()?
        .get(&id)
        .cloned()
        .filter(|v| !*v.stop.borrow())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_start(psm: u16) -> u64 {
    if !(0x80..=0xff).contains(&psm) {
        return 0;
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::sync_channel(32);
    let (ready, streams) = mpsc::sync_channel(1);
    let (shutdown, stopped) = watch::channel(false);
    let bridge = BleRadioBridge::new(Arc::new(Radio {
        local_psm: psm,
        commands: tx,
        shutdown: shutdown.clone(),
    }));
    #[cfg(feature = "myco-interop-probe")]
    let probe = crate::myco_service::Probe::default();
    let running = Arc::new(Instance {
        #[cfg(feature = "myco-interop-probe")]
        probe: probe.clone(),
        bridge: bridge.clone(),
        commands: Mutex::new(rx),
        streams: Mutex::new(streams),
        stop: shutdown.clone(),
    });
    {
        let Ok(mut nodes) = INSTANCES.lock() else {
            return 0;
        };
        if nodes.len() >= 2 {
            return 0;
        }
        nodes.insert(id, running);
    }
    let started = std::thread::Builder::new()
        .name("fips-nearby".into())
        .spawn(move || {
            if let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
            {
                runtime.block_on(async {
                    let mut c = overlay::config();
                    c.transports.ble = TransportInstances::Single(BleConfig {
                        adapter: Some("ble0".into()),
                        psm: Some(psm),
                        auto_connect: Some(true),
                        max_connections: Some(4),
                        ..Default::default()
                    });
                    if let Ok(mut node) = fips::Node::new(c) {
                        let slot = node.enable_app_owned_ble_radio();
                        slot.install(bridge);
                        let _ = overlay::run(
                            node,
                            ready,
                            stopped,
                            #[cfg(feature = "myco-interop-probe")]
                            probe,
                        )
                        .await;
                        slot.clear();
                    }
                });
            }
            shutdown.send_replace(true);
        });
    if started.is_err() {
        hg_fips_stop(id);
        return 0;
    }
    id
}

#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_stop(id: u64) {
    if let Some(node) = INSTANCES
        .lock()
        .ok()
        .and_then(|mut nodes| nodes.remove(&id))
    {
        node.stop.send_replace(true);
    }
}

/// # Safety
/// `npub` must be readable for `length` bytes during the call.
#[cfg(feature = "myco-interop-probe")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_myco_probe_arm(id: u64, npub: *const u8, length: u32) -> i32 {
    if length != 63 || npub.is_null() {
        return 0;
    }
    let Some(node) = instance(id) else { return 0 };
    let bytes = unsafe { std::slice::from_raw_parts(npub, length as usize) };
    i32::from(std::str::from_utf8(bytes).is_ok_and(|key| node.probe.arm(key)))
}

#[cfg(feature = "myco-interop-probe")]
#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_myco_probe_status(id: u64) -> i32 {
    instance(id).map_or(-1, |node| i32::from(node.probe.status()))
}

/// # Safety
/// `out` must point to one writable Command for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_poll(id: u64, out: *mut Command) -> i32 {
    if out.is_null() {
        return -1;
    }
    let Some(node) = instance(id) else { return -1 };
    let Ok(rx) = node.commands.lock() else {
        return -1;
    };
    match rx.try_recv() {
        Ok(cmd) => {
            unsafe { out.write(cmd) };
            1
        }
        Err(mpsc::TryRecvError::Empty) => 0,
        Err(mpsc::TryRecvError::Disconnected) => -1,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_seen(id: u64, peer: u64, psm: u16, rssi: i16) {
    if let (Some(n), Some(a)) = (instance(id), address(peer)) {
        n.bridge.deliver_scan(a, psm, Some(rssi));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_opened(id: u64, dial: i64, peer: u64, tx: u16, rx: u16) -> i64 {
    let (Some(n), Some(a)) = (instance(id), address(peer)) else {
        return 0;
    };
    if dial == 0 {
        n.bridge.deliver_inbound(a, tx, rx)
    } else {
        n.bridge.deliver_connect_result(dial, true, a, tx, rx)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_dial_failed(id: u64, dial: i64, peer: u64) {
    if let (Some(n), Some(a)) = (instance(id), address(peer)) {
        n.bridge.deliver_connect_result(dial, false, a, 0, 0);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn hg_fips_closed(id: u64, channel: i64) {
    if let Some(n) = instance(id) {
        n.bridge.channel_closed(channel);
    }
}

/// # Safety
/// `data` must be readable for exactly `length` bytes until this call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_received(id: u64, ch: i64, data: *const u8, length: u32) -> i32 {
    if data.is_null() || !(1..=65536).contains(&length) {
        return 0;
    }
    let Some(n) = instance(id) else { return 0 };
    let chunk = unsafe { std::slice::from_raw_parts(data, length as usize) };
    i32::from(n.bridge.deliver_recv_blocking(ch, chunk))
}

/// # Safety
/// `out` must be writable for `capacity` bytes until this call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_next_send(id: u64, ch: i64, out: *mut u8, capacity: u32) -> i32 {
    if out.is_null() || capacity < 65536 {
        return -1;
    }
    let Some(n) = instance(id) else { return -1 };
    match n.bridge.next_send(ch, Duration::ZERO) {
        Some(bytes) if bytes.len() <= capacity as usize => {
            unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
            bytes.len() as i32
        }
        None if n.bridge.channel_open(ch) => 0,
        _ => -1,
    }
}

/// # Safety
/// `server` must point to one writable i32.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hg_fips_take_stream(id: u64, server: *mut i32) -> i32 {
    if server.is_null() {
        return -1;
    }
    let Some(n) = instance(id) else { return -1 };
    let Ok(streams) = n.streams.lock() else {
        return -1;
    };
    let Ok((fd, inbound)) = streams.try_recv() else {
        return -1;
    };
    unsafe { server.write(i32::from(inbound)) };
    fd.into_raw_fd()
}
