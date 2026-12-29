//! The panel's `browser_*` agent tools on the Chromium engine (the WebKit
//! engine's versions stay in `panel_mcp`). Same names and arguments, plus what
//! CDP adds: real input, full-page and element screenshots, network.
//!
//! - Acting on a non-local site asks the user first (`consent`, decision 2).
//! - An action is a `scenario::Step`, and `browser_run` does many in one call.
//! - Screenshots go to `.keryx/browser/screenshots/` in the project, which the
//!   app adds to the project's `.gitignore` the first time (decision 7).

use super::consent;
use super::engine;
use super::external;
use super::page::{Page, Shot};
use super::record::{Recorder, Saved};
use super::scenario::{self, Action, Host, Step};
use super::secret;
use crate::bridge::AppState;
use crate::browser::{self, BrowserEvent};
use crate::panels::PanelRoots;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

/// What the user is asked about an outside site's frame; the question goes on "a page on <site>".
const FRAME_ACTION: &str = "read and use, until this tab opens another page, a frame with";

pub const ARTEFACTS: &str = ".keryx/browser";

fn arg_u64(params: &Value, key: &str) -> Option<u64> {
    params.get("arguments").and_then(|a| a.get(key)).and_then(|v| v.as_u64())
}

fn arg_str<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get("arguments").and_then(|a| a.get(key)).and_then(|v| v.as_str())
}

fn arg_bool(params: &Value, key: &str) -> bool {
    params.get("arguments").and_then(|a| a.get(key)).and_then(|v| v.as_bool()).unwrap_or(false)
}

/// `.keryx/browser/<kind>` in `root`, created, with `.keryx/browser/` ignored by git when the
/// project is a git repository.
pub fn artefact_dir(root: &Path, kind: &str) -> Result<PathBuf, String> {
    let dir = root.join(ARTEFACTS).join(kind);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    if root.join(".git").exists() {
        ensure_ignored(&root.join(".gitignore"))?;
    }
    Ok(dir)
}

/// Add `.keryx/browser/` to a `.gitignore` that does not list it yet.
pub fn ensure_ignored(gitignore: &Path) -> Result<(), String> {
    let text = std::fs::read_to_string(gitignore).unwrap_or_default();
    let listed = text.lines().map(str::trim).any(|l| l == ".keryx/browser/" || l == ".keryx/browser" || l == "/.keryx/browser/" || l == ".keryx/" || l == ".keryx");
    if listed {
        return Ok(());
    }
    let mut next = text;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str("# Keryx browser panel: screenshots, recordings, run reports\n.keryx/browser/\n");
    std::fs::write(gitignore, next).map_err(|e| format!("Could not update {}: {e}", gitignore.display()))
}

/// The time as a part of a file's name that sorts by it. In base 36: as plain digits the agent's side
/// takes it for a phone number and masks it, and the path is of no use.
fn stamp() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    base36(ms as u64)
}

fn base36(mut n: u64) -> String {
    let mut digits = Vec::new();
    while n > 0 || digits.is_empty() {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
    }
    digits.iter().rev().collect()
}

fn pretty(v: &impl serde::Serialize) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// Where a tool acts: the panel's own browser (`browser_*`), or the user's own Chrome (`chrome_*`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Panel,
    UserChrome,
}

/// The `browser_*` tool a `chrome_*` tool runs in the user's Chrome; `None` for another name.
pub fn chrome_tool(name: &str) -> Option<String> {
    name.strip_prefix("chrome_").map(|rest| format!("browser_{rest}"))
}

fn tab_line(app: &AppHandle, window: &str, place: Place, session_id: &Option<String>, id: u64) -> String {
    let tabs = match place {
        Place::Panel => engine::list_for(app, window, session_id),
        Place::UserChrome => external::list(app, window),
    };
    tabs.into_iter().find(|t| t.id == id).map(|t| pretty(&t)).unwrap_or_default()
}

/// Run one `browser_*` tool for project view `window` in the panel's browser.
pub fn call(app: &AppHandle, window: &str, session_id: &Option<String>, name: &str, params: &Value) -> Result<String, String> {
    let env = app.state::<AppState>().user_environment();
    let hidden = |text: String| secret::hide(&env, text);
    run(app, window, name, params, Place::Panel, session_id).map(hidden).map_err(hidden)
}

/// Run one `chrome_*` tool for project view `window`: the `browser_*` tool of the same name, in the
/// user's own Chrome, on tabs the agent opened there.
///
/// Project-wide by design, unlike the `browser_*` tools: the user's Chrome is one connection per
/// app, its agent tabs are not owned by a session, and the agents of every session of the project
/// share them (the tool descriptions say so). Each site still asks the user first (`consent`), and
/// the acting ones keep keryx's untrusted-content floor (`panel_mcp::FLOOR_TOOLS`).
pub fn call_in_chrome(app: &AppHandle, window: &str, name: &str, params: &Value) -> Result<String, String> {
    let tool = chrome_tool(name).ok_or_else(|| format!("Unknown tool {name}"))?;
    run(app, window, &tool, params, Place::UserChrome, &None)
}

/// Save image bytes as a project artefact and return the path.
fn save_shot(app: &AppHandle, window: &str, place: Place, id: u64, page: &Page, shot: &Shot, format: &str) -> Result<(PathBuf, usize), String> {
    let bytes = page.screenshot(shot, format)?;
    let root = app.state::<PanelRoots>().get(window).ok_or("This project has no folder registered")?;
    let ext = match format {
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        _ => "png",
    };
    let prefix = if place == Place::UserChrome { "chrome-tab" } else { "tab" };
    let path = artefact_dir(&root, "screenshots")?.join(format!("{prefix}-{id}-{}.{ext}", stamp()));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok((path, bytes.len()))
}

/// How many recordings a project keeps.
const RECORDINGS: usize = 30;

fn save_video(app: &AppHandle, window: &str, id: u64, recorder: Recorder) -> Result<(PathBuf, Saved), String> {
    let root = app.state::<PanelRoots>().get(window).ok_or("This project has no folder registered")?;
    let dir = artefact_dir(&root, "recordings")?;
    let path = dir.join(format!("run-{}-tab-{id}.mp4", stamp()));
    let saved = recorder.finish(&path)?;
    keep_newest(&dir, RECORDINGS);
    Ok((path, saved))
}

/// The recording of a run that `path` names, in the project at `root`; no other file.
pub fn recording(root: &Path, path: &str) -> Result<PathBuf, String> {
    let gone = |_| "The video is not there any more; the newest 30 are kept.".to_string();
    let real = Path::new(path).canonicalize().map_err(gone)?;
    let dir = root.join(ARTEFACTS).join("recordings").canonicalize().map_err(gone)?;
    let name = real.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if real.parent() != Some(&dir) || !name.starts_with("run-") || !name.ends_with(".mp4") || !real.is_file() {
        return Err("This is not a video of a browser test of this project".into());
    }
    Ok(real)
}

/// `answer` with `more` (lines, each after a line break) right after its first line, the outcome.
fn after_outcome(answer: &str, more: &str) -> String {
    let (outcome, rest) = answer.split_at(answer.find('\n').unwrap_or(answer.len()));
    format!("{outcome}{more}{rest}")
}

/// Remove all but the newest `keep` recordings of runs; a file under any other name is not ours.
fn keep_newest(dir: &Path, keep: usize) {
    let mut ours: Vec<(u64, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let (at, tab) = name.strip_prefix("run-")?.strip_suffix(".mp4")?.split_once("-tab-")?;
            tab.parse::<u64>().ok()?;
            // Earlier builds wrote the milliseconds in plain digits.
            let plain = at.len() == 13 && at.bytes().all(|b| b.is_ascii_digit());
            Some((u64::from_str_radix(at, if plain { 10 } else { 36 }).ok()?, e.path()))
        })
        .collect();
    ours.sort();
    for (_, path) in ours.iter().rev().skip(keep) {
        let _ = std::fs::remove_file(path);
    }
}

/// The project's files `names` as absolute paths, for a page to receive. Only files inside the
/// project, and only a page of the user's own machine: what leaves it is the user's to send.
pub fn upload_files(root: &Path, names: &[String], addresses: &[String]) -> Result<Vec<String>, String> {
    if let Some(site) = addresses.iter().find_map(|a| consent::origin_key(a)) {
        return Err(format!("The agent uploads files only to local pages, not to {site}. Ask the user to choose the file there."));
    }
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    names
        .iter()
        .map(|name| {
            let path = root.join(name).canonicalize().map_err(|e| format!("Could not read {name}: {e}"))?;
            if !path.starts_with(&root) || !path.is_file() {
                return Err(format!("{name} is not a file of this project"));
            }
            Ok(path.to_string_lossy().into_owned())
        })
        .collect()
}

/// A tab the agent acts on, as `scenario` needs it.
struct Target<'a> {
    app: &'a AppHandle,
    window: &'a str,
    session_id: &'a Option<String>,
    place: Place,
    id: u64,
    /// The outside site the user last agreed to (`consent::origin_key`).
    agreed: Mutex<Option<String>>,
    /// The number of the run the panel shows, if it is one.
    run: Option<u64>,
}

impl<'a> Target<'a> {
    /// Tab `id` on the outside site the user has just agreed to, if it is on one.
    fn on(app: &'a AppHandle, window: &'a str, session_id: &'a Option<String>, place: Place, id: u64, agreed: Option<String>) -> Target<'a> {
        Target { app, window, session_id, place, id, agreed: Mutex::new(agreed), run: None }
    }

    fn chrome(&self) -> bool {
        self.place == Place::UserChrome
    }

    fn address(&self, page: &Page) -> String {
        if self.chrome() { page.url() } else { engine::consent_url(self.app, self.window, self.id) }
    }
}

/// The runs under way that the user can stop (`browser_run_stop`), by their number.
#[derive(Default)]
pub struct Runs {
    next: AtomicU64,
    live: Mutex<HashMap<u64, (String, Arc<AtomicBool>)>>,
    /// The tabs something is being done on.
    busy: Mutex<HashSet<u64>>,
}

/// One tab, for one action or run at a time: the site a page is held to is the page's, so the end of
/// one would lift the guard of another. The user's Repeat can meet the agent's own work.
struct Acting<'a>(&'a Runs, u64);

impl Runs {
    fn act_on(&self, tab: u64) -> Result<Acting<'_>, String> {
        match self.busy.lock().unwrap().insert(tab) {
            true => Ok(Acting(self, tab)),
            false => Err("Something else is being done on this tab: a browser test or another action. Nothing was done; try again when it has ended.".into()),
        }
    }
}

impl Drop for Acting<'_> {
    fn drop(&mut self) {
        self.0.busy.lock().unwrap().remove(&self.1);
    }
}

impl Runs {
    /// Stop run `run` of project view `window`; one that is over already is nothing to stop.
    pub fn stop(&self, window: &str, run: u64) {
        if let Some((_, stop)) = self.live.lock().unwrap().get(&run).filter(|(w, _)| w == window) {
            stop.store(true, Ordering::SeqCst);
        }
    }
}

/// A run the panel shows from its first step until this is dropped.
struct Shown<'a> {
    app: &'a AppHandle,
    window: &'a str,
    session_id: &'a Option<String>,
    tab: u64,
    run: u64,
    stop: Arc<AtomicBool>,
}

impl<'a> Shown<'a> {
    fn begin(app: &'a AppHandle, window: &'a str, session_id: &'a Option<String>, tab: u64) -> Shown<'a> {
        let runs = app.state::<Runs>();
        let run = runs.next.fetch_add(1, Ordering::SeqCst) + 1;
        let stop = Arc::new(AtomicBool::new(false));
        runs.live.lock().unwrap().insert(run, (window.to_string(), stop.clone()));
        Shown { app, window, session_id, tab, run, stop }
    }
}

impl Drop for Shown<'_> {
    fn drop(&mut self) {
        self.app.state::<Runs>().live.lock().unwrap().remove(&self.run);
        browser::emit_event(self.app, self.window, self.session_id, BrowserEvent::RunEnded { id: self.tab, run: self.run });
    }
}

impl Host for Target<'_> {
    fn step(&self, at: usize, of: usize, title: &str) {
        if let Some(run) = self.run {
            let event = BrowserEvent::RunStep { id: self.id, run, step: at, of, title: title.into() };
            browser::emit_event(self.app, self.window, self.session_id, event);
        }
    }

    fn allow(&self, page: &Page) -> Result<(), String> {
        if self.may_read(page) {
            return Ok(());
        }
        let current = || self.address(page);
        let address = if self.chrome() {
            consent::confirm_current_in_chrome(self.app, self.window, "go on testing on", current)?
        } else {
            consent::confirm_current(self.app, self.window, "go on testing on", current)?
        };
        *self.agreed.lock().unwrap() = consent::origin_key(&address);
        Ok(())
    }

    fn may_read(&self, page: &Page) -> bool {
        consent::same_site(&self.address(page), &self.agreed.lock().unwrap())
    }

    fn site(&self) -> Option<String> {
        self.agreed.lock().unwrap().clone()
    }

    fn open(&self, page: &Page, url: &str) -> Result<(), String> {
        let url = browser::normalize_url(url)?;
        if !browser::page_allowed(&url, crate::navigation::dev_url(self.app).as_ref()) {
            return Err(format!("The browser panel does not open {url}"));
        }
        if self.chrome() {
            consent::confirm_in_chrome(self.app, self.window, "open", url.as_str())?;
        } else {
            consent::confirm(self.app, self.window, "open", url.as_str())?;
        }
        *self.agreed.lock().unwrap() = consent::origin_key(url.as_str());
        page.navigate(url.as_str())
    }

    fn resize(&self, page: &Page, size: Option<(u32, u32)>) -> Result<(), String> {
        let size = size.map(|(w, h)| (w.clamp(200, 4000), h.clamp(200, 4000)));
        if !self.chrome() {
            return engine::resize(self.app, self.window, self.session_id, self.id, size);
        }
        match size {
            Some((w, h)) => page.call("Emulation.setDeviceMetricsOverride", serde_json::json!({ "width": w, "height": h, "deviceScaleFactor": 0, "mobile": false })),
            None => page.call("Emulation.clearDeviceMetricsOverride", serde_json::json!({})),
        }
        .map(|_| ())
    }

    fn files(&self, names: &[String], addresses: &[String]) -> Result<Vec<String>, String> {
        let root = self.app.state::<PanelRoots>().get(self.window).ok_or("This project has no folder registered")?;
        upload_files(&root, names, addresses)
    }

    fn secret(&self, name: &str) -> Result<String, String> {
        if self.chrome() {
            return Err("Passwords are filled in only in the browser panel, not in the user's own Chrome".into());
        }
        secret::value(&self.app.state::<AppState>().user_environment(), name)
    }

    fn screenshot(&self, page: &Page, shot: &Shot) -> Result<String, String> {
        save_shot(self.app, self.window, self.place, self.id, page, shot, "png").map(|(path, _)| path.display().to_string())
    }
}

/// Where the project keeps its Playwright tests: what its config says, `e2e` otherwise.
fn tests_dir(root: &Path) -> String {
    let config = ["ts", "js", "mts", "mjs", "cts", "cjs"].iter().find_map(|ext| std::fs::read_to_string(root.join(format!("playwright.config.{ext}"))).ok());
    let named = config.as_deref().and_then(|text| {
        let rest = text.lines().find_map(|l| l.trim_start().strip_prefix("testDir"))?.trim_start().strip_prefix(':')?.trim_start();
        let quote = rest.chars().next().filter(|c| "\"'`".contains(*c))?;
        rest[1..].split(quote).next().map(|d| d.trim_start_matches("./").trim_end_matches('/').to_string())
    });
    named.unwrap_or_else(|| "e2e".into())
}

/// A test saved in the project.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedTest {
    /// In the project.
    pub path: String,
    /// The project has Playwright's test runner.
    pub playwright: bool,
}

/// Write `code` as a new Playwright test of the project, called after `name`.
pub fn save_test(root: &Path, name: &str, code: &str) -> Result<SavedTest, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let words: Vec<_> = name.to_ascii_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect();
    let mut stem: String = words.join("-").chars().take(50).collect();
    stem.truncate(stem.trim_end_matches('-').len());
    if stem.is_empty() {
        stem = "browser-test".into();
    }
    let folder = tests_dir(&root);
    let dir = root.join(&folder);
    // Seen before anything is made: neither `..` nor a link leads out of the project.
    let there = dir.ancestors().find(|d| d.exists()).and_then(|d| d.canonicalize().ok());
    if Path::new(&folder).components().any(|c| !matches!(c, std::path::Component::Normal(_) | std::path::Component::CurDir)) || !there.is_some_and(|d| d.starts_with(&root)) {
        return Err(format!("The folder of the project's tests, {folder}, is outside the project"));
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {folder}: {e}"))?;
    for n in 1..1000 {
        let file = if n == 1 { format!("{stem}.spec.ts") } else { format!("{stem}-{n}.spec.ts") };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&file)) {
            Ok(mut f) => {
                std::io::Write::write_all(&mut f, code.as_bytes()).map_err(|e| format!("Could not write {file}: {e}"))?;
                let playwright = std::fs::read_to_string(root.join("package.json")).is_ok_and(|p| p.contains("\"@playwright/test\""));
                let path = Path::new(&folder).join(file).display().to_string();
                return Ok(SavedTest { path, playwright });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Could not write {file}: {e}")),
        }
    }
    Err("There are too many tests of this name".into())
}

/// The step a single-action tool's arguments mean, and the words the user is asked with; `None` for a
/// tool that is no action.
fn single_step(name: &str, params: &Value) -> Result<Option<(&'static str, Step)>, String> {
    let reference = |key: &str| -> Result<super::agent::Locator, String> { arg_str(params, key).map(Into::into).ok_or_else(|| format!("{key} is required")) };
    let string = |key: &str| arg_str(params, key).map(String::from);
    let strings = |key: &str| -> Vec<String> {
        params.pointer(&format!("/arguments/{key}")).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
    };
    let number = |key: &str| params.pointer(&format!("/arguments/{key}")).and_then(Value::as_f64).unwrap_or(0.0);
    let (verb, mut step) = match name {
        "browser_click" => ("click", Step { target: Some(reference("ref")?), ..Step::new(if arg_bool(params, "double") { Action::DoubleClick } else { Action::Click }) }),
        "browser_hover" => ("hover", Step { target: Some(reference("ref")?), ..Step::new(Action::Hover) }),
        "browser_type" => (
            "type into",
            Step { target: Some(reference("ref")?), text: string("text"), text_env: string("text_env"), submit: arg_bool(params, "submit"), ..Step::new(Action::Fill) },
        ),
        "browser_select" => ("choose an option on", Step { target: Some(reference("ref")?), options: strings("options"), ..Step::new(Action::Select) }),
        "browser_press_key" => ("press keys on", Step { target: arg_str(params, "ref").map(Into::into), key: Some(string("key").ok_or("key is required")?), ..Step::new(Action::Press) }),
        "browser_scroll" => ("scroll", Step { target: arg_str(params, "ref").map(Into::into), to: string("to"), dx: number("dx"), dy: number("dy"), ..Step::new(Action::Scroll) }),
        "browser_drag" => ("drag on", Step { target: Some(reference("ref")?), onto: Some(reference("onto")?), ..Step::new(Action::Drag) }),
        "browser_upload" => ("upload files to", Step { target: Some(reference("ref")?), files: strings("files"), ..Step::new(Action::Upload) }),
        "browser_resize" => {
            let size = |key: &str| arg_u64(params, key).map(|n| n.min(4000) as u32);
            ("resize", Step { width: size("width"), height: size("height"), ..Step::new(Action::Resize) })
        }
        _ => return Ok(None),
    };
    step.accept_dialog = params.pointer("/arguments/accept_dialog").and_then(Value::as_bool);
    step.dialog_text = string("dialog_text");
    Ok(Some((verb, step)))
}

fn run(app: &AppHandle, window: &str, name: &str, params: &Value, place: Place, session_id: &Option<String>) -> Result<String, String> {
    let tab_arg = arg_u64(params, "tab");
    let chrome = place == Place::UserChrome;
    // Every action and every read on a page asks first when the page is not local (decision 2,
    // reads included); the address comes from the browser and is checked again after the answer.
    // The user's own Chrome keeps grants of its own, apart from the panel's.
    // Which outside site the last question was about: the page may have left it by the time this is used.
    let agreed = std::cell::RefCell::new(None);
    // Without a verb nothing is done with the page as it is, and nothing asked.
    let guarded = |verb: Option<&str>, reveal: bool| -> Result<(u64, std::sync::Arc<super::page::Page>), String> {
        if chrome {
            let (id, page) = external::page(app, window, tab_arg)?;
            if let Some(verb) = verb {
                *agreed.borrow_mut() = consent::origin_key(&consent::confirm_current_in_chrome(app, window, verb, || page.url())?);
            }
            page.allow_frames(consent::granted(app, window, true));
            return Ok((id, page));
        }
        let (id, page) = engine::page_for(app, window, session_id, tab_arg)?;
        if let Some(verb) = verb {
            *agreed.borrow_mut() = consent::origin_key(&consent::confirm_current(app, window, verb, || engine::consent_url(app, window, id))?);
        }
        page.allow_frames(consent::granted(app, window, false));
        if reveal {
            engine::reveal(app, window, session_id, id);
        }
        Ok((id, page))
    };
    let with_geometry = |verb: Option<&str>, reveal| {
        let target = guarded(verb, reveal)?;
        if !chrome {
            engine::prepare_page(app, window, target.0);
        }
        Ok::<_, String>(target)
    };
    let act = |verb: &str| with_geometry(Some(verb), true);
    let read = |verb: &str| guarded(Some(verb), false);
    let line = |id: u64| tab_line(app, window, place, session_id, id);
    let tabs = || match place {
        Place::Panel => engine::list_for(app, window, session_id),
        Place::UserChrome => external::list(app, window),
    };
    // The answer about tab `id`, and the tabs it opened: a popup is a tab of its own.
    let with_tabs = |text: String, id: u64, before: &[browser::BrowserTabInfo]| {
        let opened: Vec<String> = tabs()
            .into_iter()
            .filter(|t| !before.iter().any(|b| b.id == t.id))
            .map(|t| format!("opened tab {}: {}", t.id, t.url))
            .collect();
        let opened = if opened.is_empty() { String::new() } else { format!("\n{}", opened.join("\n")) };
        format!("{text}{opened}\nnow {}", line(id))
    };
    let runs = app.state::<Runs>();
    if let Some((verb, step)) = single_step(name, params)? {
        let before = tabs();
        let (id, page) = act(verb)?;
        let _acting = runs.act_on(id)?;
        let target = Target::on(app, window, session_id, place, id, agreed.take());
        return scenario::single(&page, &target, &step).map(|text| with_tabs(text, id, &before));
    }
    match name {
        "browser_tabs" => Ok(pretty(&tabs())),
        "browser_run" => {
            let steps = params.pointer("/arguments/steps").cloned().unwrap_or(Value::Null);
            let steps: Vec<Step> = serde_json::from_value(steps).map_err(|e| format!("steps: {e}"))?;
            let before = tabs();
            scenario::check(&steps)?;
            // A run that opens a page needs none to begin with.
            let open = if chrome { external::page(app, window, tab_arg).is_ok() } else { engine::page_for(app, window, session_id, tab_arg).is_ok() };
            if !open && tab_arg.is_none() && steps[0].action == Action::Navigate {
                if chrome {
                    external::open_tab(app, window, "about:blank")?;
                } else {
                    engine::open_tab_for(app, window, "about:blank", session_id.clone())?;
                }
            }
            // A run that opens a page first asks for that one, not for the page the tab shows now.
            let verb = (steps[0].action != Action::Navigate).then_some("run a test on");
            let (id, page) = with_geometry(verb, true)?;
            let _acting = runs.act_on(id)?;
            let mut target = Target::on(app, window, session_id, place, id, agreed.take());
            // The panel shows its own browser's runs only.
            let shown = (!chrome).then(|| Shown::begin(app, window, session_id, id));
            target.run = shown.as_ref().map(|s| s.run);
            let size = if chrome { None } else { engine::size_of(app, window, id) };
            let recorder = arg_bool(params, "record").then(|| {
                if chrome {
                    return Err("only the browser panel is recorded".to_string());
                }
                let sizes: Vec<_> = steps.iter().filter_map(|s| s.width.zip(s.height)).collect();
                Recorder::start(&page, target.site(), &sizes)
            });
            let run = || scenario::run(&page, &target, &steps, scenario::RUN_LIMIT);
            let result = match &shown {
                Some(s) => super::cancel::stoppable(s.run, s.stop.clone(), run),
                None => run(),
            };
            drop(shown);
            // The run is what was asked for: without its video it is still told as it went.
            // Nobody asks for the video of a run that was given up.
            let recorder = recorder.filter(|_| super::cancel::check().is_ok());
            let video = recorder.map(|r| match r.and_then(|r| save_video(app, window, id, r)) {
                Ok((path, v)) => {
                    let cut = v.cut.map(|e| format!("; it breaks off before the end of the run: {e}")).unwrap_or_default();
                    format!("\nvideo of the run for the user: {} ({:.1} s, {} KB){cut}", path.display(), v.ms as f64 / 1000.0, v.bytes.div_ceil(1024))
                }
                Err(e) => format!("\nno video of the run: {e}"),
            });
            let video = video.unwrap_or_default();
            // A size the run gave the page is the run's alone.
            if steps.iter().any(|s| s.action == Action::Resize) {
                let _ = target.resize(&page, size);
            }
            match result {
                Ok(text) => Ok(with_tabs(after_outcome(&text, &video), id, &before)),
                Err(text) => Err(with_tabs(after_outcome(&text, &video), id, &before)),
            }
        }
        "browser_tab" => {
            let action = arg_str(params, "action").ok_or("action is required")?;
            let step = |action| Step::new(action);
            let step = match action {
                "back" => step(Action::Back),
                "forward" => step(Action::Forward),
                "reload" => step(Action::Reload),
                "close" => {
                    let id = tab_arg.ok_or("tab is required to close one")?;
                    let (_, page) = if chrome { external::page(app, window, tab_arg)? } else { engine::page_for(app, window, session_id, tab_arg)? };
                    page.close();
                    return Ok(format!("closed tab {id}"));
                }
                "show" => {
                    let id = tab_arg.ok_or("tab is required to show one")?;
                    if chrome {
                        external::page(app, window, tab_arg)?.1.call("Page.bringToFront", serde_json::json!({}))?;
                    } else {
                        engine::page_for(app, window, session_id, tab_arg)?;
                        engine::reveal(app, window, session_id, id);
                    }
                    return Ok(format!("now {}", line(id)));
                }
                other => return Err(format!("Unknown action {other}: use back, forward, reload, show or close")),
            };
            let before = tabs();
            let (id, page) = act("move in the history of")?;
            let _acting = runs.act_on(id)?;
            let target = Target::on(app, window, session_id, place, id, agreed.take());
            scenario::single(&page, &target, &step).map(|text| with_tabs(text, id, &before))
        }
        "browser_navigate" => {
            let url = browser::normalize_url(arg_str(params, "url").ok_or("url is required")?)?;
            if !browser::page_allowed(&url, crate::navigation::dev_url(app).as_ref()) {
                return Err(format!("The browser panel does not open {url}"));
            }
            if chrome {
                consent::confirm_in_chrome(app, window, "open", url.as_str())?;
                let existing = if arg_bool(params, "new_tab") { None } else { external::page(app, window, tab_arg).ok() };
                let id = match existing {
                    Some((id, page)) => {
                        page.navigate(url.as_str())?;
                        id
                    }
                    None => external::open_tab(app, window, url.as_str())?,
                };
                return Ok(line(id));
            }
            let existing = engine::navigation_tab(app, window, session_id, tab_arg, arg_bool(params, "new_tab"))?;
            consent::confirm(app, window, "open", url.as_str())?;
            let id = match existing {
                Some((id, page)) => {
                    engine::reveal(app, window, session_id, id);
                    engine::prepare_page(app, window, id);
                    page.navigate(url.as_str())?;
                    id
                }
                None => {
                    let info = engine::open_tab_for(app, window, url.as_str(), session_id.clone())?;
                    engine::reveal(app, window, session_id, info.id);
                    info.id
                }
            };
            Ok(line(id))
        }
        "browser_snapshot" => {
            let (id, page) = with_geometry(Some("read"), false)?;
            let site = agreed.take();
            // The page may move while the user is asked about its frames.
            let read = || {
                page.hold_to(Some(site.clone()));
                let snap = page.snapshot();
                page.hold_to(None);
                snap
            };
            let document = page.mark().documents;
            let mut snap = read()?;
            if arg_bool(params, "frames") && !snap.outside.is_empty() {
                let mut sites: Vec<(String, &String)> = snap.outside.iter().filter_map(|u| Some((consent::origin_key(u)?, u))).collect();
                sites.sort();
                sites.dedup_by(|a, b| a.0 == b.0);
                for (site, url) in sites {
                    if chrome {
                        consent::confirm_in_chrome(app, window, FRAME_ACTION, url)?;
                    } else {
                        consent::confirm(app, window, FRAME_ACTION, url)?;
                    }
                    page.allow_frame_on(document, site);
                }
                snap = read()?;
            }
            let (url, title) = page.url_and_title();
            let more = if snap.truncated { "\n[snapshot truncated]" } else { "" };
            Ok(format!("tab {id} — {title} — {url}\n{}{more}", snap.text))
        }
        "browser_screenshot" => {
            let (id, page) = with_geometry(Some("take a screenshot of"), false)?;
            let format = arg_str(params, "format").unwrap_or("png");
            let shot = match (arg_str(params, "ref"), arg_bool(params, "full_page")) {
                (Some(r), _) => Shot::Element(r.into()),
                (None, true) => Shot::FullPage,
                (None, false) => Shot::Viewport,
            };
            page.hold_to(Some(agreed.take()));
            let saved = save_shot(app, window, place, id, &page, &shot, format);
            page.hold_to(None);
            let (path, size) = saved?;
            let what = match shot {
                Shot::Element(r) => format!("element {r}"),
                Shot::FullPage => "whole page".into(),
                _ => "visible page".into(),
            };
            Ok(format!("Saved a screenshot of the {what} ({size} bytes) to {}", path.display()))
        }
        "browser_console" => {
            let (_, page) = read("read the console of")?;
            let limit = arg_u64(params, "limit").unwrap_or(100).clamp(1, 500) as usize;
            let lines: Vec<String> = page.console(limit).iter().map(|e| format!("[{}] {}", e.level, e.text)).collect();
            Ok(if lines.is_empty() { "No console messages since the tab opened.".into() } else { lines.join("\n") })
        }
        "browser_network" => {
            let (_, page) = read("read the network log of")?;
            if let Some(req) = arg_str(params, "request_id") {
                return page.response_body(req, 20_000);
            }
            let limit = arg_u64(params, "limit").unwrap_or(100).clamp(1, 500) as usize;
            let rows: Vec<String> = page
                .network(limit, arg_str(params, "filter"))
                .iter()
                .map(|n| {
                    let status = n.failed.clone().unwrap_or_else(|| n.status.map(|s| s.to_string()).unwrap_or_else(|| "…".into()));
                    format!("{} {} {} [{}] id={}", n.method, status, n.url, n.resource_type, n.id)
                })
                .collect();
            Ok(if rows.is_empty() { "No requests recorded.".into() } else { rows.join("\n") })
        }
        other => Err(format!("Unknown tool {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_tools_run_the_browser_tool_of_the_same_name() {
        assert_eq!(chrome_tool("chrome_navigate").as_deref(), Some("browser_navigate"));
        assert_eq!(chrome_tool("chrome_tabs").as_deref(), Some("browser_tabs"));
        assert_eq!(chrome_tool("browser_click"), None);
    }

    #[test]
    fn only_old_recordings_of_runs_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(base36(1_766_959_123_456), "mjq9u9ds");
        for name in ["run-z-tab-1.mp4", "run-10-tab-1.mp4", "run-11-tab-2.mp4", "run-1-tab-mine.mp4", "demo.mp4"] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        // From an earlier build, and older than the others.
        std::fs::write(dir.path().join("run-0000000000001-tab-1.mp4"), "x").unwrap();
        keep_newest(dir.path(), 2);
        let mut left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["demo.mp4", "run-1-tab-mine.mp4", "run-10-tab-1.mp4", "run-11-tab-2.mp4"]);
    }

    #[test]
    fn a_tab_is_acted_on_by_one_at_a_time() {
        let runs = Runs::default();
        let first = runs.act_on(1).unwrap();
        assert!(runs.act_on(1).is_err_and(|e| e.contains("Nothing was done")));
        assert!(runs.act_on(2).is_ok());
        drop(first);
        assert!(runs.act_on(1).is_ok());
    }

    #[test]
    fn a_saved_test_is_a_new_file_of_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(&root).unwrap();
        let save = |name: &str| save_test(&root, name, "code");
        assert_eq!(save("Sign in: «OK» / Saved!").unwrap(), SavedTest { path: "e2e/sign-in-ok-saved.spec.ts".into(), playwright: false });
        assert_eq!(save("sign in ok saved").unwrap().path, "e2e/sign-in-ok-saved-2.spec.ts");
        assert_eq!(save("../../Вход").unwrap().path, "e2e/browser-test.spec.ts");
        assert_eq!(std::fs::read_to_string(root.join("e2e/browser-test.spec.ts")).unwrap(), "code");

        std::fs::write(root.join("package.json"), r#"{"devDependencies":{"@playwright/test":"1"}}"#).unwrap();
        std::fs::write(root.join("playwright.config.ts"), "export default defineConfig({\n  testDir: './tests/ui/',\n})").unwrap();
        assert_eq!(save("a").unwrap(), SavedTest { path: "tests/ui/a.spec.ts".into(), playwright: true });
        std::fs::write(root.join("playwright.config.ts"), "{\n testDir: \"../out\" }").unwrap();
        assert!(save("a").unwrap_err().contains("outside"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), root.join("link")).unwrap();
            std::fs::write(root.join("playwright.config.ts"), "{\n testDir: \"link/new\" }").unwrap();
            assert!(save("a").unwrap_err().contains("outside"));
            assert!(!dir.path().join("new").exists());
        }
    }

    #[test]
    fn a_video_is_told_right_after_the_outcome() {
        assert_eq!(after_outcome("PASSED: 1 steps in 2 ms\n1 ok", "\nvideo"), "PASSED: 1 steps in 2 ms\nvideo\n1 ok");
        assert_eq!(after_outcome("The page cannot be read", "\nvideo"), "The page cannot be read\nvideo");
        assert_eq!(after_outcome("a\nb", ""), "a\nb");
    }

    #[test]
    fn only_a_recording_of_the_project_is_shown() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        let recordings = artefact_dir(&root, "recordings").unwrap();
        for file in [recordings.join("run-a-tab-1.mp4"), recordings.join("mine.mp4"), root.join("run-b-tab-1.mp4"), dir.path().join("run-c-tab-1.mp4")] {
            std::fs::write(file, "x").unwrap();
        }
        let shown = |path: PathBuf| recording(&root, path.to_str().unwrap());
        assert!(shown(recordings.join("run-a-tab-1.mp4")).is_ok());
        for bad in [recordings.join("mine.mp4"), root.join("run-b-tab-1.mp4"), recordings.join("../../../../run-c-tab-1.mp4"), recordings.join("run-z-tab-1.mp4")] {
            assert!(shown(bad.clone()).is_err(), "{}", bad.display());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("run-c-tab-1.mp4"), recordings.join("run-d-tab-1.mp4")).unwrap();
            assert!(shown(recordings.join("run-d-tab-1.mp4")).is_err());
        }
    }

    #[test]
    fn only_the_projects_own_files_go_to_a_local_page() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(root.join("fixtures")).unwrap();
        std::fs::write(root.join("fixtures/a.png"), "x").unwrap();
        std::fs::write(dir.path().join("secret.txt"), "x").unwrap();
        let local = ["http://localhost:3000/".to_string()];
        let names = |n: &str| vec![n.to_string()];
        let ok = upload_files(&root, &names("fixtures/a.png"), &local).unwrap();
        assert!(Path::new(&ok[0]).is_absolute() && ok[0].ends_with("fixtures/a.png"));
        for bad in ["../secret.txt", "fixtures", "none.png", dir.path().join("secret.txt").to_str().unwrap()] {
            assert!(upload_files(&root, &names(bad), &local).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("secret.txt"), root.join("link.txt")).unwrap();
            assert!(upload_files(&root, &names("link.txt"), &local).is_err());
        }
        // The frame that gets the file counts too, not only the page around it.
        let framed = [local[0].clone(), "https://files.example/drop".to_string()];
        assert!(upload_files(&root, &names("fixtures/a.png"), &framed).unwrap_err().contains("files.example"));
    }

    #[test]
    fn the_single_action_tools_become_steps() {
        let of = |name: &str, args: Value| single_step(name, &serde_json::json!({ "arguments": args })).unwrap().unwrap().1;
        assert_eq!(of("browser_click", serde_json::json!({ "ref": "e1", "double": true })).action, Action::DoubleClick);
        let s = of("browser_select", serde_json::json!({ "ref": "e2", "options": ["Pro"], "accept_dialog": true }));
        assert_eq!((s.options, s.accept_dialog), (vec!["Pro".to_string()], Some(true)));
        assert_eq!(of("browser_scroll", serde_json::json!({ "dy": -300 })).dy, -300.0);
        assert!(single_step("browser_click", &serde_json::json!({ "arguments": {} })).is_err());
        assert!(single_step("browser_console", &Value::Null).unwrap().is_none());
    }

    #[test]
    fn the_artefact_folder_is_ignored_once() {
        let dir = tempfile::tempdir().unwrap();
        let gi = dir.path().join(".gitignore");
        std::fs::write(&gi, "node_modules/").unwrap();
        ensure_ignored(&gi).unwrap();
        ensure_ignored(&gi).unwrap();
        let text = std::fs::read_to_string(&gi).unwrap();
        assert_eq!(text.matches(".keryx/browser/").count(), 1);
        assert!(text.starts_with("node_modules/\n"));

        let other = dir.path().join("b.gitignore");
        std::fs::write(&other, ".keryx/\n").unwrap();
        ensure_ignored(&other).unwrap();
        assert_eq!(std::fs::read_to_string(&other).unwrap(), ".keryx/\n");
    }

    #[test]
    fn artefacts_go_under_the_project_and_git_learns_to_ignore_them() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        let shots = artefact_dir(dir.path(), "screenshots").unwrap();
        assert!(shots.ends_with(".keryx/browser/screenshots") && shots.is_dir());
        assert!(std::fs::read_to_string(dir.path().join(".gitignore")).unwrap().contains(".keryx/browser/"));

        let plain = tempfile::tempdir().unwrap();
        artefact_dir(plain.path(), "screenshots").unwrap();
        assert!(!plain.path().join(".gitignore").exists());
    }
}
