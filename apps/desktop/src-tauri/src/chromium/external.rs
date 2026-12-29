//! The user's own Google Chrome, for the agent's work on sites that need the user's sign-in (phase 3
//! of the browser plan). The panel's browser has a profile of its own; here the agent works in the
//! profile the user browses with, so it is opt-in twice over:
//!
//! - Chrome 144 and later lets a local app attach to that profile only after the user turns on
//!   remote debugging at chrome://inspect/#remote-debugging; Chrome then writes `DevToolsActivePort`
//!   and asks the user to allow the connection.
//! - The user connects from the browser panel (`user_chrome_connect`); the agent's `chrome_*` tools
//!   fail until then and after they disconnect.
//!
//! The agent of each project view opens its own tabs there (its first in a window of its own) and
//! acts on those only, never on the user's other tabs or another project's. Every site it opens, reads or acts on asks the user first, with grants of
//! its own apart from the panel's (`consent::confirm_in_chrome`). Disconnecting only drops the
//! connection: Chrome and its tabs stay as they are.

use super::cdp::Cdp;
use super::page::Page;
use crate::browser::BrowserTabInfo;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// How long connecting may take: Chrome holds the connection while it asks the user to allow it.
pub const CONNECT_WAIT: Duration = Duration::from_secs(90);

/// What the user is told when Chrome offers no debugging connection.
pub const ENABLE_HINT: &str = "Chrome is not open to the agent yet. In Chrome, open chrome://inspect/#remote-debugging and turn on remote debugging for this browser, then connect again; Chrome asks you to allow the connection.";

/// Whether the agent can use the user's Chrome, for the panel.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChromeStatus {
    pub connected: bool,
    /// Chrome's product string (`Chrome/159.0.8154.59`) while connected.
    pub version: Option<String>,
    /// How many tabs the agent has open there.
    pub tabs: usize,
}

struct Tab {
    id: u64,
    /// The project view whose agent opened it.
    window: String,
    page: Arc<Page>,
}

struct Connection {
    cdp: Arc<Cdp>,
    version: String,
    tabs: Vec<Tab>,
}

/// The connection to the user's Chrome, one for the app.
#[derive(Default)]
pub struct UserChrome {
    inner: Mutex<Option<Connection>>,
    /// A connect is waiting for Chrome (and the user's answer there): a second one is refused.
    connecting: AtomicBool,
    /// Grows with every disconnect: a connect that started before one is dropped when it ends.
    generation: AtomicU64,
}

/// The port and browser path in a `DevToolsActivePort` file (`9222\n/devtools/browser/<id>`).
pub fn parse_active_port(text: &str) -> Option<(u16, String)> {
    let mut lines = text.lines();
    let port: u16 = lines.next()?.trim().parse().ok().filter(|p| *p > 0)?;
    let path = lines.next()?.trim();
    let clean = path.starts_with("/devtools/browser/") && path.chars().all(|c| c.is_ascii_alphanumeric() || "/-_".contains(c));
    clean.then(|| (port, path.to_string()))
}

/// Chrome's `DevToolsActivePort` for the profile folder `chrome_root` the user browses with.
pub fn active_port_file(chrome_root: &Path) -> PathBuf {
    chrome_root.join("DevToolsActivePort")
}

fn status_of(c: Option<&Connection>) -> ChromeStatus {
    match c {
        Some(c) => ChromeStatus { connected: true, version: Some(c.version.clone()), tabs: c.tabs.len() },
        None => ChromeStatus::default(),
    }
}

/// Tell every window whether the agent can use the user's Chrome.
fn announce(app: &AppHandle) {
    let _ = app.emit("panel://user-chrome", status(app));
}

/// The connection's state; a connection Chrome closed is forgotten here.
pub fn status(app: &AppHandle) -> ChromeStatus {
    let chrome = app.state::<UserChrome>();
    let mut inner = chrome.inner.lock().unwrap();
    if inner.as_ref().is_some_and(|c| c.cdp.is_closed()) {
        *inner = None;
    }
    status_of(inner.as_ref())
}

/// Connect to the user's Chrome (blocks while Chrome asks the user to allow it).
pub fn connect(app: &AppHandle) -> Result<ChromeStatus, String> {
    let current = status(app);
    if current.connected {
        return Ok(current);
    }
    if app.state::<UserChrome>().connecting.swap(true, Ordering::SeqCst) {
        return Err("Keryx is already connecting to Chrome; answer Chrome's question there first".into());
    }
    let result = connect_now(app);
    app.state::<UserChrome>().connecting.store(false, Ordering::SeqCst);
    result
}

fn connect_now(app: &AppHandle) -> Result<ChromeStatus, String> {
    let generation = app.state::<UserChrome>().generation.load(Ordering::SeqCst);
    let root = super::cookies::chrome_root().filter(|r| r.is_dir()).ok_or("Google Chrome has no profile on this Mac")?;
    let text = std::fs::read_to_string(active_port_file(&root)).map_err(|_| ENABLE_HINT.to_string())?;
    let (port, path) = parse_active_port(&text).ok_or_else(|| ENABLE_HINT.to_string())?;
    let stream = super::ws::connect(port, &path, CONNECT_WAIT)?;
    let cdp = Cdp::over_websocket(stream)?;
    let version = match cdp.call_within(None, "Browser.getVersion", json!({}), CONNECT_WAIT) {
        Ok(v) => v.get("product").and_then(Value::as_str).unwrap_or("Chrome").to_string(),
        Err(e) => {
            cdp.close();
            return Err(format!("Chrome did not answer ({e}); allow the connection in Chrome and try again"));
        }
    };
    // To learn when the user closes a tab the agent opened.
    let events = cdp.subscribe();
    let _ = cdp.call(None, "Target.setDiscoverTargets", json!({ "discover": true }));
    {
        let chrome = app.state::<UserChrome>();
        let mut inner = chrome.inner.lock().unwrap();
        // The user disconnected while Chrome was asking: that wins, and this connection goes.
        if chrome.generation.load(Ordering::SeqCst) != generation {
            drop(inner);
            cdp.close();
            return Err("Disconnected from Chrome while connecting".into());
        }
        *inner = Some(Connection { cdp: cdp.clone(), version, tabs: Vec::new() });
    }
    let app2 = app.clone();
    std::thread::Builder::new()
        .name("user-chrome-events".into())
        .spawn(move || {
            while let Ok(ev) = events.recv() {
                if ev.method == "Target.targetDestroyed" {
                    let gone = ev.params.get("targetId").and_then(Value::as_str).unwrap_or("").to_string();
                    let chrome = app2.state::<UserChrome>();
                    let mut inner = chrome.inner.lock().unwrap();
                    if let Some(c) = inner.as_mut().filter(|c| Arc::ptr_eq(&c.cdp, &cdp)) {
                        c.tabs.retain(|t| t.page.target_id != gone);
                    }
                }
            }
            // Chrome quit or dropped the connection.
            {
                let chrome = app2.state::<UserChrome>();
                let mut inner = chrome.inner.lock().unwrap();
                if inner.as_ref().is_some_and(|c| Arc::ptr_eq(&c.cdp, &cdp)) {
                    *inner = None;
                }
            }
            announce(&app2);
        })
        .map_err(|e| e.to_string())?;
    announce(app);
    Ok(status(app))
}

/// Stop using the user's Chrome. Its tabs, the agent's included, stay open.
pub fn disconnect(app: &AppHandle) {
    let chrome = app.state::<UserChrome>();
    // A connect still waiting for Chrome is dropped when it ends.
    chrome.generation.fetch_add(1, Ordering::SeqCst);
    let gone = chrome.inner.lock().unwrap().take();
    // The socket closes now (pages hold the client too); the event thread then ends and announces it.
    if let Some(c) = gone {
        c.cdp.close();
    }
    announce(app);
}

fn cdp(app: &AppHandle) -> Result<Arc<Cdp>, String> {
    let chrome = app.state::<UserChrome>();
    let inner = chrome.inner.lock().unwrap();
    match inner.as_ref() {
        Some(c) if !c.cdp.is_closed() => Ok(c.cdp.clone()),
        _ => Err("The user's Chrome is not connected. Ask the user to connect it in the browser panel (the Chrome button by the address bar), or use the browser_* tools for the panel's own browser.".into()),
    }
}

/// The tabs project view `window`'s agent has open in the user's Chrome, as the tools list them.
pub fn list(app: &AppHandle, window: &str) -> Vec<BrowserTabInfo> {
    let pages: Vec<(u64, Arc<Page>)> = {
        let chrome = app.state::<UserChrome>();
        let inner = chrome.inner.lock().unwrap();
        inner
            .as_ref()
            .map(|c| c.tabs.iter().filter(|t| t.window == window).map(|t| (t.id, t.page.clone())).collect())
            .unwrap_or_default()
    };
    pages
        .into_iter()
        .map(|(id, page)| {
            let (url, title) = page.url_and_title();
            BrowserTabInfo { id, url, title, loading: false, active: false, size: None }
        })
        .collect()
}

/// Tab `id` of project view `window`'s agent there, or its newest when `id` is `None`.
pub fn page(app: &AppHandle, window: &str, id: Option<u64>) -> Result<(u64, Arc<Page>), String> {
    cdp(app)?;
    let chrome = app.state::<UserChrome>();
    let inner = chrome.inner.lock().unwrap();
    let tabs = inner.as_ref().map(|c| &c.tabs);
    let tab = match (tabs, id) {
        (Some(tabs), Some(id)) => tabs.iter().find(|t| t.id == id && t.window == window),
        (Some(tabs), None) => tabs.iter().rev().find(|t| t.window == window),
        _ => None,
    };
    tab.map(|t| (t.id, t.page.clone())).ok_or_else(|| match id {
        Some(id) => format!("No tab {id} of the agent's in the user's Chrome (the agent acts only on tabs it opened there)"),
        None => "The agent has no tab open in the user's Chrome; call chrome_navigate first".into(),
    })
}

/// Open a tab of project view `window`'s agent on `url` (already normalised, allowed and agreed to).
pub fn open_tab(app: &AppHandle, window: &str, url: &str) -> Result<u64, String> {
    let cdp = cdp(app)?;
    // A project's first tab there gets a window of its own, apart from the user's.
    let first = match app.state::<UserChrome>().inner.lock().unwrap().as_ref() {
        Some(c) => !c.tabs.iter().any(|t| t.window == window),
        None => true,
    };
    let target = cdp.call(None, "Target.createTarget", json!({ "url": "about:blank", "newWindow": first }))?;
    let target_id = target.get("targetId").and_then(Value::as_str).ok_or("Chrome opened no tab")?.to_string();
    let page = match Page::attach(cdp.clone(), target_id.clone()) {
        Ok(page) => page,
        Err(e) => {
            // No tab of the agent's is left behind untracked.
            let _ = cdp.call(None, "Target.closeTarget", json!({ "targetId": target_id }));
            return Err(e);
        }
    };
    let id = crate::browser::next_tab_id(app);
    let kept = {
        let chrome = app.state::<UserChrome>();
        let mut inner = chrome.inner.lock().unwrap();
        match inner.as_mut() {
            // Still the connection the tab was opened on.
            Some(c) if Arc::ptr_eq(&c.cdp, &cdp) => {
                c.tabs.push(Tab { id, window: window.to_string(), page: page.clone() });
                true
            }
            _ => false,
        }
    };
    if !kept {
        page.close();
        return Err("The user's Chrome was disconnected".into());
    }
    page.navigate(url)?;
    announce(app);
    Ok(id)
}

// ---- commands for the browser panel ----

/// Whether the agent can use the user's Chrome.
#[tauri::command]
pub fn user_chrome_status(app: AppHandle) -> ChromeStatus {
    status(&app)
}

/// Connect the user's Chrome for the agent (waits while Chrome asks the user to allow it).
#[tauri::command]
pub async fn user_chrome_connect(app: AppHandle) -> Result<ChromeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || connect(&app)).await.map_err(|e| e.to_string())?
}

/// Stop letting the agent use the user's Chrome.
#[tauri::command]
pub fn user_chrome_disconnect(app: AppHandle) {
    disconnect(&app);
}

/// Open Chrome's page where the user turns remote debugging on (`chrome://inspect/#remote-debugging`).
#[tauri::command]
pub fn user_chrome_open_settings() -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .args(["-a", "Google Chrome", "chrome://inspect/#remote-debugging"])
        .status()
        .map_err(|e| format!("Could not open Chrome: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not open Chrome. Open chrome://inspect/#remote-debugging in Chrome yourself.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_port_file_gives_a_port_and_a_browser_path() {
        assert_eq!(parse_active_port("54980\n/devtools/browser/0b3c-9e1f\n"), Some((54980, "/devtools/browser/0b3c-9e1f".into())));
        assert_eq!(parse_active_port("9222\r\n/devtools/browser/abc\r\n"), Some((9222, "/devtools/browser/abc".into())));
        for bad in ["", "abc\n/devtools/browser/x", "0\n/devtools/browser/x", "9222\n/json/version", "9222\n/devtools/browser/a b", "9222"] {
            assert_eq!(parse_active_port(bad), None, "{bad:?}");
        }
        assert!(active_port_file(Path::new("/Users/me/Library/Application Support/Google/Chrome")).ends_with("Chrome/DevToolsActivePort"));
    }

    #[test]
    fn the_status_says_whether_the_agent_can_use_chrome() {
        assert_eq!(status_of(None), ChromeStatus { connected: false, version: None, tabs: 0 });
    }
}
