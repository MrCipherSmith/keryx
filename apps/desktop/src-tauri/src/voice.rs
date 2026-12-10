//! Voice in and out through a `kesha` the user installed themselves
//! (github.com/drakulavich/kesha-voice-kit): dictation into the composer and
//! reading a reply aloud. Nothing is bundled and nothing is downloaded; without
//! `kesha` on the login-shell `PATH` the feature reports itself unavailable.
//!
//! Dictation is `kesha record --live`: it captures the default microphone and
//! prints the transcript once, when the recording ends. The recording ends on a
//! byte (or EOF) on its stdin, so that pipe stays open for as long as the user
//! is speaking. Reading aloud is `kesha say --out <wav>` per chunk of text,
//! played with the system `afplay`; the next chunk is synthesized while the
//! current one plays.

use crate::bridge::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const POLL: Duration = Duration::from_millis(25);
/// A reply is cut into chunks by the web view; these bound what one call may ask for.
const MAX_CHUNKS: usize = 200;
const MAX_CHUNK_CHARS: usize = 2000;
/// `kesha record` captures the microphone on macOS only, and transcribes it live on Apple Silicon only.
const LIVE_DICTATION: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));
/// Playback goes through `afplay`, which only macOS ships.
const PLAYBACK: bool = cfg!(target_os = "macos");
const AFPLAY: &str = "/usr/bin/afplay";

#[derive(Default)]
struct Dictation {
    /// The recording's stdin; taken when the stop is delivered.
    stdin: Option<ChildStdin>,
    /// A stop that arrived before the process was up.
    stop: bool,
}

#[derive(Default)]
struct Inner {
    dictation: Mutex<Option<Dictation>>,
    /// The cancel flag of the reply being read aloud.
    speech: Mutex<Option<Arc<AtomicBool>>>,
}

/// One per app: a single microphone and a single pair of speakers.
#[derive(Default, Clone)]
pub struct Voice(Arc<Inner>);

impl Voice {
    /// At app exit: end a recording and silence a reply.
    pub fn shutdown(&self) {
        stop_dictation(&self.0);
        stop_speech(&self.0);
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VoiceStatus {
    /// `kesha` was found on the login-shell `PATH`.
    kesha: bool,
    dictation: bool,
    speech: bool,
}

fn status_for(kesha: bool) -> VoiceStatus {
    VoiceStatus { kesha, dictation: kesha && LIVE_DICTATION, speech: kesha && PLAYBACK }
}

/// The first `kesha` on `PATH` (already reduced to absolute entries by `shellenv`).
pub fn find_kesha(env: &HashMap<String, String>) -> Option<PathBuf> {
    env.get("PATH")?.split(':').filter(|dir| dir.starts_with('/')).map(|dir| Path::new(dir).join("kesha")).find(|p| p.is_file())
}

/// `kesha` is a script run by `bun`, so it needs the login-shell environment to start at all.
fn kesha_command(kesha: &Path, env: &HashMap<String, String>) -> Command {
    let mut command = Command::new(kesha);
    command.env_clear().envs(env).env("NO_COLOR", "1");
    command
}

/// What to tell the user when `kesha` failed: its own `error [CODE]: …` line when it printed one.
fn failure(stderr: &str, code: Option<i32>) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let line = lines.iter().rev().find(|l| l.starts_with("error")).or(lines.last());
    match (line, code) {
        (Some(line), _) => (*line).to_string(),
        (None, Some(code)) => format!("kesha exited with status {code}."),
        (None, None) => "kesha was interrupted.".to_string(),
    }
}

/// The transcript of a finished recording. An interrupted session (130, 143)
/// still prints what was said; an empty transcript is silence, not a failure.
fn transcript_of(code: Option<i32>, stdout: &str, stderr: &str) -> Result<String, String> {
    let text = stdout.trim();
    if !text.is_empty() || matches!(code, Some(0 | 130 | 143)) {
        return Ok(text.to_string());
    }
    Err(failure(stderr, code))
}

fn dictate(inner: &Inner, kesha: &Path, env: &HashMap<String, String>) -> Result<String, String> {
    {
        let mut slot = inner.dictation.lock().unwrap();
        if slot.is_some() {
            return Err("Dictation is already running.".to_string());
        }
        *slot = Some(Dictation::default());
    }
    let spawned = kesha_command(kesha, env)
        .args(["record", "--live"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            *inner.dictation.lock().unwrap() = None;
            return Err(format!("Could not start kesha: {e}"));
        }
    };
    {
        let stdin = child.stdin.take();
        let mut slot = inner.dictation.lock().unwrap();
        match slot.as_mut() {
            Some(d) if !d.stop => d.stdin = stdin,
            // Stopped before it started: closing stdin ends the recording at once.
            _ => drop(stdin),
        }
    }
    let output = child.wait_with_output();
    *inner.dictation.lock().unwrap() = None;
    let output = output.map_err(|e| format!("kesha did not finish: {e}"))?;
    transcript_of(output.status.code(), &String::from_utf8_lossy(&output.stdout), &String::from_utf8_lossy(&output.stderr))
}

fn stop_dictation(inner: &Inner) {
    if let Some(d) = inner.dictation.lock().unwrap().as_mut() {
        d.stop = true;
        if let Some(mut stdin) = d.stdin.take() {
            let _ = stdin.write_all(b"\n");
        }
    }
}

/// Wait for `child`; `None` when `cancel` was raised first (the child is killed).
fn wait_or_cancel(mut child: Child, cancel: &AtomicBool) -> Option<std::io::Result<ExitStatus>> {
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        match child.try_wait() {
            Ok(Some(status)) => return Some(Ok(status)),
            Ok(None) => std::thread::sleep(POLL),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Some(Err(e));
            }
        }
    }
}

/// Synthesize `text` into `out`. `Ok(false)` when cancelled. The text travels on stdin, never as an argument.
fn synthesize(kesha: &Path, env: &HashMap<String, String>, text: &str, out: &Path, cancel: &AtomicBool) -> Result<bool, String> {
    let mut child = kesha_command(kesha, env)
        .arg("say")
        .arg("--out")
        .arg(out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start kesha: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text.as_bytes());
    }
    let stderr = child.stderr.take();
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut text);
        }
        text
    });
    let status = wait_or_cancel(child, cancel);
    let errors = errors.join().unwrap_or_default();
    match status {
        None => Ok(false),
        Some(Ok(status)) if status.success() && out.is_file() => Ok(true),
        Some(Ok(status)) => Err(failure(&errors, status.code())),
        Some(Err(e)) => Err(format!("kesha did not finish: {e}")),
    }
}

/// Play one synthesized file. `Ok(false)` when cancelled.
fn play(path: &Path, cancel: &AtomicBool) -> Result<bool, String> {
    let child = Command::new(AFPLAY)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start audio playback: {e}"))?;
    match wait_or_cancel(child, cancel) {
        None => Ok(false),
        Some(Ok(status)) if status.success() => Ok(true),
        Some(_) => Err("Audio playback failed.".to_string()),
    }
}

/// Read `chunks` aloud in order. `Ok(false)` when it was stopped, by the user or by a newer reply.
fn speak(inner: &Inner, kesha: &Path, env: &HashMap<String, String>, chunks: Vec<String>) -> Result<bool, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(previous) = inner.speech.lock().unwrap().replace(cancel.clone()) {
        previous.store(true, Ordering::Relaxed);
    }
    let result = speak_chunks(kesha, env, chunks, &cancel);
    let mut slot = inner.speech.lock().unwrap();
    if slot.as_ref().is_some_and(|current| Arc::ptr_eq(current, &cancel)) {
        *slot = None;
    }
    result
}

fn speak_chunks(kesha: &Path, env: &HashMap<String, String>, chunks: Vec<String>, cancel: &Arc<AtomicBool>) -> Result<bool, String> {
    let dir = tempfile::tempdir().map_err(|e| format!("Could not create a folder for the audio: {e}"))?;
    let (tx, rx) = mpsc::channel::<Result<PathBuf, String>>();
    let synth = {
        let (kesha, env, cancel, dir) = (kesha.to_path_buf(), env.clone(), cancel.clone(), dir.path().to_path_buf());
        std::thread::spawn(move || {
            for (i, text) in chunks.iter().enumerate() {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let out = dir.join(format!("{i}.wav"));
                let item = match synthesize(&kesha, &env, text, &out, &cancel) {
                    Ok(true) => Ok(out),
                    Ok(false) => break,
                    Err(e) => Err(e),
                };
                let failed = item.is_err();
                if tx.send(item).is_err() || failed {
                    break;
                }
            }
        })
    };
    let mut result = Ok(true);
    for item in rx {
        result = match item {
            Ok(path) => play(&path, cancel),
            Err(e) => Err(e),
        };
        if result != Ok(true) {
            break;
        }
    }
    if result.is_ok() && cancel.load(Ordering::Relaxed) {
        result = Ok(false);
    }
    // Ends a synthesis still running after a failure; the files outlive neither thread.
    cancel.store(true, Ordering::Relaxed);
    let _ = synth.join();
    result
}

fn stop_speech(inner: &Inner) {
    if let Some(cancel) = inner.speech.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::Relaxed);
    }
}

/// Text worth synthesizing, within the bounds one call may ask for.
fn bounded(chunks: Vec<String>) -> Vec<String> {
    chunks
        .into_iter()
        .map(|c| c.trim().chars().take(MAX_CHUNK_CHARS).collect::<String>())
        .filter(|c| !c.is_empty())
        .take(MAX_CHUNKS)
        .collect()
}

fn located(app: &AppHandle) -> Result<(PathBuf, HashMap<String, String>), String> {
    let env = app.state::<AppState>().environment().clone();
    let kesha = find_kesha(&env).ok_or("kesha was not found on your PATH. Install Kesha Voice Kit and restart Keryx.")?;
    Ok((kesha, env))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "Voice control failed.".to_string())?
}

#[tauri::command]
pub async fn voice_status(app: AppHandle) -> Result<VoiceStatus, String> {
    blocking(move || Ok(status_for(located(&app).is_ok()))).await
}

/// Records until `voice_dictate_stop` (or kesha's own time limit) and resolves to the transcript; empty when nothing was said.
#[tauri::command]
pub async fn voice_dictate(app: AppHandle, voice: State<'_, Voice>) -> Result<String, String> {
    if !LIVE_DICTATION {
        return Err("Dictation needs a Mac with Apple Silicon.".to_string());
    }
    let inner = voice.0.clone();
    blocking(move || {
        let (kesha, env) = located(&app)?;
        dictate(&inner, &kesha, &env)
    })
    .await
}

#[tauri::command]
pub fn voice_dictate_stop(voice: State<'_, Voice>) {
    stop_dictation(&voice.0);
}

/// Reads the chunks aloud; resolves to false when it was stopped before the end.
#[tauri::command]
pub async fn voice_speak(app: AppHandle, voice: State<'_, Voice>, chunks: Vec<String>) -> Result<bool, String> {
    if !PLAYBACK {
        return Err("Reading replies aloud needs macOS.".to_string());
    }
    let chunks = bounded(chunks);
    if chunks.is_empty() {
        return Ok(true);
    }
    let inner = voice.0.clone();
    blocking(move || {
        let (kesha, env) = located(&app)?;
        speak(&inner, &kesha, &env, chunks)
    })
    .await
}

#[tauri::command]
pub fn voice_speak_stop(voice: State<'_, Voice>) {
    stop_speech(&voice.0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transcript_survives_an_interrupted_session() {
        assert_eq!(transcript_of(Some(0), "hello world\n", ""), Ok("hello world".to_string()));
        assert_eq!(transcript_of(Some(130), "said so far\n", "Interrupted"), Ok("said so far".to_string()));
        // Silence is an empty transcript, not an error.
        assert_eq!(transcript_of(Some(0), "\n", "No speech detected."), Ok(String::new()));
        assert_eq!(transcript_of(Some(130), "", ""), Ok(String::new()));
    }

    #[test]
    fn a_failure_quotes_keshas_own_error_line() {
        let stderr = "Loading models\nerror [E_MIC_UNAVAILABLE]: microphone access was denied\nhint: grant it in System Settings\n";
        assert_eq!(transcript_of(Some(1), "", stderr), Err("error [E_MIC_UNAVAILABLE]: microphone access was denied".to_string()));
        assert_eq!(transcript_of(Some(1), "", "something odd\n"), Err("something odd".to_string()));
        assert_eq!(transcript_of(Some(3), "", ""), Err("kesha exited with status 3.".to_string()));
    }

    #[test]
    fn chunks_are_trimmed_and_bounded() {
        let long = "a".repeat(MAX_CHUNK_CHARS + 50);
        let got = bounded(vec!["  one ".to_string(), "   ".to_string(), long]);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0], "one");
        assert_eq!(got[1].chars().count(), MAX_CHUNK_CHARS);
        assert_eq!(bounded(vec!["x".to_string(); MAX_CHUNKS + 5]).len(), MAX_CHUNKS);
    }

    #[test]
    fn status_needs_kesha() {
        assert_eq!(status_for(false), VoiceStatus { kesha: false, dictation: false, speech: false });
        assert_eq!(status_for(true).dictation, LIVE_DICTATION);
        assert_eq!(status_for(true).speech, PLAYBACK);
    }

    #[cfg(unix)]
    fn fake_kesha(dir: &Path, body: &str) -> (PathBuf, HashMap<String, String>) {
        use std::os::unix::fs::PermissionsExt;
        let kesha = dir.join("kesha");
        std::fs::write(&kesha, format!("#!/bin/sh\n{body}")).unwrap();
        std::fs::set_permissions(&kesha, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env: HashMap<String, String> = [("PATH".to_string(), format!("{}:/usr/bin:/bin", dir.display()))].into();
        (kesha, env)
    }

    #[cfg(unix)]
    #[test]
    fn kesha_is_found_on_the_path_only() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, env) = fake_kesha(dir.path(), "exit 0\n");
        assert_eq!(find_kesha(&env), Some(kesha));
        let elsewhere: HashMap<String, String> = [("PATH".to_string(), "/usr/bin:/bin".to_string())].into();
        assert_eq!(find_kesha(&elsewhere), None);
        assert_eq!(find_kesha(&HashMap::new()), None);
    }

    #[cfg(unix)]
    #[test]
    fn dictation_runs_until_it_is_stopped_and_returns_the_transcript() {
        let dir = tempfile::tempdir().unwrap();
        // Like the engine: records until a byte or EOF arrives on stdin, then prints the transcript.
        let (kesha, env) = fake_kesha(dir.path(), "[ \"$1 $2\" = \"record --live\" ] || exit 2\nread _line\necho 'open the settings'\n");
        let voice = Voice::default();
        let worker = {
            let (inner, kesha, env) = (voice.0.clone(), kesha.clone(), env.clone());
            std::thread::spawn(move || dictate(&inner, &kesha, &env))
        };
        while voice.0.dictation.lock().unwrap().is_none() {
            std::thread::sleep(Duration::from_millis(5));
        }
        // A second recording is refused while the first one holds the microphone.
        assert!(dictate(&voice.0, &kesha, &env).is_err());
        stop_dictation(&voice.0);
        assert_eq!(worker.join().unwrap(), Ok("open the settings".to_string()));
        assert!(voice.0.dictation.lock().unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn synthesis_sends_the_text_on_stdin_and_reports_keshas_error() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, env) = fake_kesha(dir.path(), "[ \"$1 $2\" = \"say --out\" ] || exit 2\ncat > \"$3\"\n");
        let out = dir.path().join("0.wav");
        let cancel = AtomicBool::new(false);
        assert_eq!(synthesize(&kesha, &env, "Hello there.", &out, &cancel), Ok(true));
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "Hello there.");

        let (broken, env) = fake_kesha(dir.path(), "cat > /dev/null\necho 'error [E_TTS_MODEL_MISSING]: run kesha install --tts' >&2\nexit 1\n");
        let missing = dir.path().join("1.wav");
        assert_eq!(synthesize(&broken, &env, "Hello.", &missing, &cancel), Err("error [E_TTS_MODEL_MISSING]: run kesha install --tts".to_string()));
    }

    #[cfg(unix)]
    #[test]
    fn a_cancelled_synthesis_is_killed() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, env) = fake_kesha(dir.path(), "exec /bin/sleep 30\n");
        let cancel = AtomicBool::new(true);
        let started = std::time::Instant::now();
        assert_eq!(synthesize(&kesha, &env, "Hello.", &dir.path().join("0.wav"), &cancel), Ok(false));
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
