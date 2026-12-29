//! One browser tab over CDP: what the panel's `browser_*` tools do on the
//! Chromium engine. Input is real (`Input.dispatch*`, `Input.insertText`), so
//! pages see trusted events, hover and focus as from a user; the snapshot is
//! Chrome's own accessibility tree; console and network come from CDP events
//! (every frame, every request), not from a script in the page.

use super::agent::{FrameGrants, Locator};
use super::cdp::{Cdp, Event, CALL_TIMEOUT};
use super::consent;
use super::record::{self, Recording};
use super::snapshot::Refs;
use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_LOG: usize = 500;

/// The isolated world the panel's own page script runs in (`panel_ui.js`).
pub const UI_WORLD: &str = "keryx-ui";
/// The binding that script reports through; only contexts of `UI_WORLD` get it.
pub const UI_BINDING: &str = "__kxUi";
const PANEL_UI_JS: &str = include_str!("panel_ui.js");

/// The text the user has selected on the page: in the focused text field (never a password field),
/// otherwise in the document.
const SELECTION_JS: &str = r#"(() => {
  const a = document.activeElement;
  if ((a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) && typeof a.selectionStart === "number") {
    return a.type === "password" ? "" : a.value.slice(a.selectionStart, a.selectionEnd);
  }
  return String(getSelection() || "");
})()"#;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ConsoleEntry {
    pub level: String,
    pub text: String,
    pub time: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkEntry {
    pub id: String,
    pub method: String,
    pub url: String,
    pub resource_type: String,
    pub status: Option<i64>,
    pub mime_type: Option<String>,
    pub failed: Option<String>,
    pub bytes: Option<f64>,
    pub finished: bool,
    /// The frame that asked for it.
    #[serde(skip)]
    pub frame: String,
}

/// How the agent answers a JavaScript dialog its own action opens.
#[derive(Clone, Debug, PartialEq)]
pub struct DialogAnswer {
    pub accept: bool,
    /// What a prompt gets when it is accepted.
    pub text: Option<String>,
}

/// What the page has reported so far; `Page::mark` remembers a point in it.
#[derive(Default)]
pub(super) struct Logs {
    pub(super) console: VecDeque<ConsoleEntry>,
    pub(super) network: VecDeque<NetworkEntry>,
    /// Entries ever recorded, the ones the caps dropped included.
    pub(super) console_total: u64,
    pub(super) network_total: u64,
    /// Documents the main frame has moved to (a history entry restored from the cache included).
    pub(super) documents: u64,
    /// Every move of the main frame, those within its document (`pushState`, a hash) included.
    pub(super) moves: u64,
    /// The main frame is loading.
    pub(super) loading: bool,
    /// The file input whose chooser the page last asked for, while `Page::upload` waits for it.
    /// Its frame and backend id.
    pub(super) chooser: Option<(String, i64)>,
    /// What a native drag carries, once the page started one (`Page::drag`).
    pub(super) dragged: Option<Value>,
    pub(super) last_request: Option<Instant>,
    /// Where the main frame's document began.
    pub(super) opened: Mark,
}

/// A point in a page's log: what came after it belongs to the action that started there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Mark {
    pub console: u64,
    pub network: u64,
    pub documents: u64,
    pub moves: u64,
    /// The request of the document the mark stands at the beginning of: it was sent before that.
    pub request: Option<u64>,
}

/// What went wrong on a page in a while, one line each.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Activity {
    /// Console errors and uncaught exceptions.
    pub errors: Vec<String>,
    /// Requests that got no answer, or an error status.
    pub failed: Vec<String>,
}

impl Logs {
    /// A request the browser itself makes for the tab's icon is nobody's failure, and a failed
    /// request is told once, not again as the console line the browser writes about it.
    fn activity_since(&self, mark: &Mark) -> Activity {
        let failed = |n: &NetworkEntry| match (&n.failed, n.status) {
            (Some(e), _) => (e != "canceled").then(|| e.clone()),
            (None, Some(status)) => (status >= 400).then(|| status.to_string()),
            _ => None,
        };
        Activity {
            errors: self.console_since(mark).filter(|e| e.level == "error" && !e.text.starts_with("Failed to load resource")).map(|e| e.text.clone()).collect(),
            failed: self
                .network_request(mark.request)
                .into_iter()
                .chain(self.network_since(mark))
                .filter(|n| !n.url.ends_with("/favicon.ico"))
                .filter_map(|n| failed(n).map(|why| format!("{} {why} {} id={}", n.method, n.url, n.id)))
                .collect(),
        }
    }

    pub(super) fn mark(&self) -> Mark {
        Mark { console: self.console_total, network: self.network_total, documents: self.documents, moves: self.moves, request: None }
    }

    /// The request with this number, unless the cap has dropped it.
    fn network_request(&self, number: Option<u64>) -> Option<&NetworkEntry> {
        let dropped = self.network_total - self.network.len() as u64;
        self.network.get(number?.checked_sub(dropped)? as usize)
    }

    /// The main frame has a new document, which the request `loader` brought.
    fn document_opened(&mut self, loader: Option<&str>) {
        self.documents += 1;
        self.moves += 1;
        let at = self.network.iter().rposition(|n| Some(n.id.as_str()) == loader);
        let dropped = self.network_total - self.network.len() as u64;
        self.opened = Mark { request: at.map(|at| dropped + at as u64), ..self.mark() };
    }

    pub(super) fn console_since(&self, mark: &Mark) -> impl Iterator<Item = &ConsoleEntry> {
        let new = (self.console_total - mark.console).min(self.console.len() as u64) as usize;
        self.console.iter().skip(self.console.len() - new)
    }

    pub(super) fn network_since(&self, mark: &Mark) -> impl Iterator<Item = &NetworkEntry> {
        let new = (self.network_total - mark.network).min(self.network.len() as u64) as usize;
        self.network.iter().skip(self.network.len() - new)
    }

    fn log(&mut self, level: String, text: String) {
        push_capped(&mut self.console, ConsoleEntry { level, text: text.chars().take(2000).collect(), time: now_ms() });
        self.console_total += 1;
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn push_capped<T>(q: &mut VecDeque<T>, v: T) {
    q.push_back(v);
    while q.len() > MAX_LOG {
        q.pop_front();
    }
}

/// The text of one console argument (a `Runtime.RemoteObject`).
fn arg_text(a: &Value) -> String {
    if let Some(v) = a.get("value") {
        return match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
    }
    a.get("description").or_else(|| a.get("unserializableValue")).and_then(|d| d.as_str()).unwrap_or("").to_string()
}

/// Fold one event of this page's session into its logs.
fn record(logs: &mut Logs, ev: &Event) {
    let p = &ev.params;
    let str_of = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    match ev.method.as_str() {
        "Runtime.consoleAPICalled" => {
            let text: Vec<String> = p.get("args").and_then(|a| a.as_array()).into_iter().flatten().map(arg_text).collect();
            let level = match str_of(p, "type").as_str() {
                "warning" => "warn".to_string(),
                t => t.to_string(),
            };
            logs.log(level, text.join(" "));
        }
        "Runtime.exceptionThrown" => {
            let d = p.get("exceptionDetails").cloned().unwrap_or(Value::Null);
            let text = d.get("exception").and_then(|e| e.get("description")).and_then(|x| x.as_str()).map(String::from).unwrap_or_else(|| str_of(&d, "text"));
            logs.log("error".into(), text);
        }
        "Page.javascriptDialogOpening" => {
            let text = format!("{} dialog: {}", str_of(p, "type"), str_of(p, "message"));
            logs.log("dialog".into(), text);
        }
        "Log.entryAdded" => {
            let e = p.get("entry").cloned().unwrap_or(Value::Null);
            let url = str_of(&e, "url");
            let text = if url.is_empty() { str_of(&e, "text") } else { format!("{} ({url})", str_of(&e, "text")) };
            logs.log(str_of(&e, "level"), text);
        }
        "Network.requestWillBeSent" => {
            let id = str_of(p, "requestId");
            let req = p.get("request").cloned().unwrap_or(Value::Null);
            // A redirect reuses the id: the earlier hop is finished.
            if let Some(prev) = logs.network.iter_mut().rev().find(|n| n.id == id && !n.finished) {
                prev.finished = true;
            }
            push_capped(
                &mut logs.network,
                NetworkEntry { id, method: str_of(&req, "method"), url: str_of(&req, "url"), resource_type: str_of(p, "type"), frame: str_of(p, "frameId"), ..Default::default() },
            );
            logs.network_total += 1;
            logs.last_request = Some(Instant::now());
        }
        "Network.responseReceived" => {
            let id = str_of(p, "requestId");
            let resp = p.get("response").cloned().unwrap_or(Value::Null);
            if let Some(n) = logs.network.iter_mut().rev().find(|n| n.id == id) {
                n.status = resp.get("status").and_then(|s| s.as_i64());
                n.mime_type = resp.get("mimeType").and_then(|m| m.as_str()).map(String::from);
            }
        }
        "Network.loadingFinished" => {
            let id = str_of(p, "requestId");
            if let Some(n) = logs.network.iter_mut().rev().find(|n| n.id == id) {
                n.finished = true;
                n.bytes = p.get("encodedDataLength").and_then(|b| b.as_f64());
            }
            logs.last_request = Some(Instant::now());
        }
        "Network.loadingFailed" => {
            let id = str_of(p, "requestId");
            if let Some(n) = logs.network.iter_mut().rev().find(|n| n.id == id) {
                n.finished = true;
                let canceled = p.get("canceled").and_then(|c| c.as_bool()) == Some(true);
                n.failed = Some(if canceled { "canceled".into() } else { str_of(p, "errorText") });
            }
            logs.last_request = Some(Instant::now());
        }
        "Page.fileChooserOpened" => logs.chooser = p.get("backendNodeId").and_then(Value::as_i64).map(|node| (str_of(p, "frameId"), node)),
        "Input.dragIntercepted" => logs.dragged = p.get("data").cloned(),
        _ => {}
    }
}

/// Fold one event about the main frame's own document into the log (`main` is the frame's id).
fn record_main_frame(logs: &mut Logs, ev: &Event, main: &str) {
    let p = &ev.params;
    let frame = p.get("frameId").or_else(|| p.pointer("/frame/id")).and_then(Value::as_str);
    if frame != Some(main) {
        return;
    }
    match ev.method.as_str() {
        "Page.frameStartedLoading" => logs.loading = true,
        "Page.frameStoppedLoading" => logs.loading = false,
        "Page.frameNavigated" => logs.document_opened(p.pointer("/frame/loaderId").and_then(Value::as_str)),
        "Page.navigatedWithinDocument" => logs.moves += 1,
        _ => {}
    }
}

/// Whether an opened JavaScript dialog is accepted: only `beforeunload` (so leaving the page works);
/// alert, confirm and prompt are dismissed.
pub fn dialog_accepts(params: &Value) -> bool {
    params.get("type").and_then(|t| t.as_str()) == Some("beforeunload")
}

/// The answer (`Page.handleJavaScriptDialog`) to a dialog nobody watches: the agent's own for what
/// its action opened, otherwise `dialog_accepts`.
pub fn dialog_reply(params: &Value, answer: Option<&DialogAnswer>) -> Value {
    match answer {
        Some(a) if !dialog_accepts(params) => {
            let mut reply = json!({ "accept": a.accept });
            if let (true, Some(text)) = (a.accept, &a.text) {
                reply["promptText"] = json!(text);
            }
            reply
        }
        _ => json!({ "accept": dialog_accepts(params) }),
    }
}

/// What a screenshot covers.
#[derive(Clone, Debug, PartialEq)]
pub enum Shot {
    Viewport,
    FullPage,
    Element(Locator),
    /// A rectangle of the viewport, in CSS pixels: (x, y, width, height).
    Clip(f64, f64, f64, f64),
}

/// A connection to a running browser.
pub struct Browser {
    pub cdp: Arc<Cdp>,
}

impl Browser {
    pub fn new(cdp: Arc<Cdp>) -> Browser {
        Browser { cdp }
    }

    /// Open a new tab (on `about:blank`; navigate it afterwards), in a window of its own: a headless
    /// window draws only its front tab, so the tabs that project views sharing this browser show at
    /// the same time must not share one.
    pub fn open_page(&self) -> Result<Arc<Page>, String> {
        let target = self.cdp.call(None, "Target.createTarget", json!({ "url": "about:blank", "newWindow": true }))?;
        let target_id = target.get("targetId").and_then(|t| t.as_str()).ok_or("No target id")?.to_string();
        Page::attach(self.cdp.clone(), target_id)
    }
}

pub struct Page {
    cdp: Arc<Cdp>,
    pub target_id: String,
    pub session: String,
    pub(super) logs: Arc<Mutex<Logs>>,
    /// The refs handed out for the page's current document (`agent`).
    pub(super) refs: Mutex<Refs>,
    /// The outline the agent last read, which what an action changed is told against.
    pub(super) outline: Mutex<Option<String>>,
    /// Frames in a process of their own, attached when first read: target id → session.
    pub(super) frame_sessions: Mutex<HashMap<String, String>>,
    /// The sessions whose events this page records: its own and those of `frame_sessions`.
    sessions: Arc<Mutex<HashSet<String>>>,
    /// Outside sites whose frames the agent may read (`agent::FrameGrants`).
    pub(super) allowed_frames: Mutex<FrameGrants>,
    /// While the agent acts: the outside site the user agreed to (`None` inside: none, local pages
    /// only). What reaches or reads the page checks it each time (`Page::on_site`).
    site: Mutex<Option<Option<String>>>,
    /// The video being made of this page.
    recording: record::Slot,
    /// The agent's answer to dialogs while its action runs.
    answer: Arc<Mutex<Option<DialogAnswer>>>,
    /// The agent's action supplies the files for the chooser it opens.
    pub(super) uploading: AtomicBool,
    closed: Arc<AtomicBool>,
    /// Whether this page answers its JavaScript dialogs itself (the agent's pages); off once the panel
    /// takes them (`enable_panel_ui`).
    auto_dialogs: Arc<AtomicBool>,
}

impl Page {
    /// Attach to `target_id` and start recording its console and network.
    pub fn attach(cdp: Arc<Cdp>, target_id: String) -> Result<Arc<Page>, String> {
        // Subscribe before attaching, so no early event is missed.
        let events = cdp.subscribe();
        let attached = cdp.call(None, "Target.attachToTarget", json!({ "targetId": target_id, "flatten": true }))?;
        let session = attached.get("sessionId").and_then(|s| s.as_str()).ok_or("No session id")?.to_string();
        let page = Arc::new(Page {
            cdp: cdp.clone(),
            target_id,
            session: session.clone(),
            logs: Arc::default(),
            refs: Mutex::default(),
            outline: Mutex::default(),
            frame_sessions: Mutex::default(),
            sessions: Arc::new(Mutex::new(HashSet::from([session.clone()]))),
            allowed_frames: Mutex::default(),
            site: Mutex::default(),
            recording: record::Slot::default(),
            answer: Arc::default(),
            uploading: AtomicBool::new(false),
            closed: Arc::default(),
            auto_dialogs: Arc::new(AtomicBool::new(true)),
        });
        let logs = page.logs.clone();
        let closed = page.closed.clone();
        let auto_dialogs = page.auto_dialogs.clone();
        let dialog_cdp = cdp.clone();
        let sessions = page.sessions.clone();
        let answer = page.answer.clone();
        let main = page.target_id.clone();
        std::thread::Builder::new()
            .name("cdp-page-events".into())
            .spawn(move || {
                while !closed.load(Ordering::SeqCst) {
                    match events.recv_timeout(Duration::from_millis(500)) {
                        Ok(ev) if ev.session.as_deref() == Some(session.as_str()) => {
                            {
                                let mut logs = logs.lock().unwrap();
                                record(&mut logs, &ev);
                                record_main_frame(&mut logs, &ev, &main);
                            }
                            if ev.method == "Page.javascriptDialogOpening" && auto_dialogs.load(Ordering::SeqCst) {
                                // A dialog blocks the page and every call to it: answer at once (and
                                // log it for the agent). Leaving the page is allowed; others are dismissed.
                                let reply = dialog_reply(&ev.params, answer.lock().unwrap().as_ref());
                                let (cdp, s) = (dialog_cdp.clone(), session.clone());
                                std::thread::spawn(move || {
                                    let _ = cdp.call_within(Some(&s), "Page.handleJavaScriptDialog", reply, Duration::from_secs(5));
                                });
                            }
                        }
                        Ok(ev) if ev.method == "Target.detachedFromTarget"
                            && ev.params.get("sessionId").and_then(|s| s.as_str()) == Some(session.as_str()) =>
                        {
                            closed.store(true, Ordering::SeqCst)
                        }
                        Ok(ev) if ev.method == "Target.detachedFromTarget" => {
                            if let Some(gone) = ev.params.get("sessionId").and_then(|s| s.as_str()) {
                                sessions.lock().unwrap().remove(gone);
                            }
                        }
                        // A frame in a process of its own: its console and requests are the page's too.
                        Ok(ev) if ev.session.as_ref().is_some_and(|s| sessions.lock().unwrap().contains(s)) => {
                            record(&mut logs.lock().unwrap(), &ev);
                        }
                        Ok(_) | Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                        Err(_) => break,
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        for domain in ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "DOM.enable", "Accessibility.enable"] {
            page.call(domain, json!({}))?;
        }
        Ok(page)
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.cdp.call(Some(&self.session), method, params)
    }

    /// Call `method` on the session of one of the page's frames. Chrome leaves a call unanswered when the
    /// frame's process goes meanwhile, so the wait ends with the session.
    pub(super) fn call_on(&self, session: &str, method: &str, params: Value) -> Result<Value, String> {
        let deadline = Instant::now() + CALL_TIMEOUT;
        self.cdp.call_while(Some(session), method, params, || Instant::now() < deadline && self.sessions.lock().unwrap().contains(session))
    }

    /// A browser-wide call.
    pub(super) fn call_browser(&self, method: &str, params: Value) -> Result<Value, String> {
        self.cdp.call(None, method, params)
    }

    /// Record the events of `session` (a frame's) with the page's own.
    pub(super) fn listen_to(&self, session: &str) {
        self.sessions.lock().unwrap().insert(session.to_string());
    }

    /// Set (or, with `None`, clear) how dialogs are answered while the agent's action runs.
    pub fn answer_dialogs(&self, answer: Option<DialogAnswer>) {
        *self.answer.lock().unwrap() = answer;
    }

    /// The agent's own answer to dialogs, while an action of its with one runs.
    pub fn dialog_answer(&self) -> Option<DialogAnswer> {
        self.answer.lock().unwrap().clone()
    }

    /// Hold the agent to the outside site the user agreed to (`consent::origin_key`), or (`None`) end that.
    pub fn hold_to(&self, site: Option<Option<String>>) {
        let before = std::mem::replace(&mut *self.site.lock().unwrap(), site.clone());
        if site.is_some() && before != site {
            if let Some(r) = self.recording() {
                r.agreed();
            }
        }
    }

    /// Whether the agent is held to a site now (`hold_to`), so that `on_site` says something.
    pub(super) fn is_held(&self) -> bool {
        self.site.lock().unwrap().is_some()
    }

    /// Whether a page at `url` may be shown to anyone but the user now.
    pub(super) fn may_show(&self, url: &str) -> bool {
        self.site.lock().unwrap().as_ref().is_some_and(|agreed| consent::same_site(url, agreed))
    }

    pub(super) fn cdp(&self) -> &Arc<Cdp> {
        &self.cdp
    }

    pub(super) fn record_to(&self, recording: Option<Arc<Recording>>) {
        self.recording.set(recording);
    }

    pub(super) fn recording(&self) -> Option<Arc<Recording>> {
        self.recording.get()
    }

    /// Fail when the page has moved to an outside site the user has not agreed to. A page can move at
    /// any moment, so this comes right before each input and each reading, not once before an action.
    pub(super) fn on_site(&self) -> Result<(), String> {
        super::cancel::check()?;
        let Some(agreed) = self.site.lock().unwrap().clone() else { return Ok(()) };
        if consent::same_site(&self.url(), &agreed) {
            return Ok(());
        }
        Err("The page moved to an outside site the user has not agreed to; nothing more was done or read there".into())
    }

    /// Whether the page answers its dialogs itself, which it does until the panel takes it over.
    pub(super) fn answers_dialogs(&self) -> bool {
        self.auto_dialogs.load(Ordering::SeqCst)
    }

    /// Whether the agent's action hands the page its files, so no chooser is shown to the user.
    pub fn is_uploading(&self) -> bool {
        self.uploading.load(Ordering::SeqCst)
    }

    /// Hand the panel what a screencast cannot show: the page's select menus and cursor
    /// (`panel_ui.js`), its file choosers, and its JavaScript dialogs, which this page then no
    /// longer answers itself (the panel's engine does, see `engine::on_event`).
    pub fn enable_panel_ui(&self) -> Result<(), String> {
        self.auto_dialogs.store(false, Ordering::SeqCst);
        self.call("Runtime.addBinding", json!({ "name": UI_BINDING, "executionContextName": UI_WORLD }))?;
        self.call("Page.addScriptToEvaluateOnNewDocument", json!({ "source": PANEL_UI_JS, "worldName": UI_WORLD, "runImmediately": true }))?;
        self.call("Page.setInterceptFileChooserDialog", json!({ "enabled": true }))?;
        Ok(())
    }

    /// The text the user has selected on the page (empty when none).
    pub fn selection_text(&self) -> Result<String, String> {
        let world = self.isolated_world("keryx-copy")?;
        let value = self.evaluate_in(world, SELECTION_JS, Duration::from_secs(5))?;
        Ok(value.as_str().unwrap_or("").to_string())
    }

    pub fn call_within(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.cdp.call_within(Some(&self.session), method, params, timeout)
    }

    /// A JavaScript world of the main frame that shares the DOM but not the page's globals
    /// (the page cannot see or tamper with what runs there).
    pub fn isolated_world(&self, name: &str) -> Result<i64, String> {
        let tree = self.call("Page.getFrameTree", json!({}))?;
        let frame = tree.get("frameTree").and_then(|t| t.get("frame")).and_then(|f| f.get("id")).and_then(|i| i.as_str()).ok_or("No main frame")?;
        let w = self.call("Page.createIsolatedWorld", json!({ "frameId": frame, "worldName": name, "grantUniveralAccess": false }))?;
        w.get("executionContextId").and_then(|c| c.as_i64()).ok_or_else(|| "No isolated world".to_string())
    }

    /// Run `expression` in execution context `context`, awaiting a promise, for at most `timeout`.
    pub fn evaluate_in(&self, context: i64, expression: &str, timeout: Duration) -> Result<Value, String> {
        let r = self.call_within(
            "Runtime.evaluate",
            json!({ "expression": expression, "contextId": context, "returnByValue": true, "awaitPromise": true }),
            timeout,
        )?;
        if let Some(ex) = r.get("exceptionDetails") {
            let text = ex.get("exception").and_then(|e| e.get("description")).and_then(|d| d.as_str()).or_else(|| ex.get("text").and_then(|t| t.as_str()));
            return Err(text.unwrap_or("The script threw").to_string());
        }
        Ok(r.get("result").and_then(|r| r.get("value")).cloned().unwrap_or(Value::Null))
    }

    /// Run `expression` in the page and return its value (promises are awaited).
    pub fn evaluate(&self, expression: &str) -> Result<Value, String> {
        let r = self.call("Runtime.evaluate", json!({ "expression": expression, "returnByValue": true, "awaitPromise": true }))?;
        if let Some(ex) = r.get("exceptionDetails") {
            let text = ex.get("exception").and_then(|e| e.get("description")).and_then(|d| d.as_str()).or_else(|| ex.get("text").and_then(|t| t.as_str()));
            return Err(text.unwrap_or("The script threw").to_string());
        }
        Ok(r.get("result").and_then(|r| r.get("value")).cloned().unwrap_or(Value::Null))
    }

    /// The tab's address and title as the browser knows them (`Target.getTargetInfo`), never from
    /// script in the page, which could lie, throw or hang. Empty strings when the browser cannot say;
    /// consent treats an empty address as an outside page.
    pub fn url_and_title(&self) -> (String, String) {
        let v = self
            .cdp
            .call_within(None, "Target.getTargetInfo", json!({ "targetId": self.target_id }), Duration::from_secs(5))
            .unwrap_or(Value::Null);
        let info = v.get("targetInfo").cloned().unwrap_or(Value::Null);
        let g = |k| info.get(k).and_then(|x: &Value| x.as_str()).unwrap_or("").to_string();
        (g("url"), g("title"))
    }

    /// The tab's address (see [`Page::url_and_title`]).
    pub fn url(&self) -> String {
        self.url_and_title().0
    }

    pub fn mark(&self) -> Mark {
        self.logs.lock().unwrap().mark()
    }

    /// Where the document that opened since `mark` began, or now when none did: nothing that the page
    /// before it reported comes after this.
    pub fn mark_opened(&self, mark: &Mark) -> Mark {
        let logs = self.logs.lock().unwrap();
        if logs.documents > mark.documents { logs.opened } else { logs.mark() }
    }

    /// Wait until what started after `mark` is over: the page has drawn its answer to the action, a
    /// navigation has loaded, and the requests sent since then have ended (long-lived ones, such as
    /// event streams and web sockets, are not waited for). Returns what still runs at the end of
    /// `timeout`, if anything.
    pub fn settle(&self, mark: &Mark, timeout: Duration) -> Option<String> {
        /// How long after a request ends the page may still send one that follows from it.
        const FOLLOW_UP: Duration = Duration::from_millis(60);
        let deadline = Instant::now() + timeout;
        self.next_frames();
        loop {
            let (busy, quiet, requests) = {
                let logs = self.logs.lock().unwrap();
                let counts = |n: &&NetworkEntry| match n.resource_type.as_str() {
                    "EventSource" | "WebSocket" | "Ping" | "Media" => false,
                    // The site's icon, which Chrome fetches for itself: when the page goes at once, its end is never told.
                    "Other" => false,
                    // A frame's document may go to a process of its own, whose session hears the end.
                    "Document" => n.frame == self.target_id,
                    _ => true,
                };
                let running = logs.network_since(mark).filter(|n| !n.finished).filter(counts).last();
                let busy = match running {
                    Some(n) => Some(format!("{} {}", n.method, n.url)),
                    None => logs.loading.then(|| "the page".to_string()),
                };
                let requests = logs.network_total > mark.network;
                (busy, !requests || !logs.last_request.is_some_and(|t| t.elapsed() < FOLLOW_UP), requests)
            };
            if busy.is_none() && quiet {
                if requests {
                    self.next_frames();
                }
                return None;
            }
            if Instant::now() >= deadline {
                return busy;
            }
            // Nobody waits any more; whoever goes on from here checks that too.
            if super::cancel::check().is_err() {
                return None;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Wait until the page has drawn twice, so what the last input changed is on it.
    fn next_frames(&self) {
        const FRAMES: &str = "new Promise((done) => { const t = setTimeout(done, 80); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); done(); })); })";
        // It fails when a navigation takes the document away; the caller waits for that anyway.
        if let Ok(world) = self.isolated_world("keryx-agent") {
            let _ = self.evaluate_in(world, FRAMES, Duration::from_secs(2));
        }
    }

    /// Wait for a navigation that was just asked for: until it has begun (a history step or a reload
    /// is answered before that), then until it has settled.
    fn wait_moved(&self, mark: &Mark) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && super::cancel::check().is_ok() {
            let logs = self.logs.lock().unwrap();
            if logs.moves > mark.moves {
                break;
            }
            drop(logs);
            std::thread::sleep(Duration::from_millis(5));
        }
        self.settle(mark, LOAD_TIMEOUT);
    }

    pub fn navigate(&self, url: &str) -> Result<(), String> {
        let mark = self.mark();
        let r = self.call("Page.navigate", json!({ "url": url }))?;
        if let Some(e) = r.get("errorText").and_then(|e| e.as_str()).filter(|e| !e.is_empty()) {
            return Err(format!("Could not open {url}: {e}"));
        }
        self.wait_moved(&mark);
        Ok(())
    }

    /// Go `delta` steps through the tab's history; false when there is no such entry.
    pub fn history(&self, delta: i64) -> Result<bool, String> {
        let h = self.call("Page.getNavigationHistory", json!({}))?;
        let index = h.get("currentIndex").and_then(|i| i.as_i64()).unwrap_or(0) + delta;
        let entries = h.get("entries").and_then(|e| e.as_array()).cloned().unwrap_or_default();
        let Some(entry) = usize::try_from(index).ok().and_then(|i| entries.get(i)) else { return Ok(false) };
        let id = entry.get("id").and_then(|i| i.as_i64()).unwrap_or(0);
        let mark = self.mark();
        self.call("Page.navigateToHistoryEntry", json!({ "entryId": id }))?;
        self.wait_moved(&mark);
        Ok(true)
    }

    pub fn reload(&self) -> Result<(), String> {
        let mark = self.mark();
        self.call("Page.reload", json!({}))?;
        self.wait_moved(&mark);
        Ok(())
    }

    /// Have pictures of the page sent (`Page.screencastFrame`), the first one at once, of at most
    /// `width` by `height` device pixels. To be done again after the page's size changed: Chrome can
    /// stop sending pictures then, and would keep the old limit.
    pub fn cast(&self, width: f64, height: f64) -> Result<(), String> {
        let _ = self.call_within("Page.stopScreencast", json!({}), Duration::from_secs(5));
        self.call(
            "Page.startScreencast",
            json!({ "format": "jpeg", "quality": 80, "maxWidth": width.round() as i64, "maxHeight": height.round() as i64, "everyNthFrame": 1 }),
        ).map(|_| ())
    }

    /// Image bytes of the viewport, the whole page, or one element.
    pub fn screenshot(&self, what: &Shot, format: &str) -> Result<Vec<u8>, String> {
        self.on_site()?;
        let format = match format {
            "jpeg" | "jpg" => "jpeg",
            "webp" => "webp",
            _ => "png",
        };
        let mut params = json!({ "format": format, "captureBeyondViewport": false });
        match what {
            Shot::Viewport => {}
            Shot::FullPage => {
                let m = self.call("Page.getLayoutMetrics", json!({}))?;
                let size = m.get("cssContentSize").or_else(|| m.get("contentSize")).cloned().unwrap_or(Value::Null);
                let w = size.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0).ceil();
                let h = size.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0).ceil();
                params["captureBeyondViewport"] = json!(true);
                params["clip"] = json!({ "x": 0, "y": 0, "width": w.max(1.0), "height": h.clamp(1.0, 16384.0), "scale": 1 });
            }
            Shot::Element(_) | Shot::Clip(..) => {
                let (x, y, w, h) = match what {
                    Shot::Element(l) => self.element_box(l)?,
                    Shot::Clip(x, y, w, h) => (*x, *y, *w, *h),
                    _ => unreachable!(),
                };
                // The clip is in document coordinates: add the scroll offset.
                let m = self.call("Page.getLayoutMetrics", json!({}))?;
                let vp = m.get("cssLayoutViewport").or_else(|| m.get("layoutViewport")).cloned().unwrap_or(Value::Null);
                let px = vp.get("pageX").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let py = vp.get("pageY").and_then(|v| v.as_f64()).unwrap_or(0.0);
                params["captureBeyondViewport"] = json!(true);
                params["clip"] = json!({ "x": x + px, "y": y + py, "width": w.max(1.0), "height": h.max(1.0), "scale": 1 });
            }
        }
        let r = self.call("Page.captureScreenshot", params)?;
        // It may show a page that came while it was taken.
        self.on_site()?;
        let data = r.get("data").and_then(|d| d.as_str()).ok_or("The browser returned no image")?;
        base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())
    }

    /// The dialogs the page opened since `mark`, in words.
    pub fn dialogs_since(&self, mark: &Mark) -> Vec<String> {
        self.logs.lock().unwrap().console_since(mark).filter(|e| e.level == "dialog").map(|e| e.text.clone()).collect()
    }

    /// What went wrong on the page since `mark`.
    pub fn activity_since(&self, mark: &Mark) -> Activity {
        self.logs.lock().unwrap().activity_since(mark)
    }

    pub fn console(&self, limit: usize) -> Vec<ConsoleEntry> {
        let logs = self.logs.lock().unwrap();
        logs.console.iter().rev().take(limit).rev().cloned().collect()
    }

    /// The latest requests, optionally only those whose URL contains `filter`.
    pub fn network(&self, limit: usize, filter: Option<&str>) -> Vec<NetworkEntry> {
        let logs = self.logs.lock().unwrap();
        let f = filter.unwrap_or("");
        let hits: Vec<&NetworkEntry> = logs.network.iter().filter(|n| n.url.contains(f)).collect();
        hits.iter().rev().take(limit).rev().map(|n| (*n).clone()).collect()
    }

    /// A response body as text (bodies over `max` bytes are cut).
    pub fn response_body(&self, request_id: &str, max: usize) -> Result<String, String> {
        let r = self.call("Network.getResponseBody", json!({ "requestId": request_id }))?;
        let body = r.get("body").and_then(|b| b.as_str()).unwrap_or("");
        let text = if r.get("base64Encoded").and_then(|b| b.as_bool()) == Some(true) {
            match base64::engine::general_purpose::STANDARD.decode(body) {
                Ok(bytes) => String::from_utf8(bytes).unwrap_or_else(|_| "(binary body)".into()),
                Err(_) => "(undecodable body)".into(),
            }
        } else {
            body.to_string()
        };
        Ok(if text.len() > max { format!("{}… [{} bytes in all]", &text[..text.floor_char_boundary_compat(max)], text.len()) } else { text })
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let _ = self.cdp.call(None, "Target.closeTarget", json!({ "targetId": self.target_id }));
    }
}

trait FloorCharBoundary {
    fn floor_char_boundary_compat(&self, i: usize) -> usize;
}

impl FloorCharBoundary for String {
    fn floor_char_boundary_compat(&self, i: usize) -> usize {
        let mut i = i.min(self.len());
        while !self.is_char_boundary(i) {
            i -= 1;
        }
        i
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(method: &str, params: Value) -> Event {
        Event { session: Some("S".into()), method: method.into(), params }
    }

    #[test]
    fn console_and_errors_are_recorded_from_events() {
        let mut logs = Logs::default();
        record(&mut logs, &ev("Runtime.consoleAPICalled", json!({ "type": "warning", "args": [{ "type": "string", "value": "low" }, { "type": "number", "value": 3 }] })));
        record(&mut logs, &ev("Runtime.exceptionThrown", json!({ "exceptionDetails": { "text": "Uncaught", "exception": { "description": "TypeError: x is undefined" } } })));
        record(&mut logs, &ev("Log.entryAdded", json!({ "entry": { "level": "error", "text": "Failed to load resource", "url": "http://a/x.js" } })));
        let c: Vec<_> = logs.console.iter().map(|e| (e.level.as_str(), e.text.as_str())).collect();
        assert_eq!(c, vec![("warn", "low 3"), ("error", "TypeError: x is undefined"), ("error", "Failed to load resource (http://a/x.js)")]);
    }

    #[test]
    fn requests_follow_their_response_and_end() {
        let mut logs = Logs::default();
        record(&mut logs, &ev("Network.requestWillBeSent", json!({ "requestId": "1", "type": "Fetch", "request": { "method": "POST", "url": "http://a/api" } })));
        record(&mut logs, &ev("Network.responseReceived", json!({ "requestId": "1", "response": { "status": 404, "mimeType": "application/json" } })));
        record(&mut logs, &ev("Network.loadingFinished", json!({ "requestId": "1", "encodedDataLength": 120.0 })));
        record(&mut logs, &ev("Network.requestWillBeSent", json!({ "requestId": "2", "type": "Image", "request": { "method": "GET", "url": "http://a/i.png" } })));
        record(&mut logs, &ev("Network.loadingFailed", json!({ "requestId": "2", "errorText": "net::ERR_BLOCKED" })));
        let a = &logs.network[0];
        assert_eq!((a.method.as_str(), a.status, a.mime_type.as_deref(), a.bytes, a.finished), ("POST", Some(404), Some("application/json"), Some(120.0), true));
        assert_eq!(logs.network[1].failed.as_deref(), Some("net::ERR_BLOCKED"));
    }

    #[test]
    fn dialogs_are_logged_and_only_leaving_the_page_is_accepted() {
        let mut logs = Logs::default();
        record(&mut logs, &ev("Page.javascriptDialogOpening", json!({ "type": "confirm", "message": "Delete it?" })));
        assert_eq!(logs.console.back().map(|e| (e.level.as_str(), e.text.as_str())), Some(("dialog", "confirm dialog: Delete it?")));
        assert!(!dialog_accepts(&json!({ "type": "alert" })));
        assert!(!dialog_accepts(&json!({ "type": "prompt" })));
        assert!(dialog_accepts(&json!({ "type": "beforeunload" })));
    }

    #[test]
    fn the_agents_answer_goes_to_dialogs_but_never_keeps_it_on_a_page() {
        let yes = DialogAnswer { accept: true, text: Some("Ann".into()) };
        assert_eq!(dialog_reply(&json!({ "type": "prompt" }), Some(&yes)), json!({ "accept": true, "promptText": "Ann" }));
        let no = DialogAnswer { accept: false, text: Some("Ann".into()) };
        assert_eq!(dialog_reply(&json!({ "type": "prompt" }), Some(&no)), json!({ "accept": false }));
        assert_eq!(dialog_reply(&json!({ "type": "beforeunload" }), Some(&no)), json!({ "accept": true }));
        assert_eq!(dialog_reply(&json!({ "type": "confirm" }), None), json!({ "accept": false }));
    }

    #[test]
    fn a_mark_separates_what_came_after_it() {
        let mut logs = Logs::default();
        let say = |logs: &mut Logs, t: &str| record(logs, &ev("Runtime.consoleAPICalled", json!({ "type": "log", "args": [{ "value": t }] })));
        for i in 0..(MAX_LOG + 10) {
            say(&mut logs, &format!("old {i}"));
        }
        let mark = logs.mark();
        assert_eq!(logs.console_since(&mark).count(), 0);
        say(&mut logs, "new");
        assert_eq!(logs.console_since(&mark).map(|e| e.text.as_str()).collect::<Vec<_>>(), ["new"]);
        // More than the log keeps: what is left of it, and no overflow.
        for _ in 0..(MAX_LOG * 2) {
            say(&mut logs, "flood");
        }
        assert_eq!(logs.console_since(&mark).count(), MAX_LOG);
    }

    #[test]
    fn a_failed_request_is_told_once_and_a_dropped_one_not_at_all() {
        let mut logs = Logs::default();
        let mark = logs.mark();
        for (id, url) in [("1", "http://a/api"), ("2", "http://a/favicon.ico"), ("3", "http://a/old"), ("4", "http://a/ok")] {
            record(&mut logs, &ev("Network.requestWillBeSent", json!({ "requestId": id, "request": { "method": "GET", "url": url } })));
            let status = if id == "4" { 200 } else { 500 };
            if id == "3" {
                record(&mut logs, &ev("Network.loadingFailed", json!({ "requestId": id, "canceled": true })));
            } else {
                record(&mut logs, &ev("Network.responseReceived", json!({ "requestId": id, "response": { "status": status } })));
            }
        }
        record(&mut logs, &ev("Log.entryAdded", json!({ "entry": { "level": "error", "text": "Failed to load resource: 500", "url": "http://a/api" } })));
        record(&mut logs, &ev("Runtime.exceptionThrown", json!({ "exceptionDetails": { "text": "TypeError" } })));
        assert_eq!(logs.activity_since(&mark), Activity { errors: vec!["TypeError".into()], failed: vec!["GET 500 http://a/api id=1".into()] });
    }

    #[test]
    fn only_the_main_frame_loads_the_page() {
        let mut logs = Logs::default();
        record_main_frame(&mut logs, &ev("Page.frameStartedLoading", json!({ "frameId": "child" })), "main");
        assert!(!logs.loading);
        record_main_frame(&mut logs, &ev("Page.frameStartedLoading", json!({ "frameId": "main" })), "main");
        record_main_frame(&mut logs, &ev("Page.frameNavigated", json!({ "frame": { "id": "main" } })), "main");
        assert!(logs.loading);
        assert_eq!((logs.documents, logs.moves), (1, 1));
        record_main_frame(&mut logs, &ev("Page.navigatedWithinDocument", json!({ "frameId": "main" })), "main");
        record_main_frame(&mut logs, &ev("Page.frameStoppedLoading", json!({ "frameId": "main" })), "main");
        assert_eq!((logs.documents, logs.moves, logs.loading), (1, 2, false));
    }

    #[test]
    fn a_document_begins_with_its_own_request() {
        let mut logs = Logs::default();
        let request = |logs: &mut Logs, id: &str| {
            record(logs, &ev("Network.requestWillBeSent", json!({ "requestId": id, "type": "Document", "request": { "method": "GET", "url": format!("http://localhost/{id}") } })));
            record(logs, &ev("Network.responseReceived", json!({ "requestId": id, "response": { "status": 500 } })));
        };
        for id in ["before", "new", "late"] {
            request(&mut logs, id);
        }
        record_main_frame(&mut logs, &ev("Page.frameNavigated", json!({ "frame": { "id": "main", "loaderId": "new" } })), "main");
        request(&mut logs, "after");
        let failed = logs.activity_since(&logs.opened).failed.join(" ");
        assert!(failed.contains("id=new") && failed.contains("id=after") && !failed.contains("id=before") && !failed.contains("id=late"), "{failed}");
        // The cap has dropped it.
        for i in 0..MAX_LOG {
            request(&mut logs, &format!("n{i}"));
        }
        assert!(!logs.activity_since(&logs.opened).failed.join(" ").contains("id=new"));
    }

    #[test]
    fn logs_are_capped() {
        let mut logs = Logs::default();
        for i in 0..(MAX_LOG + 10) {
            record(&mut logs, &ev("Runtime.consoleAPICalled", json!({ "type": "log", "args": [{ "value": i }] })));
        }
        assert_eq!(logs.console.len(), MAX_LOG);
        assert_eq!(logs.console.front().unwrap().text, "10");
    }
}
