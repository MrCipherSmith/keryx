//! The user's confirmation before the agent touches a site that is not local
//! (owner decisions: always, even in `trust` and `auto`; reading counts as
//! touching). Opening, clicking, typing, hovering, pressing keys, and reading a
//! page (snapshot, screenshot, console, network) on an outside site all ask.
//!
//! It fails closed: a page whose address is empty or cannot be read is treated
//! as an outside site, and such an "unknown page" grant is never remembered.
//! The address comes from the browser (CDP target info, or the host's own load
//! events on WebKit), never from script in the page.
//!
//! The question is shown by the project view (`panel://consent`) and answered
//! with `browser_consent_answer`; no answer within `WAIT` is a no. "For this
//! session" grants last until the app quits, per project view and origin.

use serde::Serialize;
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Url, Webview};

pub const WAIT: Duration = Duration::from_secs(180);

/// Shown and keyed when a page's address is missing or unreadable.
pub const UNKNOWN_ORIGIN: &str = "an unknown page";

/// The project view asking, and where its answer (allow, remember) goes.
type Waiting = (String, Sender<(bool, bool)>);

#[derive(Default)]
pub struct Consents {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Waiting>>,
    /// (project view, origin) allowed for the rest of the app run.
    granted: Mutex<HashSet<(String, String)>>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRequest {
    pub id: u64,
    /// What the agent wants to do, in words ("click", "type into", "open", "read").
    pub action: String,
    pub origin: String,
    pub url: String,
    /// The agent would act in the user's own Chrome, signed in as them (`chrome_*` tools).
    pub chrome: bool,
    /// The agent's run that waits for the answer; the user can stop it from the question, which
    /// covers the panel's own Stop.
    pub run: Option<u64>,
    /// Not a site but the project's dev server is asked about; the site's fields are empty.
    pub command: Option<crate::dev_server::Command>,
}

/// Whether `url` is the user's own machine or a local test host.
pub fn is_local(url: &Url) -> bool {
    match url.host_str() {
        Some(h) => {
            let h = h.trim_start_matches('[').trim_end_matches(']');
            h == "localhost"
                || h == "0.0.0.0"
                || h.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
                || h.ends_with(".localhost")
                || h.ends_with(".test")
        }
        None => false,
    }
}

/// What touching `url` needs.
#[derive(Debug, PartialEq, Eq)]
pub enum Need {
    /// A local site, or a new tab's empty page: no question.
    Nothing,
    /// Ask about `origin`; `rememberable` is false for a page whose address is unknown.
    Ask { origin: String, rememberable: bool },
}

/// Decide for `url`. `about:blank` is free only for a tab nobody else opened (the caller passes the
/// opener's address instead for a popup); anything empty or unparseable asks.
pub fn need(url: &str) -> Need {
    let url = url.trim();
    if url == "about:blank" {
        return Need::Nothing;
    }
    match Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => {
            if is_local(&u) {
                Need::Nothing
            } else {
                Need::Ask { origin: origin_of(&u), rememberable: true }
            }
        }
        _ => Need::Ask { origin: UNKNOWN_ORIGIN.into(), rememberable: false },
    }
}

/// The origin `url` belongs to for consent purposes (`None` when no question would be asked).
pub fn origin_key(url: &str) -> Option<String> {
    match need(url) {
        Need::Nothing => None,
        Need::Ask { origin, .. } => Some(origin),
    }
}

/// Whether reading a page at `url` needs no new question, given the site (`origin_key`)
/// the user last let the agent act on.
pub fn same_site(url: &str, agreed: &Option<String>) -> bool {
    match origin_key(url) {
        None => true,
        site => site == *agreed,
    }
}

fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

/// Ask before the agent does `action` on `url` from project view `window`; Ok when allowed.
pub fn confirm(app: &AppHandle, window: &str, action: &str, url: &str) -> Result<(), String> {
    ask(app, window, false, action, url)
}

/// The same question for the user's own Chrome. Its "for this session" grants are its own: allowing a
/// site in the panel's browser never lets the agent act there as the user.
pub fn confirm_in_chrome(app: &AppHandle, window: &str, action: &str, url: &str) -> Result<(), String> {
    ask(app, window, true, action, url)
}

/// The outside sites the user has allowed for this session, for project view `window`.
pub fn granted(app: &AppHandle, window: &str, chrome: bool) -> Vec<String> {
    let scope = grant_scope(window, chrome);
    app.state::<Consents>().granted.lock().unwrap().iter().filter(|(s, _)| *s == scope).map(|(_, origin)| origin.clone()).collect()
}

/// What "for this session" remembers a grant under: the project view, and for the user's own Chrome
/// a scope of its own.
pub fn grant_scope(window: &str, chrome: bool) -> String {
    if chrome {
        format!("{window}\u{0}chrome")
    } else {
        window.to_string()
    }
}

thread_local! {
    static WAITED: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

/// Do `f`, which waits for the user, and count its time in `waited`.
pub fn waiting<T>(f: impl FnOnce() -> T) -> T {
    let at = Instant::now();
    let done = f();
    WAITED.set(WAITED.get() + at.elapsed());
    done
}

/// How long this thread has waited for the user's answers so far.
pub fn waited() -> Duration {
    WAITED.get()
}

fn ask(app: &AppHandle, window: &str, chrome: bool, action: &str, url: &str) -> Result<(), String> {
    let Need::Ask { origin, rememberable } = need(url) else { return Ok(()) };
    let consents = app.state::<Consents>();
    let scope = grant_scope(window, chrome);
    if rememberable && consents.granted.lock().unwrap().contains(&(scope.clone(), origin.clone())) {
        return Ok(());
    }
    let req = ConsentRequest { id: 0, action: action.into(), origin: origin.clone(), url: url.into(), chrome, run: super::cancel::run(), command: None };
    match question(app, window, req)? {
        Some((true, remember)) => {
            if remember && rememberable {
                consents.granted.lock().unwrap().insert((scope, origin));
            }
            // Answered as the agent gave up: it takes the call for undone.
            super::cancel::check()?;
            Ok(())
        }
        Some((false, _)) => Err(format!("The user did not allow the agent to {action} {origin}. Ask them what to do instead.")),
        None => super::cancel::check().and_then(|_| Err(format!("The user did not answer whether the agent may {action} {origin}; nothing was done."))),
    }
}

/// Ask whether the agent may start the project's dev server with `command`.
pub fn confirm_command(app: &AppHandle, window: &str, command: &crate::dev_server::Command) -> Result<(), String> {
    let req = ConsentRequest { id: 0, action: String::new(), origin: String::new(), url: String::new(), chrome: false, run: None, command: Some(command.clone()) };
    match question(app, window, req)? {
        Some((true, _)) => super::cancel::check(),
        Some(_) => Err(format!("The user did not allow `{}`. Ask them how to start the app.", command.command)),
        None => super::cancel::check().and_then(|_| Err(format!("The user did not answer whether `{}` may be started; nothing was done.", command.command))),
    }
}

/// Show the question and wait for its answer (allow, remember); `None` without one.
fn question(app: &AppHandle, window: &str, mut req: ConsentRequest) -> Result<Option<(bool, bool)>, String> {
    let consents = app.state::<Consents>();
    let id = consents.next.fetch_add(1, Ordering::SeqCst) + 1;
    req.id = id;
    let (tx, rx) = mpsc::channel();
    consents.waiting.lock().unwrap().insert(id, (window.to_string(), tx));
    if app.emit_to(window, "panel://consent", req).is_err() {
        consents.waiting.lock().unwrap().remove(&id);
        return Err("Could not ask the user".into());
    }
    let until = Instant::now() + WAIT;
    let answer = waiting(|| loop {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < until && super::cancel::check().is_ok() => {}
            answer => break answer,
        }
    });
    consents.waiting.lock().unwrap().remove(&id);
    // Tell the view the question is gone (answered elsewhere or timed out).
    let _ = app.emit_to(window, "panel://consent-closed", id);
    Ok(answer.ok())
}

/// Ask for `url` (read by `current` from the browser), then read it again and refuse when the page
/// moved to another origin while the question was open. Returns the address agreed to.
pub fn confirm_current(app: &AppHandle, window: &str, action: &str, current: impl Fn() -> String) -> Result<String, String> {
    confirm_current_at(app, window, false, action, current)
}

/// `confirm_current` for a page of the user's own Chrome.
pub fn confirm_current_in_chrome(app: &AppHandle, window: &str, action: &str, current: impl Fn() -> String) -> Result<String, String> {
    confirm_current_at(app, window, true, action, current)
}

fn confirm_current_at(app: &AppHandle, window: &str, chrome: bool, action: &str, current: impl Fn() -> String) -> Result<String, String> {
    let before = current();
    ask(app, window, chrome, action, &before)?;
    let after = current();
    if origin_key(&before) != origin_key(&after) {
        return Err(format!("The page moved to {} while waiting for the answer; nothing was done. Try again.", origin_key(&after).unwrap_or_else(|| "a local page".into())));
    }
    Ok(after)
}

/// The view's answer to consent question `id`.
#[tauri::command]
pub fn browser_consent_answer(app: AppHandle, view: Webview, id: u64, allow: bool, remember: bool) -> Result<(), String> {
    let consents = app.state::<Consents>();
    let waiting = consents.waiting.lock().unwrap();
    match waiting.get(&id) {
        Some((w, tx)) if w == view.label() => {
            let _ = tx.send((allow, remember));
            Ok(())
        }
        _ => Err("That question is no longer open".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_users_chrome_keeps_its_own_grants() {
        assert_eq!(grant_scope("project-1", false), "project-1");
        assert_ne!(grant_scope("project-1", true), grant_scope("project-1", false));
        assert_ne!(grant_scope("project-1", true), grant_scope("project-2", true));
    }

    #[test]
    fn local_hosts_need_no_question() {
        for u in ["http://localhost:3000/x", "http://127.0.0.1:5173", "http://[::1]:8080", "http://app.localhost", "http://shop.test:8000", "about:blank"] {
            assert_eq!(need(u), Need::Nothing, "{u}");
        }
        for u in ["https://example.com", "https://localhost.example.com", "http://10.0.0.5", "https://127.0.0.1.nip.io"] {
            assert!(matches!(need(u), Need::Ask { rememberable: true, .. }), "{u}");
        }
    }

    #[test]
    fn an_empty_or_unreadable_address_asks_and_is_never_remembered() {
        for u in ["", "   ", "not a url", "chrome-error://chromewebdata/", "data:text/html,x", "about:srcdoc", "file:///etc/hosts"] {
            assert_eq!(need(u), Need::Ask { origin: UNKNOWN_ORIGIN.into(), rememberable: false }, "{u:?}");
        }
    }

    #[test]
    fn origins_ignore_paths() {
        assert_eq!(origin_key("https://example.com/a?b"), Some("https://example.com".into()));
        assert_eq!(origin_key("http://localhost:3000/x"), None);
        assert_eq!(origin_key(""), Some(UNKNOWN_ORIGIN.into()));
    }

    #[test]
    fn a_page_is_read_on_without_asking_only_on_the_site_agreed_to() {
        let agreed = origin_key("https://shop.example/a");
        assert!(same_site("https://shop.example/b", &agreed));
        assert!(same_site("http://localhost:3000/", &agreed));
        assert!(!same_site("https://bank.example/", &agreed));
        assert!(!same_site("https://bank.example/", &None));
        assert!(!same_site("", &None));
    }
}
