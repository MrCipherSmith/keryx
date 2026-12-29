//! A typed loopback URL in a remote workspace names a service on that host.
//! Keep a loopback-only listener for that single destination until the view closes.
//! OpenSSH's stdio forwarding uses the configured alias and never exposes a SOCKS proxy.
use super::Browsers;
use crate::{bridge::AppState, locator, ssh, ssh_workspace::RemoteProject};
use std::{
    net::{IpAddr, TcpListener},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, Sender},
    time::Duration,
};
use tauri::{AppHandle, Manager, Url, Webview};

pub(super) struct Forward {
    origin: String,
    local_port: u16,
    // Dropping the owner wakes the worker, closes the listener and reaps its SSH children.
    _lifetime: Sender<()>,
}

fn loopback_host(url: &Url) -> Option<&str> {
    let host = url.host_str()?.trim_end_matches('.');
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if host == "localhost" || host.ends_with(".localhost") { return Some("localhost"); }
    bare.parse::<IpAddr>().ok().filter(|ip| ip.is_loopback() || ip.is_unspecified()).map(|ip| {
        if ip.is_unspecified() { if ip.is_ipv6() { "[::1]" } else { "127.0.0.1" } } else { host }
    })
}

fn forwarding_args(host: &str, dest: &str, port: u16) -> Result<Vec<String>, String> {
    let mut args = ssh::command_args(host, String::new())?;
    // -W is an OpenSSH option, never an argument of the user's remote login shell.
    args.truncate(args.len() - 3);
    args.extend(["-W".into(), format!("{dest}:{port}"), "--".into(), host.into()]);
    Ok(args)
}

#[cfg(unix)]
fn serve(listener: TcpListener, program: PathBuf, args: Vec<String>, env: std::collections::HashMap<String, String>, life: Receiver<()>) {
    use std::os::fd::OwnedFd;
    let mut clients: Vec<Child> = Vec::new();
    while let Err(mpsc::RecvTimeoutError::Timeout) = life.recv_timeout(Duration::from_millis(35)) {
        clients.retain_mut(|client| matches!(client.try_wait(), Ok(None)));
        for stream in listener.incoming().take(16) {
            let Ok(stream) = stream else { break };
            if clients.len() >= 12 || stream.set_nonblocking(false).is_err() { continue; }
            let Ok(input) = stream.try_clone() else { continue };
            let child = Command::new(&program).args(&args).env_clear().envs(&env)
                .stdin(Stdio::from(OwnedFd::from(input))).stdout(Stdio::from(OwnedFd::from(stream)))
                .stderr(Stdio::null()).spawn();
            if let Ok(child) = child { clients.push(child); }
        }
    }
    for mut child in clients { let _ = child.kill(); let _ = child.wait(); }
}

#[cfg(unix)]
fn start(app: &AppHandle, target: &RemoteProject, url: &Url, dest: &str) -> Result<Forward, String> {
    let port = url.port_or_known_default().ok_or("Expected an HTTP or HTTPS port")?;
    let env = app.state::<AppState>().environment().clone();
    let ssh = locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new)).ok_or("OpenSSH was not found")?;
    let args = forwarding_args(&target.host, dest, port)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let local_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (owner, worker) = mpsc::channel();
    std::thread::Builder::new().name("ssh-browser-forward".into()).spawn(move || serve(listener, ssh, args, env, worker))
        .map_err(|e| format!("Could not start the SSH port forward: {e}"))?;
    Ok(Forward { origin: url.origin().ascii_serialization(), local_port, _lifetime: owner })
}

#[cfg(not(unix))]
fn start(_: &AppHandle, _: &RemoteProject, _: &Url, _: &str) -> Result<Forward, String> {
    Err("SSH browser forwarding needs a Unix desktop.".into())
}

fn matches_local(f: &Forward, url: &Url) -> bool {
    url.host_str() == Some("127.0.0.1") && url.port() == Some(f.local_port)
}

pub(super) fn display(app: &AppHandle, label: &str, raw: &str) -> String {
    let Ok(mut url) = Url::parse(raw) else { return raw.to_owned() };
    if url.host_str() != Some("127.0.0.1") { return raw.to_owned(); }
    app.state::<Browsers>().with_window(label, |w| {
        let Some(forward) = w.forwards.iter().find(|f| matches_local(f, &url)) else { return raw.to_owned() };
        let Ok(origin) = Url::parse(&forward.origin) else { return raw.to_owned() };
        let _ = url.set_host(origin.host_str());
        let _ = url.set_port(origin.port());
        url.to_string()
    })
}

/// WebKit also checks page-initiated navigations, including redirects to another loopback origin.
pub(super) fn allowed(app: &AppHandle, label: &str, remote: bool, url: &Url) -> bool {
    !remote || loopback_host(url).is_none() ||
        app.state::<Browsers>().with_window(label, |w| w.forwards.iter().any(|f| matches_local(f, url)))
}

pub(super) fn page_request(app: &AppHandle, label: &str, raw: &str) -> Option<String> {
    let mut url = Url::parse(raw).ok()?;
    if loopback_host(&url).is_none() { return Some(raw.to_owned()); }
    app.state::<Browsers>().with_window(label, |w| {
        if w.forwards.iter().any(|f| matches_local(f, &url)) { return Some(raw.to_owned()); }
        let port = w.forwards.iter().find(|f| f.origin == url.origin().ascii_serialization())?.local_port;
        url.set_host(Some("127.0.0.1")).ok()?;
        url.set_port(Some(port)).ok()?;
        Some(url.to_string())
    })
}

pub(super) fn route(app: &AppHandle, view: &Webview, mut url: Url) -> Result<Url, String> {
    let Some(target) = RemoteProject::for_view(app, view)? else { return Ok(url) };
    let Some(dest) = loopback_host(&url) else { return Ok(url) };
    let origin = url.origin().ascii_serialization();
    let port = app.state::<Browsers>().with_window(view.label(), |w| {
        if let Some(f) = w.forwards.iter().find(|f| f.origin == origin) { return Ok(f.local_port); }
        if w.forwards.len() >= 16 { return Err("This workspace already forwards 16 development server addresses".to_string()); }
        let forward = start(app, &target, &url, dest)?;
        let port = forward.local_port;
        w.forwards.push(forward);
        Ok(port)
    })?;
    url.set_host(Some("127.0.0.1")).map_err(|e| e.to_string())?;
    url.set_port(Some(port)).map_err(|_| "Invalid forwarded HTTP port")?;
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn relay_is_bidirectional_and_releases_listener_and_clients_when_owner_drops() {
        use std::{io::{Read, Write}, net::TcpStream};
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let (owner, rx) = mpsc::channel();
        let worker = std::thread::spawn(move || serve(listener, "/bin/cat".into(), vec![], Default::default(), rx));
        let mut stream = TcpStream::connect(addr).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
        stream.write_all(b"hello").unwrap();
        let mut buf = [0; 5];
        stream.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"hello");
        drop(owner);
        worker.join().unwrap();
        assert_eq!(stream.read(&mut buf).unwrap(), 0);
        // A process another test starts at this moment holds a copy of the listener between its fork and
        // its exec, so the port may answer a little longer.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect(addr).is_ok() {
            assert!(std::time::Instant::now() < deadline, "the listener is still open");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn only_loopback_addresses_can_choose_a_forwarding_destination() {
        let host = |url| loopback_host(&Url::parse(url).unwrap()).map(str::to_owned);
        assert_eq!(host("http://LOCALHOST.:1234").as_deref(), Some("localhost"));
        assert_eq!(host("http://127.0.0.7").as_deref(), Some("127.0.0.7"));
        assert_eq!(host("http://[::1]:9090").as_deref(), Some("[::1]"));
        assert!(host("https://localhost.example.org:22").is_none());
        let args = forwarding_args("lab", "[::1]", 9090).unwrap();
        assert_eq!(&args[args.len()-4..], &["-W", "[::1]:9090", "--", "lab"]);
        assert!(args.iter().any(|a| a == "ClearAllForwardings=yes"));
        assert!(forwarding_args("-p", "localhost", 80).is_err());
    }
}
