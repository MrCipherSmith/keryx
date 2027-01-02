//! Live check of the Chromium engine against the installed Chrome (headless):
//! launch with a throwaway profile, open a local page, read the accessibility
//! snapshot, click and type with real input, take screenshots, read console and
//! network.
//!
//! Ignored by default (needs Chrome). Run with
//!   cargo test --test chromium_live -- --ignored --nocapture
//! or point CHROME_BIN at another Chrome/Chromium binary.

use keryx_desktop_lib::chromium::launch::{find_chrome, Chromium, OWNER_FILE};
use keryx_desktop_lib::chromium::page::{Browser, Shot};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(3);

const PAGE: &str = r#"<!doctype html><html><head><title>Live test</title>
<style>body{font:16px system-ui;margin:40px;height:2400px}</style></head><body>
<h1>Settings</h1>
<label for="mail">Email</label> <input id="mail">
<label for="pw">Password</label> <input id="pw" type="password">
<button id="save" onclick="console.log('clicked', event.isTrusted, document.getElementById('mail').value); console.log('saved', 42)">Save changes</button>
<script>
  console.warn('booted');
  // A hostile page: its title cannot be read from script, and it opens a dialog on load.
  Object.defineProperty(document, 'title', { get() { throw new Error('no title for you'); }, set() {} });
  alert('hello from the page');
  fetch('/api/missing').catch(() => {});
</script>
</body></html>"#;

/// A one-thread HTTP server: `/` is the page, anything else a 404.
fn serve() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req.split_whitespace().nth(1).unwrap_or("/");
            let (status, body, ty) = if path == "/" { ("200 OK", PAGE, "text/html") } else { ("404 Not Found", "{\"error\":\"nope\"}", "application/json") };
            let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: {ty}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        }
    });
    port
}

fn chrome() -> PathBuf {
    std::env::var("CHROME_BIN")
        .map(PathBuf::from)
        .ok()
        .or_else(|| find_chrome(std::env::var("HOME").ok().map(PathBuf::from).as_deref(), &[]))
        .expect("no Chrome found; set CHROME_BIN")
}

/// The app was killed and its browser kept running on the project's profile: the next launch takes it
/// over. A browser whose app still runs is left alone.
#[test]
#[ignore]
fn a_browser_left_on_the_profile_is_replaced() {
    let profile = tempfile::tempdir().unwrap();
    let first = Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(20)).expect("first launch");
    let first_pid = first.0.pid() as i32;
    // Its app (this test) still runs: a second launch must not take it over.
    assert!(Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(10)).is_err());
    // As if the app died without stopping it.
    std::mem::forget(first);
    std::fs::write(profile.path().join(OWNER_FILE), "999999").unwrap();
    let second = Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(20)).expect("second launch takes over");
    assert_ne!(second.0.pid() as i32, first_pid);
    // Gone, or a zombie only because this test is its parent and never waits for it (launchd reaps it in the app).
    let out = std::process::Command::new("/bin/ps").args(["-o", "stat=", "-p", &first_pid.to_string()]).output().unwrap();
    let stat = String::from_utf8_lossy(&out.stdout).trim().to_string();
    assert!(stat.is_empty() || stat.starts_with('Z'), "the old browser still runs: {stat}");
    let browser = Browser::new(second.1.clone());
    assert!(browser.open_page().is_ok());
}

/// A server whose `/` sets one persistent cookie.
fn serve_cookie() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let body = "<!doctype html><title>cookie</title>ok";
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nSet-Cookie: keryx_probe=hello-keychain-123; Max-Age=86400; Path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    port
}

fn close_and_wait(proc: Chromium, cdp: &std::sync::Arc<keryx_desktop_lib::chromium::cdp::Cdp>) {
    // A clean shutdown writes the cookie store to disk.
    let _ = cdp.call_within(None, "Browser.close", serde_json::json!({}), Duration::from_secs(5));
    std::thread::sleep(Duration::from_secs(2));
    drop(proc);
}

/// S4: the project profile keeps a persistent cookie across a restart, stored encrypted, with a key
/// that lives neither in the profile nor in the mock keychain: the same profile opened with the mock
/// keychain cannot read it, and opened normally again it can. That key is Chrome's Keychain item.
#[test]
#[ignore]
fn persistent_cookies_are_encrypted_with_the_real_keychain() {
    let profile = tempfile::tempdir().unwrap();
    let port = serve_cookie();
    let read_back = |extra: &[&str]| -> Option<String> {
        let (proc, cdp) = Chromium::launch_with_args(&chrome(), profile.path(), true, extra, Duration::from_secs(20)).expect("relaunch");
        let got = cdp.call(None, "Storage.getCookies", serde_json::json!({})).expect("cookies");
        let value = got["cookies"].as_array().unwrap().iter().find(|c| c["name"] == "keryx_probe").map(|c| c["value"].as_str().unwrap().to_string());
        close_and_wait(proc, &cdp);
        value
    };

    let (proc, cdp) = Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(20)).expect("launch");
    let page = Browser::new(cdp.clone()).open_page().expect("page");
    page.navigate(&format!("http://127.0.0.1:{port}/")).expect("navigate");
    close_and_wait(proc, &cdp);

    // On disk: encrypted (Chrome's v10/v11 formats), never the plain value, and no key in the profile.
    let db = profile.path().join("Default/Cookies");
    let out = std::process::Command::new("/usr/bin/sqlite3")
        .args(["-init", "/dev/null", "-readonly"])
        .arg(&db)
        .arg("SELECT substr(hex(encrypted_value), 1, 6) || '|' || value FROM cookies WHERE name = 'keryx_probe'")
        .output()
        .unwrap();
    let row = String::from_utf8_lossy(&out.stdout).trim().to_string();
    println!("stored: prefix {row}");
    let (prefix, plain) = row.split_once('|').expect("the cookie is in the profile's database");
    assert!(plain.is_empty(), "the value is not stored in plain text");
    assert!(prefix == "763130" || prefix == "763131", "stored encrypted, got prefix {prefix}");
    let local_state = std::fs::read_to_string(profile.path().join("Local State")).unwrap_or_default();
    assert!(!local_state.contains("encrypted_key"), "no cookie key is kept in the profile");

    // The normal browser reads it after a restart; the mock keychain cannot (and, failing to decrypt,
    // Chrome drops the cookie, so this check goes last).
    let normal = read_back(&[]);
    println!("read after a normal restart: {}", if normal.is_some() { "yes" } else { "no" });
    assert_eq!(normal.as_deref(), Some("hello-keychain-123"));
    let with_mock = read_back(&["--use-mock-keychain"]);
    println!("read with the mock keychain: {}", if with_mock.is_some() { "yes" } else { "no" });
    assert_eq!(with_mock, None);
}

/// The screencast keeps sending frames after the tab moves to another site (a renderer swap).
#[test]
#[ignore]
fn the_screencast_survives_a_cross_site_navigation() {
    let profile = tempfile::tempdir().unwrap();
    let a = serve();
    let b = serve_cookie();
    let (proc, cdp) = Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(20)).expect("launch");
    let page = Browser::new(cdp.clone()).open_page().expect("page");
    let _ = page.call("Emulation.setDeviceMetricsOverride", serde_json::json!({ "width": 400, "height": 300, "deviceScaleFactor": 1, "mobile": false }));
    page.navigate(&format!("http://127.0.0.1:{a}/")).expect("navigate a");
    let paint = |colour: &str| {
        let _ = page.evaluate(&format!("document.documentElement.innerHTML = '<body style=\\'margin:0;background:{colour}\\'></body>'"));
    };
    paint("rgb(0,0,255)");
    let events = cdp.subscribe();
    page.call("Page.startScreencast", serde_json::json!({ "format": "jpeg", "quality": 90, "everyNthFrame": 1 })).expect("cast");
    // The frames of the next `secs` seconds: how many, and the colour of the last one.
    let frames = |secs: u64| {
        let deadline = std::time::Instant::now() + Duration::from_secs(secs);
        let (mut n, mut last) = (0, None);
        while let Ok(ev) = events.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
            if ev.method == "Page.screencastFrame" && ev.session.as_deref() == Some(page.session.as_str()) {
                n += 1;
                last = ev.params["data"].as_str().map(String::from);
                let _ = cdp.call(Some(&page.session), "Page.screencastFrameAck", serde_json::json!({ "sessionId": ev.params["sessionId"] }));
            }
            if std::time::Instant::now() >= deadline {
                break;
            }
        }
        (n, last.map(|d| centre_colour(&d)))
    };
    let (before, colour_before) = frames(2);
    // Another site: localhost instead of 127.0.0.1.
    page.navigate(&format!("http://localhost:{b}/")).expect("navigate b");
    paint("rgb(255,0,0)");
    let (after, colour_after) = frames(3);
    println!("frames before {before} {colour_before:?}, after the cross-site navigation {after} {colour_after:?}");
    let blue = colour_before.expect("a frame before");
    assert!(blue.2 > 200 && blue.0 < 60, "{blue:?}");
    let red = colour_after.expect("a frame after the cross-site navigation");
    assert!(red.0 > 200 && red.2 < 60, "the frames after the navigation still show the old page: {red:?}");
    drop(proc);
}

/// The colour at the centre of a base64 JPEG frame, read through `sips` (macOS) as a BMP.
fn centre_colour(b64: &str) -> (u8, u8, u8) {
    use base64::Engine as _;
    let dir = tempfile::tempdir().unwrap();
    let jpg = dir.path().join("f.jpg");
    let bmp = dir.path().join("f.bmp");
    std::fs::write(&jpg, base64::engine::general_purpose::STANDARD.decode(b64).unwrap()).unwrap();
    let ok = std::process::Command::new("sips").args(["-s", "format", "bmp"]).arg(&jpg).arg("--out").arg(&bmp).output().unwrap();
    assert!(ok.status.success(), "{}", String::from_utf8_lossy(&ok.stderr));
    let d = std::fs::read(&bmp).unwrap();
    let u32_at = |i: usize| u32::from_le_bytes(d[i..i + 4].try_into().unwrap()) as usize;
    let (offset, width, height) = (u32_at(10), u32_at(18), (u32_at(22) as i32).unsigned_abs() as usize);
    let bpp = usize::from(u16::from_le_bytes([d[28], d[29]])) / 8;
    let row = (width * bpp).div_ceil(4) * 4;
    let i = offset + (height / 2) * row + (width / 2) * bpp;
    (d[i + 2], d[i + 1], d[i])
}

#[test]
#[ignore]
fn drive_a_local_page_with_real_input() {
    let profile = tempfile::tempdir().unwrap();
    // Over the debugging pipe: no port is opened.
    let (browser_proc, cdp) = Chromium::launch(&chrome(), profile.path(), true, Duration::from_secs(20)).expect("launch");
    let port = serve();

    let browser = Browser::new(cdp);
    let page = browser.open_page().expect("open page");
    // The page's alert on load is answered, so navigation finishes.
    page.navigate(&format!("http://127.0.0.1:{port}/")).expect("navigate");
    // The address and title come from the browser, not from the page's (throwing) script.
    let (url, title) = page.url_and_title();
    assert_eq!(url, format!("http://127.0.0.1:{port}/"));
    assert_eq!(title, "Live test");

    let snap = page.snapshot().expect("snapshot");
    println!("{}", snap.text);
    assert!(snap.text.contains("heading[1] \"Settings\""), "{}", snap.text);
    let line = |needle: &str| snap.text.lines().find(|l| l.contains(needle)).unwrap_or_else(|| panic!("no {needle} in\n{}", snap.text)).to_string();
    let reference = |l: &str| l.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string();
    let mail = reference(&line("textbox \"Email\""));
    let pw = reference(&line("textbox \"Password\""));
    let save = reference(&line("button \"Save changes\""));

    page.type_text(&mail, "me@example.test", false, WAIT).expect("type");
    assert!(page.type_text(&pw, "secret", false, WAIT).unwrap_err().contains("password"));
    page.click(&save, 1, WAIT).expect("click");
    std::thread::sleep(Duration::from_millis(200));
    // A trusted click, and the typed value reached the page.
    // The page's own title setter is a no-op now, so check the click through its console line.

    let png = page.screenshot(&Shot::Viewport, "png").expect("viewport shot");
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let full = page.screenshot(&Shot::FullPage, "png").expect("full shot");
    assert!(full.len() > png.len() / 2);
    let el = page.screenshot(&Shot::Element((&save).into()), "jpeg").expect("element shot");
    assert_eq!(&el[..2], b"\xff\xd8");

    let console: Vec<String> = page.console(50).iter().map(|e| format!("{}: {}", e.level, e.text)).collect();
    println!("{console:?}");
    assert!(console.iter().any(|l| l == "warn: booted"), "{console:?}");
    assert!(console.iter().any(|l| l == "log: saved 42"), "{console:?}");
    // A trusted click, and the typed value reached the page.
    assert!(console.iter().any(|l| l == "log: clicked true me@example.test"), "{console:?}");
    assert!(console.iter().any(|l| l == "dialog: alert dialog: hello from the page"), "{console:?}");

    let net = page.network(50, Some("/api/"));
    println!("{net:?}");
    let api = net.iter().find(|n| n.url.ends_with("/api/missing")).expect("the fetch was recorded");
    assert_eq!(api.status, Some(404));
    assert_eq!(page.response_body(&api.id, 1000).unwrap(), "{\"error\":\"nope\"}");

    page.press_key("Tab").expect("key");
    assert_eq!(page.evaluate("1 + 2").unwrap(), serde_json::json!(3));
    page.close();
    drop(browser_proc);
}

/// A folio prints on the paper it asks for, with its scripts run, in light colours and offline.
#[test]
#[ignore = "needs Chrome"]
fn a_folio_prints_to_pdf_without_touching_the_network() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let reached = Arc::new(AtomicBool::new(false));
    let seen = reached.clone();
    std::thread::spawn(move || {
        for _ in listener.incoming() {
            seen.store(true, Ordering::SeqCst);
        }
    });
    // WebRTC goes past the proxy and the page's policy unless Chrome is told otherwise. Its packets
    // never go to a loopback address, so the listener needs one of this machine's own.
    let route = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
    // Sends nothing: it only picks the address that leads out.
    route.connect("192.0.2.1:9").expect("this test needs a network interface");
    let stun = std::net::UdpSocket::bind((route.local_addr().unwrap().ip(), 0)).unwrap();
    stun.set_nonblocking(true).unwrap();
    let stun_at = stun.local_addr().unwrap();
    let html = format!(
        r#"<!doctype html><html><head><title>Print</title><link rel="stylesheet" href="http://127.0.0.1:{port}/a.css">
<style>@page {{ size: A5; margin: 10mm }} section {{ break-after: page }} body {{ background: #fff }} @media (prefers-color-scheme: dark) {{ section {{ height: 5000px }} }}</style></head>
<body><img src="http://127.0.0.1:{port}/a.png"><section>One</section><script>
fetch("http://127.0.0.1:{port}/x").catch(() => {{}});
const peer = new RTCPeerConnection({{ iceServers: [{{ urls: "stun:{stun_at}" }}] }});
peer.createDataChannel("x");
peer.createOffer().then((offer) => peer.setLocalDescription(offer));
location = "http://127.0.0.1:{port}/leave";
document.body.insertAdjacentHTML("beforeend", "<section>Two</section><p>Три</p>");
</script></body></html>"#
    );
    let pdf = keryx_desktop_lib::folio::print_pdf(&chrome(), html).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    if let Some(out) = std::env::var_os("FOLIO_PDF_OUT") {
        std::fs::write(out, &pdf).unwrap();
    }
    let text = String::from_utf8_lossy(&pdf);
    // Three pages: the script ran, and the dark rule did not. A5 is 420 by 595 points.
    assert!(text.contains("/Count 3"), "pages");
    let media = text.split("/MediaBox [").nth(1).unwrap().split(']').next().unwrap().to_string();
    let size: Vec<f64> = media.split_whitespace().map(|n| n.parse().unwrap()).collect();
    assert!((size[2] - 419.5).abs() < 2.0 && (size[3] - 595.3).abs() < 2.0, "{media}");
    assert!(!reached.load(Ordering::SeqCst), "the page reached the network");
    assert!(stun.recv_from(&mut [0; 64]).is_err(), "the page sent a WebRTC packet");
}
