use base64::{Engine as _, engine::general_purpose::STANDARD};
use fips::PeerIdentity;
use hmac::{Hmac, KeyInit, Mac};
use nostr::prelude::{Event, EventBuilder, FinalizeEvent, Keys, Kind, Tag, Timestamp};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;
use zeroize::{Zeroize, Zeroizing};

pub struct Invite {
    pub peer: PeerIdentity,
    base: Url,
    pub id: String,
    pub name: String,
    pub pk: String,
    pub expiry: u64,
    secret: Zeroizing<Vec<u8>>,
}
fn lowerhex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
impl Invite {
    pub fn parse(raw: &[u8]) -> Option<Self> {
        if raw.len() > 16384 {
            return None;
        }
        let j: Value = serde_json::from_slice(raw).ok()?;
        let pk = j["pk"].as_str()?;
        let rooms = j["n"].as_array()?;
        let [r] = rooms.as_slice() else { return None };
        let name = r["name"].as_str()?;
        let id = r["id"].as_str()?;
        let secret = j["s"].as_str()?;
        let expiry = j["exp"].as_u64()?;
        if j["v"] != 1
            || !lowerhex(id, 64)
            || !lowerhex(pk, 64)
            || name.trim().is_empty()
            || name.chars().count() > 64
            || name.chars().any(char::is_control)
            || !lowerhex(secret, 60)
            || expiry <= Timestamp::now().as_secs()
        {
            return None;
        }
        let path = format!("/nh/{pk}");
        let mut candidates = j["link"].as_array()?.iter().filter_map(|link| {
            let raw = link.as_str()?;
            let base = Url::parse(raw).ok()?;
            if base.as_str() != raw
                || base.scheme() != "http"
                || base.port() != Some(4873)
                || !base.username().is_empty()
                || base.password().is_some()
                || base.path() != path
                || base.query().is_some()
                || base.fragment().is_some()
            {
                return None;
            }
            let key = base.domain()?.strip_suffix(".fips")?;
            let peer = PeerIdentity::from_npub(key).ok()?;
            (peer.npub() == key).then_some((peer, base))
        });
        let (peer, base) = candidates.next()?;
        if candidates.next().is_some() {
            return None;
        }
        Some(Self {
            peer,
            base,
            id: id.into(),
            name: name.into(),
            pk: pk.into(),
            expiry,
            secret: Zeroizing::new(hex::decode(secret).ok()?),
        })
    }
    pub fn endpoint(&self, tail: &str) -> Option<Url> {
        let mut url = self.base.clone();
        url.path_segments_mut().ok()?.push(tail);
        Some(url)
    }
    pub fn setup(&mut self, keys: &Keys) -> Option<Value> {
        if self.expiry <= Timestamp::now().as_secs() || self.secret.is_empty() {
            return None;
        }
        let their_key = keys.public_key().to_hex();
        let mut proof = Hmac::<Sha256>::new_from_slice(&self.secret).ok()?;
        proof.update(self.pk.as_bytes());
        proof.update(their_key.as_bytes());
        proof.update(self.base.as_str().as_bytes());
        self.secret.zeroize();
        let offer = EventBuilder::new(Kind::from(37516), "{\"services\":[]}")
            .tag(Tag::identifier("offer"))
            .finalize(keys)
            .ok()?;
        Some(
            json!({"pk":their_key,"proof":hex::encode(proof.finalize().into_bytes()),"n":[self.id],"offer":offer}),
        )
    }
    pub fn verified(&self, response: &Value) -> Option<Vec<u8>> {
        if response["n"] != json!([self.id]) {
            return None;
        }
        self.verified_offer(response.get("offer")?)
    }
    pub fn verified_offer(&self, offer: &Value) -> Option<Vec<u8>> {
        let e: Event = serde_json::from_value(offer.clone()).ok()?;
        if e.kind.as_u16() != 37516
            || e.pubkey.to_hex() != self.pk
            || e.tags.identifier().as_deref() != Some("offer")
        {
            return None;
        }
        e.verify().ok()?;
        let mut expected = self.endpoint("relay")?;
        expected.set_scheme("ws").ok()?;
        let contents: Value = serde_json::from_str(&e.content).ok()?;
        if !contents["services"].as_array()?.iter().any(|s| {
            s["type"] == "relay"
                && s["url"] == expected.as_str()
                && s["read"] == true
                && s["write"] == true
        }) {
            return None;
        }
        let peer = self.peer.npub();
        serde_json::to_vec(&json!({"id":self.id,"name":self.name,"peerNpub":peer,"peerKey":hex::encode(Sha256::digest(format!("hypergolic-myco-room-v1|{peer}").as_bytes())),"read":true,"write":true})).ok()
    }
}
pub fn auth(keys: &Keys, method: &str, url: &str, body: &[u8]) -> Option<String> {
    let nonce = Keys::generate().public_key().to_hex();
    let mut tags = vec![
        Tag::parse(["u", url]).ok()?,
        Tag::parse(["method", method]).ok()?,
        Tag::parse(["nonce", &nonce]).ok()?,
    ];
    if method == "POST" {
        tags.push(Tag::parse(["payload", &hex::encode(Sha256::digest(body))]).ok()?)
    }
    let event = EventBuilder::new(Kind::from(27235), "")
        .tags(tags)
        .finalize(keys)
        .ok()?;
    Some(format!(
        "Nostr {}",
        STANDARD.encode(serde_json::to_vec(&event).ok()?)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invitation_only_admits_the_single_canonical_link_to_the_expected_key() {
        let peer = fips::Node::new(crate::overlay::config()).unwrap().npub();
        let pk = "ac".repeat(32);
        let suffix = format!("/nh/{pk}");
        let authority = format!("{peer}.fips:4873");
        let base = tokio_tungstenite::tungstenite::http::Uri::builder()
            .scheme("http")
            .authority(authority.as_str())
            .path_and_query(suffix.as_str())
            .build()
            .unwrap()
            .to_string();
        let raw = base.as_str();
        let parse = |links: Value| {
            Invite::parse(
                &serde_json::to_vec(&json!({
                    "v":1,"pk":pk,"link":links,"n":[{"id":"0d".repeat(32),"name":"Room"}],
                    "s":"cc".repeat(30),"exp":Timestamp::now().as_secs()+60
                }))
                .unwrap(),
            )
        };
        assert!(parse(json!([raw])).is_some());
        assert!(parse(json!([raw, raw])).is_none());
        for incorrect in [
            raw.replacen("http:", "https:", 1),
            raw.replacen("//", "//name@", 1),
            raw.replacen("//", "//name:pass@", 1),
            raw.replacen(".fips", ".example", 1),
            raw.replacen(":4873", ":4874", 1),
            raw.replacen(":4873", ":04873", 1),
            raw.replacen("/nh/", "/other/../nh/", 1),
            raw.replace(&pk, &"dd".repeat(32)),
            raw.replacen(&peer, &peer[..peer.len() - 1], 1),
            format!("{raw}?"),
            format!("{raw}#"),
            format!("{raw}/"),
        ] {
            assert!(parse(json!([incorrect])).is_none());
        }
    }
}
