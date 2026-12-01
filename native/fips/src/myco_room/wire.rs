use super::invite::{Invite, auth};
use fips_host::netstack::{Netstack, TcpStream};
use nostr::prelude::Keys;
use serde_json::Value;
use std::net::SocketAddrV6;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::{Error, client::IntoClientRequest, protocol::WebSocketConfig};
use tokio_tungstenite::{WebSocketStream, client_async_with_config};

// The shell receives actionable failures without exposing sensitive wire data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum Failure {
    DiscoveryTimeout = 10,
    PeerLeft = 11,
    InvalidInvite = 12,
    SetupIo = 13,
    SetupRefused = 14,
    SetupResponse = 15,
    SignedOffer = 16,
    UpgradeIo = 17,
    RelayDenied = 18,
    RelayUnavailable = 19,
    SubscriptionEnded = 20,
    ReadsDenied = 21,
    InvalidFrame = 22,
}
const MAX_HTTP: usize = 32768;
async fn connect(stack: &Netstack, i: &Invite) -> std::io::Result<TcpStream> {
    stack
        .connect(SocketAddrV6::new(i.peer.address().to_ipv6(), 4873, 0, 0))
        .await
}
pub async fn post(
    stack: &Netstack,
    invite: &Invite,
    tail: &str,
    body: &Value,
    keys: Option<&Keys>,
) -> Result<Value, Failure> {
    let body = serde_json::to_vec(body).map_err(|_| Failure::InvalidInvite)?;
    request(stack, invite, "POST", tail, &body, keys).await
}
pub async fn existing_offer(
    stack: &Netstack,
    invite: &Invite,
    keys: &Keys,
) -> Result<Value, Failure> {
    request(stack, invite, "GET", "offer", &[], Some(keys)).await
}
async fn request(
    stack: &Netstack,
    invite: &Invite,
    method: &str,
    tail: &str,
    body: &[u8],
    keys: Option<&Keys>,
) -> Result<Value, Failure> {
    let url = invite.endpoint(tail).ok_or(Failure::InvalidInvite)?;
    let authorization = match keys {
        Some(k) => format!(
            "Authorization: {}\r\n",
            auth(k, method, url.as_str(), body).ok_or(Failure::InvalidInvite)?
        ),
        None => String::new(),
    };
    let mut stream = connect(stack, invite).await.map_err(|_| Failure::SetupIo)?;
    let header = format!(
        "{method} {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{authorization}\r\n",
        url.path(),
        url.authority(),
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|_| Failure::SetupIo)?;
    stream
        .write_all(&body)
        .await
        .map_err(|_| Failure::SetupIo)?;
    read_response(&mut stream).await
}
async fn read_response(stream: &mut (impl tokio::io::AsyncRead + Unpin)) -> Result<Value, Failure> {
    let mut response = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|_| Failure::SetupIo)?;
        if response.len() + n > MAX_HTTP {
            return Err(Failure::SetupResponse);
        }
        response.extend_from_slice(&chunk[..n]);
        let Some(end) = response.windows(4).position(|b| b == b"\r\n\r\n") else {
            if n == 0 {
                return Err(Failure::SetupIo);
            }
            continue;
        };
        let headers = std::str::from_utf8(&response[..end]).map_err(|_| Failure::SetupResponse)?;
        let mut lines = headers.split("\r\n");
        let code = lines
            .next()
            .and_then(|line| line.split_ascii_whitespace().nth(1))
            .ok_or(Failure::SetupResponse)?;
        if code != "200" {
            return Err(Failure::SetupRefused);
        }
        let mut length = None;
        let mut chunked = false;
        for (k, v) in lines.filter_map(|line| line.split_once(':')) {
            if k.eq_ignore_ascii_case("content-length") {
                let len = v
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| Failure::SetupResponse)?;
                if len > MAX_HTTP - end - 4 || length.replace(len).is_some() {
                    return Err(Failure::SetupResponse);
                }
            } else if k.eq_ignore_ascii_case("transfer-encoding") {
                if chunked || !v.trim().eq_ignore_ascii_case("chunked") {
                    return Err(Failure::SetupResponse);
                }
                chunked = true;
            }
        }
        let body = &response[end + 4..];
        if chunked {
            if length.is_some() {
                return Err(Failure::SetupResponse);
            }
            if let Some(data) = decode_chunks(body)? {
                return serde_json::from_slice(&data).map_err(|_| Failure::SetupResponse);
            }
        } else if length.is_some_and(|len| body.len() >= len) || (length.is_none() && n == 0) {
            return serde_json::from_slice(&body[..length.unwrap_or(body.len())])
                .map_err(|_| Failure::SetupResponse);
        }
        if n == 0 {
            return Err(Failure::SetupIo);
        }
    }
}
/// Chunk extensions and trailers do not participate in the signed JSON.
fn decode_chunks(mut wire: &[u8]) -> Result<Option<Vec<u8>>, Failure> {
    let mut body = Vec::new();
    loop {
        let Some(end) = wire.windows(2).position(|w| w == b"\r\n") else {
            return Ok(None);
        };
        let line = std::str::from_utf8(&wire[..end]).map_err(|_| Failure::SetupResponse)?;
        let size = line.split(';').next().unwrap_or_default();
        if size.is_empty() || !size.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Failure::SetupResponse);
        }
        let size = usize::from_str_radix(size, 16).map_err(|_| Failure::SetupResponse)?;
        wire = &wire[end + 2..];
        if size == 0 {
            if wire.starts_with(b"\r\n") || wire.windows(4).any(|w| w == b"\r\n\r\n") {
                return Ok(Some(body));
            }
            return Ok(None);
        }
        if size > MAX_HTTP - body.len() {
            return Err(Failure::SetupResponse);
        }
        if wire.len() < size + 2 {
            return Ok(None);
        }
        if &wire[size..size + 2] != b"\r\n" {
            return Err(Failure::SetupResponse);
        }
        body.extend_from_slice(&wire[..size]);
        wire = &wire[size + 2..];
    }
}
pub async fn websocket(
    stack: &Netstack,
    i: &Invite,
    keys: &Keys,
) -> Result<WebSocketStream<TcpStream>, Failure> {
    let mut url = i.endpoint("relay").ok_or(Failure::InvalidInvite)?;
    url.query_pairs_mut()
        .append_pair("n", &i.id)
        .append_pair("ttl", "1");
    let authorization = auth(keys, "GET", url.as_str(), &[]).ok_or(Failure::InvalidInvite)?;
    url.set_scheme("ws").map_err(|_| Failure::InvalidInvite)?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|_| Failure::InvalidInvite)?;
    request.headers_mut().insert(
        "authorization",
        authorization.parse().map_err(|_| Failure::InvalidInvite)?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(65536))
        .max_frame_size(Some(65536));
    let socket = connect(stack, i).await.map_err(|_| Failure::UpgradeIo)?;
    client_async_with_config(request, socket, Some(config))
        .await
        .map(|(socket, _)| socket)
        .map_err(|e| match e {
            Error::Http(ref r) if matches!(r.status().as_u16(), 401 | 403) => Failure::RelayDenied,
            Error::Http(_) => Failure::RelayUnavailable,
            _ => Failure::UpgradeIo,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn private_http_accepts_axum_json_framing_and_fails_closed_on_ambiguous_responses() {
        let mut fixed = &b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]"[..];
        let mut eof = &b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n[]"[..];
        let mut chunks = &b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1;a=b\r\n[\r\n1\r\n]\r\n0\r\nX-Test: 1\r\n\r\n"[..];
        let mut incomplete = &b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n["[..];
        let mut refused = &b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"[..];
        let mut conflict =
            &b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n[]"[..];
        for response in [&mut fixed, &mut eof, &mut chunks] {
            assert_eq!(
                read_response(response).await.unwrap(),
                serde_json::json!([])
            );
        }
        assert_eq!(read_response(&mut incomplete).await, Err(Failure::SetupIo));
        assert_eq!(
            read_response(&mut refused).await,
            Err(Failure::SetupRefused)
        );
        assert_eq!(
            read_response(&mut conflict).await,
            Err(Failure::SetupResponse)
        );
    }
}
