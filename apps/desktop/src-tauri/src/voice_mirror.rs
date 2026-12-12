//! A mirror of huggingface.co on this Mac's loopback address, for Kesha's `KESHA_MODEL_MIRROR`.
//!
//! The Kesha engine checks TLS against the roots it bundles, so it refuses the certificate a network
//! that inspects secure connections (Zscaler and the like) presents for every site. macOS's own `curl`
//! trusts the system keychain, where that network's root is installed. The mirror answers Kesha on
//! 127.0.0.1 only, fetches the same path from huggingface.co with `curl`, and passes the answer on.
//! It adds no trust: Kesha still checks every model file against the SHA-256 it pins.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

pub const HUGGING_FACE: &str = "https://huggingface.co";
/// The headers of the upstream answer that the mirror passes on; the body is read to its end.
const PASSED_HEADERS: [&str; 5] = ["content-length", "content-range", "content-type", "etag", "accept-ranges"];
const MAX_REQUEST_HEAD: usize = 16 * 1024;

/// The `curl` that trusts the system keychain: macOS's own, else the first on `PATH`.
pub fn system_curl() -> PathBuf {
    let own = Path::new("/usr/bin/curl");
    if own.is_file() {
        own.to_path_buf()
    } else {
        PathBuf::from("curl")
    }
}

/// A running mirror; it stops when dropped.
pub struct Mirror {
    port: u16,
    stop: Arc<AtomicBool>,
    accept: Option<JoinHandle<()>>,
}

impl Mirror {
    /// Starts answering on a free loopback port. `env` is the environment `curl` runs in: the login
    /// shell's, so a proxy the user configured there is used.
    pub fn start(upstream: &str, curl: PathBuf, env: HashMap<String, String>) -> std::io::Result<Mirror> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let fetch = Arc::new(Fetch { upstream: upstream.trim_end_matches('/').to_string(), curl, env });
        let accept = {
            let stop = stop.clone();
            std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let (fetch, stop) = (fetch.clone(), stop.clone());
                            std::thread::spawn(move || {
                                let _ = stream.set_nonblocking(false);
                                fetch.answer(stream, &stop);
                            });
                        }
                        // Nothing waiting (the listener does not block, so a stop is noticed).
                        Err(_) => std::thread::sleep(Duration::from_millis(20)),
                    }
                }
            })
        };
        Ok(Mirror { port, stop, accept: Some(accept) })
    }

    /// The value for `KESHA_MODEL_MIRROR`.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

impl Drop for Mirror {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(accept) = self.accept.take() {
            let _ = accept.join();
        }
    }
}

struct Fetch {
    upstream: String,
    curl: PathBuf,
    env: HashMap<String, String>,
}

/// A path Kesha asks for: `/<owner>/<repo>/resolve/<ref>/<file>`. Anything else is refused, so the
/// mirror cannot be pointed at another host or used to pass arbitrary arguments to `curl`.
fn allowed_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains("..")
        && path.contains("/resolve/")
        && path.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-%+".contains(&b))
}

struct Request {
    head: bool,
    path: String,
    range: Option<String>,
}

fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream.take(MAX_REQUEST_HEAD as u64));
    let mut first = String::new();
    reader.read_line(&mut first).ok()?;
    let mut parts = first.split_whitespace();
    let head = match parts.next()? {
        "GET" => false,
        "HEAD" => true,
        _ => return None,
    };
    let path = parts.next()?.to_string();
    let mut range = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            break;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            let value = value.trim();
            // A byte range only: it becomes a header of the upstream request.
            if name.eq_ignore_ascii_case("range") && value.starts_with("bytes=") && value[6..].bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b',') {
                range = Some(value.to_string());
            }
        }
    }
    Some(Request { head, path, range })
}

/// The status and headers of one response block (`HTTP/2 200` and its header lines).
fn parse_block(block: &str) -> Option<(u16, Vec<(String, String)>)> {
    let mut lines = block.lines();
    let status = lines.next()?.split_whitespace().nth(1)?.parse().ok()?;
    let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
    Some((status, headers))
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        304 => "Not Modified",
        400 => "Bad Request",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        _ => "Upstream",
    }
}

fn respond_head(stream: &mut TcpStream, status: u16, headers: &[(String, String)]) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {}\r\n", reason(status));
    for (name, value) in headers.iter().filter(|(name, _)| PASSED_HEADERS.contains(&name.as_str())) {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes())
}

impl Fetch {
    fn answer(&self, mut stream: TcpStream, stop: &AtomicBool) {
        let request = match read_request(&stream) {
            Some(request) if allowed_path(&request.path) => request,
            _ => {
                let _ = respond_head(&mut stream, 400, &[]);
                return;
            }
        };
        let mut command = Command::new(&self.curl);
        command.env_clear().envs(&self.env);
        // `-i` writes each response's headers before the body; a redirect's block comes first.
        command.args(["-sS", "-L", "-i", "--suppress-connect-headers", "--max-redirs", "10", "--connect-timeout", "30"]);
        if request.head {
            command.arg("-I");
        }
        if let Some(range) = &request.range {
            command.arg("-H").arg(format!("Range: {range}"));
        }
        command.arg("--").arg(format!("{}{}", self.upstream, request.path));
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        let Ok(mut child) = command.spawn() else {
            let _ = respond_head(&mut stream, 502, &[]);
            return;
        };
        let mut out = BufReader::new(child.stdout.take().expect("piped"));
        let answered = (|| -> std::io::Result<()> {
            // The final response is the first block that is neither a redirect nor informational.
            let (status, headers) = loop {
                let mut block = String::new();
                loop {
                    let mut line = String::new();
                    if out.read_line(&mut line)? == 0 {
                        return respond_head(&mut stream, 502, &[]);
                    }
                    if line.trim().is_empty() {
                        if block.is_empty() {
                            continue;
                        }
                        break;
                    }
                    block.push_str(&line);
                }
                match parse_block(&block) {
                    Some((status, _)) if (100..200).contains(&status) || ((300..400).contains(&status) && status != 304) => continue,
                    Some(found) => break found,
                    None => return respond_head(&mut stream, 502, &[]),
                }
            };
            respond_head(&mut stream, status, &headers)?;
            if request.head {
                return Ok(());
            }
            let mut buffer = vec![0u8; 64 * 1024];
            loop {
                if stop.load(Ordering::Relaxed) {
                    return Ok(());
                }
                let n = out.read(&mut buffer)?;
                if n == 0 {
                    return Ok(());
                }
                stream.write_all(&buffer[..n])?;
            }
        })();
        if answered.is_err() || stop.load(Ordering::Relaxed) {
            let _ = child.kill();
        }
        let _ = child.wait();
        let _ = stream.shutdown(Shutdown::Both);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An upstream that redirects `/o/r/resolve/x/model.bin` once, then serves it.
    fn fake_upstream() -> (u16, JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut first = String::new();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                reader.read_line(&mut first).unwrap();
                let mut range = false;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.to_ascii_lowercase().starts_with("range:") {
                        range = true;
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let answer = if first.contains("/resolve/x/") {
                    format!("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/cdn/model.bin\r\nContent-Length: 0\r\n\r\n")
                } else if range {
                    "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/10\r\nX-Secret: no\r\n\r\n234".to_string()
                } else if first.starts_with("HEAD") {
                    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"abc\"\r\n\r\n".to_string()
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"abc\"\r\n\r\n0123456789".to_string()
                };
                // One request per connection, so curl never reuses one this server closed.
                let answer = answer.replacen("\r\n", "\r\nConnection: close\r\n", 1);
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (port, server)
    }

    fn ask(mirror: &Mirror, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", mirror.port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    }

    #[test]
    fn the_mirror_serves_what_upstream_serves_after_its_redirects() {
        let (port, _server) = fake_upstream();
        let mirror = Mirror::start(&format!("http://127.0.0.1:{port}/"), system_curl(), HashMap::new()).unwrap();
        assert!(mirror.url().starts_with("http://127.0.0.1:"));

        let got = ask(&mirror, "GET /o/r/resolve/x/model.bin HTTP/1.1\r\nHost: x\r\n\r\n");
        assert!(got.starts_with("HTTP/1.1 200 OK\r\n"), "{got}");
        assert!(got.contains("content-length: 10\r\n") && got.contains("etag: \"abc\"\r\n"), "{got}");
        assert!(got.ends_with("\r\n\r\n0123456789"), "{got}");

        let head = ask(&mirror, "HEAD /o/r/resolve/x/model.bin HTTP/1.1\r\n\r\n");
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n") && head.ends_with("\r\n\r\n"), "{head}");

        // A resumed download asks for a range, and only the headers Kesha needs are passed on.
        let part = ask(&mirror, "GET /o/r/resolve/x/model.bin HTTP/1.1\r\nRange: bytes=2-4\r\n\r\n");
        assert!(part.starts_with("HTTP/1.1 206 Partial Content\r\n") && part.contains("content-range: bytes 2-4/10\r\n"), "{part}");
        assert!(!part.contains("x-secret") && part.ends_with("\r\n\r\n234"), "{part}");
    }

    #[test]
    fn the_mirror_answers_only_model_paths() {
        let mirror = Mirror::start("http://127.0.0.1:9", system_curl(), HashMap::new()).unwrap();
        for request in [
            "GET /../etc/passwd HTTP/1.1\r\n\r\n",
            "GET //evil.example/o/resolve/x HTTP/1.1\r\n\r\n",
            "GET /o/r/resolve/x/a?b=c HTTP/1.1\r\n\r\n",
            "GET /o/r/raw/x/a HTTP/1.1\r\n\r\n",
            "POST /o/r/resolve/x/a HTTP/1.1\r\n\r\n",
        ] {
            assert!(ask(&mirror, request).starts_with("HTTP/1.1 400 "), "{request}");
        }
        assert!(allowed_path("/drakulavich/SpeechBrain-coreml/resolve/41e60dea/lang-id-ecapa.onnx"));
        assert!(allowed_path("/o/r/resolve/main/sub/dir/model_v1.0.bin"));
    }
}
