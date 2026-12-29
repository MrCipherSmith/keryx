//! Live check of what the agent does on a page (`chromium::agent`, `chromium::scenario`) against an
//! installed Chrome: every way an action can go wrong on a real page either works or fails with a
//! reason, and is never reported as done when the page did not get it.
//!
//! Ignored by default (needs Chrome). Run with
//!   cargo test --test chromium_agent_live -- --ignored --nocapture
//! or point CHROME_BIN at another Chrome/Chromium binary.

use keryx_desktop_lib::chromium::agent::Locator;
use keryx_desktop_lib::chromium::{cancel, consent, secret};
use keryx_desktop_lib::chromium::record::{Recorder, Saved};
use keryx_desktop_lib::chromium::launch::{find_chrome, Chromium};
use keryx_desktop_lib::chromium::page::{Browser, Page, Shot};
use keryx_desktop_lib::chromium::scenario::{self, Host, Step};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_millis(400);
const FRAME: &str = r#"<!doctype html><title>Frame</title><body style="margin:8px">
<label>Inside <input id="i" oninput="o.textContent = 'typed ' + value"></label>
<button onclick="o.textContent = 'pressed ' + event.isTrusted">Bold</button> <output id="o"></output>"#;

/// The fixture on 127.0.0.1; its "Payment" frame comes from `localhost`, which is another site and so
/// gets a process of its own. `/slow` answers after 700 ms.
fn serve() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let page = include_str!("fixtures/agent.html").replace("%OTHER%", &format!("http://localhost:{port}"));
                let (status, body) = match req.split_whitespace().nth(1).unwrap_or("/") {
                    "/" => ("200 OK", page),
                    "/frame" => ("200 OK", FRAME.to_string()),
                    "/second" => ("200 OK", "<!doctype html><title>Second</title><h1>Second page</h1><button>Only here</button>".to_string()),
                    "/login" => ("200 OK", "<!doctype html><title>Login</title><input aria-label='User' autofocus oninput='document.title = value'><button onclick='document.title = 1'>Go on</button> outside words <input type='file'>".to_string()),
                    // The page is there, a script it needs never comes.
                    "/hangs" => ("200 OK", "<!doctype html>Hangs<script async src='/never'></script>".to_string()),
                    "/never" => {
                        std::thread::sleep(Duration::from_secs(20));
                        ("200 OK", String::new())
                    }
                    "/noisy" => ("200 OK", "<!doctype html><script>fetch('/their-missing'); setInterval(() => console.error('their secret'), 5)</script>Noisy".to_string()),
                    "/broken" => ("500 Internal Server Error", "<!doctype html><script>console.error('our mistake')</script>Broken".to_string()),
                    "/red" => ("200 OK", "<!doctype html><body style='background:red'>Red".to_string()),
                    "/busy" => ("200 OK", "<!doctype html><button onclick='n.textContent++'>Go</button><b id=n>0</b><canvas id=c width=800 height=500></canvas><script>const x = c.getContext('2d'); (function f(t) { x.fillStyle = `hsl(${t / 20} 70% 60%)`; x.fillRect(0, 0, 800, 500); x.fillStyle = '#000'; x.fillRect(t / 3 % 800, 200, 60, 60); requestAnimationFrame(f); })(0)</script>".to_string()),
                    "/slow" => {
                        std::thread::sleep(Duration::from_millis(700));
                        ("200 OK", "Loaded data".to_string())
                    }
                    // Red for so many milliseconds after it is drawn, then back to a local page.
                    bounce if bounce.starts_with("/bounce?") => {
                        ("200 OK", format!("<!doctype html><body style='background:red'><script>requestAnimationFrame(() => setTimeout(() => location.replace('http://127.0.0.1:{port}/second'), {}))</script>", &bounce[8..]))
                    }
                    _ => ("404 Not Found", "no".to_string()),
                };
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            });
        }
    });
    port
}

struct Test {
    cdp: std::sync::Arc<keryx_desktop_lib::chromium::cdp::Cdp>,
    page: Arc<Page>,
    base: String,
    shots: RefCell<usize>,
    /// The outside site the user agreed to.
    site: RefCell<Option<String>>,
    asked: RefCell<usize>,
    /// The user agrees to every site a step opens.
    agrees: RefCell<bool>,
    /// How long the user takes to agree.
    thinks: RefCell<Duration>,
    /// The panel shows the page.
    shown: RefCell<bool>,
    _browser: Chromium,
    _profile: tempfile::TempDir,
}

fn open() -> Test {
    let profile = tempfile::tempdir().unwrap();
    let chrome = std::env::var("CHROME_BIN")
        .map(PathBuf::from)
        .ok()
        .or_else(|| find_chrome(std::env::var("HOME").ok().map(PathBuf::from).as_deref(), &[]))
        .expect("no Chrome found; set CHROME_BIN");
    let (browser, cdp) = Chromium::launch_with_args(&chrome, profile.path(), true, &["--host-resolver-rules=MAP *.example 127.0.0.1"], Duration::from_secs(20)).expect("launch");
    // As the engine does.
    cdp.call(None, "Target.setDiscoverTargets", json!({ "discover": true })).unwrap();
    let page = Browser::new(cdp.clone()).open_page().expect("open page");
    page.call("Emulation.setDeviceMetricsOverride", json!({ "width": 900, "height": 600, "deviceScaleFactor": 1, "mobile": false })).unwrap();
    let base = format!("http://127.0.0.1:{}/", serve());
    page.navigate(&base).expect("navigate");
    Test { cdp, page, base, shots: RefCell::default(), site: RefCell::default(), agrees: RefCell::default(), thinks: RefCell::default(), shown: RefCell::default(), asked: RefCell::default(), _browser: browser, _profile: profile }
}

impl Host for Test {
    fn allow(&self, page: &Page) -> Result<(), String> {
        *self.asked.borrow_mut() += usize::from(!self.may_read(page));
        Ok(())
    }
    fn may_read(&self, page: &Page) -> bool {
        consent::same_site(&page.url(), &self.site.borrow())
    }
    fn site(&self) -> Option<String> {
        self.site.borrow().clone()
    }
    fn open(&self, page: &Page, url: &str) -> Result<(), String> {
        consent::waiting(|| std::thread::sleep(*self.thinks.borrow()));
        page.navigate(url)?;
        if *self.agrees.borrow() {
            *self.site.borrow_mut() = consent::origin_key(&page.url());
        }
        Ok(())
    }
    fn resize(&self, page: &Page, size: Option<(u32, u32)>) -> Result<(), String> {
        let (w, h) = size.unwrap_or((900, 600));
        page.call("Emulation.setDeviceMetricsOverride", json!({ "width": w, "height": h, "deviceScaleFactor": 1, "mobile": false }))?;
        // As the engine does.
        if *self.shown.borrow() { page.cast(1800.0, 1200.0) } else { Ok(()) }
    }
    fn secret(&self, name: &str) -> Result<String, String> {
        secret::value(&[("KERYX_TEST_PASSWORD".to_string(), "s3cret".to_string())].into(), name)
    }
    fn files(&self, names: &[String], addresses: &[String]) -> Result<Vec<String>, String> {
        if let Some(site) = addresses.iter().find_map(|a| consent::origin_key(a)) {
            return Err(format!("no files for {site}"));
        }
        Ok(names.to_vec())
    }
    fn screenshot(&self, page: &Page, shot: &Shot) -> Result<String, String> {
        assert_eq!(&page.screenshot(shot, "png")?[..4], b"\x89PNG");
        *self.shots.borrow_mut() += 1;
        Ok("shot.png".into())
    }
}

fn by(v: Value) -> Locator {
    serde_json::from_value(v).unwrap()
}

impl Test {
    /// The same server under a name that is not local.
    fn outside(&self, path: &str) -> String {
        format!("{}{path}", self.base.replace("127.0.0.1", "shop.example"))
    }

    /// What the page's own handlers wrote down.
    fn log(&self) -> String {
        self.page.evaluate("document.getElementById('log').textContent").unwrap().as_str().unwrap().to_string()
    }

    fn step(&self, v: Value) -> Result<String, String> {
        let step: Step = serde_json::from_value(v).unwrap();
        let r = scenario::single(&self.page, self, &step);
        println!("{}\n", r.as_ref().map_or_else(|e| format!("ERR {e}"), String::clone));
        r
    }

    fn run(&self, v: Value) -> Result<String, String> {
        let steps: Vec<Step> = serde_json::from_value(v).unwrap();
        let r = scenario::run(&self.page, self, &steps, scenario::RUN_LIMIT);
        println!("{}\n", r.as_ref().map_or_else(|e| format!("ERR {e}"), String::clone));
        r
    }

    fn eval(&self, js: &str) -> Value {
        self.page.evaluate(js).unwrap()
    }
}

#[test]
#[ignore = "needs Chrome"]
fn a_press_lands_or_says_why_not() {
    let t = open();
    let click = |v: Value| t.page.click(by(v), 1, WAIT);
    let button = |name: &str| json!({ "role": "button", "name": name });

    // The test starts before the page enables it.
    t.page.click(by(button("Later")), 1, Duration::from_secs(3)).expect("waits until enabled");
    assert!(t.log().contains("[later]"));
    click(button("Plain")).unwrap();
    t.page.click(by(button("Double")), 2, WAIT).unwrap();
    assert!(t.log().contains("[plain true][double]"), "{}", t.log());

    let covered = click(button("Covered")).unwrap_err();
    assert!(covered.contains("is covered by div#veil"), "{covered}");
    assert!(click(button("Never")).unwrap_err().contains("is disabled"));
    assert!(click(button("Nowhere")).unwrap_err().contains("Nothing on the page matches"));
    let same = click(button("Same")).unwrap_err();
    assert!(same.contains("matches several elements (button#same-1") && same.contains("button#same-2"), "{same}");
    assert!(!t.log().contains("pressed"), "{}", t.log());

    t.eval("veilFor(500)");
    t.page.click(by(button("Uncovered soon")), 1, Duration::from_secs(3)).expect("waits until uncovered");
    click(json!({ "role": "button", "name": "Same", "nth": 1 })).unwrap();
    click(json!({ "text": "Pro plan" })).unwrap();
    click(button("In shadow")).unwrap();
    // Below the fold of a list below the fold of the page.
    click(button("Deep in list")).unwrap();
    // A box the page hides, pressed through its label.
    assert!(t.page.check(by(json!({ "role": "checkbox", "name": "I agree" })), true, WAIT).unwrap());
    assert!(!t.page.check(by(json!({ "role": "checkbox", "name": "I agree" })), true, WAIT).unwrap());
    // A menu that opens under the pointer.
    assert!(click(button("Hidden item")).is_err());
    t.page.hover(by(json!({ "css": ".trigger" })), WAIT).unwrap();
    click(button("Hidden item")).unwrap();
    assert!(t.log().ends_with("[uncovered][second][card true][shadow][deep][terms true][menu item]"), "{}", t.log());

    // While it moves it is not pressed; once it rests it is.
    t.eval("document.getElementById('plain').classList.add('sliding')");
    let began = Instant::now();
    t.page.click(by(button("Plain")), 1, Duration::from_secs(3)).unwrap();
    assert!(began.elapsed() > Duration::from_millis(250), "{:?}", began.elapsed());
    assert!(t.log().ends_with("[plain true]"));
}

#[test]
#[ignore = "needs Chrome"]
fn a_field_holds_what_the_answer_says() {
    let t = open();
    let label = |l: &str| by(json!({ "label": l }));
    assert_eq!(t.page.type_text(label("Email"), "me@example.test", false, WAIT).unwrap(), None);
    assert_eq!(t.eval("out.textContent"), "me@example.test");
    assert_eq!(t.page.type_text(label("Email"), "", false, WAIT).unwrap(), None);
    assert_eq!(t.eval("email.value"), "");
    // The page formats it: the answer has what is there now.
    assert_eq!(t.page.type_text(label("Card"), "42424242", false, WAIT).unwrap().as_deref(), Some("4242 4242"));
    assert_eq!(t.page.type_text(label("Day"), "2026-12-31", false, WAIT).unwrap(), None);
    assert!(t.page.type_text(label("Day"), "31.12.2026", false, WAIT).unwrap_err().contains("does not take this value"));
    assert_eq!(t.eval("day.value"), "2026-12-31");
    assert_eq!(t.page.type_text(label("Note"), "new", false, WAIT).unwrap(), None);
    assert_eq!(t.eval("note.innerText"), "new");
    assert!(t.page.type_text(label("Password"), "x", false, WAIT).unwrap_err().contains("password"));
    assert_eq!(t.eval("pass.value"), "");
    assert!(t.page.type_text(label("Fixed"), "x", false, WAIT).unwrap_err().contains("read-only"));

    let select = |l: &str, o: &str| t.page.select(label(l), &[o.to_string()], WAIT);
    assert!(t.page.type_text(label("Plan"), "Pro", false, WAIT).unwrap_err().contains("browser_select"));
    assert_eq!(select("Plan", "Pro").unwrap(), ["Pro"]);
    assert_eq!(t.eval("plan.value"), "p");
    assert_eq!(select("Plan", "f").unwrap(), ["Free"]);
    assert!(select("Plan", "Gold").unwrap_err().contains("it has: \"Free\", \"Pro\", \"Gone\""));
    assert!(select("Plan", "Gone").unwrap_err().contains("is disabled"));
    // A list the page draws itself.
    select("City", "Rome").unwrap();
    assert!(t.log().ends_with("[day 2026-12-31][plan p][plan f][city Rome]"), "{}", t.log());

    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, "x").unwrap();
    let files = [file.to_string_lossy().into_owned()];
    t.page.upload(by(json!({ "css": "#file" })), &|_| Ok(files.to_vec()), WAIT).unwrap();
    t.page.upload(by(json!({ "role": "button", "name": "Choose a file" })), &|_| Ok(files.to_vec()), WAIT).unwrap();
    assert!(t.log().ends_with("[file a.txt][picked a.txt]"), "{}", t.log());
}

#[test]
#[ignore = "needs Chrome"]
fn dialogs_keys_scrolling_and_drags() {
    let t = open();
    let button = |name: &str| json!({ "role": "button", "name": name });
    assert!(t.step(json!({ "action": "click", "target": button("Delete") })).unwrap().contains("confirm dialog: Delete it? (dismissed"));
    assert!(t.step(json!({ "action": "click", "target": button("Delete"), "accept_dialog": true })).unwrap().contains("(accepted)"));
    t.step(json!({ "action": "click", "target": button("Name"), "dialog_text": "Ann" })).unwrap();
    assert!(t.log().ends_with("[confirmed false][confirmed true][name Ann]"), "{}", t.log());

    t.page.press_key("Meta+k").unwrap();
    t.page.press_key("Control+k").unwrap();
    assert!(t.log().ends_with("[palette][palette]"));
    t.page.type_text(by(json!({ "label": "Email" })), "abc", false, WAIT).unwrap();
    for key in ["ArrowLeft", "X", "Backspace", "Y", "é"] {
        t.page.press_key(key).unwrap();
    }
    assert_eq!(t.eval("email.value"), "abYéc");
    t.step(json!({ "action": "press", "target": { "label": "Email" }, "key": "Meta+a" })).unwrap();
    t.page.press_key("Delete").unwrap();
    assert_eq!(t.eval("email.value"), "");

    let list = || Some(by(json!({ "text": "One" })));
    let (top, of) = t.page.scroll(list(), Some("bottom"), 0.0, 0.0, WAIT).unwrap();
    assert!(top > 0 && top == of, "{top} of {of}");
    assert_eq!(t.page.scroll(list(), None, 0.0, -20.0, WAIT).unwrap().0, top - 20);
    let (top, of) = t.page.scroll(None, Some("bottom"), 0.0, 0.0, WAIT).unwrap();
    assert!(top == of && t.eval("scrollY").as_f64().unwrap() > 0.0);
    assert_eq!(t.page.scroll(None, Some("top"), 0.0, 0.0, WAIT).unwrap().0, 0);

    t.page.drag(by(json!({ "css": "#native" })), by(json!({ "css": "#drop" })), WAIT).unwrap();
    t.page.drag(by(json!({ "css": "#pointer" })), by(json!({ "css": "#drop" })), WAIT).unwrap();
    assert!(t.log().ends_with("[dropped native][pointer dropped]"), "{}", t.log());
    assert!(t.page.drag(by(json!({ "css": "#pointer" })), by(json!({ "css": "#nowhere" })), WAIT).is_err());
}

#[test]
#[ignore = "needs Chrome"]
fn frames_are_part_of_the_page() {
    let t = open();
    let snap = t.page.snapshot().unwrap();
    println!("{}", snap.text);
    let after = |title: &str| snap.text.split(&format!("iframe \"{title}\"")).nth(1).unwrap_or_else(|| panic!("no {title}")).to_string();
    let reference = |text: &str, line: &str| {
        let l = text.lines().find(|l| l.contains(line)).unwrap_or_else(|| panic!("no {line} in {text}"));
        l.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string()
    };
    // The same markup in a frame of this process, and in one of another site's.
    for title in ["Editor", "Payment"] {
        let inside = after(title);
        let (field, bold) = (reference(&inside, "textbox \"Inside\""), reference(&inside, "button \"Bold\""));
        assert_eq!(t.page.type_text(&field, "hi", false, WAIT).unwrap(), None, "{title}");
        let typed = t.page.snapshot().unwrap().text;
        assert!(typed.split(&format!("iframe \"{title}\"")).nth(1).unwrap().split("iframe").next().unwrap().contains("typed hi"), "{title}: {typed}");
        // The refs still hold after another snapshot.
        t.page.click(&bold, 1, WAIT).unwrap();
        let pressed = t.page.snapshot().unwrap().text;
        assert!(pressed.split(&format!("iframe \"{title}\"")).nth(1).unwrap().split("iframe").next().unwrap().contains("pressed true"), "{title}: {pressed}");
        assert_eq!(&t.page.screenshot(&Shot::Element((&bold).into()), "png").unwrap()[..4], b"\x89PNG");
    }
    // The page covers the third one.
    let blocked = t.page.click(&reference(&after("Blocked"), "button \"Bold\""), 1, WAIT).unwrap_err();
    assert!(blocked.contains("is covered by div.veil"), "{blocked}");
    assert!(t.page.click(by(json!({ "role": "button", "name": "Bold" })), 1, WAIT).unwrap_err().contains("matches several"));
}

#[test]
#[ignore = "needs Chrome"]
fn an_answer_comes_when_the_page_has_reacted() {
    let t = open();
    t.page.snapshot().unwrap();
    // The data a press asks for is on the page when the answer comes, and in it.
    let r = t.step(json!({ "action": "click", "target": { "role": "button", "name": "Load" } })).unwrap();
    assert!(r.contains("Loaded data"), "{r}");
    let began = Instant::now();
    let r = t.step(json!({ "action": "click", "target": { "role": "button", "name": "Plain" } })).unwrap();
    assert!(began.elapsed() < Duration::from_secs(1), "{:?}", began.elapsed());
    assert!(r.contains("[plain true]") && r.lines().count() < 8, "{r}");
    let r = t.step(json!({ "action": "click", "target": { "role": "button", "name": "Break" } })).unwrap();
    assert!(r.contains("console errors:\nit broke") && r.contains("GET 404") && !r.contains("Failed to load resource"), "{r}");

    // Refs of a page that is gone are unknown, never another element's.
    let old = t.page.snapshot().unwrap().text.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string();
    let r = t.step(json!({ "action": "click", "target": { "text": "Second page" } })).unwrap();
    assert!(r.contains("heading[1] \"Second page\"") && t.page.url().ends_with("/second"), "{r}");
    assert!(t.page.click(&old, 1, WAIT).unwrap_err().contains("Unknown or stale ref"));
    t.step(json!({ "action": "back" })).unwrap();
    assert_eq!(t.page.url(), t.base);
    t.step(json!({ "action": "forward" })).unwrap();
    assert!(t.step(json!({ "action": "forward" })).is_err());
    t.step(json!({ "action": "back" })).unwrap();
    // A page the user has not agreed to is not read on the way.
    t.eval(&format!("document.querySelector('a').href = '{}'", t.outside("second")));
    let r = t.step(json!({ "action": "click", "target": { "text": "Second page" } })).unwrap();
    assert!(r.contains("asks the user") && !r.contains("Only here"), "{r}");
    t.page.navigate(&format!("{}second", t.base)).unwrap();
    t.step(json!({ "action": "reload" })).unwrap();
    assert!(t.page.url().ends_with("/second"));
}

#[test]
#[ignore = "needs Chrome"]
fn a_run_does_many_steps_in_one_call() {
    let t = open();
    let button = |name: &str| json!({ "role": "button", "name": name });
    let r = t
        .run(json!([
            { "action": "navigate", "url": t.base },
            { "action": "fill", "target": { "label": "Email" }, "text": "me@example.test" },
            { "action": "select", "target": { "label": "Plan" }, "options": ["Pro"] },
            { "action": "check", "target": { "role": "checkbox", "name": "I agree" } },
            { "action": "expect", "target": { "role": "checkbox", "name": "I agree" }, "state": "checked" },
            { "action": "expect", "target": { "label": "Plan" }, "value": "Pro" },
            { "action": "click", "target": button("Load") },
            { "action": "expect", "text": "Loaded data" },
            // The page shows it 400 ms after the press, with nothing to announce it.
            { "action": "click", "target": button("Late") },
            { "action": "expect", "text": "Finally here" },
            { "action": "expect", "target": button("Same"), "count": 2 },
            { "action": "resize", "width": 390, "height": 700 },
            { "action": "expect", "text": "Only on wide screens", "state": "hidden" },
            { "action": "resize" },
            { "action": "expect", "text": "Only on wide screens" },
            { "action": "expect", "no_console_errors": true, "no_failed_requests": true },
        ]))
        .expect("the run passes");
    assert!(r.starts_with("PASSED: 16 steps in "), "{r}");
    // Told against the page as it opened: what the run did to it, and nothing else.
    assert!(r.contains("+ \"Loaded data\"") && r.contains("+ \"Finally here\"") && !r.contains("Deep in list"), "{r}");
    assert_eq!(*t.shots.borrow(), 0);

    let r = t
        .run(json!([
            { "action": "click", "target": button("Break") },
            { "action": "click", "target": button("Covered"), "timeout_ms": 300 },
            { "action": "click", "target": button("Plain") },
        ]))
        .unwrap_err();
    assert!(r.starts_with("FAILED at step 2 of 3") && r.contains("is covered by div#veil") && r.contains("it broke") && r.contains("shot.png"), "{r}");
    assert!(!t.log().ends_with("[plain true]"));
    assert_eq!(*t.shots.borrow(), 1);

    let r = t.run(json!([{ "action": "click", "target": button("Break") }, { "action": "expect", "no_failed_requests": true }])).unwrap_err();
    assert!(r.contains("1 failed requests, the first: GET 404"), "{r}");
    let r = t.run(json!([{ "action": "click", "target": button("Plain") }, { "action": "fill", "target": { "label": "Email" } }])).unwrap_err();
    assert!(r.contains("step 2: fill needs target and either text or text_env; nothing was done") && !t.log().ends_with("[plain true]"), "{r}");
}

/// A page that moves to an outside site while a step waits for its element: nothing is pressed, typed
/// or read there.
#[test]
#[ignore = "needs Chrome"]
fn a_page_that_moves_away_during_a_step_gets_nothing() {
    let t = open();
    let go_on = json!({ "role": "button", "name": "Go on" });
    for step in [
        json!({ "action": "click", "target": go_on }),
        json!({ "action": "hover", "target": go_on }),
        json!({ "action": "fill", "target": { "label": "User" }, "text": "me" }),
        json!({ "action": "press", "target": { "label": "User" }, "key": "a" }),
        json!({ "action": "expect", "target": go_on, "state": "disabled" }),
        json!({ "action": "expect", "text": "outside words" }),
        json!({ "action": "upload", "target": { "css": "input[type=file]" }, "files": ["/etc/hostname"] }),
    ] {
        for run in [false, true] {
            t.page.navigate(&t.base).unwrap();
            t.eval(&format!("file.remove(); void setTimeout(() => {{ location.href = '{}'; }}, 300)", t.outside("login")));
            let mut step = step.clone();
            step["timeout_ms"] = json!(2500);
            let e = if run { t.run(json!([step])) } else { t.step(step.clone()) }.unwrap_err();
            // An upload may be refused for the new page's address first.
            assert!(e.contains("moved to an outside site") || e.contains("no files for http://shop.example"), "{step}: {e}");
            assert!(!e.contains("[ref=") && !e.contains("is visible"), "{e}");
            assert!(t.page.url().contains("shop.example"));
            assert_eq!(t.eval("document.title + document.querySelector('[aria-label=User]').value + document.querySelector('[type=file]').files.length"), "Login0", "{step}");
        }
    }
    assert_eq!(*t.shots.borrow(), 0);
    // Agreed to, the same steps go on.
    *t.site.borrow_mut() = consent::origin_key(&t.outside(""));
    t.step(json!({ "action": "fill", "target": { "label": "User" }, "text": "me" })).unwrap();
    assert_eq!(t.eval("document.title"), "me");
}

/// Files go by where the input really is when they are handed over.
#[test]
#[ignore = "needs Chrome"]
fn an_upload_does_not_reach_an_outside_frame_that_appears_later() {
    let t = open();
    // The user let the agent use the frame; that is not leave to send it files.
    t.page.allow_frames(consent::origin_key(&t.outside("")));
    t.eval(&format!("document.body.innerHTML = ''; void setTimeout(() => {{ document.body.innerHTML = '<iframe src=\"{}\"></iframe>'; }}, 300)", t.outside("login")));
    let e = t.step(json!({ "action": "upload", "target": { "css": "input[type=file]" }, "files": ["/etc/hostname"], "timeout_ms": 3000 })).unwrap_err();
    assert!(e.contains("no files for http://shop.example"), "{e}");
}

/// However the keyboard got there, no text goes to a password field, nor any key to a frame the user
/// has not allowed.
#[test]
#[ignore = "needs Chrome"]
fn keys_do_not_reach_a_password_or_a_closed_frame() {
    let t = open();
    let refused = |v: Value| {
        let e = t.step(v).unwrap_err();
        assert!(e.contains("does not type into password fields"), "{e}");
    };
    refused(json!({ "action": "press", "target": { "label": "Password" }, "key": "a" }));
    t.step(json!({ "action": "click", "target": { "label": "Password" } })).unwrap();
    refused(json!({ "action": "press", "key": "Space" }));
    // By Tab from the field before it.
    t.eval("document.body.innerHTML = '<input id=a><input id=pass type=password>'");
    t.step(json!({ "action": "press", "target": { "css": "#a" }, "key": "Tab" })).unwrap();
    refused(json!({ "action": "press", "key": "x" }));
    // A field that hands the keyboard on when it gets it.
    t.eval("a.onfocus = () => pass.focus()");
    refused(json!({ "action": "fill", "target": { "css": "#a" }, "text": "secret" }));
    assert_eq!(t.eval("pass.value + a.value"), "");
    // In a closed shadow root, and in a frame.
    t.eval("{ document.body.innerHTML = '<div id=h></div>'; const r = h.attachShadow({ mode: 'closed' }); r.innerHTML = '<p><input type=password></p>'; r.querySelector('input').focus(); }");
    refused(json!({ "action": "press", "key": "x" }));
    t.eval("document.body.innerHTML = '<iframe srcdoc=\"<input type=password aria-label=Pin>\"></iframe>'");
    t.step(json!({ "action": "click", "target": { "label": "Pin" } })).unwrap();
    refused(json!({ "action": "press", "key": "x" }));
    // An outside frame takes the keyboard by itself.
    t.eval(&format!("document.body.innerHTML = '<input id=a><iframe src=\"{}\"></iframe>'", t.outside("login")));
    std::thread::sleep(Duration::from_millis(600));
    t.eval("document.querySelector('iframe').focus()");
    let e = t.step(json!({ "action": "press", "key": "x" })).unwrap_err();
    assert!(e.contains("frame of an outside site"), "{e}");
}

/// A password comes from the environment, by name, and goes to a password field of a local page only.
#[test]
#[ignore = "needs Chrome"]
fn a_password_goes_from_the_environment_to_a_local_password_field_only() {
    let t = open();
    let fill = |target: Value| json!({ "action": "fill", "target": target, "text_env": "KERYX_TEST_PASSWORD" });
    let form = "document.body.innerHTML = '<form onsubmit=\"sent.value = pass.value; return false\"><input id=user aria-label=User><input id=pass type=password aria-label=Pass><button>Go</button></form><output id=sent></output>'";
    t.eval(form);
    let mut step = fill(json!({ "label": "Pass" }));
    step["submit"] = json!(true);
    let said = t.run(json!([step])).unwrap();
    assert!(said.contains("fill label \"Pass\" with $KERYX_TEST_PASSWORD") && said.contains(&format!("began at {}", t.base)), "{said}");
    assert_eq!(t.eval("pass.value + '/' + sent.value"), "s3cret/s3cret");
    // No other field, no other variable, and not together with a text.
    assert!(t.step(fill(json!({ "label": "User" }))).unwrap_err().contains("is not a password field"));
    assert!(t.step(json!({ "action": "fill", "target": { "label": "Pass" }, "text_env": "HOME" })).unwrap_err().contains("KERYX_TEST_"));
    assert!(t.step(json!({ "action": "fill", "target": { "label": "Pass" }, "text_env": "KERYX_TEST_PASSWORD", "text": "x" })).unwrap_err().contains("either"));
    // A field that hands the keyboard on when it gets it.
    t.eval(&format!("{form}; pass.onfocus = () => user.focus()"));
    assert!(t.step(fill(json!({ "label": "Pass" }))).is_err());
    assert_eq!(t.eval("user.value + pass.value"), "");
    // A frame of the page has the field; one of another machine does not get it, though the user let the agent use it.
    t.eval("document.body.innerHTML = '<iframe srcdoc=\"<input type=password aria-label=Pin>\"></iframe>'");
    t.step(fill(json!({ "label": "Pin" }))).unwrap();
    assert_eq!(t.eval("document.querySelector('iframe').contentDocument.querySelector('input').value"), "s3cret");
    // An outside page, though agreed to.
    t.page.navigate(&t.outside("")).unwrap();
    *t.site.borrow_mut() = consent::origin_key(&t.page.url());
    t.eval(form);
    assert!(t.step(fill(json!({ "label": "Pass" }))).unwrap_err().contains("the user's own machine"));
    assert_eq!(t.eval("pass.value"), "");
}

/// What ffprobe says of a video: codec, size, and when each picture is shown.
fn probe(path: &std::path::Path) -> Value {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "stream=codec_name,width,height,duration:frame=pts_time,key_frame", "-of", "json"])
        .arg(path)
        .output()
        .expect("ffprobe");
    assert!(out.status.success() && out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
#[ignore = "needs Chrome and ffprobe"]
fn a_run_is_recorded_without_waiting_for_it() {
    let t = open();
    let dir = std::env::var("KEEP_VIDEO").map(PathBuf::from).unwrap_or_else(|_| t._profile.path().to_path_buf());
    let button = |name: &str| json!({ "role": "button", "name": name });
    let steps = json!([
        { "action": "fill", "target": { "label": "Email" }, "text": "me@example.test" },
        { "action": "select", "target": { "label": "Plan" }, "options": ["Pro"] },
        { "action": "click", "target": button("Load") },
        { "action": "expect", "text": "Loaded data" },
        { "action": "screenshot" },
        { "action": "resize", "width": 390, "height": 700 },
        { "action": "click", "target": button("Late") },
        { "action": "expect", "text": "Finally here" },
    ]);
    let at = std::time::Instant::now();
    t.run(steps.clone()).unwrap();
    let plain = at.elapsed();
    t.page.navigate(&t.base).unwrap();
    t.resize(&t.page, None).unwrap();

    let at = std::time::Instant::now();
    let recorder = Recorder::start(&t.page, None, &[(390, 700)]).unwrap();
    let started = at.elapsed();
    let at = std::time::Instant::now();
    t.run(steps).unwrap();
    let recorded = at.elapsed();
    let at = std::time::Instant::now();
    let path = dir.join("run.mp4");
    let Saved { ms, bytes, cut } = recorder.finish(&path).unwrap();
    assert_eq!(cut, None);
    println!("plain {plain:?} start {started:?} recorded {recorded:?} finish {:?}; {ms} ms, {bytes} bytes", at.elapsed());
    let v = probe(&path);
    println!("{v}");
    let frames = v["frames"].as_array().unwrap();
    assert!(frames.len() > 8, "{}", frames.len());
    // Nothing of the recording is left in the browser.
    assert_eq!(t.page.call("Target.getBrowserContexts", json!({})).map(|r| r["browserContextIds"].as_array().map_or(0, Vec::len)).unwrap_or(0), 0);
}

/// The page never stands still: the steps are not slowed and the video has no holes, a screenshot
/// in the middle included.
#[test]
#[ignore = "needs Chrome and ffprobe"]
fn a_recording_of_a_moving_page_has_no_holes() {
    let t = open();
    let mut steps: Vec<Value> = (0..30).map(|_| json!({ "action": "click", "target": { "role": "button", "name": "Go" } })).collect();
    steps.insert(15, json!({ "action": "screenshot" }));
    let steps = json!(steps);
    let mut took = Vec::new();
    for record in [false, true] {
        t.page.navigate(&format!("{}busy", t.base)).unwrap();
        let recorder = record.then(|| Recorder::start(&t.page, None, &[]).unwrap());
        let at = std::time::Instant::now();
        t.run(steps.clone()).unwrap();
        took.push(at.elapsed());
        let Some(recorder) = recorder else { continue };
        let path = t._profile.path().join("busy.mp4");
        let Saved { ms, bytes, cut } = recorder.finish(&path).unwrap();
    assert_eq!(cut, None);
        let v = probe(&path);
        let times: Vec<f64> = v["frames"].as_array().unwrap().iter().map(|f| f["pts_time"].as_str().unwrap().parse().unwrap()).collect();
        let hole = times.windows(2).map(|w| w[1] - w[0]).fold(0.0, f64::max);
        println!("{took:?}; {ms} ms, {bytes} bytes, {} pictures, longest hole {hole} s", times.len());
        assert!(hole < 0.5, "{times:?}");
        assert!(times.len() as f64 > times.last().unwrap() * 5.0, "{times:?}");
    }
}

/// How many pictures of a video are red, of how many.
fn red_pictures(path: &std::path::Path) -> (usize, usize) {
    // Every picture as one pixel.
    let out = std::process::Command::new("ffmpeg").args(["-v", "error", "-i"]).arg(path).args(["-fps_mode", "passthrough", "-vf", "scale=1:1:flags=area", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]).output().unwrap();
    assert!(out.status.success() && !out.stdout.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
    (out.stdout.chunks(3).filter(|p| p[0] > 150 && p[1] < 90).count(), out.stdout.len() / 3)
}

/// A site the user has not agreed to is not in the video, though the page went there; one agreed to by
/// the step that opened it is, though it does not move.
#[test]
#[ignore = "needs Chrome and ffmpeg"]
fn only_a_site_agreed_to_is_recorded() {
    let t = open();
    let path = t._profile.path().join("red.mp4");
    for agree in [false, true] {
        t.page.navigate(&t.base).unwrap();
        *t.site.borrow_mut() = None;
        *t.agrees.borrow_mut() = agree;
        let recorder = Recorder::start(&t.page, None, &[]).unwrap();
        let _ = t.run(json!([{ "action": "expect", "text": "Agent fixture" }, { "action": "navigate", "url": t.outside("red") }, { "action": "expect", "text": "never", "timeout_ms": 900 }]));
        recorder.finish(&path).unwrap();
        let v = probe(&path);
        let (red, all) = red_pictures(&path);
        println!("agree {agree}: {red} of {all} red; {}", v["frames"]);
        // Not only in the picture that closes the video.
        assert!(if agree { red >= 2 } else { red == 0 }, "agree {agree}: {red} of {all}");
    }
}

/// A page that passes through an outside site and is back at once: no picture of it gets in.
#[test]
#[ignore = "needs Chrome and ffmpeg"]
fn a_site_passed_through_is_not_recorded() {
    let t = open();
    let path = t._profile.path().join("bounce.mp4");
    let recorder = Recorder::start(&t.page, None, &[]).unwrap();
    for stay in [0, 5, 15, 30, 60, 120, 0, 10, 20, 40, 80] {
        let at = Instant::now();
        t.page.navigate(&t.outside(&format!("bounce?{stay}"))).unwrap();
        // The icon of a page that went at once is not waited for.
        assert!(at.elapsed() < Duration::from_secs(5), "{:?}", at.elapsed());
        std::thread::sleep(Duration::from_millis(300 + stay));
    }
    t.run(json!([{ "action": "navigate", "url": t.base }, { "action": "expect", "text": "Agent fixture" }])).unwrap();
    recorder.finish(&path).unwrap();
    let (red, all) = red_pictures(&path);
    println!("{red} of {all} red");
    assert!(red == 0 && all > 5, "{red} of {all}");
}

/// A run that opens a page first asks nothing about the outside page the tab shows.
#[test]
#[ignore = "needs Chrome"]
fn a_run_may_begin_by_leaving_an_outside_page() {
    let t = open();
    t.page.navigate(&t.outside("login")).unwrap();
    t.run(json!([{ "action": "navigate", "url": t.base }, { "action": "expect", "text": "Agent fixture" }])).unwrap();
    assert_eq!(*t.asked.borrow(), 0);

    // What that page reported is not told, and what the new one did is, its own request included.
    t.page.navigate(&t.outside("noisy")).unwrap();
    let broken = format!("{}broken", t.base);
    let ran = t.run(json!([{ "action": "navigate", "url": broken }, { "action": "expect", "text": "Broken" }])).unwrap();
    assert!(!ran.contains("their") && ran.contains("our mistake") && ran.contains("500 http"), "{ran}");
    t.page.navigate(&t.outside("noisy")).unwrap();
    t.run(json!([{ "action": "navigate", "url": t.base }, { "action": "expect", "no_console_errors": true }])).unwrap();
    assert_eq!(*t.asked.borrow(), 0);
}

/// The user's Stop ends the step that waits, and the page still loading does not hold it up.
#[test]
#[ignore = "needs Chrome"]
fn the_user_stops_a_run() {
    let t = open();
    let plain = json!({ "action": "click", "target": { "role": "button", "name": "Plain" } });
    let waits = json!({ "action": "expect", "text": "never here", "timeout_ms": 9000 });
    let loads = json!({ "action": "navigate", "url": format!("{}hangs", t.base) });
    for first in [waits, loads] {
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let pressed = stop.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            pressed.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let (shots, at) = (*t.shots.borrow(), Instant::now());
        let e = cancel::stoppable(1, stop, || t.run(json!([first, plain]))).unwrap_err();
        assert!(e.starts_with("STOPPED by the user at step 1 of 2") && e.contains("1 STOPPED") && at.elapsed() < Duration::from_secs(4), "{:?} {e}", at.elapsed());
        assert_eq!(*t.shots.borrow(), shots);
        assert!(cancel::check().is_ok());
    }
}

/// The run's limit is for its own work.
#[test]
#[ignore = "needs Chrome"]
fn the_users_time_to_answer_is_not_the_runs() {
    let t = open();
    let limit = Duration::from_secs(3);
    let steps: Vec<Step> = serde_json::from_value(json!([{ "action": "navigate", "url": t.base }, { "action": "expect", "text": "Agent fixture" }])).unwrap();
    *t.thinks.borrow_mut() = limit + Duration::from_millis(500);
    scenario::run(&t.page, &t, &steps, limit).unwrap();
    // Its own work still counts.
    *t.thinks.borrow_mut() = Duration::ZERO;
    let slow: Vec<Step> = serde_json::from_value(json!([{ "action": "expect", "text": "never here", "timeout_ms": 9000 }])).unwrap();
    let at = Instant::now();
    assert!(scenario::run(&t.page, &t, &slow, Duration::from_secs(1)).is_err() && at.elapsed() < Duration::from_secs(4));
}

/// The agent's side gave the call up: the step that waits ends, and nothing is done after it.
#[test]
#[ignore = "needs Chrome"]
fn a_call_given_up_does_nothing_more() {
    let t = open();
    let call = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let give_up = call.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        give_up.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    let at = Instant::now();
    let plain = json!({ "action": "click", "target": { "role": "button", "name": "Plain" } });
    let e = cancel::during(call, || t.run(json!([{ "action": "expect", "text": "never here", "timeout_ms": 9000 }, plain]))).unwrap_err();
    assert!(e.contains("given up") && at.elapsed() < Duration::from_secs(4), "{e}");
    assert!(!t.log().contains("plain"), "{}", t.log());

    // Steps that need no answer from the user are not done either.
    let documents = t.page.mark().documents;
    for step in [json!({ "action": "reload" }), json!({ "action": "navigate", "url": t.base })] {
        let call = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        assert!(cancel::during(call, || t.run(json!([step]))).unwrap_err().contains("given up"));
    }
    assert_eq!(t.page.mark().documents, documents);
}

/// The panel's own pictures of the page keep up with it after a recording: the last one shows the
/// page at the size it has then.
#[test]
#[ignore = "needs Chrome"]
fn the_panel_shows_the_page_as_it_is_after_a_recording() {
    let t = open();
    let cdp = t.cdp.clone();
    let events = cdp.subscribe();
    let session = t.page.session.clone();
    let last = std::sync::Arc::new(std::sync::Mutex::new((0.0, 0.0, 0)));
    let (seen, acks) = (last.clone(), cdp.clone());
    std::thread::spawn(move || {
        while let Ok(ev) = events.recv() {
            if ev.method == "Page.screencastFrame" && ev.session.as_deref() == Some(session.as_str()) {
                let m = &ev.params["metadata"];
                let mut s = seen.lock().unwrap();
                *s = (m["deviceWidth"].as_f64().unwrap(), m["deviceHeight"].as_f64().unwrap(), s.2 + 1);
                drop(s);
                let _ = acks.call(Some(&session), "Page.screencastFrameAck", json!({ "sessionId": ev.params["sessionId"] }));
            }
        }
    });
    t.page.call("Page.bringToFront", json!({})).unwrap();
    t.page.cast(1800.0, 1200.0).unwrap();
    *t.shown.borrow_mut() = true;
    let dir = tempfile::tempdir().unwrap();
    let mut wrong = Vec::new();
    for (round, record) in [false, true, false, true].into_iter().enumerate() {
        let recorder = record.then(|| Recorder::start(&t.page, None, &[(390, 700)]).unwrap());
        t.run(json!([
            { "action": "resize", "width": 390, "height": 700 },
            { "action": "expect", "text": "Later" },
            { "action": "resize", "width": 700, "height": 500 },
            { "action": "expect", "text": "Later" },
        ])).unwrap();
        if let Some(r) = recorder {
            r.finish(&dir.path().join("run.mp4")).unwrap();
        }
        t.resize(&t.page, None).unwrap();
        std::thread::sleep(Duration::from_secs(1));
        let s = *last.lock().unwrap();
        if (s.0, s.1) != (900.0, 600.0) {
            wrong.push((round, record, s));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

/// Two sessions have a tab each, and the panel shows one at a time. The agent of the other goes on
/// with its own: that page still draws, moves and answers. (Chrome on macOS stopped it.)
#[test]
#[ignore = "needs Chrome"]
fn a_tab_the_panel_does_not_show_is_tested_as_well() {
    let mut t = open();
    let other = Browser::new(t.cdp.clone()).open_page().unwrap();
    other.call("Emulation.setDeviceMetricsOverride", json!({ "width": 900, "height": 600, "deviceScaleFactor": 1, "mobile": false })).unwrap();
    other.navigate(&t.base).unwrap();
    let show = |page: &Page, before: Option<&Page>| {
        if let Some(b) = before {
            b.call("Page.stopScreencast", json!({})).unwrap();
        }
        page.call("Page.bringToFront", json!({})).unwrap();
        page.cast(1800.0, 1200.0).unwrap();
    };
    let first = t.page.clone();
    show(&first, None);
    show(&other, Some(&first));
    show(&first, Some(&other));
    // The one that is not shown.
    t.page = other;
    let base = t.base.clone();
    for round in 0..3 {
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(t.eval("document.visibilityState"), json!("visible"), "round {round}");
        let began = Instant::now();
        t.run(json!([
            { "action": "navigate", "url": format!("{base}second") },
            { "action": "click", "target": { "role": "button", "name": "Only here" } },
            { "action": "navigate", "url": base },
            { "action": "expect", "text": "Later" },
        ])).unwrap();
        assert!(began.elapsed() < Duration::from_secs(5), "round {round}: {:?}", began.elapsed());
    }
}
