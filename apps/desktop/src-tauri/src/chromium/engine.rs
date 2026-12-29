//! The Chromium engine behind the browser panel: its tabs as CDP page targets,
//! kept per project view (keyed by the view's label, like the WebKit tabs in
//! `browser`), and what the panel needs to show and drive them.
//!
//! - One Chrome runs per browser profile and serves every project view on it
//!   (`Proc`): all local projects share one unless `browserProfile` is
//!   `project`, and an SSH project's view always has its own. It stops when the
//!   last of its views closes. Each tab opens in its own headless window, so
//!   the tabs two views show at once both draw.
//!
//! - Tab changes (URL, title, loading, popups, closes) go to the view as the same
//!   `panel://browser` events the WebKit engine sends, so the panel's chrome
//!   (tabs, address bar) works unchanged.
//! - The active tab is shown as a screencast: the newest `Page.startScreencast`
//!   frame is kept here, a small notice of it goes to the view over a Tauri
//!   channel (`browser_frames`), and the view fetches the JPEG (`browser_frame`)
//!   and draws it on a canvas; the user's mouse, wheel and keys come back as
//!   real CDP input (`browser_input`).
//! - The page's viewport is the panel body's size (`layout`), so pages lay out
//!   for the space they are shown in.
//!
//! Which engine a view uses is decided once, on its first browser call
//! (`kind`): the `browserEngine` setting, `auto` meaning Chromium when a
//! Chrome is installed and WebKit otherwise (owner decisions 1 and 3).

use super::launch::{find_chrome, profile_dir, Chromium};
use super::page::{Browser, Page};
use base64::Engine as _;
use crate::browser::{self, BrowserEvent, BrowserTabInfo};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

pub const LAUNCH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum EngineSetting {
    #[default]
    Auto,
    Chromium,
    Webkit,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Webkit,
    Chromium,
}

/// The engine a setting gives, given whether a Chrome was found.
pub fn resolve(setting: EngineSetting, chrome_found: bool) -> Kind {
    match setting {
        EngineSetting::Webkit => Kind::Webkit,
        EngineSetting::Chromium | EngineSetting::Auto if chrome_found => Kind::Chromium,
        _ => Kind::Webkit,
    }
}

/// A notice that tab `tab` has a new screencast frame; the panel fetches its JPEG with
/// `browser_frame`.
///
/// Only this small notice travels on the channel. A channel message too big to be sent inline is
/// fetched by the webview in a separate request, and the channel delivers its messages strictly in
/// order: one such fetch that fails holds back every later message, so the canvas froze on its last
/// frame while the page went on. A notice is always sent inline; a failed fetch of a frame costs
/// that frame only.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub tab: u64,
    /// Grows with every frame of the view.
    pub seq: u64,
    /// The page's size in CSS pixels the frame shows.
    pub width: f64,
    pub height: f64,
}

/// The newest screencast frame of a view.
struct Latest {
    tab: u64,
    jpeg: Arc<Vec<u8>>,
}

/// User input from the panel's canvas, in the page's CSS pixels.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum InputEvent {
    Mouse {
        /// `mousePressed`, `mouseReleased` or `mouseMoved`.
        #[serde(rename = "type")]
        ty: String,
        x: f64,
        y: f64,
        #[serde(default)]
        button: Option<String>,
        #[serde(default)]
        clicks: Option<i64>,
        /// Buttons held during a move (CDP bit mask: left 1, right 2, middle 4), for drags.
        #[serde(default)]
        buttons: Option<i64>,
        #[serde(default)]
        modifiers: Option<i64>,
    },
    Wheel {
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
        #[serde(default)]
        modifiers: Option<i64>,
    },
    Key {
        /// `keyDown` or `keyUp`.
        #[serde(rename = "type")]
        ty: String,
        key: String,
        code: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default, rename = "keyCode")]
        key_code: Option<i64>,
        #[serde(default)]
        modifiers: Option<i64>,
    },
    Text {
        text: String,
    },
    /// The user's Cmd+C (or Cmd+X with `cut`): the selection goes to the Mac's clipboard, then the
    /// page gets the chord, so its own copy and cut handling still runs.
    Copy {
        #[serde(default)]
        cut: bool,
    },
}

impl InputEvent {
    /// Whether the user meant to act on the page (a press, a key, typed or copied text), as opposed to
    /// moving the pointer or scrolling. What the page opens right after such input is the user's.
    pub fn is_intent(&self) -> bool {
        match self {
            InputEvent::Mouse { ty, .. } => ty == "mousePressed",
            InputEvent::Key { ty, .. } => ty == "keyDown",
            InputEvent::Text { .. } | InputEvent::Copy { .. } => true,
            InputEvent::Wheel { .. } => false,
        }
    }
}

const META: i64 = 4;
const ALT: i64 = 1;
const SHIFT: i64 = 8;

/// The editing command a macOS chord stands for (Cmd and Opt chords; Shift extends the selection).
/// A letter chord goes by the typed letter, as macOS does, so Cmd+Z undoes on a German layout too;
/// on a layout without Latin letters it goes by the key's place (`code`), so Cmd+A selects all with
/// a Russian layout, which reports the key `ф` for it.
pub fn editing_command(key: &str, code: &str, mods: i64) -> Option<&'static str> {
    let shift = mods & SHIFT != 0;
    if mods & META != 0 {
        let name = if key.len() == 1 && key.chars().all(|c| c.is_ascii_alphabetic()) {
            key.to_ascii_lowercase()
        } else {
            match code.strip_prefix("Key") {
                Some(letter) => letter.to_lowercase(),
                None => key.to_lowercase(),
            }
        };
        return Some(match (name.as_str(), shift) {
            ("a", _) => "selectAll",
            ("c", _) => "copy",
            ("x", _) => "cut",
            ("z", true) => "redo",
            ("z", false) => "undo",
            ("arrowleft", false) => "moveToBeginningOfLine",
            ("arrowleft", true) => "moveToBeginningOfLineAndModifySelection",
            ("arrowright", false) => "moveToEndOfLine",
            ("arrowright", true) => "moveToEndOfLineAndModifySelection",
            ("arrowup", false) => "moveToBeginningOfDocument",
            ("arrowup", true) => "moveToBeginningOfDocumentAndModifySelection",
            ("arrowdown", false) => "moveToEndOfDocument",
            ("arrowdown", true) => "moveToEndOfDocumentAndModifySelection",
            ("backspace", _) => "deleteToBeginningOfLine",
            _ => return None,
        });
    }
    if mods & ALT != 0 {
        return Some(match (key, shift) {
            ("ArrowLeft", false) => "moveWordLeft",
            ("ArrowLeft", true) => "moveWordLeftAndModifySelection",
            ("ArrowRight", false) => "moveWordRight",
            ("ArrowRight", true) => "moveWordRightAndModifySelection",
            ("Backspace", _) => "deleteWordBackward",
            _ => return None,
        });
    }
    None
}

/// The CDP calls one input event becomes: (method, params).
pub fn input_calls(ev: &InputEvent) -> Vec<(&'static str, Value)> {
    match ev {
        InputEvent::Mouse { ty, x, y, button, clicks, buttons, modifiers } => {
            let button = if ty == "mouseMoved" && button.is_none() { "none".to_string() } else { button.clone().unwrap_or_else(|| "left".into()) };
            let mut p = json!({ "type": ty, "x": x, "y": y, "button": button, "clickCount": clicks.unwrap_or(if ty == "mouseMoved" { 0 } else { 1 }), "modifiers": modifiers.unwrap_or(0) });
            if let Some(b) = buttons {
                p["buttons"] = json!(b);
            }
            vec![("Input.dispatchMouseEvent", p)]
        }
        InputEvent::Wheel { x, y, dx, dy, modifiers } => vec![(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy, "modifiers": modifiers.unwrap_or(0) }),
        )],
        InputEvent::Key { ty, key, code, text, key_code, modifiers } => {
            let mods = modifiers.unwrap_or(0);
            let text = text.clone().filter(|t| !t.is_empty() && mods & META == 0);
            let kind = match (ty.as_str(), &text) {
                ("keyDown", Some(_)) => "keyDown",
                ("keyDown", None) => "rawKeyDown",
                _ => "keyUp",
            };
            let mut p = json!({ "type": kind, "key": key, "code": code, "modifiers": mods });
            if let Some(vk) = key_code {
                p["windowsVirtualKeyCode"] = json!(vk);
                p["nativeVirtualKeyCode"] = json!(vk);
            }
            if let (Some(t), "keyDown") = (&text, kind) {
                p["text"] = json!(t);
                p["unmodifiedText"] = json!(t);
            }
            // Headless Chrome does not turn macOS editing chords into editing commands by itself.
            if kind == "rawKeyDown" {
                if let Some(c) = editing_command(key, code, mods) {
                    p["commands"] = json!([c]);
                }
            }
            vec![("Input.dispatchKeyEvent", p)]
        }
        InputEvent::Text { text } => vec![("Input.insertText", json!({ "text": text }))],
        InputEvent::Copy { cut } => {
            let (key, code, vk, command) = if *cut { ("x", "KeyX", 88, "cut") } else { ("c", "KeyC", 67, "copy") };
            vec![
                (
                    "Input.dispatchKeyEvent",
                    json!({ "type": "rawKeyDown", "key": key, "code": code, "modifiers": META, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "commands": [command] }),
                ),
                (
                    "Input.dispatchKeyEvent",
                    json!({ "type": "keyUp", "key": key, "code": code, "modifiers": META, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk }),
                ),
            ]
        }
    }
}

/// CSS width, height and device scale of the panel body.
type Viewport = (f64, f64, f64);

struct Tab {
    id: u64,
    session_id: Option<String>,
    page: Arc<Page>,
    /// Serializes metric changes for this tab without blocking layouts of other tabs.
    applied_viewport: Arc<Mutex<Option<Viewport>>>,
    /// The size the agent gave the page for a test, instead of the panel's.
    size: Option<(u32, u32)>,
    url: String,
    title: String,
    loading: bool,
    /// For a popup: the address of the page that opened it, which its empty first page belongs to.
    opener_url: Option<String>,
    /// For a popup: the tab that opened it (the user's action there counts for it too).
    opener_tab: Option<u64>,
}

#[derive(Default)]
struct ViewState {
    tabs: Vec<Tab>,
    selection: browser::SessionSelection,
    shown_session: Option<String>,
    frame_session: Option<String>,
    frame_channel_seq: u64,
    /// CSS size and device scale of the panel body.
    viewport: Option<Viewport>,
    visible: bool,
    frames: Option<Channel<Frame>>,
    /// The session the screencast runs on.
    casting: Option<String>,
    /// The page it shows has another size since it began (`Page::cast`).
    cast_outdated: bool,
    latest: Option<Latest>,
    frame_seq: u64,
    /// When the user last acted on the page from the panel (`InputEvent::is_intent`).
    last_input: Option<(u64, Instant)>,
    /// Dialogs shown to the user: tab → the dialog's number (a timeout answers only its own).
    dialogs: HashMap<u64, u64>,
    dialog_seq: u64,
    /// Tab → the context of the panel script whose select menu is open (`pick_option`).
    menus: HashMap<u64, i64>,
    /// Tab → the context of the panel script whose date, time or color picker is open (`set_picked`).
    pickers: HashMap<u64, i64>,
    /// Downloads the user started, by guid: their tab and file name.
    downloads: HashMap<String, (u64, String, Option<String>)>,
    /// Files those downloads saved, the only ones `show_download` reveals.
    saved: Vec<(PathBuf, Option<String>)>,
}

impl ViewState {
    fn find_page(&self, session_id: &Option<String>, id: Option<u64>) -> Option<(u64, Arc<Page>)> {
        let id = id.or_else(|| self.selection.active(session_id))?;
        self.tabs.iter().find(|t| t.id == id && t.session_id == *session_id).map(|t| (t.id, t.page.clone()))
    }

    fn navigation_tab(&self, session_id: &Option<String>, id: Option<u64>, new_tab: bool) -> Result<Option<(u64, Arc<Page>)>, String> {
        browser::navigation_target(id, new_tab, || self.find_page(session_id, id))
    }

    /// Keep a screencast frame (`data`: base64 JPEG) of tab `tab` as the newest, and return the
    /// notice for the panel; `None` for data that does not decode.
    fn keep_frame(&mut self, tab: u64, data: &str, width: f64, height: f64) -> Option<Frame> {
        let jpeg = base64::engine::general_purpose::STANDARD.decode(data).ok()?;
        self.frame_seq += 1;
        self.latest = Some(Latest { tab, jpeg: Arc::new(jpeg) });
        Some(Frame { tab, seq: self.frame_seq, width, height })
    }

    /// The newest frame's JPEG, if it is of tab `tab`.
    fn frame_of(&self, tab: u64) -> Option<Arc<Vec<u8>>> {
        self.latest.as_ref().filter(|l| l.tab == tab).map(|l| l.jpeg.clone())
    }
}

/// A running Chrome and the project views whose tabs run in it (see the module notes).
struct Proc {
    cdp: Arc<super::cdp::Cdp>,
    process: Mutex<Option<Chromium>>,
    /// Where this browser writes every download, under guid names, in its private profile: only the
    /// user's own move on to the Downloads folder (`deliver_download`).
    staging: PathBuf,
}

/// Which running browser a project view uses: the one of its storage (`browser_storage_key`),
/// except that an SSH project's view gets its own, because its pages' requests are routed through
/// that view's forwards.
pub fn proc_key(storage: &Path, remote_view: Option<&str>) -> String {
    match remote_view {
        Some(label) => format!("view:{label}"),
        None => format!("profile:{}", storage.display()),
    }
}

pub struct View {
    label: String,
    browser: Browser,
    /// The Chrome this view's tabs run in, shared with the other views on the same profile.
    chrome: Arc<Proc>,
    state: Mutex<ViewState>,
    /// Tab → the isolated world a picker runs in, for cancelling it.
    pickers: Mutex<HashMap<u64, i64>>,
    /// Held while the viewport and the screencast change, so two layouts never interleave.
    cast: Mutex<()>,
    /// The user's input, applied in order by one worker.
    input: Mutex<Option<std::sync::mpsc::Sender<(u64, InputEvent)>>>,
}

#[derive(Default)]
pub struct Engines {
    kinds: Mutex<HashMap<String, Kind>>,
    views: Mutex<HashMap<String, Arc<View>>>,
    /// Running browsers by `proc_key`.
    procs: Mutex<HashMap<String, Arc<Proc>>>,
    /// Serialises starting a browser and letting one go, so a view never joins one that is stopping.
    launching: Mutex<()>,
    /// Browsers being stopped, joined when the app quits so the SIGKILL fallback still runs.
    stopping: Mutex<Vec<std::thread::JoinHandle<()>>>,
}

fn tab_info(t: &Tab, active: Option<u64>) -> BrowserTabInfo {
    BrowserTabInfo { id: t.id, url: t.url.clone(), title: t.title.clone(), loading: t.loading, active: active == Some(t.id), size: t.size }
}

fn app_chrome_dirs(app: &AppHandle) -> Vec<PathBuf> {
    // Chrome for Testing, once the app downloads it, lives here.
    app.path()
        .app_data_dir()
        .map(|d| vec![d.join("chromium/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")])
        .unwrap_or_default()
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// The Chrome the app can run, if one is installed.
pub(crate) fn installed_chrome(app: &AppHandle) -> Option<PathBuf> {
    find_chrome(home().as_deref(), &app_chrome_dirs(app))
}

/// The engine of project view `label` (decided on first use, then fixed for the view).
pub fn kind(app: &AppHandle, label: &str) -> Kind {
    let engines = app.state::<Engines>();
    let mut kinds = engines.kinds.lock().unwrap();
    *kinds.entry(label.to_string()).or_insert_with(|| {
        let setting = crate::settings::load_settings(app).browser_engine;
        resolve(setting, installed_chrome(app).is_some())
    })
}

pub fn is_chromium(app: &AppHandle, label: &str) -> bool {
    kind(app, label) == Kind::Chromium
}

/// The view's running browser, if any (never starts one).
fn existing(app: &AppHandle, label: &str) -> Option<Arc<View>> {
    let v = app.state::<Engines>().views.lock().unwrap().get(label).cloned()?;
    (!v.browser.cdp.is_closed()).then_some(v)
}

/// Let `chrome` go once no project view uses it: it is forgotten and its process stopped. The stop
/// happens before any other browser may start, because a new one on the same profile would find the
/// profile still held and exit at once. `false` while another view still runs its tabs there.
fn release(engines: &Engines, chrome: &Arc<Proc>) -> bool {
    let _launch = engines.launching.lock().unwrap();
    if engines.views.lock().unwrap().values().any(|v| Arc::ptr_eq(&v.chrome, chrome)) {
        return false;
    }
    engines.procs.lock().unwrap().retain(|_, p| !Arc::ptr_eq(p, chrome));
    let process = chrome.process.lock().unwrap().take();
    if let Some(mut p) = process {
        p.stop();
    }
    // Downloads nobody took (the agent's, a page's own) go with the browser.
    let _ = std::fs::remove_dir_all(&chrome.staging);
    true
}

/// Forget a view whose browser died: its tabs close in the panel and the process is reaped.
fn drop_dead(app: &AppHandle, v: &Arc<View>) {
    let engines = app.state::<Engines>();
    {
        let mut views = engines.views.lock().unwrap();
        if views.get(&v.label).is_some_and(|cur| Arc::ptr_eq(cur, v)) {
            views.remove(&v.label);
        } else {
            return;
        }
    }
    let ids: Vec<_> = v.state.lock().unwrap().tabs.drain(..).map(|t| (t.id, t.session_id)).collect();
    for (id, scope) in ids {
        browser::emit_event(app, &v.label, &scope, BrowserEvent::Closed { id });
    }
    // On this thread: a `view` call that follows starts the next browser only once this one is gone.
    release(&engines, &v.chrome);
}

/// The view's browser, started on first use and started again when it died.
fn view(app: &AppHandle, label: &str) -> Result<Arc<View>, String> {
    let engines = app.state::<Engines>();
    let cached = engines.views.lock().unwrap().get(label).cloned();
    if let Some(v) = cached {
        if !v.browser.cdp.is_closed() {
            return Ok(v);
        }
        drop_dead(app, &v);
    }
    let _launch = engines.launching.lock().unwrap();
    if let Some(v) = existing(app, label) {
        return Ok(v);
    }
    match launch_view(app, label) {
        Ok(v) => Ok(v),
        Err(e) => {
            // No Chromium tab exists for this view: it falls back to WebKit until the user asks to
            // try Chrome again (`browser_engine_retry`), and the panel says why.
            engines.kinds.lock().unwrap().insert(label.to_string(), Kind::Webkit);
            let reason = format!("Chrome could not start: {e}");
            browser::emit_event(app, label, &None, BrowserEvent::Engine { engine: "webkit".into(), reason: Some(reason.clone()) });
            Err(format!("{reason}. This project's browser uses WebKit until you try Chrome again"))
        }
    }
}

/// Decide the view's engine again on its next browser call (the user asks to try Chrome again
/// after it could not start). Only a view without Chromium tabs has anything to decide.
pub fn forget_kind(app: &AppHandle, label: &str) {
    app.state::<Engines>().kinds.lock().unwrap().remove(label);
}

/// Start a Chrome on `storage`'s profile, ready for project views to open tabs in.
fn start_proc(app: &AppHandle, storage: &Path, remote: bool) -> Result<Arc<Proc>, String> {
    let chrome = installed_chrome(app).ok_or("No Chrome is installed")?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let profile = profile_dir(&data, storage);
    let (process, cdp) = Chromium::launch(&chrome, &profile, true, LAUNCH_TIMEOUT)?;
    // The startup tab is not one of ours.
    if let Ok(t) = cdp.call(None, "Target.getTargets", json!({})) {
        for info in t.get("targetInfos").and_then(|x| x.as_array()).into_iter().flatten() {
            if info.get("type").and_then(|x| x.as_str()) == Some("page") {
                let _ = cdp.call(None, "Target.closeTarget", json!({ "targetId": info.get("targetId") }));
            }
        }
    }
    cdp.call(None, "Target.setDiscoverTargets", json!({ "discover": true }))?;
    if remote {
        // Attach before navigation, including a popup's first request. The app's
        // existing driver session still owns each tab and its input / screencast.
        cdp.call(None, "Target.setAutoAttach", json!({
            "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true,
            "filter": [{"type":"page","exclude":false},{"exclude":true}]
        }))?;
    }
    // Every download is written under its guid into a folder of the private profile, and only one the
    // user's own action started is moved on to the Downloads folder (`on_event`). Cancelling the rest
    // would come too late for a small file, and a popup's download may come before the popup is a
    // tab: anything not claimed simply never leaves this folder, which goes with the browser.
    let staging = profile.join("keryx-downloads");
    let _ = std::fs::remove_dir_all(&staging);
    let created = std::fs::create_dir_all(&staging).is_ok();
    // As the file system names it: the browser reports its files under the path it was given, and
    // `on_event` checks them against this one.
    let staging = std::fs::canonicalize(&staging).unwrap_or(staging);
    let behavior = if created {
        json!({ "behavior": "allowAndName", "downloadPath": &staging, "eventsEnabled": true })
    } else {
        json!({ "behavior": "deny" })
    };
    let _ = cdp.call(None, "Browser.setDownloadBehavior", behavior);
    Ok(Arc::new(Proc { cdp, process: Mutex::new(Some(process)), staging }))
}

fn launch_view(app: &AppHandle, label: &str) -> Result<Arc<View>, String> {
    let engines = app.state::<Engines>();
    let storage = browser::browser_storage_key(app, label).ok_or("This project has no folder registered for the browser")?;
    let remote = browser::is_remote_view(app, label);
    let key = proc_key(&storage, remote.then_some(label));
    let running = engines.procs.lock().unwrap().get(&key).filter(|p| !p.cdp.is_closed()).cloned();
    let chrome = match running {
        Some(p) => p,
        None => {
            let p = start_proc(app, &storage, remote)?;
            // A dead one under the same key is reaped when its last view lets it go.
            engines.procs.lock().unwrap().insert(key, p.clone());
            p
        }
    };
    let events = chrome.cdp.subscribe();
    let (input_tx, input_rx) = std::sync::mpsc::channel::<(u64, InputEvent)>();
    let v = Arc::new(View {
        label: label.to_string(),
        browser: Browser::new(chrome.cdp.clone()),
        chrome,
        state: Mutex::default(),
        pickers: Mutex::default(),
        cast: Mutex::default(),
        input: Mutex::new(Some(input_tx)),
    });
    engines.views.lock().unwrap().insert(label.to_string(), v.clone());
    let app2 = app.clone();
    let weak = Arc::downgrade(&v);
    std::thread::Builder::new()
        .name("chromium-view-events".into())
        .spawn(move || {
            while let Ok(ev) = events.recv() {
                let Some(v) = weak.upgrade() else { return };
                on_event(&app2, &v, &ev.method, ev.session.as_deref(), &ev.params);
            }
            // The connection ended: the browser died or was stopped.
            if let Some(v) = weak.upgrade() {
                drop_dead(&app2, &v);
            }
        })
        .map_err(|e| e.to_string())?;
    let weak = Arc::downgrade(&v);
    std::thread::Builder::new()
        .name("chromium-view-input".into())
        .spawn(move || {
            while let Ok((id, ev)) = input_rx.recv() {
                let Some(v) = weak.upgrade() else { return };
                let page = v.state.lock().unwrap().tabs.iter().find(|t| t.id == id).map(|t| t.page.clone());
                if let Some(page) = page {
                    // Read before the chord reaches the page: a cut removes the selection.
                    if matches!(ev, InputEvent::Copy { .. }) {
                        if let Ok(text) = page.selection_text() {
                            if !text.is_empty() {
                                let _ = to_clipboard(&text);
                            }
                        }
                    }
                    for (method, params) in input_calls(&ev) {
                        let _ = page.call(method, params);
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(v)
}

fn emit_tab(app: &AppHandle, v: &View, id: u64) {
    let info = {
        let s = v.state.lock().unwrap();
        s.tabs.iter().find(|t| t.id == id).map(|t| (tab_info(t, s.selection.active(&t.session_id)), t.session_id.clone()))
    };
    if let Some((tab, scope)) = info {
        browser::emit_event(app, &v.label, &scope, BrowserEvent::Tab { tab });
    }
}

fn tab_scope(v: &View, id: u64) -> Option<Option<String>> {
    v.state.lock().unwrap().tabs.iter().find(|t| t.id == id).map(|t| t.session_id.clone())
}

fn emit_for_tab(app: &AppHandle, v: &View, id: u64, event: BrowserEvent) {
    if let Some(scope) = tab_scope(v, id) {
        browser::emit_event(app, &v.label, &scope, event);
    }
}

fn on_event(app: &AppHandle, v: &Arc<View>, method: &str, session: Option<&str>, p: &Value) {
    let target_of = |p: &Value| p.get("targetInfo").and_then(|t| t.get("targetId")).and_then(|t| t.as_str()).map(String::from);
    match method {
        "Target.attachedToTarget" if p.get("waitingForDebugger").and_then(Value::as_bool) == Some(true) => {
            let Some(id) = p.get("sessionId").and_then(Value::as_str) else { return };
            let patterns = ["*://localhost*", "*://*.localhost*", "*://127.*", "*://0.0.0.0*", "*://[::1]*", "*://[::]*"]
                .map(|url| json!({ "urlPattern": url }));
            if v.browser.cdp.call(Some(id), "Fetch.enable", json!({ "patterns": patterns })).is_ok() {
                let _ = v.browser.cdp.call(Some(id), "Runtime.runIfWaitingForDebugger", json!({}));
            }
        }
        "Fetch.requestPaused" => {
            let (Some(session), Some(id)) = (session, p.get("requestId")) else { return };
            let raw = p.pointer("/request/url").and_then(Value::as_str).unwrap_or("");
            match browser::remote_request_url(app, &v.label, raw) {
                Some(url) => {
                    let mut args = json!({ "requestId": id });
                    if url != raw { args["url"] = Value::String(url); }
                    let _ = v.browser.cdp.call(Some(session), "Fetch.continueRequest", args);
                }
                None => {
                    let _ = v.browser.cdp.call(Some(session), "Fetch.failRequest", json!({ "requestId": id, "errorReason": "BlockedByClient" }));
                }
            }
        }
        "Target.targetInfoChanged" => {
            let Some(target) = target_of(p) else { return };
            let info = p.get("targetInfo").cloned().unwrap_or(Value::Null);
            let id = {
                let mut s = v.state.lock().unwrap();
                s.tabs.iter_mut().find(|t| t.page.target_id == target).map(|t| {
                    t.url = info.get("url").and_then(|u| u.as_str()).unwrap_or("").to_string();
                    t.title = info.get("title").and_then(|u| u.as_str()).unwrap_or("").to_string();
                    t.id
                })
            };
            if let Some(id) = id {
                emit_tab(app, v, id);
            }
        }
        "Target.targetCreated" => {
            // A popup or `target=_blank` from one of our tabs becomes a tab of its own.
            let info = p.get("targetInfo").cloned().unwrap_or(Value::Null);
            let opener = info.get("openerId").and_then(|o| o.as_str()).unwrap_or("");
            if opener.is_empty() || info.get("type").and_then(Value::as_str) != Some("page") { return; }
            let opener_tab = v.state.lock().unwrap().tabs.iter().find(|t| t.page.target_id == opener)
                .map(|t| (t.id, t.page.clone(), t.session_id.clone()));
            if let (Some(target), Some((id, opener_page, scope))) = (target_of(p), opener_tab) {
                let opener_url = Some(opener_page.url());
                let (app, v) = (app.clone(), v.clone());
                std::thread::spawn(move || {
                    if let Ok(page) = Page::attach(v.browser.cdp.clone(), target) {
                        let _ = adopt(&app, &v, page, scope, Some((id, opener_url)));
                    }
                });
            }
        }
        "Target.targetDestroyed" => {
            let Some(target) = p.get("targetId").and_then(|t| t.as_str()) else { return };
            let gone = {
                let mut s = v.state.lock().unwrap();
                let pos = s.tabs.iter().position(|t| t.page.target_id == target);
                pos.map(|i| {
                    let t = s.tabs.remove(i);
                    let mut next = None;
                    if s.selection.active(&t.session_id) == Some(t.id) {
                        next = s.tabs.iter().rfind(|x| x.session_id == t.session_id).map(|x| x.id);
                        s.selection.set(&t.session_id, next);
                    }
                    (t.id, t.session_id, next)
                })
            };
            if let Some((id, scope, next)) = gone {
                browser::emit_event(app, &v.label, &scope, BrowserEvent::Closed { id });
                if let Some(next) = next { emit_tab(app, v, next); }
                refresh_screencast(v);
            }
        }
        "Page.frameStartedLoading" | "Page.frameStoppedLoading" => {
            let loading = method == "Page.frameStartedLoading";
            let frame = p.get("frameId").and_then(|f| f.as_str()).unwrap_or("");
            let id = {
                let mut s = v.state.lock().unwrap();
                s.tabs.iter_mut().find(|t| Some(t.page.session.as_str()) == session && t.page.target_id == frame).map(|t| {
                    t.loading = loading;
                    t.id
                })
            };
            if let Some(id) = id {
                emit_tab(app, v, id);
            }
        }
        "Page.screencastFrame" => {
            let ack = p.get("sessionId").cloned().unwrap_or(Value::Null);
            let Some(session) = session else { return };
            let ours = {
                let mut s = v.state.lock().unwrap();
                let tab = s.tabs.iter().find(|t| t.page.session == session).map(|t| t.id);
                if let (true, Some(tab)) = (s.casting.as_deref() == Some(session) && s.visible && s.frame_session == s.shown_session && tab == s.selection.active(&s.shown_session), tab) {
                    let meta = p.get("metadata").cloned().unwrap_or(Value::Null);
                    let data = p.get("data").and_then(|d| d.as_str()).unwrap_or("");
                    let width = meta.get("deviceWidth").and_then(|w| w.as_f64()).unwrap_or(0.0);
                    let height = meta.get("deviceHeight").and_then(|h| h.as_f64()).unwrap_or(0.0);
                    if let Some(notice) = s.keep_frame(tab, data, width, height) {
                        if let Some(ch) = &s.frames {
                            let _ = ch.send(notice);
                        }
                    }
                }
                tab.is_some()
            };
            // Another view's tab in the same browser: that view acknowledges its own frames.
            if !ours {
                return;
            }
            // Acknowledged once handed to the panel: the browser sends the next frame only then.
            let _ = v.browser.cdp.call_within(Some(session), "Page.screencastFrameAck", json!({ "sessionId": ack }), Duration::from_secs(5));
        }
        "Page.javascriptDialogOpening" => {
            let Some((id, page)) = own_tab(v, session) else { return };
            let kind = p.get("type").and_then(Value::as_str).unwrap_or("alert").to_string();
            let answer = page.dialog_answer();
            if kind == "beforeunload" || answer.is_some() || !user_recent(v, id, DIALOG_WINDOW) {
                // Leaving a page is allowed; a dialog the agent's action opened gets the agent's
                // answer, or is dismissed (the page logs it for the agent).
                let reply = super::page::dialog_reply(p, answer.as_ref());
                std::thread::spawn(move || {
                    let _ = page.call_within("Page.handleJavaScriptDialog", reply, Duration::from_secs(5));
                });
                return;
            }
            let seq = {
                let mut s = v.state.lock().unwrap();
                s.dialog_seq += 1;
                let seq = s.dialog_seq;
                s.dialogs.insert(id, seq);
                seq
            };
            let text = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("").chars().take(4000).collect::<String>();
            emit_for_tab(app, v, id, BrowserEvent::Dialog { id, dialog: kind, message: text("message"), default_prompt: text("defaultPrompt") });
            // An unanswered dialog would hold the page (and every call to it) for good.
            let (app, v) = (app.clone(), v.clone());
            std::thread::spawn(move || {
                std::thread::sleep(DIALOG_WAIT);
                let still_open = {
                    let mut s = v.state.lock().unwrap();
                    let mine = s.dialogs.get(&id) == Some(&seq);
                    if mine {
                        s.dialogs.remove(&id);
                    }
                    mine
                };
                if still_open {
                    let _ = page.call_within("Page.handleJavaScriptDialog", json!({ "accept": false }), Duration::from_secs(5));
                    emit_for_tab(&app, &v, id, BrowserEvent::DialogClosed { id });
                }
            });
        }
        "Page.javascriptDialogClosed" => {
            let Some((id, _)) = own_tab(v, session) else { return };
            v.state.lock().unwrap().dialogs.remove(&id);
            emit_for_tab(app, v, id, BrowserEvent::DialogClosed { id });
        }
        "Page.fileChooserOpened" => {
            let Some((id, page)) = own_tab(v, session) else { return };
            // Only the user's own click picks files; the agent hands over its own (`Page::upload`), and a
            // chooser any other click of its opened stays unanswered.
            if page.is_uploading() || !user_recent(v, id, MENU_WINDOW) {
                return;
            }
            let Some(node) = p.get("backendNodeId").and_then(Value::as_i64) else { return };
            let multiple = p.get("mode").and_then(Value::as_str) == Some("selectMultiple");
            let (app, v) = (app.clone(), v.clone());
            std::thread::spawn(move || {
                let files = choose_files(&app, multiple);
                // What the page does with the files (an alert, say) answers the user, however long
                // they spent in the picker.
                v.state.lock().unwrap().last_input = Some((id, Instant::now()));
                if !files.is_empty() {
                    let _ = page.call("DOM.setFileInputFiles", json!({ "files": files, "backendNodeId": node }));
                }
            });
        }
        "Runtime.bindingCalled" if p.get("name").and_then(Value::as_str) == Some(super::page::UI_BINDING) => {
            let Some((id, _)) = own_tab(v, session) else { return };
            let Some(message) = p.get("payload").and_then(Value::as_str).and_then(|t| serde_json::from_str::<Value>(t).ok()) else { return };
            match message.get("kind").and_then(Value::as_str) {
                Some("cursor") => {
                    let cursor = cursor_keyword(message.get("cursor").and_then(Value::as_str).unwrap_or("")).to_string();
                    emit_for_tab(app, v, id, BrowserEvent::Cursor { id, cursor });
                }
                // A select the agent's click opened gets no menu: the agent does not read the panel.
                Some("select") if user_recent(v, id, MENU_WINDOW) => {
                    let Some(context) = p.get("executionContextId").and_then(Value::as_i64) else { return };
                    let options: Vec<browser::SelectOption> =
                        message.get("options").cloned().and_then(|o| serde_json::from_value(o).ok()).unwrap_or_default();
                    let options = options.into_iter().take(MAX_OPTIONS).map(clean_option).collect();
                    let selected = message.get("selected").and_then(Value::as_i64).unwrap_or(-1);
                    v.state.lock().unwrap().menus.insert(id, context);
                    emit_for_tab(app, v, id, BrowserEvent::Select { id, options, selected });
                }
                Some("picker") if user_recent(v, id, MENU_WINDOW) => {
                    let Some(context) = p.get("executionContextId").and_then(Value::as_i64) else { return };
                    let text = |k: &str| message.get(k).and_then(Value::as_str).unwrap_or("").chars().take(64).collect::<String>();
                    let Some(input) = picker_type(&text("type")) else { return };
                    v.state.lock().unwrap().pickers.insert(id, context);
                    emit_for_tab(
                        app,
                        v,
                        id,
                        BrowserEvent::Picker { id, input: input.into(), value: text("value"), min: text("min"), max: text("max"), step: text("step") },
                    );
                }
                Some("contextmenu") if user_recent(v, id, MENU_WINDOW) => {
                    let link = context_link(message.get("link").and_then(Value::as_str));
                    let flag = |k: &str| message.get(k).and_then(Value::as_bool).unwrap_or(false);
                    emit_for_tab(app, v, id, BrowserEvent::ContextMenu { id, link, selection: flag("selection"), editable: flag("editable") });
                }
                _ => {}
            }
        }
        // Reported on the session of the tab, also for a download from a frame in it.
        "Page.downloadWillBegin" => {
            let Some((id, _)) = own_tab(v, session) else { return };
            let Some(guid) = p.get("guid").and_then(Value::as_str).map(String::from) else { return };
            if !user_recent(v, id, DIALOG_WINDOW) {
                // Only the user's own action saves a file. A download the agent's action (or the page
                // on its own) started is stopped where it still can be, and otherwise never leaves the
                // staging folder, since no view claims it.
                let cdp = v.browser.cdp.clone();
                std::thread::spawn(move || {
                    let _ = cdp.call(None, "Browser.cancelDownload", json!({ "guid": guid }));
                });
                return;
            }
            let file: String = p.get("suggestedFilename").and_then(Value::as_str).unwrap_or("download").chars().take(200).collect();
            let Some(scope) = tab_scope(v, id) else { return };
            v.state.lock().unwrap().downloads.insert(guid, (id, file.clone(), scope.clone()));
            browser::emit_event(app, &v.label, &scope, BrowserEvent::Download { id, file, state: "started".into(), path: None });
        }
        // Browser-wide, with the saved file's path: each view answers only for its own downloads.
        "Browser.downloadProgress" => {
            let state = p.get("state").and_then(Value::as_str).unwrap_or("");
            if state != "completed" && state != "canceled" {
                return;
            }
            let Some(guid) = p.get("guid").and_then(Value::as_str) else { return };
            let mine = v.state.lock().unwrap().downloads.remove(guid);
            let Some((id, file, scope)) = mine else { return };
            // The staged file, which must be in this browser's staging folder.
            let staged = p.get("filePath").and_then(Value::as_str).map(PathBuf::from).filter(|f| f.starts_with(&v.chrome.staging));
            let saved = match (state, staged) {
                ("completed", Some(staged)) => deliver_download(app, &staged, &file).ok(),
                _ => None,
            };
            if let Some(path) = &saved {
                let mut s = v.state.lock().unwrap();
                s.saved.push((path.clone(), scope.clone()));
                if s.saved.len() > MAX_SAVED {
                    let extra = s.saved.len() - MAX_SAVED;
                    s.saved = s.saved.split_off(extra);
                }
            }
            // A download that could not be moved into Downloads is reported as stopped.
            let state = if saved.is_some() { "completed" } else { "canceled" };
            let path = saved.map(|p| p.to_string_lossy().into_owned());
            browser::emit_event(app, &v.label, &scope, BrowserEvent::Download { id, file, state: state.to_string(), path });
        }
        _ => {}
    }
}

/// How recent the user's own input must be for a dialog the page opens to be theirs to answer.
const DIALOG_WINDOW: Duration = Duration::from_secs(10);
/// How recent it must be for a select menu or a file chooser (they open on the click itself).
const MENU_WINDOW: Duration = Duration::from_secs(3);
/// How long a dialog shown to the user waits for an answer before it is dismissed.
const DIALOG_WAIT: Duration = Duration::from_secs(120);
const MAX_OPTIONS: usize = 500;
/// How many downloaded files the panel can still show in the Finder.
const MAX_SAVED: usize = 100;

/// The input types the panel draws a picker for.
pub fn picker_type(t: &str) -> Option<&'static str> {
    ["date", "datetime-local", "month", "week", "time", "color"].into_iter().find(|k| *k == t)
}

/// A link the context menu may offer: an http(s) address of sane length, nothing else.
pub fn context_link(raw: Option<&str>) -> Option<String> {
    let link = raw?.trim();
    let web = link.starts_with("http://") || link.starts_with("https://");
    (web && link.len() <= 2000).then(|| link.to_string())
}

/// Whether the user acted from the panel within `within` on tab `tab`, or on the tab that opened it
/// (a popup their click opened).
fn user_recent(v: &View, tab: u64, within: Duration) -> bool {
    let s = v.state.lock().unwrap();
    let Some((acted_on, at)) = s.last_input else { return false };
    at.elapsed() <= within && (acted_on == tab || s.tabs.iter().any(|t| t.id == tab && t.opener_tab == Some(acted_on)))
}

/// A file name for a download: the page's suggestion without any folder part, never hidden or empty.
pub fn download_name(suggested: &str) -> String {
    let base = suggested.rsplit(['/', '\\']).next().unwrap_or("").trim().trim_start_matches('.');
    let name: String = base.chars().filter(|c| !c.is_control() && *c != ':').take(200).collect();
    if name.trim().is_empty() {
        "download".into()
    } else {
        name
    }
}

/// `name` in `dir`, or `name (1)`, `name (2)`… before its extension when it is taken.
pub fn unique_in(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    (1..10_000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(first)
}

/// Move a staged download into the Downloads folder under the page's name for it.
fn deliver_download(app: &AppHandle, staged: &Path, file: &str) -> Result<PathBuf, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let dest = unique_in(&dir, &download_name(file));
    if std::fs::rename(staged, &dest).is_err() {
        // Another volume: copy, then drop the staged file.
        std::fs::copy(staged, &dest).map_err(|e| format!("Could not save the download: {e}"))?;
        let _ = std::fs::remove_file(staged);
    }
    Ok(dest)
}

/// The view's tab whose CDP session is `session`.
fn own_tab(v: &View, session: Option<&str>) -> Option<(u64, Arc<Page>)> {
    let session = session?;
    v.state.lock().unwrap().tabs.iter().find(|t| t.page.session == session).map(|t| (t.id, t.page.clone()))
}

/// The cursors the panel shows as the page asks; anything else (an image, an unknown value) is the
/// default arrow.
const CURSORS: &[&str] = &[
    "default", "pointer", "text", "vertical-text", "move", "grab", "grabbing", "not-allowed", "no-drop", "wait", "progress", "help",
    "crosshair", "cell", "copy", "alias", "context-menu", "all-scroll", "zoom-in", "zoom-out", "col-resize", "row-resize", "ew-resize",
    "ns-resize", "nesw-resize", "nwse-resize", "n-resize", "s-resize", "e-resize", "w-resize", "ne-resize", "nw-resize", "se-resize",
    "sw-resize", "none",
];

pub fn cursor_keyword(css: &str) -> &'static str {
    let wanted = css.rsplit(',').next().unwrap_or("").trim().to_ascii_lowercase();
    CURSORS.iter().copied().find(|c| *c == wanted).unwrap_or("default")
}

/// An option as the panel shows it: page text trimmed to a sane length.
fn clean_option(o: browser::SelectOption) -> browser::SelectOption {
    browser::SelectOption { label: o.label.chars().take(200).collect(), disabled: o.disabled, group: o.group.chars().take(100).collect() }
}

/// Put `text` on the Mac's clipboard (headless Chrome keeps a clipboard of its own).
fn to_clipboard(text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut child = std::process::Command::new("/usr/bin/pbcopy")
        // A GUI app may have no locale set, and pbcopy would then mangle non-ASCII text.
        .env("LANG", "en_US.UTF-8")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not copy: {e}"))?;
    // The pipe closes at the end of this match, so pbcopy sees the end of the text before the wait.
    let wrote = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(text.as_bytes()),
        None => Ok(()),
    };
    let status = child.wait().map_err(|e| format!("Could not copy: {e}"))?;
    wrote.map_err(|e| format!("Could not copy: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not copy: pbcopy failed".into())
    }
}

/// The files the user picks for a page's file input in the system's open panel (none when they cancel).
fn choose_files(app: &AppHandle, multiple: bool) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = app.dialog().file().set_title("Choose files for the page");
    let picked: Vec<String> = if multiple {
        dialog.blocking_pick_files().unwrap_or_default().into_iter().map(|f| f.to_string()).collect()
    } else {
        dialog.blocking_pick_file().map(|f| f.to_string()).into_iter().collect()
    };
    picked.into_iter().filter(|f| !f.is_empty()).collect()
}

/// The viewport a tab's page gets: the panel's, or the size the agent gave it.
fn page_viewport(panel: Option<Viewport>, size: Option<(u32, u32)>) -> Option<Viewport> {
    match size {
        Some((w, h)) => Some((f64::from(w), f64::from(h), panel.map_or(2.0, |p| p.2))),
        None => panel,
    }
}

/// Give tab `id` a page size of its own, or (`None`) the panel's again. The panel shows such a page
/// whole, scaled to fit.
pub(crate) fn resize(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, size: Option<(u32, u32)>) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    {
        let mut s = v.state.lock().unwrap();
        let tab = s.tabs.iter_mut().find(|t| t.id == id && t.session_id == *session_id).ok_or("The tab is gone")?;
        tab.size = size;
    }
    update_tab_viewport(&v, id);
    refresh_screencast(&v);
    let (page, panel) = {
        let s = v.state.lock().unwrap();
        (s.tabs.iter().find(|t| t.id == id).map(|t| t.page.clone()), s.viewport)
    };
    // A panel that was never shown has no size to go back to: the browser's own.
    if let (None, None, Some(page)) = (size, panel, page) {
        page.call("Emulation.clearDeviceMetricsOverride", json!({}))?;
    }
    emit_tab(app, &v, id);
    Ok(())
}

/// The size the agent gave tab `id`, if any.
pub(crate) fn size_of(app: &AppHandle, label: &str, id: u64) -> Option<(u32, u32)> {
    existing(app, label)?.state.lock().unwrap().tabs.iter().find(|t| t.id == id)?.size
}

/// Update one tab to the latest panel size, if its metrics are out of date.
fn update_tab_viewport(v: &View, id: u64) {
    let (page, applied) = {
        let s = v.state.lock().unwrap();
        let Some(tab) = s.tabs.iter().find(|t| t.id == id) else { return };
        (tab.page.clone(), tab.applied_viewport.clone())
    };
    let mut applied = applied.lock().unwrap();
    // Read after acquiring the tab lock: an older request must not overwrite a newer size.
    let (viewport, size) = {
        let s = v.state.lock().unwrap();
        (s.viewport, s.tabs.iter().find(|t| t.id == id).and_then(|t| t.size))
    };
    let Some((w, h, scale)) = page_viewport(viewport, size) else { return };
    if *applied == Some((w, h, scale)) { return; }
    let result = page.call_within(
        "Emulation.setDeviceMetricsOverride",
        json!({ "width": w.round() as i64, "height": h.round() as i64, "deviceScaleFactor": scale, "mobile": false }),
        Duration::from_secs(5),
    );
    // Keep the last usable viewport if Chrome cannot resize now (for example, a page dialog
    // blocks it). Do not cache the failed size so the next refresh can retry.
    if result.is_ok() {
        *applied = Some((w, h, scale));
        let mut s = v.state.lock().unwrap();
        s.cast_outdated |= s.casting.as_deref() == Some(page.session.as_str());
    }
}

/// Call after a scoped lookup and before operations that depend on page geometry.
pub(crate) fn prepare_page(app: &AppHandle, label: &str, id: u64) {
    if let Some(v) = existing(app, label) {
        update_tab_viewport(&v, id);
    }
}

/// Run the screencast on the active tab while the panel shows it and has a canvas attached.
fn refresh_screencast(v: &View) {
    let _cast = v.cast.lock().unwrap();
    refresh_screencast_locked(v);
}

fn refresh_screencast_locked(v: &View) {
    let (shown, want, current, viewport) = {
        let s = v.state.lock().unwrap();
        let shown = s.visible.then(|| s.selection.active(&s.shown_session)).flatten();
        let want = shown.filter(|_| s.frames.is_some() && s.frame_session == s.shown_session)
            .and_then(|id| s.tabs.iter().find(|t| t.id == id)).map(|t| t.page.clone());
        (shown, want, s.casting.clone(), s.viewport)
    };
    if let Some(id) = shown {
        update_tab_viewport(v, id);
    }
    let want_session = want.as_ref().map(|p| p.session.clone());
    let outdated = {
        let mut s = v.state.lock().unwrap();
        s.casting = want_session.clone();
        std::mem::take(&mut s.cast_outdated)
    };
    let same = want_session == current;
    if same && !outdated {
        return;
    }
    if let Some(old) = current.filter(|_| !same) {
        let _ = v.browser.cdp.call_within(Some(&old), "Page.stopScreencast", json!({}), Duration::from_secs(5));
    }
    if let Some(page) = want {
        let (w, h, scale) = viewport.unwrap_or((1280.0, 800.0, 2.0));
        // Chrome does not produce frames for a background tab just because
        // the panel requested its screencast.
        if !same {
            let _ = page.call("Page.bringToFront", json!({}));
        }
        if page.cast(w * scale, h * scale).is_err() {
            v.state.lock().unwrap().casting = None;
        }
    }
}

/// Add an attached page as the view's new active tab.
fn adopt(app: &AppHandle, v: &Arc<View>, page: Arc<Page>, session_id: Option<String>, opener: Option<(u64, Option<String>)>) -> Result<BrowserTabInfo, String> {
    let (opener_tab, opener_url) = opener.map_or((None, None), |(id, url)| (Some(id), url));
    let id = browser::next_tab_id(app);
    let (url, title) = page.url_and_title();
    let ui_page = page.clone();
    {
        // Under the views lock: a view that is closing meanwhile (`close_view`) either drains this
        // tab with its others or is gone already, and then the tab is not left in a shared browser.
        let engines = app.state::<Engines>();
        let views = engines.views.lock().unwrap();
        if !views.get(&v.label).is_some_and(|cur| Arc::ptr_eq(cur, v)) {
            drop(views);
            page.close();
            return Err("This project's browser closed".into());
        }
        let mut s = v.state.lock().unwrap();
        s.tabs.push(Tab {
            id, page, url, title, loading: false, opener_url, opener_tab, session_id: session_id.clone(),
            applied_viewport: Default::default(), size: None,
        });
        s.selection.set(&session_id, Some(id));
    }
    update_tab_viewport(v, id);
    // Once the tab is the view's, so its dialogs (no longer answered by the page) reach `on_event`.
    let _ = ui_page.enable_panel_ui();
    refresh_screencast(v);
    emit_tab(app, v, id);
    if opener_tab.is_some() {
        browser::emit_event(app, &v.label, &session_id, BrowserEvent::Show { id });
    }
    let s = v.state.lock().unwrap();
    s.tabs.iter().find(|t| t.id == id).map(|t| tab_info(t, s.selection.active(&session_id))).ok_or_else(|| "Browser tab closed while opening".into())
}

/// The CDP connection of the view's browser (started if needed), for browser-wide calls.
pub fn browser_cdp(app: &AppHandle, label: &str) -> Result<Arc<super::cdp::Cdp>, String> {
    Ok(view(app, label)?.browser.cdp.clone())
}

/// The CDP connection of the view's browser if it runs (never starts one).
pub fn running_cdp(app: &AppHandle, label: &str) -> Option<Arc<super::cdp::Cdp>> {
    existing(app, label).map(|v| v.browser.cdp.clone())
}

/// Open a tab of session `session_id` on `url` (already normalised and allowed).
pub(crate) fn open_tab_for(app: &AppHandle, label: &str, url: &str, session_id: Option<String>) -> Result<BrowserTabInfo, String> {
    let v = view(app, label)?;
    let page = v.browser.open_page()?;
    let info = adopt(app, &v, page.clone(), session_id.clone(), None)?;
    if let Err(e) = page.navigate(url) {
        // No blank tab is left behind.
        page.close();
        return Err(e);
    }
    let (u, t) = page.url_and_title();
    {
        let mut s = v.state.lock().unwrap();
        if let Some(tab) = s.tabs.iter_mut().find(|x| x.id == info.id) {
            tab.url = u;
            tab.title = t;
        }
    }
    emit_tab(app, &v, info.id);
    Ok(list_for(app, label, &session_id).into_iter().find(|x| x.id == info.id).unwrap_or(info))
}

/// The address consent judges for tab `id`, read from the browser: the tab's own, except that a
/// popup still on its empty first page counts as its opener's.
pub fn consent_url(app: &AppHandle, label: &str, id: u64) -> String {
    let Ok(v) = view(app, label) else { return String::new() };
    let (page, opener) = {
        let s = v.state.lock().unwrap();
        match s.tabs.iter().find(|t| t.id == id) {
            Some(t) => (t.page.clone(), t.opener_url.clone()),
            None => return String::new(),
        }
    };
    let url = page.url();
    match opener {
        Some(o) if url.is_empty() || url == "about:blank" => o,
        _ => url,
    }
}

/// The page of session `session_id`'s tab `id` (or its active tab).
pub(crate) fn page_for(app: &AppHandle, label: &str, session_id: &Option<String>, id: Option<u64>) -> Result<(u64, Arc<Page>), String> {
    let v = view(app, label)?;
    let s = v.state.lock().unwrap();
    s.find_page(session_id, id).ok_or_else(|| match id {
        Some(id) => format!("No browser tab {id} in this session"),
        None => "No browser tab is open; call browser_navigate first".into(),
    })
}

pub(crate) fn navigation_tab(app: &AppHandle, label: &str, session_id: &Option<String>, id: Option<u64>, new_tab: bool) -> Result<Option<(u64, Arc<Page>)>, String> {
    match existing(app, label) {
        Some(v) => v.state.lock().unwrap().navigation_tab(session_id, id, new_tab),
        // A failed lookup should not start a browser just to learn that there are no tabs.
        None => browser::navigation_target(id, new_tab, || None),
    }
}

pub(crate) fn has_tabs(app: &AppHandle, label: &str) -> bool {
    existing(app, label).is_some_and(|v| !v.state.lock().unwrap().tabs.is_empty())
}

pub(crate) fn list_for(app: &AppHandle, label: &str, session_id: &Option<String>) -> Vec<BrowserTabInfo> {
    let Some(v) = app.state::<Engines>().views.lock().unwrap().get(label).cloned() else { return Vec::new() };
    let s = v.state.lock().unwrap();
    s.tabs.iter().filter(|t| t.session_id == *session_id).map(|t| tab_info(t, s.selection.active(session_id))).collect()
}

pub(crate) fn select(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64) -> Result<(), String> {
    let v = view(app, label)?;
    {
        let mut s = v.state.lock().unwrap();
        if !s.tabs.iter().any(|t| t.id == id && t.session_id == *session_id) {
            return Err(format!("No browser tab {id} in this project"));
        }
        s.selection.set(session_id, Some(id));
    }
    refresh_screencast(&v);
    Ok(())
}

/// Show the panel on tab `id` (the agent acted on it).
pub fn reveal(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64) {
    if select(app, label, session_id, id).is_ok() {
        browser::emit_event(app, label, session_id, BrowserEvent::Show { id });
    }
}

pub(crate) fn close_tab(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64) -> Result<(), String> {
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    // `Target.targetDestroyed` removes it and tells the view.
    page.close();
    Ok(())
}

pub(crate) fn go(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, action: &str) -> Result<(), String> {
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    prepare_page(app, label, id);
    match action {
        "back" => page.history(-1).map(|_| ()),
        "forward" => page.history(1).map(|_| ()),
        "reload" => page.reload(),
        other => Err(format!("Unknown browser action {other}")),
    }
}

/// Apply the panel body's latest size, scale and visibility (read from the panel's layout state, so
/// layouts that arrive out of order still end on the newest). Only the displayed tab resizes now.
pub fn layout(app: &AppHandle, label: &str) {
    let Some(v) = existing(app, label) else { return };
    let _cast = v.cast.lock().unwrap();
    let browser::PanelLayout { bounds, scale, session_id, .. } = browser::panel_layout(app, label);
    apply_panel_layout_locked(&v, bounds, scale, session_id);
}

fn apply_panel_layout_locked(v: &View, bounds: Option<browser::Bounds>, scale: f64, session_id: Option<String>) {
    let restart = {
        let mut s = v.state.lock().unwrap();
        s.visible = bounds.is_some();
        s.shown_session = session_id;
        let next = bounds.map(|b| (b.width.round(), b.height.round(), scale.clamp(1.0, 3.0)));
        if next.is_some() && next != s.viewport {
            s.viewport = next;
            // Restart the screencast at the new size.
            s.casting.take()
        } else {
            None
        }
    };
    if let Some(old) = restart {
        let _ = v.browser.cdp.call_within(Some(&old), "Page.stopScreencast", json!({}), Duration::from_secs(5));
    }
    refresh_screencast_locked(v);
}

/// The view's canvas wants frames on `channel` (replacing any earlier one).
pub(crate) fn attach_frames(app: &AppHandle, label: &str, session_id: Option<String>, seq: u64, channel: Channel<Frame>) -> Result<(), String> {
    let v = view(app, label)?;
    let _cast = v.cast.lock().unwrap();
    let restart = {
        let mut s = v.state.lock().unwrap();
        if seq < s.frame_channel_seq { return Ok(()); }
        s.frame_channel_seq = seq;
        s.frame_session = session_id;
        s.frames = Some(channel);
        // A new canvas needs a first frame, and Chrome sends one unconditionally only when a cast
        // starts: a cast already running (its first frame went to the channel before) is restarted.
        s.casting.take()
    };
    if let Some(old) = restart {
        let _ = v.browser.cdp.call_within(Some(&old), "Page.stopScreencast", json!({}), Duration::from_secs(5));
    }
    refresh_screencast_locked(&v);
    Ok(())
}

/// The JPEG of the newest screencast frame, if it is of tab `tab` (empty otherwise).
pub(crate) fn frame(app: &AppHandle, label: &str, session_id: &Option<String>, tab: u64) -> Arc<Vec<u8>> {
    existing(app, label).and_then(|v| {
        let s = v.state.lock().unwrap();
        (s.shown_session == *session_id && s.selection.active(session_id) == Some(tab)).then(|| s.frame_of(tab)).flatten()
    }).unwrap_or_default()
}

/// Queue the user's input for tab `id`; one worker per view applies it in arrival order.
pub(crate) fn input(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, ev: InputEvent) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    {
        let mut s = v.state.lock().unwrap();
        if !s.tabs.iter().any(|t| t.id == id && t.session_id == *session_id) {
            return Err(format!("No browser tab {id} in this session"));
        }
        if ev.is_intent() { s.last_input = Some((id, Instant::now())); }
    }
    let tx = v.input.lock().unwrap().clone().ok_or("The browser is closing")?;
    tx.send((id, ev)).map_err(|_| "The browser is closing".to_string())
}

/// The user's answer to the dialog on tab `id`.
pub(crate) fn answer_dialog(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, accept: bool, text: Option<String>) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    let mut params = json!({ "accept": accept });
    if let Some(t) = text {
        params["promptText"] = json!(t);
    }
    // A dialog the page opens next (a confirm after a confirm) is still the user's to answer.
    v.state.lock().unwrap().last_input = Some((id, Instant::now()));
    page.call_within("Page.handleJavaScriptDialog", params, Duration::from_secs(5))?;
    // Only an answered dialog loses its timeout: one the answer did not reach still closes in time.
    v.state.lock().unwrap().dialogs.remove(&id);
    Ok(())
}

/// Show a file this view's browser downloaded in the Finder.
pub(crate) fn show_download(app: &AppHandle, label: &str, session_id: &Option<String>, path: &str) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    let path = PathBuf::from(path);
    if !v.state.lock().unwrap().saved.iter().any(|(p, scope)| p == &path && scope == session_id) {
        return Err("This is not a file the browser panel downloaded".into());
    }
    show_in_finder(&path)
}

pub(crate) fn show_in_finder(path: &Path) -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open").arg("-R").arg(path).status().map_err(|e| format!("Could not show the file: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not show the file (it may have been moved)".into())
    }
}

/// Apply the value the user chose (`None`: no change) in tab `id`'s open date, time or color picker.
pub(crate) fn set_picked(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, value: Option<String>) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    let context = {
        let mut s = v.state.lock().unwrap();
        // What the page does on the change (an alert, say) answers the user.
        s.last_input = Some((id, Instant::now()));
        s.pickers.remove(&id).ok_or("No picker is open on this tab")?
    };
    // As JSON: the value is the user's text, never script.
    let arg = match value {
        Some(text) => serde_json::to_string(&text.chars().take(64).collect::<String>()).map_err(|e| e.to_string())?,
        None => "null".into(),
    };
    page.evaluate_in(context, &format!("globalThis.__kxUiSetValue ? globalThis.__kxUiSetValue({arg}) : false"), Duration::from_secs(5)).map(|_| ())
}

/// Apply the user's choice (`None`: no change) in tab `id`'s open select menu.
pub(crate) fn pick_option(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, index: Option<u32>) -> Result<(), String> {
    let v = existing(app, label).ok_or("The browser is not running")?;
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    let context = {
        let mut s = v.state.lock().unwrap();
        // What the page does on the change (an alert, say) answers the user.
        s.last_input = Some((id, Instant::now()));
        s.menus.remove(&id).ok_or("No select menu is open on this tab")?
    };
    let i = index.map_or(-1, i64::from);
    page.evaluate_in(context, &format!("globalThis.__kxUiPick ? globalThis.__kxUiPick({i}) : false"), Duration::from_secs(5)).map(|_| ())
}

/// Wrap a script written as an async function body (`pick.js`) as an expression.
pub fn as_expression(body: &str) -> String {
    format!("(async () => {{\n{body}\n}})()")
}

/// Let the user pick an element on tab `id` with the panel's picker script, run in an isolated
/// world; a picked element gets a PNG of its visible part under `screenshot`.
pub(crate) fn pick(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, script: &str, timeout: Duration) -> Result<Value, String> {
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    prepare_page(app, label, id);
    let context = page.isolated_world("keryx-picker")?;
    let v = view(app, label)?;
    v.pickers.lock().unwrap().insert(id, context);
    let answer = page.evaluate_in(context, &as_expression(script), timeout);
    v.pickers.lock().unwrap().remove(&id);
    let text = answer?;
    let mut value: Value = serde_json::from_str(text.as_str().unwrap_or("")).map_err(|_| "The page returned no result".to_string())?;
    if let Some(err) = value.get("error").and_then(|e| e.as_str()) {
        return Err(err.to_string());
    }
    if value.get("cancelled").is_some() {
        return Ok(value);
    }
    let clip = match (value.get("rect"), value.get("viewport")) {
        (Some(r), Some(vp)) => browser::visible_rect(r, vp),
        _ => None,
    };
    if let Some((x, y, w, h)) = clip {
        std::thread::sleep(Duration::from_millis(60));
        if let Ok(path) = page
            .screenshot(&super::page::Shot::Clip(x, y, w, h), "png")
            .and_then(|png| browser::save_png(&format!("pick-{id}"), &png))
        {
            value["screenshot"] = Value::String(path.to_string_lossy().into_owned());
        }
    }
    Ok(value)
}

/// Stop a running picker on tab `id`; its `pick` answers `{cancelled: true}`.
pub(crate) fn pick_cancel(app: &AppHandle, label: &str, session_id: &Option<String>, id: u64, cancel_body: &str) -> Result<(), String> {
    let (_, page) = page_for(app, label, session_id, Some(id))?;
    let context = view(app, label)?.pickers.lock().unwrap().get(&id).copied();
    if let Some(context) = context {
        page.evaluate_in(context, &format!("(() => {{ {cancel_body} }})()"), Duration::from_secs(5))?;
    }
    Ok(())
}

/// The project view is closing: its tabs close, and its browser stops unless another project view
/// still uses it.
pub fn close_view(app: &AppHandle, label: &str) {
    let engines = app.state::<Engines>();
    engines.kinds.lock().unwrap().remove(label);
    let v = engines.views.lock().unwrap().remove(label);
    if let Some(v) = v {
        v.input.lock().unwrap().take();
        let pages: Vec<Arc<Page>> = v.state.lock().unwrap().tabs.drain(..).map(|t| t.page).collect();
        let app = app.clone();
        // Off the caller's thread: letting the browser go waits for any launch in progress and for the
        // stop itself. While another project view keeps the browser, only this view's tabs close.
        engines.stopping.lock().unwrap().push(std::thread::spawn(move || {
            if !release(&app.state::<Engines>(), &v.chrome) {
                for page in pages {
                    page.close();
                }
            }
        }));
    }
}

/// Stop every browser and wait for them (the app is quitting): the stop threads would otherwise die
/// with the app before their SIGKILL fallback.
pub fn close_all(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Engines>().views.lock().unwrap().keys().cloned().collect();
    for l in labels {
        close_view(app, &l);
    }
    let threads: Vec<_> = app.state::<Engines>().stopping.lock().unwrap().drain(..).collect();
    for t in threads {
        let _ = t.join();
    }
    // A browser no view holds any more (a view that failed half-way through opening) stops too.
    let left: Vec<Arc<Proc>> = app.state::<Engines>().procs.lock().unwrap().drain().map(|(_, p)| p).collect();
    for p in left {
        if let Some(mut c) = p.process.lock().unwrap().take() {
            c.stop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Fake only the browser at the CDP boundary; the engine owns real scoped tabs and selection.
    #[cfg(unix)]
    fn with_test_view(test: impl FnOnce(&View, &Mutex<Vec<(String, u64)>>)) {
        use std::io::{BufRead, BufReader, Write};
        use std::net::Shutdown;
        use std::os::unix::net::UnixStream;

        let (app, browser) = UnixStream::pair().unwrap();
        let shutdown = browser.try_clone().unwrap();
        let cdp = super::super::cdp::Cdp::over(app.try_clone().unwrap(), app);
        let metrics = Arc::new(Mutex::new(Vec::new()));
        let calls = metrics.clone();
        let worker = std::thread::spawn(move || {
            let mut read = BufReader::new(browser.try_clone().unwrap());
            let mut write = browser;
            let mut buf = Vec::new();
            while read.read_until(0, &mut buf).unwrap_or(0) > 0 {
                buf.pop();
                let call: Value = serde_json::from_slice(&buf).unwrap();
                let result = match call["method"].as_str() {
                    Some("Target.attachToTarget") => json!({ "sessionId": call["params"]["targetId"] }),
                    Some("Emulation.setDeviceMetricsOverride") => {
                        calls.lock().unwrap().push((call["sessionId"].as_str().unwrap().into(), call["params"]["width"].as_u64().unwrap()));
                        json!({})
                    }
                    _ => json!({}),
                };
                let reply = json!({ "id": call["id"], "result": result });
                if write!(write, "{reply}\0").is_err() { break; }
                buf.clear();
            }
        });
        let mut state = ViewState::default();
        for (id, scope) in [(1, "a"), (3, "a"), (2, "b")] {
            let session_id = Some(scope.into());
            let page = Page::attach(cdp.clone(), id.to_string()).unwrap();
            if state.selection.active(&session_id).is_none() {
                state.selection.set(&session_id, Some(id));
            }
            state.tabs.push(Tab {
                id, session_id, page, url: String::new(), title: String::new(), loading: false,
                opener_url: None, opener_tab: None, applied_viewport: Default::default(), size: None,
            });
        }
        let view = View {
            label: "project".into(), browser: Browser::new(cdp.clone()),
            chrome: Arc::new(Proc { cdp, process: Mutex::default(), staging: PathBuf::new() }),
            state: Mutex::new(state), pickers: Mutex::default(), cast: Mutex::default(), input: Mutex::default(),
        };
        test(&view, &metrics);
        shutdown.shutdown(Shutdown::Both).unwrap();
        worker.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn chromium_navigation_rejects_an_explicit_tab_outside_the_scope() {
        with_test_view(|view, _| {
            let state = view.state.lock().unwrap();
            let a = Some("a".into());
            for missing in [2, 99] {
                assert_eq!(state.navigation_tab(&a, Some(missing), false).err(), Some(format!("No browser tab {missing} in this session")));
            }
            assert_eq!(state.navigation_tab(&a, None, false).unwrap().unwrap().0, 1);
            assert!(state.navigation_tab(&a, Some(2), true).unwrap().is_none());
            assert!(state.navigation_tab(&None, None, false).unwrap().is_none());
            assert_eq!(state.selection.active(&a), Some(1));
            assert_eq!(state.tabs.len(), 3);
        });
    }

    #[cfg(unix)]
    #[test]
    fn chromium_resize_updates_only_the_selected_tab_and_refreshes_other_tabs_on_demand() {
        with_test_view(|view, calls| {
            let a = Some("a".into());
            let b = Some("b".into());
            let layout = |width, scope| apply_panel_layout_locked(view,
                Some(browser::Bounds { x: 0.0, y: 0.0, width, height: 600.0 }), 2.0, scope);
            layout(800.0, a.clone());
            layout(700.0, a.clone());
            layout(700.0, a);
            let updates = || calls.lock().unwrap().clone();
            assert_eq!(updates(), vec![("1".into(), 800), ("1".into(), 700)]);
            update_tab_viewport(view, 3); // A geometry-sensitive tool targets an unselected tab.
            update_tab_viewport(view, 3);
            layout(700.0, b);
            assert_eq!(updates(), vec![("1".into(), 800), ("1".into(), 700), ("3".into(), 700), ("2".into(), 700)]);
        });
    }

    #[test]
    fn a_size_the_agent_gave_a_page_replaces_the_panels_until_it_is_taken_back() {
        let panel = Some((480.0, 700.0, 2.0));
        assert_eq!(page_viewport(panel, None), panel);
        assert_eq!(page_viewport(panel, Some((390, 844))), Some((390.0, 844.0, 2.0)));
        assert_eq!(page_viewport(None, Some((390, 844))), Some((390.0, 844.0, 2.0)));
        assert_eq!(page_viewport(None, None), None);
    }

    #[test]
    fn the_newest_frame_is_kept_and_only_a_small_notice_is_sent() {
        let mut s = ViewState::default();
        let jpeg = base64::engine::general_purpose::STANDARD.encode(vec![0xffu8; 300_000]);
        let first = s.keep_frame(7, &jpeg, 800.0, 600.0).unwrap();
        assert_eq!(first, Frame { tab: 7, seq: 1, width: 800.0, height: 600.0 });
        // The notice stays far below the size a channel sends inline (it never needs a fetch).
        assert!(serde_json::to_string(&first).unwrap().len() < 200);
        assert_eq!(s.frame_of(7).unwrap().len(), 300_000);
        assert!(s.frame_of(8).is_none(), "another tab's frame is not this tab's");

        let second = s.keep_frame(8, &base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3]), 10.0, 10.0).unwrap();
        assert_eq!(second.seq, 2);
        assert!(s.frame_of(7).is_none(), "only the newest frame is kept");
        assert_eq!(s.frame_of(8).unwrap().as_slice(), &[1, 2, 3]);

        assert!(s.keep_frame(8, "not base64!", 10.0, 10.0).is_none());
        assert_eq!(s.frame_of(8).unwrap().as_slice(), &[1, 2, 3], "a bad frame leaves the last good one");
    }

    #[test]
    fn each_local_project_and_each_ssh_project_gets_its_own_browser() {
        assert_ne!(proc_key(Path::new("/a"), None), proc_key(Path::new("/b"), None));
        let remote = Path::new("ssh:host:/srv/app");
        assert_ne!(proc_key(remote, Some("project-1")), proc_key(remote, Some("project-2")));
        assert_ne!(proc_key(remote, Some("project-1")), proc_key(remote, None));
    }

    #[test]
    fn auto_uses_chromium_only_when_chrome_is_there() {
        assert_eq!(resolve(EngineSetting::Auto, true), Kind::Chromium);
        assert_eq!(resolve(EngineSetting::Auto, false), Kind::Webkit);
        assert_eq!(resolve(EngineSetting::Chromium, false), Kind::Webkit);
        assert_eq!(resolve(EngineSetting::Webkit, true), Kind::Webkit);
    }

    #[test]
    fn mac_editing_chords_become_editing_commands() {
        assert_eq!(editing_command("c", "KeyC", META), Some("copy"));
        assert_eq!(editing_command("x", "KeyX", META), Some("cut"));
        assert_eq!(editing_command("ArrowLeft", "ArrowLeft", META | SHIFT), Some("moveToBeginningOfLineAndModifySelection"));
        assert_eq!(editing_command("ArrowRight", "ArrowRight", ALT), Some("moveWordRight"));
        assert_eq!(editing_command("ArrowRight", "ArrowRight", 0), None);
        assert_eq!(editing_command("q", "KeyQ", META), None);
        // A Russian layout reports the key `ф` for the A key: the chord still selects all.
        assert_eq!(editing_command("ф", "KeyA", META), Some("selectAll"));
        assert_eq!(editing_command("я", "KeyZ", META | SHIFT), Some("redo"));
        // Latin layouts go by the letter: German Z sits where QWERTY has Y, French A where it has Q.
        assert_eq!(editing_command("z", "KeyY", META), Some("undo"));
        assert_eq!(editing_command("y", "KeyZ", META), None);
        assert_eq!(editing_command("a", "KeyQ", META), Some("selectAll"));
    }

    #[test]
    fn a_copy_reads_the_selection_first_then_hands_the_page_its_chord() {
        let copy: InputEvent = serde_json::from_value(json!({ "kind": "copy" })).unwrap();
        assert_eq!(copy, InputEvent::Copy { cut: false });
        let calls = input_calls(&copy);
        assert_eq!(calls.len(), 2);
        assert_eq!((calls[0].1["type"].as_str(), calls[0].1["commands"].clone()), (Some("rawKeyDown"), json!(["copy"])));
        assert_eq!(calls[1].1["type"], "keyUp");
        let cut: InputEvent = serde_json::from_value(json!({ "kind": "copy", "cut": true })).unwrap();
        assert_eq!(input_calls(&cut)[0].1["commands"], json!(["cut"]));
        assert_eq!(input_calls(&cut)[0].1["modifiers"], META);
    }

    #[test]
    fn only_presses_keys_and_text_count_as_the_users_intent() {
        let ev = |v: Value| serde_json::from_value::<InputEvent>(v).unwrap();
        assert!(ev(json!({ "kind": "mouse", "type": "mousePressed", "x": 1.0, "y": 1.0 })).is_intent());
        assert!(!ev(json!({ "kind": "mouse", "type": "mouseMoved", "x": 1.0, "y": 1.0 })).is_intent());
        assert!(!ev(json!({ "kind": "mouse", "type": "mouseReleased", "x": 1.0, "y": 1.0 })).is_intent());
        assert!(ev(json!({ "kind": "key", "type": "keyDown", "key": "a", "code": "KeyA" })).is_intent());
        assert!(!ev(json!({ "kind": "key", "type": "keyUp", "key": "a", "code": "KeyA" })).is_intent());
        assert!(!ev(json!({ "kind": "wheel", "x": 1.0, "y": 1.0, "dx": 0.0, "dy": 5.0 })).is_intent());
        assert!(ev(json!({ "kind": "text", "text": "hi" })).is_intent());
        assert!(ev(json!({ "kind": "copy" })).is_intent());
    }

    #[test]
    fn a_download_gets_a_plain_free_name_in_the_folder() {
        assert_eq!(download_name("report.pdf"), "report.pdf");
        assert_eq!(download_name("../../.ssh/authorized_keys"), "authorized_keys");
        assert_eq!(download_name("C:\\x\\evil.exe"), "evil.exe");
        assert_eq!(download_name(".bashrc"), "bashrc");
        assert_eq!(download_name("a:b\u{7}.txt"), "ab.txt");
        assert_eq!(download_name(""), "download");
        assert_eq!(download_name("..."), "download");

        let dir = tempfile::tempdir().unwrap();
        assert_eq!(unique_in(dir.path(), "a.txt"), dir.path().join("a.txt"));
        std::fs::write(dir.path().join("a.txt"), "x").unwrap();
        assert_eq!(unique_in(dir.path(), "a.txt"), dir.path().join("a (1).txt"));
        std::fs::write(dir.path().join("a (1).txt"), "x").unwrap();
        assert_eq!(unique_in(dir.path(), "a.txt"), dir.path().join("a (2).txt"));
        std::fs::write(dir.path().join("notes"), "x").unwrap();
        assert_eq!(unique_in(dir.path(), "notes"), dir.path().join("notes (1)"));
    }

    #[test]
    fn pickers_are_drawn_for_date_time_and_color_inputs_only() {
        for t in ["date", "datetime-local", "month", "week", "time", "color"] {
            assert_eq!(picker_type(t), Some(t));
        }
        for t in ["text", "file", "Date", "", "range"] {
            assert_eq!(picker_type(t), None, "{t}");
        }
    }

    #[test]
    fn the_context_menu_offers_web_links_only() {
        assert_eq!(context_link(Some("https://github.com/a")).as_deref(), Some("https://github.com/a"));
        assert_eq!(context_link(Some(" http://localhost:5173/x ")).as_deref(), Some("http://localhost:5173/x"));
        assert_eq!(context_link(Some("javascript:alert(1)")), None);
        assert_eq!(context_link(Some("file:///etc/passwd")), None);
        assert_eq!(context_link(Some("")), None);
        assert_eq!(context_link(None), None);
        let long = format!("https://x/{}", "a".repeat(2100));
        assert_eq!(context_link(Some(long.as_str())), None);
    }

    #[test]
    fn the_panel_shows_known_cursors_only() {
        assert_eq!(cursor_keyword("pointer"), "pointer");
        assert_eq!(cursor_keyword(" Text "), "text");
        assert_eq!(cursor_keyword("url(\"https://x/c.png\") 4 4, grab"), "grab");
        assert_eq!(cursor_keyword("url(x.png)"), "default");
        assert_eq!(cursor_keyword("-webkit-grab"), "default");
        assert_eq!(cursor_keyword(""), "default");
    }

    #[test]
    fn select_options_are_trimmed_to_what_a_menu_shows() {
        let long = browser::SelectOption { label: "x".repeat(500), disabled: true, group: "g".repeat(300) };
        let o = clean_option(long);
        assert_eq!((o.label.chars().count(), o.group.chars().count(), o.disabled), (200, 100, true));
        let parsed: Vec<browser::SelectOption> = serde_json::from_value(json!([{ "label": "One" }, { "label": "Two", "disabled": true, "group": "G" }])).unwrap();
        assert_eq!(parsed[0], browser::SelectOption { label: "One".into(), disabled: false, group: String::new() });
        assert!(parsed[1].disabled);
    }

    #[test]
    fn a_drag_carries_its_held_button() {
        let drag: InputEvent = serde_json::from_value(json!({ "kind": "mouse", "type": "mouseMoved", "x": 5.0, "y": 6.0, "button": "left", "buttons": 1 })).unwrap();
        let p = &input_calls(&drag)[0].1;
        assert_eq!((p["button"].as_str(), p["buttons"].as_i64()), (Some("left"), Some(1)));
    }

    #[test]
    fn canvas_input_becomes_cdp_input() {
        let click: InputEvent = serde_json::from_value(json!({ "kind": "mouse", "type": "mousePressed", "x": 10.0, "y": 20.0 })).unwrap();
        assert_eq!(
            input_calls(&click),
            vec![("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": 10.0, "y": 20.0, "button": "left", "clickCount": 1, "modifiers": 0 }))]
        );
        let mv: InputEvent = serde_json::from_value(json!({ "kind": "mouse", "type": "mouseMoved", "x": 1.0, "y": 2.0 })).unwrap();
        assert_eq!(input_calls(&mv)[0].1["button"], "none");

        let a: InputEvent = serde_json::from_value(json!({ "kind": "key", "type": "keyDown", "key": "a", "code": "KeyA", "text": "a", "keyCode": 65 })).unwrap();
        let p = &input_calls(&a)[0].1;
        assert_eq!((p["type"].as_str(), p["text"].as_str(), p["windowsVirtualKeyCode"].as_i64()), (Some("keyDown"), Some("a"), Some(65)));

        let enter: InputEvent = serde_json::from_value(json!({ "kind": "key", "type": "keyDown", "key": "Enter", "code": "Enter", "text": "\r", "keyCode": 13 })).unwrap();
        assert_eq!(input_calls(&enter)[0].1["text"], "\r");

        let arrow: InputEvent = serde_json::from_value(json!({ "kind": "key", "type": "keyDown", "key": "ArrowLeft", "code": "ArrowLeft", "keyCode": 37 })).unwrap();
        assert_eq!(input_calls(&arrow)[0].1["type"], "rawKeyDown");

        let select_all: InputEvent = serde_json::from_value(json!({ "kind": "key", "type": "keyDown", "key": "a", "code": "KeyA", "text": "a", "modifiers": 4 })).unwrap();
        let p = &input_calls(&select_all)[0].1;
        assert_eq!(p["type"], "rawKeyDown");
        assert_eq!(p["commands"], json!(["selectAll"]));
        assert!(p.get("text").is_none());

        let wheel: InputEvent = serde_json::from_value(json!({ "kind": "wheel", "x": 5.0, "y": 6.0, "dx": 0.0, "dy": 120.0 })).unwrap();
        assert_eq!(input_calls(&wheel)[0].1["type"], "mouseWheel");

        let paste: InputEvent = serde_json::from_value(json!({ "kind": "text", "text": "hello" })).unwrap();
        assert_eq!(input_calls(&paste), vec![("Input.insertText", json!({ "text": "hello" }))]);
    }
}
