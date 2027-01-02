//! Folios: self-contained HTML pages an agent makes in a project (`.keryx/folios/<name>.html`),
//! shown in the side panel, saved as a file and printed to PDF.
//!
//! A folio is untrusted: a model wrote it, possibly from untrusted text, and it runs scripts. It is
//! shown in a sandboxed frame (`sandbox="allow-scripts"`) of the project view, so it has an opaque
//! origin, no storage and no way to navigate the app. The page comes from a small HTTP server on
//! 127.0.0.1 that adds the policy in [`POLICY`]: no request leaves the page. The policy does
//! not cover WebRTC in any engine, nor `preconnect` links in WebKit, so the engine is told too: the
//! project view before a folio opens ([`webkit::isolate`]), and the Chrome that prints ([`print_pdf`]).
//!
//! It is HTTP and not a Tauri URI scheme on purpose: Tauri counts every registered scheme as the
//! app's own origin, which may call commands. An `http` origin no capability names may not.

use crate::chromium::{engine, launch::Chromium, page::Browser};
use crate::files::{self, FileContent};
use crate::panels::PanelRoots;
use crate::ssh_workspace::RemoteProject;
use crate::webkit;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, Url, Webview};
use tauri_plugin_dialog::DialogExt;

/// Where a project keeps its folios, relative to its folder.
pub const FOLDER: &str = ".keryx/folios";
/// The event that asks a project view to show a folio (the agent's `folio_show`).
pub const SHOW_EVENT: &str = "panel://folio";
/// Most folios one listing returns.
const MAX_LISTED: usize = 500;
/// How much of a file is read to find its title.
const TITLE_PROBE: u64 = 64 * 1024;
const MAX_TITLE: usize = 120;
/// The longest request head the server reads.
const MAX_HEAD: u64 = 16 * 1024;

/// Inline code and data only: nothing is loaded, sent or framed.
pub const POLICY: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folio {
    pub path: String,
    pub title: String,
    /// Milliseconds since the epoch; `None` for a project over SSH, whose listing has names only.
    pub modified: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenFolio {
    pub url: String,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Html,
    Pdf,
}

// ---- paths and titles ----

/// `path` as a folio's project-relative path: one `.html` file directly in [`FOLDER`].
pub fn folio_path(path: &str) -> Result<String, String> {
    let path = path.trim().trim_start_matches("./");
    path.strip_prefix(FOLDER)
        .and_then(|rest| rest.strip_prefix('/'))
        .filter(|name| is_folio_name(name))
        .map(|_| path.to_string())
        .ok_or_else(|| format!("A folio is an .html file directly in {FOLDER}/"))
}

fn is_folio_name(name: &str) -> bool {
    !name.starts_with('.')
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
        && name.to_ascii_lowercase().strip_suffix(".html").is_some_and(|stem| !stem.is_empty())
}

fn file_stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

/// The text of the page's `<title>`, on one line; `None` without one.
pub fn html_title(html: &str) -> Option<String> {
    // ASCII lowercasing keeps every byte offset.
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open = start + lower[start..].find('>')? + 1;
    let close = open + lower[open..].find("</title")?;
    let mut text = html[open..close].to_string();
    // `&amp;` last, so `&amp;lt;` stays the text `&lt;`.
    for (entity, plain) in [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&nbsp;", " "), ("&mdash;", "—"), ("&ndash;", "–"), ("&amp;", "&")] {
        text = text.replace(entity, plain);
    }
    let line: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(MAX_TITLE).collect();
    (!line.is_empty()).then_some(line)
}

fn title_of(path: &str, html: &str) -> String {
    html_title(html).unwrap_or_else(|| file_stem(path).to_string())
}

/// The folios of the local project at `root`, newest first. Links are not followed.
pub fn list_folios(root: &Path) -> Vec<Folio> {
    let Ok(dir) = files_dir(root) else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<Folio> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| is_folio_name(n))?;
            let modified = e.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
            let path = format!("{FOLDER}/{name}");
            Some((e.path(), Folio { title: file_stem(&path).to_string(), path, modified: Some(modified) }))
        })
        .map(|(file, mut folio)| {
            let mut head = Vec::new();
            if let Ok(f) = crate::fs::open_regular(&file) {
                let _ = f.take(TITLE_PROBE).read_to_end(&mut head);
            }
            folio.title = title_of(&folio.path, &String::from_utf8_lossy(&head));
            folio
        })
        .collect();
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
    out.truncate(MAX_LISTED);
    out
}

/// The folio folder, refused when a link takes it out of the project.
fn files_dir(root: &Path) -> Result<std::path::PathBuf, String> {
    crate::fs::confine(root, FOLDER).map_err(|e| e.message)
}

fn html_of(file: FileContent) -> Result<String, String> {
    file.text.ok_or_else(|| format!("{} is not a text file", file.path))
}

// ---- the page server ----

struct Served {
    view: String,
    path: String,
    html: Arc<String>,
}

/// Serves the folios that are open, each under its own unguessable address.
pub struct PageServer {
    port: u16,
    pages: Arc<Mutex<HashMap<String, Served>>>,
}

fn token() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    // No fallback: a guessable address would let any local page read the folio.
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|e| format!("Could not make a private address for the folio: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl PageServer {
    pub fn start() -> Result<PageServer, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Could not start the folio viewer: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let pages: Arc<Mutex<HashMap<String, Served>>> = Arc::default();
        let served = pages.clone();
        std::thread::Builder::new()
            .name("folio-server".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let pages = served.clone();
                    let _ = std::thread::Builder::new().name("folio-request".into()).spawn(move || answer(stream, port, &pages));
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(PageServer { port, pages })
    }

    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// The address of `html` for project view `view`. Unchanged content keeps its address, so the
    /// frame that shows it is not reloaded; new content gets a new one and the old one ends.
    pub fn publish(&self, view: &str, path: &str, html: String) -> Result<String, String> {
        let mut pages = self.pages.lock().unwrap();
        let old = pages.iter().find(|(_, p)| p.view == view && p.path == path).map(|(t, p)| (t.clone(), *p.html == html));
        let token = match old {
            Some((token, true)) => token,
            other => {
                let fresh = token()?;
                if let Some((stale, _)) = other {
                    pages.remove(&stale);
                }
                pages.insert(fresh.clone(), Served { view: view.into(), path: path.into(), html: Arc::new(html) });
                fresh
            }
        };
        Ok(format!("{}/{token}/", self.origin()))
    }

    pub fn forget(&self, view: &str) {
        self.pages.lock().unwrap().retain(|_, p| p.view != view);
    }

    /// Whether `url` is the address of an open folio.
    pub fn serves(&self, url: &Url) -> bool {
        url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port() == Some(self.port)
            && url.path().strip_prefix('/').and_then(|p| p.strip_suffix('/')).is_some_and(|t| self.pages.lock().unwrap().contains_key(t))
    }
}

fn answer(mut stream: TcpStream, port: u16, pages: &Mutex<HashMap<String, Served>>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let Ok(clone) = stream.try_clone() else { return };
    let mut reader = BufReader::new(clone.take(MAX_HEAD));
    let mut request = String::new();
    if reader.read_line(&mut request).unwrap_or(0) == 0 {
        return;
    }
    let mut host = String::new();
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) if line.trim().is_empty() => break,
            Ok(_) => {}
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("host") {
                host = value.trim().to_string();
            }
        }
    }
    let mut words = request.split_whitespace();
    let (method, target) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
    let page = (method == "GET" && host == format!("127.0.0.1:{port}"))
        .then(|| target.strip_prefix('/')?.strip_suffix('/'))
        .flatten()
        .and_then(|token| pages.lock().unwrap().get(token).map(|p| p.html.clone()));
    let (status, kind, body) = match &page {
        Some(html) => ("200 OK", "text/html", html.as_bytes()),
        None => ("404 Not Found", "text/plain", b"Not found".as_slice()),
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}; charset=utf-8\r\nContent-Length: {}\r\nContent-Security-Policy: {POLICY}\r\nX-Content-Type-Options: nosniff\r\nX-DNS-Prefetch-Control: off\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body)).and_then(|_| stream.flush());
}

static SERVER: OnceLock<Result<PageServer, String>> = OnceLock::new();

/// The app's one page server, started with the first folio shown.
fn server() -> Result<&'static PageServer, String> {
    SERVER.get_or_init(PageServer::start).as_ref().map_err(Clone::clone)
}

/// Whether a project view may load `url` in its folio frame.
pub fn is_open_folio(url: &Url) -> bool {
    matches!(SERVER.get(), Some(Ok(server)) if server.serves(url))
}

/// Project view `view` is closing: its folios' addresses end.
pub fn forget_view(view: &str) {
    if let Some(Ok(server)) = SERVER.get() {
        server.forget(view);
    }
}

// ---- PDF ----

/// A4, in inches: the paper of a page that sets no `@page` size.
const PAPER: (f64, f64) = (8.27, 11.69);
const START_TIMEOUT: Duration = Duration::from_secs(20);

/// Print `html` with the Chrome at `chrome`: headless, on a throwaway profile that reaches no host.
pub fn print_pdf(chrome: &Path, html: String) -> Result<Vec<u8>, String> {
    let profile = tempfile::tempdir().map_err(|e| e.to_string())?;
    let server = PageServer::start()?;
    let url = server.publish("print", "", html)?;
    // Every connection but the folio's own, loopback ones included, ends at the page server as a
    // proxy, which has nothing for it. That covers what Chrome opens ahead of a request.
    let proxy = format!("--proxy-server={}", server.origin());
    let bypass = format!("--proxy-bypass-list=<-loopback>;127.0.0.1:{}", server.port);
    // Chrome reads the first WebRTC flag, its headless shell the second.
    let offline = [
        proxy.as_str(),
        bypass.as_str(),
        "--webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--use-mock-keychain",
    ];
    let (browser, cdp) = Chromium::launch_with_args(chrome, profile.path(), true, &offline, START_TIMEOUT)?;
    let printed = (|| {
        let page = Browser::new(cdp.clone()).open_page()?;
        // Unlike in the panel, the page is the top document here: its policy does not stop it from
        // navigating itself, so every request but the folio's own is refused.
        let requests = cdp.subscribe();
        page.call("Fetch.enable", json!({}))?;
        let (guard_cdp, session, own) = (cdp.clone(), page.session.clone(), url.clone());
        // Ends with the browser, whose connection drops the subscription.
        std::thread::spawn(move || {
            while !guard_cdp.is_closed() {
                let Ok(event) = requests.recv_timeout(Duration::from_millis(500)) else { continue };
                if event.method != "Fetch.requestPaused" || event.session.as_deref() != Some(session.as_str()) {
                    continue;
                }
                let id = &event.params["requestId"];
                let (method, params) = if event.params["request"]["url"] == own.as_str() {
                    ("Fetch.continueRequest", json!({ "requestId": id }))
                } else {
                    ("Fetch.failRequest", json!({ "requestId": id, "errorReason": "Aborted" }))
                };
                let _ = guard_cdp.call(Some(&session), method, params);
            }
        });
        // Paper is light whatever the system theme is.
        page.call("Emulation.setEmulatedMedia", json!({ "features": [{ "name": "prefers-color-scheme", "value": "light" }, { "name": "prefers-reduced-motion", "value": "reduce" }] }))?;
        page.navigate(&url)?;
        page.call("Runtime.evaluate", json!({ "expression": "document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 300)))", "awaitPromise": true }))?;
        let out = page.call(
            "Page.printToPDF",
            json!({ "printBackground": true, "preferCSSPageSize": true, "paperWidth": PAPER.0, "paperHeight": PAPER.1 }),
        )?;
        let data = out.get("data").and_then(|d| d.as_str()).ok_or("Chrome returned no PDF")?;
        base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| format!("Chrome returned an unreadable PDF: {e}"))
    })();
    // Stopped before its profile folder is removed.
    drop(browser);
    server.forget("print");
    printed
}

// ---- commands ----

async fn read_folio(app: &AppHandle, view: &Webview, cwd: &str, path: &str) -> Result<(String, String), String> {
    let path = folio_path(path)?;
    let file: FileContent = match RemoteProject::for_view(app, view)? {
        Some(remote) => remote.panel(cwd, "project_file_read", json!({ "path": path })).await?,
        None => {
            let root = app.state::<PanelRoots>().require_project(view.label(), cwd)?;
            let wanted = path.clone();
            tauri::async_runtime::spawn_blocking(move || files::read_file(&root, &wanted)).await.map_err(|e| e.to_string())??
        }
    };
    Ok((path, html_of(file)?))
}

/// The project's folios, newest first (by name over SSH).
#[tauri::command]
pub async fn folio_list(app: AppHandle, roots: State<'_, PanelRoots>, view: Webview, cwd: String) -> Result<Vec<Folio>, String> {
    if let Some(remote) = RemoteProject::for_view(&app, &view)? {
        let found: files::ProjectFiles = remote.panel(&cwd, "project_files", json!({ "query": null })).await?;
        let paths = found.files.into_iter().filter_map(|p| folio_path(&p).ok()).take(MAX_LISTED);
        return Ok(paths.map(|path| Folio { title: file_stem(&path).to_string(), path, modified: None }).collect());
    }
    let root = roots.require_project(view.label(), &cwd)?;
    tauri::async_runtime::spawn_blocking(move || list_folios(&root)).await.map_err(|e| e.to_string())
}

/// The address the panel's frame loads for one folio. There is none until the view is
/// kept off the network.
#[tauri::command]
pub async fn folio_open(app: AppHandle, view: Webview, cwd: String, path: String) -> Result<OpenFolio, String> {
    let (path, html) = read_folio(&app, &view, &cwd, &path).await?;
    let title = title_of(&path, &html);
    let server = server()?;
    let shown_in = view.clone();
    tauri::async_runtime::spawn_blocking(move || webkit::isolate(&shown_in, &server.origin()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not isolate the folio from the network: {e}"))?;
    Ok(OpenFolio { url: server.publish(view.label(), &path, html)?, title })
}

/// Save a folio where the user says, as it is or printed to PDF. Returns the saved path, or `None`
/// when they cancel. The page never takes part in choosing the path.
#[tauri::command]
pub async fn folio_save(app: AppHandle, view: Webview, cwd: String, path: String, format: Format) -> Result<Option<String>, String> {
    let (path, html) = read_folio(&app, &view, &cwd, &path).await?;
    let chrome = match format {
        Format::Html => None,
        Format::Pdf => Some(engine::installed_chrome(&app).ok_or("Saving a PDF needs Google Chrome. Install it, or save the HTML file and print it from any browser.")?),
    };
    let (extension, label) = match format {
        Format::Html => ("html", "Web page"),
        Format::Pdf => ("pdf", "PDF"),
    };
    let dialog = app.dialog().file().set_parent(&view.window()).set_file_name(format!("{}.{extension}", file_stem(&path))).add_filter(label, &[extension]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(chosen) = dialog.blocking_save_file() else { return Ok(None) };
        let dest = chosen.into_path().map_err(|e| e.to_string())?;
        let bytes = match chrome {
            Some(chrome) => print_pdf(&chrome, html)?,
            None => html.into_bytes(),
        };
        std::fs::write(&dest, bytes).map_err(|e| format!("Could not save {}: {e}", dest.display()))?;
        Ok(Some(dest.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One action on the Team Hub's copy of a folio. The CLI of the project makes it, with the project's
/// Hub connection and the person's token from their shell environment; the app never sees the token.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum HubAction {
    List,
    Publish { path: String, access: Option<Access> },
    Access { id: String, access: Access },
    Unpublish { id: String },
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Private,
    Hub,
    Link,
}

/// The command line of `action`. `--yes`: the panel has asked before a page is opened to anyone with its link.
fn hub_args(action: HubAction) -> Result<Vec<String>, String> {
    let level = |access: Access| match access {
        Access::Private => "private",
        Access::Hub => "hub",
        Access::Link => "link",
    };
    let id_of = |id: String| {
        let plain = !id.is_empty() && id.len() <= 64 && !id.starts_with('-') && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        plain.then_some(id).ok_or("Invalid folio id")
    };
    let mut args: Vec<String> = match action {
        HubAction::List => vec!["list".into()],
        HubAction::Publish { path, access } => {
            let mut args = vec!["publish".into(), folio_path(&path)?];
            if let Some(access) = access {
                args.extend(["--access".into(), level(access).into(), "--yes".into()]);
            }
            args
        }
        HubAction::Access { id, access } => vec!["access".into(), id_of(id)?, level(access).into(), "--yes".into()],
        HubAction::Unpublish { id } => vec!["unpublish".into(), id_of(id)?],
    };
    args.insert(0, "folio".into());
    args.push("--json".into());
    Ok(args)
}

#[tauri::command]
pub async fn folio_hub(app: AppHandle, view: Webview, cwd: String, action: HubAction) -> Result<serde_json::Value, String> {
    let read_only = matches!(action, HubAction::List);
    crate::review::invoke_review(app, view, cwd, hub_args(action)?, read_only).await
}

/// The agent's `folio_show`: check the file and ask the project view to show it.
pub fn show(app: &AppHandle, view: &str, session_id: &Option<String>, path: &str) -> Result<String, String> {
    #[derive(Serialize, Clone)]
    #[serde(rename_all = "camelCase")]
    struct Show<'a> {
        session_id: &'a Option<String>,
        path: &'a str,
    }
    let root = app.state::<PanelRoots>().get(view).ok_or("This window has no project open")?;
    // An agent often has the absolute path at hand.
    let relative = Path::new(path).strip_prefix(&root).ok().and_then(|p| p.to_str()).unwrap_or(path);
    let path = folio_path(relative)?;
    let title = title_of(&path, &html_of(files::read_file(&root, &path)?)?);
    app.emit_to(view, SHOW_EVENT, Show { session_id, path: &path }).map_err(|e| e.to_string())?;
    Ok(format!("Showing the folio {title:?} ({path}) in the side panel. The user can save it as HTML or PDF there."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join(FOLDER)).unwrap();
        (dir, root)
    }

    fn get(url: &str, host: Option<&str>) -> String {
        let url = Url::parse(url).unwrap();
        let addr = format!("127.0.0.1:{}", url.port().unwrap());
        let mut s = TcpStream::connect(&addr).unwrap();
        write!(s, "GET {} HTTP/1.1\r\nHost: {}\r\n\r\n", url.path(), host.unwrap_or(&addr)).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn only_html_files_directly_in_the_folder_are_folios() {
        assert_eq!(folio_path(".keryx/folios/plan.html").unwrap(), ".keryx/folios/plan.html");
        assert_eq!(folio_path("./.keryx/folios/План Q1.HTML").unwrap(), ".keryx/folios/План Q1.HTML");
        for bad in ["", "plan.html", ".keryx/folios/", ".keryx/folios/.html", ".keryx/folios/a.svg", ".keryx/folios/../hooks.html", ".keryx/folios/a/b.html", ".keryx/folios-x/a.html", "/etc/a.html", ".keryx/folios/a\n.html"] {
            assert!(folio_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_hub_action_becomes_one_folio_command() {
        let args = |v: serde_json::Value| hub_args(serde_json::from_value(v).unwrap()).map(|a| a.join(" "));
        assert_eq!(args(json!({ "type": "list" })).unwrap(), "folio list --json");
        assert_eq!(args(json!({ "type": "publish", "path": ".keryx/folios/a.html" })).unwrap(), "folio publish .keryx/folios/a.html --json");
        assert_eq!(args(json!({ "type": "publish", "path": ".keryx/folios/a.html", "access": "link" })).unwrap(), "folio publish .keryx/folios/a.html --access link --yes --json");
        assert_eq!(args(json!({ "type": "access", "id": "f-1", "access": "private" })).unwrap(), "folio access f-1 private --yes --json");
        assert_eq!(args(json!({ "type": "unpublish", "id": "f-1" })).unwrap(), "folio unpublish f-1 --json");
        assert!(args(json!({ "type": "publish", "path": "../secret.html" })).is_err());
        assert!(args(json!({ "type": "unpublish", "id": "--help" })).is_err());
        assert!(serde_json::from_value::<HubAction>(json!({ "type": "access", "id": "f", "access": "world" })).is_err());
    }

    #[test]
    fn the_title_is_one_line_of_plain_text() {
        assert_eq!(html_title("<html><TITLE lang=en>\n Q1 &amp; Q2\n plan </TITLE>").as_deref(), Some("Q1 & Q2 plan"));
        assert_eq!(html_title("<title>&amp;lt;b&amp;gt;</title>").as_deref(), Some("&lt;b&gt;"));
        assert_eq!(html_title("<title>Отчёт İ</title>").as_deref(), Some("Отчёт İ"));
        assert_eq!(html_title("<title>  </title>"), None);
        assert_eq!(html_title("<title>never closed"), None);
        assert_eq!(title_of(".keryx/folios/plan.v2.html", "<p>x"), "plan.v2");
    }

    #[test]
    fn the_listing_has_titles_and_is_newest_first() {
        let (_d, root) = project();
        for (name, body, age) in [("old.html", "<title>Old</title>", 100), ("new.html", "<p>", 10), ("notes.md", "x", 0)] {
            let path = root.join(FOLDER).join(name);
            fs::write(&path, body).unwrap();
            fs::File::options().write(true).open(&path).unwrap().set_modified(std::time::SystemTime::now() - Duration::from_secs(age)).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", root.join(FOLDER).join("link.html")).unwrap();
        let titles: Vec<String> = list_folios(&root).into_iter().map(|f| f.title).collect();
        assert_eq!(titles, ["new", "Old"]);
        assert!(list_folios(&root.join("missing")).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_linked_out_of_the_project_lists_nothing() {
        let (_d, root) = project();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("a.html"), "<title>Outside</title>").unwrap();
        fs::remove_dir(root.join(FOLDER)).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join(FOLDER)).unwrap();
        assert!(list_folios(&root).is_empty());
    }

    #[test]
    fn a_page_is_served_under_the_policy_and_only_at_its_address() {
        let server = PageServer::start().unwrap();
        let url = server.publish("v", "a", "<h1>Привет</h1>".into()).unwrap();
        let page = get(&url, None);
        assert!(page.starts_with("HTTP/1.1 200") && page.ends_with("<h1>Привет</h1>"), "{page}");
        assert!(page.contains(&format!("Content-Security-Policy: {POLICY}\r\n")));
        assert!(server.serves(&Url::parse(&url).unwrap()));

        let port = Url::parse(&url).unwrap().port().unwrap();
        for other in [format!("http://127.0.0.1:{port}/"), format!("http://127.0.0.1:{port}/{}/", "0".repeat(48)), format!("{url}x")] {
            assert!(get(&other, None).starts_with("HTTP/1.1 404"), "{other}");
            assert!(!server.serves(&Url::parse(&other).unwrap()), "{other}");
        }
        // Another name for the loopback address (DNS rebinding) gets nothing.
        assert!(get(&url, Some("evil.example")).starts_with("HTTP/1.1 404"));
        assert!(!server.serves(&Url::parse(&url.replace("127.0.0.1", "localhost")).unwrap()));
    }

    #[test]
    fn the_address_changes_with_the_content_and_ends_with_the_view() {
        let server = PageServer::start().unwrap();
        let first = server.publish("v", "a", "1".into()).unwrap();
        assert_eq!(server.publish("v", "a", "1".into()).unwrap(), first);
        let other_view = server.publish("w", "a", "1".into()).unwrap();
        assert_ne!(other_view, first);
        let second = server.publish("v", "a", "2".into()).unwrap();
        assert_ne!(second, first);
        assert!(get(&first, None).starts_with("HTTP/1.1 404"));
        server.forget("v");
        assert!(get(&second, None).starts_with("HTTP/1.1 404"));
        assert!(get(&other_view, None).starts_with("HTTP/1.1 200"));
    }
}
