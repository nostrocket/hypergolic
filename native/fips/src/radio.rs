use fips::transport::ble::{addr::BleAddr, io_radio::BleRadio};
use std::sync::mpsc::SyncSender;
use tokio::sync::watch;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Command {
    pub kind: i32,
    pub psm: u16,
    pub reserved: u16,
    pub id: i64,
    pub peer: u64,
}

pub fn address(handle: u64) -> Option<BleAddr> {
    if handle == 0 || handle >= 1 << 48 {
        return None;
    }
    let mut device = [0; 6];
    device.copy_from_slice(&handle.to_be_bytes()[2..]);
    Some(BleAddr {
        adapter: "ble0".into(),
        device,
    })
}

pub struct Radio {
    pub local_psm: u16,
    pub commands: SyncSender<Command>,
    pub shutdown: watch::Sender<bool>,
}

impl Radio {
    fn command(&self, kind: i32, psm: u16, id: i64, peer: u64) {
        let command = Command {
            kind,
            psm,
            reserved: 0,
            id,
            peer,
        };
        if self.commands.try_send(command).is_err() {
            self.shutdown.send_replace(true);
        }
    }
}

impl BleRadio for Radio {
    fn listen(&self) -> u16 {
        self.local_psm
    }
    fn connect(&self, id: i64, addr: &BleAddr, psm: u16) {
        let mut bytes = [0; 8];
        bytes[2..].copy_from_slice(&addr.device);
        self.command(1, psm, id, u64::from_be_bytes(bytes));
    }
    fn start_advertising(&self, psm: u16) {
        self.command(2, psm, 0, 0);
    }
    fn stop_advertising(&self) {
        self.command(3, 0, 0, 0);
    }
    fn start_scanning(&self) {
        self.command(4, 0, 0, 0);
    }
    fn stop_scanning(&self) {
        self.command(5, 0, 0, 0);
    }
    fn close_channel(&self, channel: i64) {
        self.command(6, 0, channel, 0);
    }
}
