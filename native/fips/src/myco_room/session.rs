use super::*;
use tokio_tungstenite::WebSocketStream;
impl Room {
    /// Mobile L2CAP can negotiate a smaller peer send SDU than the local
    /// IPv6 interface. Advertise a receive MSS the direct room bearer can
    /// carry, even when its encrypted reply contains multiple relay events.
    pub fn limit_room_syn(&self, packet: &mut [u8]) {
        if packet.len() < 60
            || packet[0] >> 4 != 6
            || packet[6] != 6
            || packet[42..44] != 4873u16.to_be_bytes()
            || packet[53] & 2 == 0
        {
            return;
        }
        if self
            .endpoint
            .get()
            .is_some_and(|addr| addr.octets() == packet[24..40])
        {
            fips::ipv6tun::tcp_mss::clamp_tcp_mss(packet, 1024);
        }
    }
    pub(super) async fn negotiate(
        &self,
        stack: &Netstack,
        invite: &mut Invite,
        keys: &Keys,
    ) -> Result<(Vec<u8>, WebSocketStream<fips_host::netstack::TcpStream>), Failure> {
        let body = invite.setup(keys).ok_or(Failure::InvalidInvite)?;
        let response = timeout(
            Duration::from_secs(15),
            wire::post(stack, invite, "setup", &body, None),
        )
        .await
        .unwrap_or(Err(Failure::SetupIo));
        let metadata = match response {
            Ok(response) => invite.verified(&response).ok_or(Failure::SignedOffer)?,
            // A lost response can follow a successful one-use redemption. Prove the
            // link with its original private key, then require EOSE on the exact room.
            Err(reason @ (Failure::SetupIo | Failure::SetupResponse)) => {
                let offer = timeout(
                    Duration::from_secs(10),
                    wire::existing_offer(stack, invite, keys),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .ok_or(reason)?;

                invite.verified_offer(&offer).ok_or(Failure::SignedOffer)?
            }
            Err(reason) => return Err(reason),
        };
        let mut attempts = 0;
        loop {
            attempts += 1;

            let opened = async {
                let mut ws = timeout(
                    Duration::from_secs(12),
                    wire::websocket(stack, invite, keys),
                )
                .await
                .unwrap_or(Err(Failure::UpgradeIo))?;

                let subscribe = async {
                    ws.send(Message::text(
                        json!(["REQ", "room", {"limit":16}]).to_string(),
                    ))
                    .await
                    .map_err(|_| Failure::SubscriptionEnded)?;
                    while let Some(frame) = ws.next().await {
                        let frame = frame.map_err(|_| Failure::SubscriptionEnded)?;
                        if frame.is_close() {
                            break;
                        }
                        if !frame.is_text() {
                            continue;
                        }
                        let data = frame.to_text().map_err(|_| Failure::InvalidFrame)?;
                        let value: Value =
                            serde_json::from_str(data).map_err(|_| Failure::InvalidFrame)?;
                        if value == json!(["EOSE", "room"]) {
                            return Ok(());
                        }
                        if value[0] == "CLOSED" && value[1] == "room" {
                            return Err(Failure::ReadsDenied);
                        }
                        self.incoming(value).ok_or(Failure::InvalidFrame)?;
                    }
                    Err(Failure::SubscriptionEnded)
                };
                timeout(Duration::from_secs(20), subscribe)
                    .await
                    .map_err(|_| Failure::SubscriptionEnded)??;
                Ok::<_, Failure>(ws)
            }
            .await;
            match opened {
                Ok(ws) => return Ok((metadata, ws)),
                Err(
                    Failure::UpgradeIo | Failure::SubscriptionEnded | Failure::RelayUnavailable,
                ) if attempts < 3 => {
                    sleep(Duration::from_millis(350 * attempts)).await;
                }
                Err(reason) => return Err(reason),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn syn(destination: Ipv6Addr, port: u16, mss: u16) -> [u8; 64] {
        let mut packet = [0u8; 64];
        packet[0] = 0x60;
        packet[4..6].copy_from_slice(&24u16.to_be_bytes());
        packet[6] = 6;
        packet[7] = 64;
        packet[24..40].copy_from_slice(&destination.octets());
        packet[42..44].copy_from_slice(&port.to_be_bytes());
        packet[52] = 6 << 4;
        packet[53] = 2;
        packet[60..62].copy_from_slice(&[2, 4]);
        packet[62..64].copy_from_slice(&mss.to_be_bytes());
        packet
    }

    #[test]
    fn smaller_tcp_segments_apply_only_to_the_invited_room_service() {
        let room = Room::default();
        let peer = Ipv6Addr::from(1_u128);
        let other_peer = Ipv6Addr::from(2_u128);
        let original = syn(peer, 4873, 1220);
        let mut packet = original;
        room.limit_room_syn(&mut packet);
        assert_eq!(packet, original);
        room.endpoint.set(peer).unwrap();
        room.limit_room_syn(&mut packet);
        assert_eq!(u16::from_be_bytes([packet[62], packet[63]]), 1024);
        for original in [
            syn(other_peer, 4873, 1220),
            syn(peer, 49381, 1220),
            syn(peer, 4873, 900),
        ] {
            let mut packet = original;
            room.limit_room_syn(&mut packet);
            assert_eq!(packet, original);
        }
    }
}
