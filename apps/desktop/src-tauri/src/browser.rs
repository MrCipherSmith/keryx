//! Browser tabs of the side panel (D-13): each tab is a child WKWebView of the
//! host window, owned by one project view (see `projects`) and laid over the
//! panel's body by that view's page (`browser_layout`). Tabs are keyed by the
//! project view and session; they show only while both are selected, and sit
//! above their project view (added after it).
//!
//! Pages are untrusted. They load only over `http`/`https`, open no windows,
//! download nothing here (the Chromium engine saves only the downloads the
//! user's own action starts, see `chromium::engine`), and reach no app
//! command: Tauri refuses every custom
//! command to a remote origin unless a capability names it, and ours name none.
//! The dev server's origin is the one `http` origin Tauri treats as the app's
//! own, so a debug build refuses it here.
//!
//! Storage (`browser_storage_key`) is one store every local project shares, so a
//! sign-in made in one project holds in all of them; the `browserProfile`
//! setting `project` gives each project its own, and an SSH project always has
//! its own. WebKit keeps it on macOS 14+ (`data_store_identifier`); below that
//! the only alternative is the app's own default store, so tabs run
//! non-persistent there.

#[path = "browser_ssh.rs"]
mod remote;
use crate::panels::PanelRoots;
use crate::ssh_workspace::RemoteProject;
use crate::projects::ProjectWindows;
use crate::chromium::engine;
use crate::webkit::{self, World};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Window};

pub const LOAD_TIMEOUT: Duration = Duration::from_secs(20);

/// Logical pixels in the app page's own coordinates (its content area).
#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabInfo {
    pub id: u64,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub active: bool,
    /// The page's own width and height, when it is not the panel's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<(u32, u32)>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BrowserEvent {
    /// A tab opened or changed (URL, title, loading).
    Tab { tab: BrowserTabInfo },
    Closed { id: u64 },
    /// The agent acted on the browser: show the panel on this tab.
    Show { id: u64 },
    /// The view's engine changed: Chromium could not start (`reason` says why), so WebKit runs the
    /// view's tabs until the user asks to try Chrome again (`browser_engine_retry`).
    Engine {
        engine: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// The user's action opened a JavaScript dialog on tab `id`: the panel asks them
    /// (`browser_dialog_answer`). `dialog` is `alert`, `confirm` or `prompt`.
    Dialog {
        id: u64,
        dialog: String,
        message: String,
        #[serde(rename = "defaultPrompt")]
        default_prompt: String,
    },
    /// Tab `id`'s dialog is gone: answered, timed out, or its page went away.
    DialogClosed { id: u64 },
    /// The user opened a select on tab `id`: the panel shows its options (`browser_select_pick`).
    Select { id: u64, options: Vec<SelectOption>, selected: i64 },
    /// The cursor the page shows under the pointer on tab `id` (a CSS cursor keyword).
    Cursor { id: u64, cursor: String },
    /// The user opened the context menu on tab `id` where the page has none of its own: what is
    /// under the pointer (an http(s) link, a selection, a text field) decides the panel's items.
    ContextMenu { id: u64, link: Option<String>, selection: bool, editable: bool },
    /// The user opened a date, time or color input's picker on tab `id`: the panel shows its own
    /// (`browser_picker_set`). `input` is the input's type, the rest its current attributes.
    Picker { id: u64, input: String, value: String, min: String, max: String, step: String },
    /// A download of tab `id` (the user's own: others are stopped): `started`, then `completed`
    /// (saved at `path`) or `canceled`.
    Download { id: u64, file: String, state: String, path: Option<String> },
    /// Step `step` of `of` of the agent's run `run` begins on tab `id` (`browser_run_stop` stops it).
    RunStep { id: u64, run: u64, step: usize, of: usize, title: String },
    /// Run `run` on tab `id` is over.
    RunEnded { id: u64, run: u64 },
}

/// One option of a page's select, as the panel's menu lists it (text only; the page's own).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct SelectOption {
    pub label: String,
    pub disabled: bool,
    /// The label of the option's group, empty outside one.
    pub group: String,
}

#[derive(Default)]
struct Load {
    loading: bool,
    /// Finished loads so far.
    finished: u64,
    url: String,
    title: String,
}

pub struct BrowserTab {
    pub id: u64,
    pub window: String,
    pub label: String,
    session_id: Option<String>,
    load: Mutex<Load>,
    changed: Condvar,
}

/// `None` is the legacy bucket: a window-wide MCP call never borrows the visible session.
#[derive(Default)]
pub(crate) struct SessionSelection(HashMap<Option<String>, u64>);

impl SessionSelection {
    pub(crate) fn active(&self, session_id: &Option<String>) -> Option<u64> {
        self.0.get(session_id).copied()
    }

    pub(crate) fn set(&mut self, session_id: &Option<String>, id: Option<u64>) {
        if let Some(id) = id {
            self.0.insert(session_id.clone(), id);
        } else {
            self.0.remove(session_id);
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct PanelLayout {
    pub(crate) session_id: Option<String>,
    pub(crate) bounds: Option<Bounds>,
    pub(crate) scale: f64,
    seq: u64,
    last_size: Option<(f64, f64)>,
}

impl PanelLayout {
    fn update(&mut self, seq: u64, session_id: Option<String>, bounds: Option<Bounds>, scale: Option<f64>) -> bool {
        if seq < self.seq {
            return false;
        }
        self.seq = seq;
        self.session_id = session_id;
        self.bounds = bounds.filter(|b| b.width.is_finite() && b.height.is_finite() && b.width >= 1.0 && b.height >= 1.0);
        if let Some(b) = self.bounds {
            self.last_size = Some((b.width, b.height));
        }
        if let Some(s) = scale { self.scale = s; }
        true
    }

    fn tab_bounds(&self, session_id: &Option<String>, id: u64, active: Option<u64>) -> Option<Bounds> {
        self.bounds.filter(|_| self.session_id == *session_id && active == Some(id))
    }

    // Use a desktop-sized viewport before the panel has ever been measured.
    fn webkit_size(&self) -> (f64, f64) {
        self.last_size.unwrap_or((800.0, 600.0))
    }
}

#[derive(Default)]
struct WindowTabs {
    tabs: Vec<Arc<BrowserTab>>,
    forwards: Vec<remote::Forward>,
    selection: SessionSelection,
    layout: PanelLayout,
}

#[derive(Default)]
pub struct Browsers {
    windows: Mutex<HashMap<String, WindowTabs>>,
    next: AtomicU64,
}

/// What the URL bar or the agent typed, as a URL a tab may load.
/// `localhost:3000` and bare hosts with a port get `http`; other bare hosts `https`.
pub fn normalize_url(input: &str) -> Result<Url, String> {
    let t = input.trim();
    if t.is_empty() {
        return Err("Type an address".into());
    }
    let candidate = if t.contains("://") || t == "about:blank" {
        t.to_string()
    } else {
        let host = t.split(['/', '?', '#']).next().unwrap_or("");
        let local = host.starts_with("localhost")
            || host.starts_with("127.")
            || host.starts_with("[::1]")
            || host.starts_with("0.0.0.0")
            || host.ends_with(".localhost")
            || host.split(':').next().is_some_and(|h| h.ends_with(".localhost") || h.ends_with(".test"));
        if t.contains(char::is_whitespace) || (!host.contains('.') && !host.contains(':') && !local) {
            return Err(format!("{t:?} is not an address"));
        }
        format!("{}://{t}", if local || host.contains(':') { "http" } else { "https" })
    };
    let url = Url::parse(&candidate).map_err(|e| format!("{t:?} is not an address: {e}"))?;
    if !allowed_scheme(&url) {
        return Err(format!("The browser panel opens http and https pages only, not {}:", url.scheme()));
    }
    Ok(url)
}

fn allowed_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
}

/// Whether a tab may navigate to `url`: http(s), never the app's dev server origin.
pub fn page_allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    allowed_scheme(url) && !dev_url.is_some_and(|d| d.origin() == url.origin())
}

/// Whose sign-ins and site data a project's browser panel keeps (the `browserProfile` setting).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProfileSetting {
    /// One storage for every local project: sign in once, signed in everywhere.
    #[default]
    Shared,
    /// Each project its own storage.
    Project,
}

/// The storage key all local projects share. No project has it: a project's key is an absolute
/// path or an `ssh:` address.
pub const SHARED_STORAGE: &str = "<shared>";

/// The storage key of a local project (`project`: its folder) under `setting`.
pub fn local_storage_key(setting: ProfileSetting, project: std::path::PathBuf) -> std::path::PathBuf {
    match setting {
        ProfileSetting::Shared => SHARED_STORAGE.into(),
        ProfileSetting::Project => project,
    }
}

/// Whether project view `label` is an SSH project (its pages reach the remote through forwards).
pub(crate) fn is_remote_view(app: &AppHandle, label: &str) -> bool {
    app.state::<ProjectWindows>().cwd_for(label).is_some_and(|cwd| cwd.starts_with("ssh:"))
}

/// The browser storage project view `label` uses, as a key for hashing (never a local filesystem
/// root): an SSH project's own, otherwise per `browserProfile` (see `local_storage_key`). `None` for
/// a view that is not a project.
pub(crate) fn browser_storage_key(app: &AppHandle, label: &str) -> Option<std::path::PathBuf> {
    if let Some(remote) = app.state::<ProjectWindows>().cwd_for(label).filter(|s| s.starts_with("ssh:")) {
        return Some(remote.into());
    }
    let root = app.state::<PanelRoots>().get(label)?;
    Some(local_storage_key(crate::settings::load_settings(app).browser_profile, root))
}

/// Subrequests to a loopback origin in a remote Chromium view must use its own
/// forwarding listener. A new destination can be opened from the address bar.
pub(crate) fn remote_request_url(app: &AppHandle, label: &str, raw: &str) -> Option<String> {
    remote::page_request(app, label, raw)
}

/// A stable 16-byte id for the project's website data store (FNV-1a, 128-bit).
pub fn store_id(project: &Path) -> [u8; 16] {
    const OFFSET: u128 = 0x6c62272e07bb014262b821756295c58d;
    const PRIME: u128 = 0x0000000001000000000000000000013B;
    let mut h = OFFSET;
    for b in b"keryx-browser:".iter().chain(project.to_string_lossy().as_bytes()) {
        h ^= *b as u128;
        h = h.wrapping_mul(PRIME);
    }
    h.to_be_bytes()
}

impl WindowTabs {
    fn find_tab(&self, session_id: &Option<String>, id: Option<u64>) -> Option<Arc<BrowserTab>> {
        let id = id.or_else(|| self.selection.active(session_id))?;
        self.tabs.iter().find(|t| t.id == id && t.session_id == *session_id).cloned()
    }
}

/// MCP navigation creates a tab only on request or when no active tab was named or found.
pub(crate) fn navigation_target<T>(id: Option<u64>, new_tab: bool, lookup: impl FnOnce() -> Option<T>) -> Result<Option<T>, String> {
    if new_tab { return Ok(None); }
    match (id, lookup()) {
        (Some(id), None) => Err(format!("No browser tab {id} in this session")),
        (_, target) => Ok(target),
    }
}

impl Browsers {
    fn with_window<T>(&self, window: &str, f: impl FnOnce(&mut WindowTabs) -> T) -> T {
        f(self.windows.lock().unwrap().entry(window.to_string()).or_default())
    }

    pub(crate) fn tab_for(&self, window: &str, session_id: &Option<String>, id: Option<u64>) -> Result<Arc<BrowserTab>, String> {
        self.with_window(window, |w| w.find_tab(session_id, id))
        .ok_or_else(|| match id {
            Some(id) => format!("No browser tab {id} in this session"),
            None => "No browser tab is open; call browser_navigate first".into(),
        })
    }

    pub(crate) fn navigation_tab(&self, window: &str, session_id: &Option<String>, id: Option<u64>, new_tab: bool) -> Result<Option<Arc<BrowserTab>>, String> {
        navigation_target(id, new_tab, || self.with_window(window, |w| w.find_tab(session_id, id)))
    }

    pub(crate) fn list_for(&self, window: &str, session_id: &Option<String>) -> Vec<BrowserTabInfo> {
        self.with_window(window, |w| w.tabs.iter().filter(|t| t.session_id == *session_id).map(|t| info(t, w.selection.active(session_id))).collect())
    }

    pub(crate) fn info_for(&self, window: &str, session_id: &Option<String>, id: u64) -> Option<BrowserTabInfo> {
        self.with_window(window, |w| w.tabs.iter().find(|t| t.id == id && t.session_id == *session_id).map(|t| info(t, w.selection.active(session_id))))
    }

    pub fn forget_window(&self, window: &str) {
        self.windows.lock().unwrap().remove(window);
    }
}

fn info(t: &BrowserTab, active: Option<u64>) -> BrowserTabInfo {
    let load = t.load.lock().unwrap();
    BrowserTabInfo { id: t.id, url: load.url.clone(), title: load.title.clone(), loading: load.loading, active: active == Some(t.id), size: None }
}

pub(crate) fn emit_event(app: &AppHandle, window: &str, session_id: &Option<String>, event: BrowserEvent) {
    let event = match event {
        BrowserEvent::Tab { mut tab } => {
            tab.url = remote::display(app, window, &tab.url);
            BrowserEvent::Tab { tab }
        }
        other => other,
    };
    #[derive(Serialize, Clone)]
    struct ScopedEvent<'a> {
        #[serde(rename = "sessionId")]
        session_id: &'a Option<String>,
        #[serde(flatten)]
        event: BrowserEvent,
    }
    let _ = app.emit_to(window, "panel://browser", ScopedEvent { session_id, event });
}

/// A new tab id, unique across both engines.
pub fn next_tab_id(app: &AppHandle) -> u64 {
    app.state::<Browsers>().next.fetch_add(1, Ordering::SeqCst) + 1
}

fn emit_tab(app: &AppHandle, window: &str, session_id: &Option<String>, id: u64) {
    if let Some(tab) = app.state::<Browsers>().info_for(window, session_id, id) {
        emit_event(app, window, session_id, BrowserEvent::Tab { tab });
    }
}

fn webview(app: &AppHandle, tab: &BrowserTab) -> Result<Webview, String> {
    app.get_webview(&tab.label).ok_or_else(|| format!("Browser tab {} is gone", tab.id))
}

/// Latest panel layout of project view `window`, hidden while the project is not in front.
pub(crate) fn panel_layout(app: &AppHandle, window: &str) -> PanelLayout {
    let mut layout = app.state::<Browsers>().with_window(window, |w| w.layout.clone());
    if !app.state::<ProjectWindows>().is_front(window) { layout.bounds = None; }
    if layout.scale <= 0.0 { layout.scale = 2.0; }
    layout
}

/// Show only the active tab in the currently displayed session of the front project view.
pub fn apply_layout(app: &AppHandle, window: &str) {
    let (app, window) = (app.clone(), window.to_string());
    if engine::is_chromium(&app, &window) {
        std::thread::spawn(move || engine::layout(&app, &window));
        return;
    }
    // Read the layout on the main thread, not before queuing: a stale native show must not run
    // after a newer hide or session switch.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = handle;
        let front = app.state::<ProjectWindows>().is_front(&window);
        let (size, tabs) = app.state::<Browsers>().with_window(&window, |w| {
            let (width, height) = w.layout.webkit_size();
            let tabs = w.tabs.iter().map(|t| {
                let bounds = if front { w.layout.tab_bounds(&t.session_id, t.id, w.selection.active(&t.session_id)) } else { None };
                (t.label.clone(), bounds)
            }).collect::<Vec<_>>();
            (LogicalSize::new(width, height), tabs)
        });
        for (label, bounds) in tabs {
            let Some(wv) = app.get_webview(&label) else { continue };
            if let Some(bounds) = bounds { let _ = webkit::show_in_content(&wv, bounds); }
            else { let _ = wv.hide().and_then(|_| wv.set_size(size)); }
        }
    });
}

/// Move every tab of project view `owner` into `window` (the view moved there), in tab order so
/// they stay above the view.
pub fn reparent_tabs(app: &AppHandle, owner: &str, window: &Window) {
    let tabs = app.state::<Browsers>().with_window(owner, |w| w.tabs.clone());
    for t in tabs {
        if let Some(wv) = app.get_webview(&t.label) {
            let _ = wv.reparent(window);
        }
    }
}

/// Close every tab of a project view (the view is closing).
pub fn close_window(app: &AppHandle, window: &str) {
    engine::close_view(app, window);
    let tabs = app.state::<Browsers>().with_window(window, |w| std::mem::take(&mut w.tabs));
    for t in tabs {
        if let Some(wv) = app.get_webview(&t.label) {
            let _ = wv.close();
        }
    }
    app.state::<Browsers>().forget_window(window);
}

const CONSOLE_SHIM: &str = r#"(() => {
  if (window.__keryxConsole) return;
  const buf = [];
  Object.defineProperty(window, "__keryxConsole", { value: buf, enumerable: false });
  const text = (args) => Array.from(args).map((a) => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || String(a);
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(" ").slice(0, 2000);
  const push = (level, args) => {
    try { buf.push({ level, text: text(args), time: Date.now() }); if (buf.length > 500) buf.splice(0, buf.length - 500); } catch {}
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const orig = console[level];
    console[level] = function (...args) { push(level, args); return orig.apply(this, args); };
  }
  addEventListener("error", (e) => push("error", [e.message + (e.filename ? ` (${e.filename}:${e.lineno})` : "")]));
  addEventListener("unhandledrejection", (e) => push("error", ["Unhandled rejection: " + ((e.reason && e.reason.stack) || e.reason)]));
})();"#;

/// Open a tab on `url` for project view `owner` and make it the active one.
pub(crate) fn open_tab_for(app: &AppHandle, owner: &Webview, url: Url, session_id: Option<String>) -> Result<BrowserTabInfo, String> {
    let label = owner.label().to_string();
    let remote = RemoteProject::for_view(app, owner)?.is_some();
    let root = browser_storage_key(app, &label);
    let id = app.state::<Browsers>().next.fetch_add(1, Ordering::SeqCst) + 1;
    let wv_label = format!("{label}-browser-{id}");
    let dev = crate::navigation::dev_url(app);
    let tab = Arc::new(BrowserTab {
        id,
        window: label.clone(),
        label: wv_label.clone(),
        session_id: session_id.clone(),
        load: Mutex::new(Load { url: url.to_string(), ..Default::default() }),
        changed: Condvar::new(),
    });

    let nav_dev = dev.clone();
    let nav_app = app.clone();
    let nav_owner = label.clone();
    let popup_owner = label.clone();
    let new_win_app = app.clone();
    let new_win_label = wv_label.clone();
    let new_win_dev = dev.clone();
    let load_app = app.clone();
    let load_tab = tab.clone();
    let title_app = app.clone();
    let title_tab = tab.clone();
    let mut builder = WebviewBuilder::new(&wv_label, WebviewUrl::External(url))
        .on_navigation(move |u| page_allowed(u, nav_dev.as_ref()) && remote::allowed(&nav_app, &nav_owner, remote, u))
        .on_new_window(move |u, _| {
            // A link that wants a new window opens in the same tab instead.
            if page_allowed(&u, new_win_dev.as_ref()) && remote::allowed(&new_win_app, &popup_owner, remote, &u) {
                let app = new_win_app.clone();
                let label = new_win_label.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(wv) = app.get_webview(&label) {
                        let _ = wv.navigate(u);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_download(|_, _| false)
        .on_page_load(move |_, payload| {
            {
                let mut load = load_tab.load.lock().unwrap();
                load.url = payload.url().to_string();
                match payload.event() {
                    PageLoadEvent::Started => load.loading = true,
                    PageLoadEvent::Finished => {
                        load.loading = false;
                        load.finished += 1;
                    }
                }
            }
            load_tab.changed.notify_all();
            emit_tab(&load_app, &load_tab.window, &load_tab.session_id, load_tab.id);
        })
        .on_document_title_changed(move |_, title| {
            title_tab.load.lock().unwrap().title = title;
            emit_tab(&title_app, &title_tab.window, &title_tab.session_id, title_tab.id);
        })
        .initialization_script(CONSOLE_SHIM)
        .focused(false)
        .devtools(cfg!(debug_assertions));
    builder = match root {
        Some(root) if webkit::macos_major() >= 14 => builder.data_store_identifier(store_id(&root)),
        _ => builder.incognito(true),
    };

    // Registered first: the page's first load and title events may arrive before `add_child` returns.
    let (previous, (width, height)) = app.state::<Browsers>().with_window(&label, |w| {
        w.tabs.push(tab.clone());
        let previous = w.selection.active(&session_id);
        w.selection.set(&session_id, Some(id));
        (previous, w.layout.webkit_size())
    });
    // Start offscreen, with a usable viewport before the layout decides whether to show it.
    if let Err(e) = owner.window().add_child(builder, LogicalPosition::new(-10000.0, -10000.0), LogicalSize::new(width, height)) {
        app.state::<Browsers>().with_window(&label, |w| {
            w.tabs.retain(|t| t.id != id);
            if w.selection.active(&session_id) == Some(id) {
                let next = previous.filter(|id| w.tabs.iter().any(|t| t.id == *id));
                w.selection.set(&session_id, next);
            }
        });
        return Err(format!("Could not open a browser tab: {e}"));
    }
    apply_layout(app, &label);
    let info = app.state::<Browsers>().info_for(&label, &session_id, id).ok_or("Browser tab closed while opening")?;
    emit_event(app, &label, &session_id, BrowserEvent::Tab { tab: info.clone() });
    Ok(info)
}

fn select(app: &AppHandle, window: &str, session_id: &Option<String>, id: u64) -> Result<(), String> {
    app.state::<Browsers>().with_window(window, |w| {
        if !w.tabs.iter().any(|t| t.id == id && t.session_id == *session_id) {
            return Err(format!("No browser tab {id} in this session"));
        }
        w.selection.set(session_id, Some(id));
        Ok(())
    })?;
    apply_layout(app, window);
    Ok(())
}

pub fn navigate(app: &AppHandle, tab: &BrowserTab, url: Url) -> Result<(), String> {
    if !page_allowed(&url, crate::navigation::dev_url(app).as_ref()) {
        return Err(format!("The browser panel does not open {url}"));
    }
    webview(app, tab)?.navigate(url).map_err(|e| e.to_string())
}

fn close_tab(app: &AppHandle, window: &str, session_id: &Option<String>, id: u64) -> Result<(), String> {
    let removed = app.state::<Browsers>().with_window(window, |w| {
        let pos = w.tabs.iter().position(|t| t.id == id && t.session_id == *session_id)?;
        let tab = w.tabs.remove(pos);
        let mut next = None;
        if w.selection.active(session_id) == Some(id) {
            next = w.tabs.iter().rfind(|t| t.session_id == *session_id).map(|t| t.id);
            w.selection.set(session_id, next);
        }
        Some((tab, next))
    });
    let (tab, next) = removed.ok_or_else(|| format!("No browser tab {id} in this session"))?;
    if let Some(wv) = app.get_webview(&tab.label) {
        let _ = wv.close();
    }
    emit_event(app, window, session_id, BrowserEvent::Closed { id });
    if let Some(next) = next { emit_tab(app, window, session_id, next); }
    apply_layout(app, window);
    Ok(())
}

/// Close every browser tab session `session_id` owns, on both engines (the session ended). Blocking:
/// Chromium tabs close over CDP. A tab that is gone meanwhile is skipped.
pub(crate) fn close_session_tabs(app: &AppHandle, window: &str, session_id: &str) {
    let scope = Some(session_id.to_string());
    for tab in engine::list_for(app, window, &scope) {
        let _ = engine::close_tab(app, window, &scope, tab.id);
    }
    for tab in app.state::<Browsers>().list_for(window, &scope) {
        let _ = close_tab(app, window, &scope, tab.id);
    }
}

/// Ask the window to show the panel on `id` (the agent acted on it).
pub(crate) fn reveal(app: &AppHandle, window: &str, session_id: &Option<String>, id: u64) {
    if select(app, window, session_id, id).is_ok() {
        emit_event(app, window, session_id, BrowserEvent::Show { id });
    }
}

// ---- agent helpers (client content world: shares the DOM, not the page's globals) ----

const SNAPSHOT_JS: &str = r#"
const S = (globalThis.__kx ??= { refs: new Map(), n: 0 });
S.refs.clear(); S.n = 0;
const out = []; let size = 0; const MAX = 60000;
const SEL = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true],[onclick]';
const interactive = (el) => el.matches(SEL) && el.type !== "hidden";
const visible = (el) => {
  const s = getComputedStyle(el);
  if (s.display === "none" || s.visibility === "hidden") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0 || el.children.length > 0;
};
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
const name = (el) => {
  const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder")
    || (el.labels && el.labels[0] && el.labels[0].innerText) || el.innerText
    || (el.tagName === "INPUT" && /^(submit|button|reset)$/.test(el.type) ? el.value : "");
  return clean(label).slice(0, 120);
};
const role = (el) => {
  const r = el.getAttribute("role"); if (r) return r;
  const t = el.tagName.toLowerCase();
  if (t === "a") return "link";
  if (t === "button" || t === "summary") return "button";
  if (t === "select") return "combobox";
  if (t === "textarea") return "textbox";
  if (t === "input") { const ty = el.type || "text"; if (ty === "checkbox" || ty === "radio") return ty; if (/^(submit|button|reset|image)$/.test(ty)) return "button"; return "textbox"; }
  if (el.isContentEditable) return "textbox";
  return t;
};
const push = (d, l) => { const s = "  ".repeat(Math.min(d, 12)) + l; out.push(s); size += s.length + 1; };
const walk = (node, d) => {
  for (const c of node.childNodes) {
    if (size > MAX) return;
    if (c.nodeType === 3) { const t = clean(c.textContent); if (t) push(d, JSON.stringify(t.slice(0, 300))); continue; }
    if (c.nodeType !== 1) continue;
    const el = c, tag = el.tagName;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg|SVG|HEAD)$/.test(tag) || !visible(el)) continue;
    if (interactive(el)) {
      const ref = "e" + (++S.n); S.refs.set(ref, new WeakRef(el));
      let line = `${role(el)} ${JSON.stringify(name(el))} [ref=${ref}]`;
      if (el.type === "password") line += " [password]";
      else if ((tag === "INPUT" || tag === "TEXTAREA") && !/^(checkbox|radio|submit|button|reset)$/.test(el.type) && el.value) line += ` value=${JSON.stringify(el.value.slice(0, 120))}`;
      if (tag === "SELECT" && el.selectedOptions[0]) line += ` selected=${JSON.stringify(clean(el.selectedOptions[0].text).slice(0, 80))}`;
      if (el.checked) line += " [checked]";
      if (el.disabled) line += " [disabled]";
      if (tag === "A") line += ` href=${JSON.stringify((el.getAttribute("href") || "").slice(0, 200))}`;
      push(d, line);
      if (!/^(A|BUTTON|SELECT|INPUT|TEXTAREA|SUMMARY)$/.test(tag)) walk(el, d + 1);
      continue;
    }
    if (/^H[1-6]$/.test(tag)) { push(d, `heading ${JSON.stringify(clean(el.innerText).slice(0, 200))}`); continue; }
    if (tag === "IMG") { const a = el.getAttribute("alt"); if (a) push(d, `img ${JSON.stringify(a.slice(0, 120))}`); continue; }
    if (tag === "IFRAME") { push(d, "iframe (contents not read)"); continue; }
    walk(el, d);
  }
};
walk(document.body || document.documentElement, 0);
return JSON.stringify({ url: location.href, title: document.title, snapshot: out.join("\n"), truncated: size > MAX });
"#;

fn element_js(reference: &str, action: &str) -> String {
    let r = serde_json::to_string(reference).unwrap_or_default();
    format!(
        r#"const S = globalThis.__kx; const w = S && S.refs.get({r}); const el = w && w.deref();
if (!el || !el.isConnected) return JSON.stringify({{ error: "Unknown or stale ref " + {r} + "; take a new browser_snapshot" }});
el.scrollIntoView({{ block: "center", inline: "center" }});
{action}"#
    )
}

pub fn snapshot_js() -> String {
    SNAPSHOT_JS.to_string()
}

pub fn click_js(reference: &str) -> String {
    element_js(
        reference,
        r#"if (el.focus) el.focus({ preventScroll: true });
el.click();
return JSON.stringify({ ok: true });"#,
    )
}

pub fn type_js(reference: &str, text: &str, submit: bool) -> String {
    let t = serde_json::to_string(text).unwrap_or_default();
    element_js(
        reference,
        &format!(
            r#"if (el.type === "password") return JSON.stringify({{ error: "The agent does not type into password fields" }});
el.focus({{ preventScroll: true }});
if (el.isContentEditable) {{
  el.textContent = {t};
  el.dispatchEvent(new InputEvent("input", {{ bubbles: true }}));
}} else if (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === {t})) {{
  return JSON.stringify({{ error: "This select has no option with that value; it has: " + [...el.options].slice(0, 30).map((o) => o.value).join(", ") }});
}} else if ("value" in el) {{
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, {t});
  el.dispatchEvent(new Event("input", {{ bubbles: true }}));
  el.dispatchEvent(new Event("change", {{ bubbles: true }}));
}} else return JSON.stringify({{ error: "This element does not take text" }});
if ({submit}) {{
  if (el.form && el.form.requestSubmit) el.form.requestSubmit();
  else for (const type of ["keydown", "keypress", "keyup"]) el.dispatchEvent(new KeyboardEvent(type, {{ key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }}));
}}
return JSON.stringify({{ ok: true }});"#
        ),
    )
}

pub fn console_js(limit: usize) -> String {
    format!("return JSON.stringify((window.__keryxConsole || []).slice(-{limit}));")
}

/// Run `body` in the tab's page and parse its JSON answer; an `{error}` answer becomes `Err`.
pub fn run_js(app: &AppHandle, tab: &BrowserTab, body: String, world: World) -> Result<serde_json::Value, String> {
    let wv = webview(app, tab)?;
    let text = webkit::call_js(&wv, body, world)?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|_| "The page returned no result".to_string())?;
    if let Some(err) = value.get("error").and_then(|e| e.as_str()) {
        return Err(err.to_string());
    }
    Ok(value)
}

/// Wait until the page has finished loading: `document.readyState` is
/// `complete` after a short settle (a navigation that just started still
/// reports the old document for a moment). Page-load callbacks are not relied
/// on: WebKit does not report every finished navigation to them.
pub fn wait_ready(app: &AppHandle, tab: &BrowserTab, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    std::thread::sleep(Duration::from_millis(300));
    while Instant::now() < deadline {
        if let Ok(v) = run_js(app, tab, r#"return JSON.stringify({ state: document.readyState });"#.into(), World::Client) {
            if v.get("state").and_then(|s| s.as_str()) == Some("complete") {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

pub fn screenshot(app: &AppHandle, tab: &BrowserTab) -> Result<Vec<u8>, String> {
    webkit::snapshot_png(&webview(app, tab)?)
}

pub fn go(app: &AppHandle, tab: &BrowserTab, forward: bool) -> Result<(), String> {
    webkit::go(&webview(app, tab)?, forward)
}

// ---- the element picker (the user hands page elements to the agent as context) ----

/// The picker script (`pick.js`): runs in the client content world until the user clicks or cancels.
const PICK_JS: &str = include_str!("pick.js");
/// How long a picker waits for the user before it gives up.
pub const PICK_TIMEOUT: Duration = Duration::from_secs(600);
const PICK_CANCEL_JS: &str = "if (globalThis.__kxPick) globalThis.__kxPick.cancel(); return JSON.stringify({ ok: true });";

/// The part of a picked element's box that is on screen, in the page's viewport coordinates.
pub fn visible_rect(rect: &serde_json::Value, viewport: &serde_json::Value) -> Option<(f64, f64, f64, f64)> {
    let n = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_f64());
    let (x, y, w, h) = (n(rect, "x")?, n(rect, "y")?, n(rect, "width")?, n(rect, "height")?);
    let (vw, vh) = (n(viewport, "width")?, n(viewport, "height")?);
    let (left, top) = (x.max(0.0), y.max(0.0));
    let (right, bottom) = ((x + w).min(vw), (y + h).min(vh));
    (right - left >= 1.0 && bottom - top >= 1.0).then_some((left, top, right - left, bottom - top))
}

pub fn save_png(name: &str, png: &[u8]) -> Result<std::path::PathBuf, String> {
    let dir = std::env::temp_dir().join("keryx-panel-screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let path = dir.join(format!("{name}-{stamp}.png"));
    std::fs::write(&path, png).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Let the user pick an element of the tab's page; `{cancelled: true}` when they do not. A picked
/// element comes back described (`pick.js`) with a PNG of its visible part under `screenshot`.
pub fn pick(app: &AppHandle, tab: &BrowserTab) -> Result<serde_json::Value, String> {
    let wv = webview(app, tab)?;
    let text = webkit::call_js_within(&wv, PICK_JS.to_string(), World::Client, PICK_TIMEOUT).inspect_err(|_| {
        let _ = webkit::call_js(&wv, PICK_CANCEL_JS.to_string(), World::Client);
    })?;
    let mut value: serde_json::Value = serde_json::from_str(&text).map_err(|_| "The page returned no result".to_string())?;
    if let Some(err) = value.get("error").and_then(|e| e.as_str()) {
        return Err(err.to_string());
    }
    if value.get("cancelled").is_some() {
        return Ok(value);
    }
    let clip = match (value.get("rect"), value.get("viewport")) {
        (Some(r), Some(v)) => visible_rect(r, v),
        _ => None,
    };
    if let Some((x, y, w, h)) = clip {
        // The overlay is gone by the time the script answers; give WebKit a frame to repaint without it.
        std::thread::sleep(Duration::from_millis(60));
        if let Ok(path) = webkit::snapshot_png_rect(&wv, x, y, w, h).and_then(|png| save_png(&format!("pick-{}", tab.id), &png)) {
            value["screenshot"] = serde_json::Value::String(path.to_string_lossy().into_owned());
        }
    }
    Ok(value)
}

// ---- commands (async: `add_child` and WebKit calls wait on the main thread) ----

#[tauri::command]
pub async fn browser_open(app: AppHandle, view: Webview, cwd: String, url: String, session_id: Option<String>) -> Result<BrowserTabInfo, String> {
    if let Some(target) = RemoteProject::for_view(&app, &view)? { target.require_cwd(&cwd)?; }
    else { app.state::<PanelRoots>().require_project(view.label(), &cwd)?; }
    let url = remote::route(&app, &view, normalize_url(&url)?)?;
    if !page_allowed(&url, crate::navigation::dev_url(&app).as_ref()) {
        return Err(format!("The browser panel does not open {url}"));
    }
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        let (app2, u) = (app.clone(), url.clone());
        let scope = session_id.clone();
        match blocking(move || engine::open_tab_for(&app2, &label, u.as_str(), scope)).await {
            // Chrome could not start: the view is WebKit now, so the tab opens there.
            Err(_) if !engine::is_chromium(&app, view.label()) => {}
            other => return other.map(|mut tab| { tab.url = remote::display(&app, view.label(), &tab.url); tab }),
        }
    }
    let mut tab = open_tab_for(&app, &view, url, session_id)?;
    tab.url = remote::display(&app, view.label(), &tab.url);
    Ok(tab)
}

/// Run blocking engine work off the async workers.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, view: Webview, id: u64, url: String, session_id: Option<String>) -> Result<(), String> {
    let url = remote::route(&app, &view, normalize_url(&url)?)?;
    if engine::is_chromium(&app, view.label()) {
        if !page_allowed(&url, crate::navigation::dev_url(&app).as_ref()) {
            return Err(format!("The browser panel does not open {url}"));
        }
        let label = view.label().to_string();
        return blocking(move || {
            let (_, page) = engine::page_for(&app, &label, &session_id, Some(id))?;
            engine::prepare_page(&app, &label, id);
            page.navigate(url.as_str())
        }).await;
    }
    let tab = app.state::<Browsers>().tab_for(view.label(), &session_id, Some(id))?;
    navigate(&app, &tab, url)
}

#[tauri::command]
pub async fn browser_go(app: AppHandle, view: Webview, id: u64, action: String, session_id: Option<String>) -> Result<(), String> {
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        return blocking(move || engine::go(&app, &label, &session_id, id, &action)).await;
    }
    let tab = app.state::<Browsers>().tab_for(view.label(), &session_id, Some(id))?;
    match action.as_str() {
        "back" => go(&app, &tab, false),
        "forward" => go(&app, &tab, true),
        "reload" => webview(&app, &tab)?.reload().map_err(|e| e.to_string()),
        other => Err(format!("Unknown browser action {other}")),
    }
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, view: Webview, id: u64, session_id: Option<String>) -> Result<(), String> {
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        return blocking(move || engine::close_tab(&app, &label, &session_id, id)).await;
    }
    close_tab(&app, view.label(), &session_id, id)
}

#[tauri::command]
pub async fn browser_select(app: AppHandle, view: Webview, id: u64, session_id: Option<String>) -> Result<(), String> {
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        return blocking(move || engine::select(&app, &label, &session_id, id)).await;
    }
    select(&app, view.label(), &session_id, id)
}

/// Where the panel body is and whether the browser is showing; `None` bounds hide every tab.
#[tauri::command]
pub async fn browser_layout(
    app: AppHandle,
    view: Webview,
    bounds: Option<Bounds>,
    visible: bool,
    seq: u64,
    scale: Option<f64>,
    session_id: Option<String>,
) -> Result<(), String> {
    let fresh = app.state::<Browsers>().with_window(view.label(), |w| {
        w.layout.update(seq, session_id, bounds.filter(|_| visible), scale)
    });
    if fresh {
        apply_layout(&app, view.label());
    }
    Ok(())
}

/// Pick an element on tab `id` (blocks until the user clicks it or cancels).
#[tauri::command]
pub async fn browser_pick(app: AppHandle, view: Webview, id: u64, session_id: Option<String>) -> Result<serde_json::Value, String> {
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        return blocking(move || engine::pick(&app, &label, &session_id, id, PICK_JS, PICK_TIMEOUT)).await;
    }
    let tab = app.state::<Browsers>().tab_for(view.label(), &session_id, Some(id))?;
    tauri::async_runtime::spawn_blocking(move || pick(&app, &tab)).await.map_err(|e| e.to_string())?
}

/// Stop a running picker on tab `id`; its `browser_pick` answers `{cancelled: true}`.
#[tauri::command]
pub async fn browser_pick_cancel(app: AppHandle, view: Webview, id: u64, session_id: Option<String>) -> Result<(), String> {
    if engine::is_chromium(&app, view.label()) {
        let label = view.label().to_string();
        return blocking(move || engine::pick_cancel(&app, &label, &session_id, id, PICK_CANCEL_JS)).await;
    }
    let tab = app.state::<Browsers>().tab_for(view.label(), &session_id, Some(id))?;
    tauri::async_runtime::spawn_blocking(move || run_js(&app, &tab, PICK_CANCEL_JS.to_string(), World::Client).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn browser_list(app: AppHandle, view: Webview, session_id: Option<String>) -> Vec<BrowserTabInfo> {
    let mut tabs = if engine::is_chromium(&app, view.label()) { engine::list_for(&app, view.label(), &session_id) }
        else { app.state::<Browsers>().list_for(view.label(), &session_id) };
    for tab in &mut tabs { tab.url = remote::display(&app, view.label(), &tab.url); }
    tabs
}

/// Which engine this project view's browser uses (`webkit` or `chromium`).
#[tauri::command]
pub fn browser_engine(app: AppHandle, view: Webview) -> engine::Kind {
    engine::kind(&app, view.label())
}

/// Try Chrome again after it could not start: the view's engine is decided anew (from the setting)
/// and returned. Its WebKit tabs must be closed first, in every session, since a view runs one engine
/// at a time; `session_id` is the asking panel's, which lists only its own tabs.
#[tauri::command]
pub fn browser_engine_retry(app: AppHandle, view: Webview, session_id: Option<String>) -> Result<engine::Kind, String> {
    let label = view.label();
    if app.state::<Browsers>().with_window(label, |w| !w.tabs.is_empty()) || engine::has_tabs(&app, label) {
        let own = !app.state::<Browsers>().list_for(label, &session_id).is_empty() || !engine::list_for(&app, label, &session_id).is_empty();
        let refusal = if own {
            "Close this project's browser tabs first, then try Chrome again"
        } else {
            "Close the browser tabs open in other sessions of this project first, then try Chrome again"
        };
        return Err(refusal.to_string());
    }
    engine::forget_kind(&app, label);
    Ok(engine::kind(&app, label))
}

/// The user's answer to the dialog on tab `id` (Chromium engine): OK (`accept`, with the typed
/// `text` for a prompt) or Cancel.
#[tauri::command]
pub async fn browser_dialog_answer(app: AppHandle, view: Webview, id: u64, accept: bool, text: Option<String>, session_id: Option<String>) -> Result<(), String> {
    let label = view.label().to_string();
    blocking(move || engine::answer_dialog(&app, &label, &session_id, id, accept, text)).await
}

/// The option the user chose in the select menu of tab `id` (Chromium engine); `None` closes the
/// menu without a change.
#[tauri::command]
pub async fn browser_select_pick(app: AppHandle, view: Webview, id: u64, index: Option<u32>, session_id: Option<String>) -> Result<(), String> {
    let label = view.label().to_string();
    blocking(move || engine::pick_option(&app, &label, &session_id, id, index)).await
}

/// The value the user chose in tab `id`'s picker (Chromium engine); `None` closes it unchanged.
#[tauri::command]
pub async fn browser_picker_set(app: AppHandle, view: Webview, id: u64, value: Option<String>, session_id: Option<String>) -> Result<(), String> {
    let label = view.label().to_string();
    blocking(move || engine::set_picked(&app, &label, &session_id, id, value)).await
}

/// Show a file the panel's browser downloaded in the Finder (no other file).
#[tauri::command]
pub async fn browser_show_download(app: AppHandle, view: Webview, path: String, session_id: Option<String>) -> Result<(), String> {
    let label = view.label().to_string();
    blocking(move || engine::show_download(&app, &label, &session_id, &path)).await
}

/// The user's Stop on the agent's run `run`: its step ends now and the ones after it are not done.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn browser_run_stop(app: AppHandle, view: Webview, run: u64) {
    app.state::<crate::chromium::tools::Runs>().stop(view.label(), run);
}

/// Do the steps of the agent's test again for the user: the same checks and questions, and no agent.
/// The answer is the one the agent would get, for a run that passed and for one that did not.
#[tauri::command]
pub async fn browser_run_again(app: AppHandle, view: Webview, steps: serde_json::Value, record: bool, session_id: Option<String>) -> Result<String, String> {
    let label = view.label().to_string();
    if !engine::is_chromium(&app, &label) {
        return Err("The browser panel runs tests on the Chromium engine only (Settings → Browser engine)".into());
    }
    let params = serde_json::json!({ "arguments": { "steps": steps, "record": record } });
    blocking(move || Ok(crate::chromium::tools::call(&app, &label, &session_id, "browser_run", &params).unwrap_or_else(|e| e))).await
}

/// Save a test the user liked as a Playwright test of the project.
#[tauri::command]
pub async fn browser_save_test(app: AppHandle, view: Webview, name: String, code: String) -> Result<crate::chromium::tools::SavedTest, String> {
    let root = app.state::<crate::panels::PanelRoots>().get(view.label()).ok_or("This project has no folder registered")?;
    blocking(move || crate::chromium::tools::save_test(&root, &name, &code)).await
}

/// Give tab `id` a page size of the user's choice, or (no size) the panel's.
#[tauri::command]
pub async fn browser_resize(app: AppHandle, view: Webview, id: u64, size: Option<(u32, u32)>, session_id: Option<String>) -> Result<(), String> {
    let label = view.label().to_string();
    let size = size.map(|(w, h)| (w.clamp(200, 4000), h.clamp(200, 4000)));
    blocking(move || engine::resize(&app, &label, &session_id, id, size)).await
}

/// The MP4 of a browser test, as raw bytes.
#[tauri::command]
pub async fn browser_recording(app: AppHandle, view: Webview, path: String) -> Result<tauri::ipc::Response, String> {
    let root = app.state::<crate::panels::PanelRoots>().get(view.label()).ok_or("This project has no folder registered")?;
    let read = move || std::fs::read(crate::chromium::tools::recording(&root, &path)?).map_err(|e| format!("Could not read the video: {e}"));
    blocking(read).await.map(tauri::ipc::Response::new)
}

/// Show the video of a browser test in the Finder (no other file).
#[tauri::command]
pub async fn browser_show_recording(app: AppHandle, view: Webview, path: String) -> Result<(), String> {
    let root = app.state::<crate::panels::PanelRoots>().get(view.label()).ok_or("This project has no folder registered")?;
    blocking(move || engine::show_in_finder(&crate::chromium::tools::recording(&root, &path)?)).await
}

/// The Chromium engine's screencast of the active tab, for the panel's canvas.
#[tauri::command]
pub async fn browser_frames(app: AppHandle, view: Webview, on_frame: tauri::ipc::Channel<engine::Frame>, session_id: Option<String>, seq: u64) -> Result<(), String> {
    let label = view.label().to_string();
    blocking(move || engine::attach_frames(&app, &label, session_id, seq, on_frame)).await
}

/// The JPEG of the newest screencast frame of tab `tab`, as raw bytes (empty when there is none).
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn browser_frame(app: AppHandle, view: Webview, tab: u64, session_id: Option<String>) -> tauri::ipc::Response {
    tauri::ipc::Response::new(engine::frame(&app, view.label(), &session_id, tab).as_ref().clone())
}

/// The user's mouse, wheel and keys on the panel's canvas (Chromium engine).
#[tauri::command]
/// Synchronous on purpose: commands run in arrival order, and the engine queues the event for one
/// worker, so the page sees input in the order the user gave it.
#[allow(clippy::needless_pass_by_value)]
pub fn browser_input(app: AppHandle, view: Webview, id: u64, event: engine::InputEvent, session_id: Option<String>) -> Result<(), String> {
    engine::input(&app, view.label(), &session_id, id, event)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webkit_navigation_rejects_an_explicit_tab_outside_the_scope() {
        let browsers = Browsers::default();
        let a = Some("a".into());
        let b = Some("b".into());
        browsers.with_window("project", |w| {
            for (id, session_id) in [(1, a.clone()), (2, b)] {
                w.selection.set(&session_id, Some(id));
                w.tabs.push(Arc::new(BrowserTab {
                    id, session_id, window: "project".into(), label: format!("tab-{id}"),
                    load: Mutex::default(), changed: Condvar::new(),
                }));
            }
        });
        for missing in [2, 99] {
            assert_eq!(browsers.navigation_tab("project", &a, Some(missing), false).err(), Some(format!("No browser tab {missing} in this session")));
        }
        assert_eq!(browsers.navigation_tab("project", &a, None, false).unwrap().unwrap().id, 1);
        assert!(browsers.navigation_tab("project", &a, Some(2), true).unwrap().is_none());
        assert!(browsers.navigation_tab("project", &None, None, false).unwrap().is_none());
        let tabs = browsers.list_for("project", &a);
        assert_eq!(tabs.len(), 1);
        assert!(tabs[0].active);
    }

    #[test]
    fn webkit_hidden_tabs_have_a_viewport_without_visible_bounds() {
        let mut layout = PanelLayout::default();
        let a = Some("a".into());
        let b = Some("b".into());
        assert_eq!(layout.webkit_size(), (800.0, 600.0));
        let bounds = Bounds { x: 30.0, y: 40.0, width: 750.0, height: 500.0 };
        assert!(layout.update(2, a.clone(), Some(bounds), None));
        assert_eq!(layout.tab_bounds(&a, 1, Some(1)), Some(bounds));
        assert_eq!(layout.tab_bounds(&b, 2, Some(2)), None);
        assert_eq!(layout.webkit_size(), (750.0, 500.0));
        assert!(layout.update(3, b.clone(), None, None));
        assert_eq!(layout.tab_bounds(&b, 2, Some(2)), None);
        assert!(!layout.update(1, a, Some(Bounds { width: 100.0, ..bounds }), None));
        assert!(layout.update(4, b, Some(Bounds { height: 0.0, ..bounds }), None));
        assert_eq!(layout.webkit_size(), (750.0, 500.0));
    }

    #[test]
    fn addresses_get_a_scheme_and_only_http_loads() {
        assert_eq!(normalize_url("localhost:3000").unwrap().as_str(), "http://localhost:3000/");
        assert_eq!(normalize_url("127.0.0.1:5173/app").unwrap().as_str(), "http://127.0.0.1:5173/app");
        assert_eq!(normalize_url("example.com").unwrap().as_str(), "https://example.com/");
        assert_eq!(normalize_url("dev.test:8080").unwrap().as_str(), "http://dev.test:8080/");
        assert_eq!(normalize_url(" https://a.b/c ").unwrap().as_str(), "https://a.b/c");
        assert!(normalize_url("about:blank").is_ok());
        for bad in ["file:///etc/passwd", "tauri://localhost/", "javascript:alert(1)", "data:text/html,x", "hello world", "", "foo"] {
            assert!(normalize_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_dev_server_origin_and_other_schemes_are_refused_as_pages() {
        let dev = Url::parse("http://localhost:1420").unwrap();
        assert!(!page_allowed(&Url::parse("http://localhost:1420/x").unwrap(), Some(&dev)));
        assert!(page_allowed(&Url::parse("http://localhost:3000/").unwrap(), Some(&dev)));
        assert!(!page_allowed(&Url::parse("file:///tmp/a.html").unwrap(), None));
        assert!(!page_allowed(&Url::parse("tauri://localhost/").unwrap(), None));
        assert!(page_allowed(&Url::parse("about:blank").unwrap(), None));
    }

    #[test]
    fn store_ids_are_stable_and_differ_per_project() {
        let a = store_id(Path::new("/Users/me/a"));
        assert_eq!(a, store_id(Path::new("/Users/me/a")));
        assert_ne!(a, store_id(Path::new("/Users/me/b")));
    }

    #[test]
    fn local_projects_share_one_storage_unless_each_keeps_its_own() {
        let (a, b) = (std::path::PathBuf::from("/Users/me/a"), std::path::PathBuf::from("/Users/me/b"));
        let shared = local_storage_key(ProfileSetting::Shared, a.clone());
        assert_eq!(shared, local_storage_key(ProfileSetting::Shared, b.clone()));
        assert_ne!(store_id(&shared), store_id(&a));
        assert_eq!(local_storage_key(ProfileSetting::Project, a.clone()), a);
        assert_ne!(local_storage_key(ProfileSetting::Project, a), local_storage_key(ProfileSetting::Project, b));
    }

    #[test]
    fn a_pick_screenshot_covers_only_the_visible_part_of_the_element() {
        let vp = serde_json::json!({ "width": 800.0, "height": 600.0 });
        let r = |x: f64, y: f64, w: f64, h: f64| serde_json::json!({ "x": x, "y": y, "width": w, "height": h });
        assert_eq!(visible_rect(&r(10.0, 20.0, 100.0, 50.0), &vp), Some((10.0, 20.0, 100.0, 50.0)));
        assert_eq!(visible_rect(&r(-20.0, 580.0, 100.0, 50.0), &vp), Some((0.0, 580.0, 80.0, 20.0)));
        assert_eq!(visible_rect(&r(10.0, 700.0, 100.0, 50.0), &vp), None);
        assert_eq!(visible_rect(&r(10.0, 10.0, 0.0, 0.0), &vp), None);
        assert_eq!(visible_rect(&serde_json::json!({}), &vp), None);
    }

    #[test]
    fn element_scripts_embed_arguments_as_json() {
        let js = type_js("e1\"); alert(1); (\"", "it's \"quoted\"\n", true);
        assert!(js.contains(r#""e1\"); alert(1); (\"""#));
        assert!(js.contains(r#""it's \"quoted\"\n""#));
        assert!(js.contains("if (true)"));
        assert!(js.contains("password"));
    }
}
