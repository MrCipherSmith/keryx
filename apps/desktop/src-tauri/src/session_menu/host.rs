//! Optional navigation adapters for a live, Keryx-owned shell decision.
use crate::child;
use objc2_app_kit::NSWorkspace;
use objc2_foundation::NSString;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Host {
    herdr_terminal: Option<String>,
    herdr_home: Option<PathBuf>,
    iterm_session: Option<String>,
    orca_terminal: Option<String>,
}

fn herdr_socket(home: Option<&Path>) -> Option<PathBuf> {
    let base = home.map(Path::to_path_buf).or_else(|| {
        let config = env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")))?;
        Some(config.join("herdr-app"))
    })?;
    base.is_absolute().then(|| base.join("herdr-app.sock"))
}

fn herdr_request(path: &Path, command: Value) -> Option<bool> {
    let mut socket = UnixStream::connect(path).ok()?;
    let timeout = Some(Duration::from_secs(1));
    socket.set_read_timeout(timeout).ok()?;
    socket.set_write_timeout(timeout).ok()?;
    writeln!(socket, "{command}").ok()?;
    let mut line = Vec::new();
    BufReader::new(socket.take(4096))
        .read_until(b'\n', &mut line)
        .ok()?;
    if line.last() != Some(&b'\n') {
        return None;
    }
    serde_json::from_slice::<Value>(&line).ok()?["ok"].as_bool()
}

fn focus_herdr(socket: &Path, terminal: &str) -> bool {
    herdr_request(
        socket,
        json!({"do": "agent.focus", "args": {"terminal": terminal}}),
    ) == Some(true)
        && herdr_request(socket, json!({"raise": true})) == Some(true)
}

fn bundled_tool(bundle_id: &str, relative_path: &str) -> Option<PathBuf> {
    let app = NSWorkspace::sharedWorkspace()
        .URLForApplicationWithBundleIdentifier(&NSString::from_str(bundle_id))?;
    Some(PathBuf::from(app.path()?.to_string()).join(relative_path))
}

fn orca_focused(stdout: &str, handle: &str) -> bool {
    let Ok(response) = serde_json::from_str::<Value>(stdout) else {
        return false;
    };
    let result = &response["result"]["focus"];
    response["ok"] == true && result["handle"] == handle && result["navigated"] == true
}

fn focus_orca(handle: &str) -> bool {
    let Some(tool) = bundled_tool("com.stablyai.orca", "Contents/Resources/bin/orca") else {
        return false;
    };
    let mut cmd = Command::new(tool);
    cmd.current_dir("/")
        .args(["terminal", "switch", "--terminal", handle, "--json"]);
    child::run_bounded(cmd, Duration::from_secs(5), 8192)
        .is_ok_and(|out| out.status.success() && orca_focused(&out.stdout, handle))
}

fn iterm_guid(session: &str) -> Option<&str> {
    // iTerm exports w<window>t<tab>p<pane>:<GUID>. Only the GUID survives pane moves.
    let guid = session.rsplit(':').next()?;
    (guid.len() == 36
        && guid.bytes().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_hexdigit(),
        }))
    .then_some(guid)
}

fn select_iterm_session(mut select: impl FnMut() -> Result<bool, child::RunError>) -> bool {
    match select() {
        Err(child::RunError::Timeout) => select().unwrap_or(false),
        result => result.unwrap_or(false),
    }
}

fn focus_iterm(session: &str) -> bool {
    let Some(guid) = iterm_guid(session) else {
        return false;
    };
    let Some(tool) = bundled_tool("com.googlecode.iterm2", "Contents/Resources/utilities/it2")
    else {
        return false;
    };
    if !select_iterm_session(|| {
        let mut select = Command::new(&tool);
        select.args(["session", "focus", guid]);
        child::run_bounded(select, Duration::from_secs(4), 2048).map(|out| out.status.success())
    }) {
        return false;
    }
    let mut activate = Command::new("/usr/bin/open");
    activate.args(["-b", "com.googlecode.iterm2"]);
    child::run_bounded(activate, Duration::from_secs(2), 2048).is_ok_and(|out| out.status.success())
}

pub(super) fn focus(host: &Host) -> bool {
    if let Some(terminal) = &host.herdr_terminal {
        let Some(socket) = herdr_socket(host.herdr_home.as_deref()) else {
            return false;
        };
        return focus_herdr(&socket, terminal);
    }
    if let Some(terminal) = &host.orca_terminal {
        return terminal.strip_prefix("term_").is_some_and(|id| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        }) && focus_orca(terminal);
    }
    host.iterm_session.as_deref().is_some_and(focus_iterm)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::net::UnixListener, thread};

    #[test]
    fn herdr_selects_the_published_terminal_before_raising() {
        for exists in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("herdr-app.sock");
            let listener = UnixListener::bind(&path).unwrap();
            let server = thread::spawn(move || {
                let mut expected = vec![json!({"do":"agent.focus","args":{"terminal":"t12"}})];
                if exists {
                    expected.push(json!({"raise":true}));
                }
                for command in expected {
                    let (mut socket, _) = listener.accept().unwrap();
                    let mut request = String::new();
                    BufReader::new(&socket).read_line(&mut request).unwrap();
                    assert_eq!(serde_json::from_str::<Value>(&request).unwrap(), command);
                    writeln!(socket, "{}", json!({"ok":exists})).unwrap();
                }
            });
            let host =
                serde_json::from_value(json!({"herdrTerminal":"t12","herdrHome":dir.path()}))
                    .unwrap();
            assert_eq!(focus(&host), exists);
            server.join().unwrap();
        }
    }

    #[test]
    fn iterm_retries_only_the_first_focus_timeout() {
        use child::RunError::{Spawn, Timeout, Wait};

        for (attempts, expected) in [
            (vec![Ok(true)], true),
            (vec![Ok(false)], false),
            (vec![Err(Spawn(std::io::ErrorKind::NotFound.into()))], false),
            (vec![Err(Wait(std::io::ErrorKind::Interrupted.into()))], false),
            (vec![Err(Timeout), Ok(true)], true),
            (vec![Err(Timeout), Ok(false)], false),
            (vec![Err(Timeout), Err(Timeout)], false),
        ] {
            let mut attempts = attempts.into_iter();
            assert_eq!(
                select_iterm_session(|| attempts.next().expect("unexpected focus attempt")),
                expected
            );
            assert!(attempts.next().is_none(), "missing focus attempt");
        }
    }

    #[test]
    fn iterm_targets_a_guid_and_orca_requires_confirmed_navigation() {
        let id = "13A4C00F-ABCD-4CCD-B328-0FBCDFEE12AB";
        assert_eq!(iterm_guid(&format!("w0t3p1:{id}")), Some(id));
        assert_eq!(iterm_guid("w0t3p1:active"), None);
        assert!(!focus(&Host::default()));
        let result = |handle, navigated| {
            json!({"ok":true,"result":{"focus":{"handle":handle,"navigated":navigated}}})
                .to_string()
        };
        assert!(orca_focused(&result("term_1", true), "term_1"));
        assert!(!orca_focused(&result("term_2", true), "term_1"));
        assert!(!orca_focused(&result("term_1", false), "term_1"));
    }
}
