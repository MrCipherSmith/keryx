//! Voice in and out through a `kesha` the user installed themselves
//! (github.com/drakulavich/kesha-voice-kit): dictation into the composer and
//! reading a reply aloud. Nothing is bundled and nothing is downloaded; without
//! `kesha` on the login-shell `PATH` the feature reports itself unavailable.
//!
//! Dictation is `kesha record --live`: it captures the default microphone and
//! prints the transcript once, when the recording ends; it never prints text
//! while the user speaks. So a dictation is a run of recordings, one per
//! phrase: with `--auto-stop` (kesha's VAD model) a recording ends at a pause,
//! its transcript goes to the view, and the next recording starts. A recording
//! also ends on a byte (or EOF) on its stdin, which is how the user's stop
//! reaches it, so that pipe stays open while they speak. Without the VAD model
//! the whole dictation is one recording. What kesha says on stderr (preparing,
//! listening for N seconds, end of phrase) goes to the view as it happens: it
//! is the only sign of life a recording gives. Reading aloud is `kesha say --out <wav>` per chunk of text,
//! played with the system `afplay`; the next chunk is synthesized while the
//! current one plays.

use crate::bridge::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

const POLL: Duration = Duration::from_millis(25);
/// A reply is cut into chunks by the web view; these bound what one call may ask for.
const MAX_CHUNKS: usize = 200;
const MAX_CHUNK_CHARS: usize = 2000;
/// `kesha record` captures the microphone on macOS only, and transcribes it live on Apple Silicon only.
const LIVE_DICTATION: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));
/// Playback goes through `afplay`, which only macOS ships.
const PLAYBACK: bool = cfg!(target_os = "macos");
const AFPLAY: &str = "/usr/bin/afplay";
/// Sent to the view that started the dictation.
const DICTATION_EVENT: &str = "voice://dictation";

/// What a dictation tells its view while it runs.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DictationEvent {
    /// A recording is starting; the microphone is not open yet.
    Preparing,
    /// The microphone is open, for this many seconds of the current phrase.
    Listening { seconds: u64 },
    /// A phrase ended at a pause and is being transcribed; nothing is heard meanwhile.
    Transcribing,
    /// The transcript of one phrase.
    Text { text: String },
}

/// The event a line of kesha's stderr stands for, if any.
fn progress_of(line: &str) -> Option<DictationEvent> {
    if line.contains("Preparing streaming ASR") {
        return Some(DictationEvent::Preparing);
    }
    if line.contains("End of utterance detected") {
        return Some(DictationEvent::Transcribing);
    }
    // "Listening (48000 Hz)..." when the microphone opens. "Listening... 7s" follows every second, but the
    // kesha wrapper passes those on to a terminal only, so the view keeps its own clock.
    let rest = &line[line.find("Listening")? + "Listening".len()..];
    let seconds = rest.trim_start_matches('.').trim().strip_suffix('s').and_then(|n| n.parse().ok());
    Some(DictationEvent::Listening { seconds: seconds.unwrap_or(0) })
}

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

/// One recording: the transcript of what was said, and whether it ended at a pause.
struct Utterance {
    text: String,
    endpoint: bool,
}

enum RecordError {
    /// `--auto-stop` was refused: kesha's VAD model is not installed.
    NoVad,
    Failed(String),
}

/// kesha's stderr to its end: whether a pause ended the recording, and the text for a failure report.
fn read_progress(stderr: Option<ChildStderr>, emit: &(dyn Fn(DictationEvent) + Sync)) -> (bool, String) {
    let mut endpoint = false;
    let mut text = String::new();
    let Some(stderr) = stderr else { return (endpoint, text) };
    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
        if let Some(event) = progress_of(&line) {
            endpoint |= event == DictationEvent::Transcribing;
            emit(event);
        }
        text.push_str(&line);
        text.push('\n');
    }
    (endpoint, text)
}

fn record_once(
    inner: &Inner,
    kesha: &Path,
    env: &HashMap<String, String>,
    auto_stop: bool,
    emit: &(dyn Fn(DictationEvent) + Sync),
) -> Result<Utterance, RecordError> {
    let mut command = kesha_command(kesha, env);
    command.args(["record", "--live"]);
    if auto_stop {
        command.arg("--auto-stop");
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| RecordError::Failed(format!("Could not start kesha: {e}")))?;
    {
        let stdin = child.stdin.take();
        let mut slot = inner.dictation.lock().unwrap();
        match slot.as_mut() {
            Some(d) if !d.stop => d.stdin = stdin,
            // Stopped before it started: closing stdin ends the recording at once.
            _ => drop(stdin),
        }
    }
    emit(DictationEvent::Preparing);
    let stderr = child.stderr.take();
    let mut stdout = child.stdout.take();
    let (text, (endpoint, errors)) = std::thread::scope(|scope| {
        let progress = scope.spawn(move || read_progress(stderr, emit));
        let mut text = String::new();
        if let Some(out) = stdout.as_mut() {
            let _ = out.read_to_string(&mut text);
        }
        (text, progress.join().unwrap_or_default())
    });
    let status = child.wait();
    // A finished recording's stdin is of no use to a later stop.
    if let Some(d) = inner.dictation.lock().unwrap().as_mut() {
        d.stdin = None;
    }
    let status = status.map_err(|e| RecordError::Failed(format!("kesha did not finish: {e}")))?;
    match transcript_of(status.code(), &text, &errors) {
        Ok(text) => Ok(Utterance { text, endpoint }),
        Err(_) if auto_stop && errors.to_lowercase().contains("vad") => Err(RecordError::NoVad),
        Err(e) => Err(RecordError::Failed(e)),
    }
}

/// Records phrase after phrase until the user stops, or a recording ends without a pause having
/// ended it (kesha's own time limit, or no VAD model). Each transcript goes out as it is ready.
fn dictate(inner: &Inner, kesha: &Path, env: &HashMap<String, String>, emit: &(dyn Fn(DictationEvent) + Sync)) -> Result<(), String> {
    {
        let mut slot = inner.dictation.lock().unwrap();
        if slot.is_some() {
            return Err("Dictation is already running.".to_string());
        }
        *slot = Some(Dictation::default());
    }
    let mut auto_stop = true;
    let result = loop {
        let stopped = !matches!(inner.dictation.lock().unwrap().as_ref(), Some(d) if !d.stop);
        if stopped {
            break Ok(());
        }
        match record_once(inner, kesha, env, auto_stop, emit) {
            Ok(utterance) => {
                if !utterance.text.is_empty() {
                    emit(DictationEvent::Text { text: utterance.text });
                }
                if !utterance.endpoint {
                    break Ok(());
                }
            }
            Err(RecordError::NoVad) => auto_stop = false,
            Err(RecordError::Failed(e)) => break Err(e),
        }
    };
    *inner.dictation.lock().unwrap() = None;
    result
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

/// Records until `voice_dictate_stop` (or kesha's own time limit). The transcripts and the
/// recording's progress reach the calling view as `voice://dictation` events; this resolves when
/// the dictation is over.
#[tauri::command]
pub async fn voice_dictate(app: AppHandle, webview: Webview, voice: State<'_, Voice>) -> Result<(), String> {
    if !LIVE_DICTATION {
        return Err("Dictation needs a Mac with Apple Silicon.".to_string());
    }
    let inner = voice.0.clone();
    let label = webview.label().to_string();
    blocking(move || {
        let (kesha, env) = located(&app)?;
        let emit = |event: DictationEvent| {
            let _ = app.emit_to(label.as_str(), DICTATION_EVENT, event);
        };
        dictate(&inner, &kesha, &env, &emit)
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

    #[test]
    fn keshas_progress_lines_become_events() {
        assert_eq!(progress_of("Preparing streaming ASR (first run compiles models for the ANE, ~20 s)..."), Some(DictationEvent::Preparing));
        assert_eq!(progress_of("Listening (48000 Hz)... transcript prints when recording stops; Ctrl-C stops and still prints."), Some(DictationEvent::Listening { seconds: 0 }));
        assert_eq!(progress_of("Listening... 7s"), Some(DictationEvent::Listening { seconds: 7 }));
        assert_eq!(progress_of("End of utterance detected."), Some(DictationEvent::Transcribing));
        assert_eq!(progress_of("No speech detected."), None);
        assert_eq!(serde_json::to_value(DictationEvent::Listening { seconds: 3 }).unwrap(), serde_json::json!({ "kind": "listening", "seconds": 3 }));
        assert_eq!(serde_json::to_value(DictationEvent::Text { text: "hi".into() }).unwrap(), serde_json::json!({ "kind": "text", "text": "hi" }));
    }

    #[cfg(unix)]
    fn collector() -> (Arc<Mutex<Vec<DictationEvent>>>, impl Fn(DictationEvent) + Sync + Send + 'static) {
        let events: Arc<Mutex<Vec<DictationEvent>>> = Arc::default();
        let sink = events.clone();
        (events, move |event| sink.lock().unwrap().push(event))
    }

    #[cfg(unix)]
    fn holds_stdin(voice: &Voice) -> bool {
        matches!(voice.0.dictation.lock().unwrap().as_ref(), Some(d) if d.stdin.is_some())
    }

    #[cfg(unix)]
    fn texts(events: &Mutex<Vec<DictationEvent>>) -> Vec<String> {
        events.lock().unwrap().iter().filter_map(|e| match e {
            DictationEvent::Text { text } => Some(text.clone()),
            _ => None,
        }).collect()
    }

    #[cfg(unix)]
    #[test]
    fn dictation_delivers_each_phrase_and_runs_until_it_is_stopped() {
        let dir = tempfile::tempdir().unwrap();
        // The first recording ends at a pause, like kesha with its VAD model; the next one waits for the stop.
        let body = format!(
            "[ \"$1 $2 $3\" = \"record --live --auto-stop\" ] || exit 2\nif [ ! -e \"{0}\" ]; then : > \"{0}\"; echo 'Listening... 1s' >&2; echo 'End of utterance detected.' >&2; echo 'first phrase'; exit 0; fi\n: > \"{1}\"\nread _line\necho 'second phrase'\n",
            dir.path().join("ran-once").display(),
            dir.path().join("second-started").display()
        );
        let (kesha, env) = fake_kesha(dir.path(), &body);
        let voice = Voice::default();
        let (events, emit) = collector();
        let worker = {
            let (inner, kesha, env) = (voice.0.clone(), kesha.clone(), env.clone());
            std::thread::spawn(move || dictate(&inner, &kesha, &env, &emit))
        };
        // The second recording is up and holds the pipe a stop is written to.
        while !dir.path().join("second-started").exists() || !holds_stdin(&voice) {
            std::thread::sleep(Duration::from_millis(5));
        }
        // A second dictation is refused while the first one holds the microphone.
        let (_, other) = collector();
        assert!(dictate(&voice.0, &kesha, &env, &other).is_err());
        stop_dictation(&voice.0);
        assert_eq!(worker.join().unwrap(), Ok(()));
        assert_eq!(texts(&events), ["first phrase", "second phrase"]);
        let seen = events.lock().unwrap();
        assert!(seen.contains(&DictationEvent::Listening { seconds: 1 }) && seen.contains(&DictationEvent::Transcribing));
        assert!(voice.0.dictation.lock().unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn without_the_vad_model_the_dictation_is_one_recording() {
        let dir = tempfile::tempdir().unwrap();
        let started = dir.path().join("plain-started");
        let body = format!(
            "if [ \"$3\" = \"--auto-stop\" ]; then echo 'error [E_MODEL_MISSING]: --auto-stop needs the VAD model; run kesha install --vad' >&2; exit 1; fi\n: > \"{}\"\nread _line\necho 'all in one'\n",
            started.display()
        );
        let (kesha, env) = fake_kesha(dir.path(), &body);
        let voice = Voice::default();
        let (events, emit) = collector();
        let worker = {
            let (inner, kesha, env) = (voice.0.clone(), kesha, env);
            std::thread::spawn(move || dictate(&inner, &kesha, &env, &emit))
        };
        // The plain recording is the second process: wait for it to hold the stop pipe.
        while !started.exists() || !holds_stdin(&voice) {
            std::thread::sleep(Duration::from_millis(5));
        }
        stop_dictation(&voice.0);
        assert_eq!(worker.join().unwrap(), Ok(()));
        assert_eq!(texts(&events), ["all in one"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_recording_that_fails_ends_the_dictation_with_keshas_error() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, env) = fake_kesha(dir.path(), "echo 'error [E_MIC_UNAVAILABLE]: microphone access was denied' >&2\nexit 1\n");
        let voice = Voice::default();
        let (_, emit) = collector();
        assert_eq!(dictate(&voice.0, &kesha, &env, &emit), Err("error [E_MIC_UNAVAILABLE]: microphone access was denied".to_string()));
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
