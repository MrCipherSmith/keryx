//! The little of WebSocket (RFC 6455) a CDP client of a Chrome on 127.0.0.1 needs: the client
//! handshake, masked text frames out, and text, continuation and control frames in. The panel's own
//! browser is driven over a pipe; this is for the user's Chrome, which offers only its debugging
//! WebSocket (`DevToolsActivePort`).
//!
//! No `Origin` header is sent: Chrome refuses a debugging connection that names a web origin.

use base64::Engine as _;
use sha1::{Digest, Sha1};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/// The longest handshake answer read before giving up on it.
const MAX_HEAD: usize = 16 * 1024;

/// Random bytes from the system (a mask or a handshake key; never a secret).
fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut bytes);
    }
    bytes
}

/// A fresh masking key for one frame.
pub fn mask_key() -> [u8; 4] {
    random::<4>()
}

/// The `Sec-WebSocket-Accept` a server must answer `key` with.
pub fn accept_key(key: &str) -> String {
    let mut sha = Sha1::new();
    sha.update(key.as_bytes());
    sha.update(GUID.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(sha.finalize())
}

/// The client's upgrade request for `path` on `127.0.0.1:port`.
pub fn handshake_request(port: u16, path: &str, key: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
}

/// Whether a server's handshake answer (the head, up to the blank line) accepts the upgrade for `key`.
pub fn handshake_accepted(head: &str, key: &str) -> Result<(), String> {
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap_or("");
    if !status.starts_with("HTTP/1.1 101") {
        return Err(format!("Chrome refused the connection ({})", status.trim()));
    }
    let want = accept_key(key);
    let accept = lines
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("sec-websocket-accept"))
        .map(|(_, value)| value.trim());
    if accept == Some(want.as_str()) {
        Ok(())
    } else {
        Err("Chrome's answer did not complete the WebSocket handshake".into())
    }
}

/// Connect to Chrome's debugging WebSocket `path` on `127.0.0.1:port`. `wait` bounds the handshake,
/// which Chrome may hold while it asks the user to allow the connection.
pub fn connect(port: u16, path: &str, wait: Duration) -> Result<TcpStream, String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).map_err(|e| format!("Could not reach Chrome on port {port}: {e}"))?;
    stream.set_read_timeout(Some(wait)).map_err(|e| e.to_string())?;
    let key = base64::engine::general_purpose::STANDARD.encode(random::<16>());
    stream.write_all(handshake_request(port, path, &key).as_bytes()).map_err(|e| format!("Could not talk to Chrome: {e}"))?;
    // Byte by byte up to the blank line: nothing of the first frame is read along with the head.
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_HEAD {
            return Err("Chrome's answer to the connection was too long".into());
        }
        match stream.read(&mut byte) {
            Ok(1) => head.push(byte[0]),
            Ok(_) => return Err("Chrome closed the connection (was it allowed in Chrome?)".into()),
            Err(e) => return Err(format!("Chrome did not answer the connection in time ({e}); allow it in Chrome and try again")),
        }
    }
    handshake_accepted(&String::from_utf8_lossy(&head), &key)?;
    stream.set_read_timeout(None).map_err(|e| e.to_string())?;
    Ok(stream)
}

/// One masked text frame (a client's frames are always masked) holding `payload`.
pub fn encode_text(payload: &[u8], mask: [u8; 4]) -> Vec<u8> {
    let n = payload.len();
    let mut frame = Vec::with_capacity(n + 14);
    frame.push(0x81);
    if n < 126 {
        frame.push(0x80 | n as u8);
    } else if n <= u16::MAX as usize {
        frame.push(0x80 | 126);
        frame.extend_from_slice(&(n as u16).to_be_bytes());
    } else {
        frame.push(0x80 | 127);
        frame.extend_from_slice(&(n as u64).to_be_bytes());
    }
    frame.extend_from_slice(&mask);
    frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    frame
}

fn read_exact_vec(r: &mut impl Read, n: usize) -> std::io::Result<Vec<u8>> {
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

/// The next whole message (text or binary, its fragments joined); `None` when the server closes.
/// Pings and pongs are skipped. A message longer than `max` ends the connection with an error.
pub fn read_message(r: &mut impl Read, max: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut message: Vec<u8> = Vec::new();
    loop {
        let mut head = [0u8; 2];
        match r.read_exact(&mut head) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
        let fin = head[0] & 0x80 != 0;
        let opcode = head[0] & 0x0F;
        let masked = head[1] & 0x80 != 0;
        let len = match head[1] & 0x7F {
            126 => {
                let mut b = [0u8; 2];
                r.read_exact(&mut b)?;
                u16::from_be_bytes(b) as u64
            }
            127 => {
                let mut b = [0u8; 8];
                r.read_exact(&mut b)?;
                u64::from_be_bytes(b)
            }
            n => n as u64,
        };
        if len > max as u64 || message.len() as u64 + len > max as u64 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "message too large"));
        }
        let mask = if masked {
            let mut m = [0u8; 4];
            r.read_exact(&mut m)?;
            Some(m)
        } else {
            None
        };
        let mut payload = read_exact_vec(r, len as usize)?;
        if let Some(m) = mask {
            for (i, b) in payload.iter_mut().enumerate() {
                *b ^= m[i % 4];
            }
        }
        match opcode {
            // Close.
            0x8 => return Ok(None),
            // Ping and pong: Chrome does not need an answer from a debugging client.
            0x9 | 0xA => continue,
            // Text, binary, or a continuation of either.
            0x0..=0x2 => {
                message.extend_from_slice(&payload);
                if fin {
                    return Ok(Some(message));
                }
            }
            _ => return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "unknown frame")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// A server frame (unmasked) with opcode `op`, `fin` set or not.
    fn server_frame(op: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        let mut f = vec![if fin { 0x80 | op } else { op }];
        let n = payload.len();
        if n < 126 {
            f.push(n as u8);
        } else if n <= u16::MAX as usize {
            f.push(126);
            f.extend_from_slice(&(n as u16).to_be_bytes());
        } else {
            f.push(127);
            f.extend_from_slice(&(n as u64).to_be_bytes());
        }
        f.extend_from_slice(payload);
        f
    }

    #[test]
    fn the_accept_key_is_the_one_of_the_rfc_example() {
        assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
        let key = "dGhlIHNhbXBsZSBub25jZQ==";
        let ok = "HTTP/1.1 101 WebSocket Protocol Handshake\r\nUpgrade: WebSocket\r\nSEC-WEBSOCKET-ACCEPT: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
        assert!(handshake_accepted(ok, key).is_ok());
        assert!(handshake_accepted("HTTP/1.1 403 Forbidden\r\n\r\n", key).is_err());
        assert!(handshake_accepted("HTTP/1.1 101 Switching\r\nSec-WebSocket-Accept: nope\r\n\r\n", key).is_err());
        let req = handshake_request(9222, "/devtools/browser/abc", key);
        assert!(req.starts_with("GET /devtools/browser/abc HTTP/1.1\r\n"));
        assert!(!req.to_ascii_lowercase().contains("origin:"));
    }

    #[test]
    fn client_frames_are_masked_and_sized_in_all_three_lengths() {
        let mask = [1, 2, 3, 4];
        for n in [5usize, 300, 70_000] {
            let payload: Vec<u8> = (0..n).map(|i| (i % 251) as u8).collect();
            let frame = encode_text(&payload, mask);
            assert_eq!(frame[0], 0x81);
            assert!(frame[1] & 0x80 != 0, "masked");
            // A masked client frame reads back as the payload.
            let back = read_message(&mut Cursor::new(frame), 1 << 20).unwrap().unwrap();
            assert_eq!(back, payload, "{n}");
        }
    }

    #[test]
    fn fragments_are_joined_and_control_frames_skipped() {
        let mut stream = Vec::new();
        stream.extend(server_frame(0x1, false, b"{\"id\":"));
        stream.extend(server_frame(0x9, true, b"ping"));
        stream.extend(server_frame(0x0, true, b"1}"));
        stream.extend(server_frame(0x1, true, &vec![b'x'; 70_000]));
        stream.extend(server_frame(0x8, true, b""));
        let mut r = Cursor::new(stream);
        assert_eq!(read_message(&mut r, 1 << 20).unwrap().unwrap(), b"{\"id\":1}");
        assert_eq!(read_message(&mut r, 1 << 20).unwrap().unwrap().len(), 70_000);
        assert_eq!(read_message(&mut r, 1 << 20).unwrap(), None, "a close frame ends the stream");
        assert_eq!(read_message(&mut r, 1 << 20).unwrap(), None, "so does the end of the bytes");
    }

    #[test]
    fn an_oversized_message_is_refused() {
        let frame = server_frame(0x1, true, &vec![b'x'; 300]);
        assert!(read_message(&mut Cursor::new(frame), 100).is_err());
    }
}
