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
use crate::voice_mirror;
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
    /// The cancel flag of the installation step that is running; one at a time.
    install: Mutex<Option<Arc<AtomicBool>>>,
    /// This network refused Kesha's own downloads once, so the next ones go through the local mirror.
    through_mirror: AtomicBool,
}

/// One per app: a single microphone and a single pair of speakers.
#[derive(Default, Clone)]
pub struct Voice(Arc<Inner>);

impl Voice {
    /// At app exit: end a recording and silence a reply.
    pub fn shutdown(&self) {
        stop_dictation(&self.0);
        stop_speech(&self.0);
        cancel_install(&self.0);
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

/// Where `bun add -g` puts the commands it installs. A login shell has it on `PATH` only when the user
/// added it to their profile, which the Bun and Kesha installers merely suggest.
fn bun_bin(env: &HashMap<String, String>) -> Option<PathBuf> {
    env.get("HOME").filter(|home| home.starts_with('/')).map(|home| Path::new(home).join(".bun").join("bin"))
}

/// The first `name` on `PATH` (already reduced to absolute entries by `shellenv`), else Bun's own bin folder.
fn find_tool(env: &HashMap<String, String>, name: &str) -> Option<PathBuf> {
    let on_path = env.get("PATH").into_iter().flat_map(|path| path.split(':')).filter(|dir| dir.starts_with('/')).map(PathBuf::from);
    on_path.chain(bun_bin(env)).map(|dir| dir.join(name)).find(|p| p.is_file())
}

pub fn find_kesha(env: &HashMap<String, String>) -> Option<PathBuf> {
    find_tool(env, "kesha")
}

/// The environment a Bun-run tool starts in: the login-shell one, with Bun's bin folder on `PATH` so
/// `#!/usr/bin/env bun` resolves even when the user's profile does not name that folder.
fn tool_command(program: &Path, env: &HashMap<String, String>) -> Command {
    let mut command = Command::new(program);
    command.env_clear().envs(env).env("NO_COLOR", "1");
    if let Some(bin) = bun_bin(env) {
        let path = env.get("PATH").map(String::as_str).unwrap_or("");
        command.env("PATH", format!("{}:{path}", bin.display()));
    }
    command
}

/// `kesha` is a script run by `bun`, so it needs the login-shell environment to start at all.
fn kesha_command(kesha: &Path, env: &HashMap<String, String>) -> Command {
    tool_command(kesha, env)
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

// ---- installing Kesha from Settings ----

/// Sent to the view that started an installation step: one line of the installer's output.
const INSTALL_EVENT: &str = "voice://install";
/// The languages `kesha install --tts` accepts (docs/languages.md of Kesha Voice Kit).
const TTS_LANGUAGES: [&str; 9] = ["en", "ru", "es", "fr", "it", "pt", "hi", "ja", "zh"];
const INSTALL_TAIL_LINES: usize = 60;

/// Silero VAD, as Kesha pins it (rust/src/models/manifest.rs `VAD_FILES` of Kesha Voice Kit). Kesha fetches
/// it from github.com, which `KESHA_MODEL_MIRROR` does not rewrite; Kesha reuses a file already in its cache
/// whose SHA-256 matches. Should Kesha move the pin, `kesha install --vad` downloads its own again.
const VAD_FILE: &str = "models/silero-vad/silero_vad.onnx";
const VAD_URL: &str = "https://github.com/snakers4/silero-vad/raw/7e30209a3e901f9842f81b225f3e93d8199902b1/src/silero_vad/data/silero_vad.onnx";
const VAD_SHA256: &str = "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3";

/// What the installer said when a download was refused over the network's certificate.
const CERTIFICATE_MARKS: [&str; 5] = [
    "UnknownIssuer",
    "invalid peer certificate",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "unable to get local issuer certificate",
];
const CERTIFICATE_REFUSED: &str = "The download was refused: this network inspects secure connections and Kesha does not trust its certificate.";
const RETRYING_THROUGH_MIRROR: &str = "This network inspects secure connections and Kesha does not trust its certificate. \
     Downloading again through a mirror on this Mac that uses the system's certificates…";
const MIRROR_REFUSED: &str = "The download was refused even through the local mirror: a part Kesha downloads by itself does not trust this \
     network's certificate. Try another network, or see docs/model-mirror.md of Kesha Voice Kit.";

/// What of Kesha is on this machine, for the Integrations settings.
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeshaInstall {
    /// Bun runs the `kesha` command; without it nothing can be installed from here.
    bun: bool,
    /// The version of the `kesha` command, when it is installed.
    cli_version: Option<String>,
    /// The engine and the speech-recognition models (`kesha install`).
    engine: bool,
    /// Languages a voice is installed for.
    tts_languages: Vec<String>,
    /// The pause-detection model (`kesha install --vad`).
    vad: bool,
    /// This machine can transcribe the microphone (Apple Silicon).
    dictation_supported: bool,
    /// This machine can play a reply (macOS).
    speech_supported: bool,
    /// Downloads go through the local mirror, because this network refused Kesha's own.
    through_mirror: bool,
}

/// What `kesha status --json` says is installed. Voices are named `<lang>-<voice>`; the system's own
/// `macos-*` voices need no download and are not a language the user installed.
fn install_from_status(json: &serde_json::Value) -> KeshaInstall {
    let mut languages: Vec<String> = json["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str()?.split('-').next().map(str::to_string))
        .filter(|lang| TTS_LANGUAGES.contains(&lang.as_str()))
        .collect();
    languages.sort();
    languages.dedup();
    let cache = cache_of(json);
    KeshaInstall {
        bun: true,
        cli_version: json["cliVersion"].as_str().map(str::to_string),
        engine: json["engine"]["installed"].as_bool().unwrap_or(false),
        tts_languages: languages,
        vad: cache.is_some_and(|dir| dir.join(VAD_FILE).is_file()),
        dictation_supported: LIVE_DICTATION,
        speech_supported: PLAYBACK,
        through_mirror: false,
    }
}

/// Kesha's model cache, from `kesha status --json`.
fn cache_of(json: &serde_json::Value) -> Option<PathBuf> {
    json["paths"]["cache"]["path"].as_str().filter(|path| path.starts_with('/')).map(PathBuf::from)
}

fn status_json(env: &HashMap<String, String>) -> Option<serde_json::Value> {
    let kesha = find_kesha(env)?;
    let output = kesha_command(&kesha, env).args(["status", "--json"]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

fn install_status(env: &HashMap<String, String>) -> KeshaInstall {
    let bare = KeshaInstall { bun: find_tool(env, "bun").is_some(), dictation_supported: LIVE_DICTATION, speech_supported: PLAYBACK, ..KeshaInstall::default() };
    if find_kesha(env).is_none() {
        return bare;
    }
    match status_json(env) {
        Some(json) => install_from_status(&json),
        // The command is there and did not answer: it is installed, and nothing more is known.
        None => KeshaInstall { cli_version: Some(String::new()), ..bare },
    }
}

/// The command of one installation step. Every argument is fixed or checked against a list: nothing
/// the view sends reaches a shell.
fn install_command(step: &str, languages: &[String], env: &HashMap<String, String>) -> Result<Command, String> {
    let kesha = || find_kesha(env).ok_or_else(|| "Install the kesha command first.".to_string());
    match step {
        "cli" => {
            let bun = find_tool(env, "bun").ok_or("Bun is not installed. Install it from https://bun.sh, then try again.")?;
            let mut command = tool_command(&bun, env);
            command.args(["add", "-g", "kesha-cli"]);
            Ok(command)
        }
        "models" => {
            if let Some(bad) = languages.iter().find(|lang| !TTS_LANGUAGES.contains(&lang.as_str())) {
                return Err(format!("Kesha has no voice for \"{bad}\"."));
            }
            let mut command = kesha_command(&kesha()?, env);
            command.arg("install");
            if !languages.is_empty() {
                command.arg("--tts").args(languages);
            }
            Ok(command)
        }
        "vad" => {
            let mut command = kesha_command(&kesha()?, env);
            command.args(["install", "--vad"]);
            Ok(command)
        }
        other => Err(format!("Unknown installation step \"{other}\".")),
    }
}

/// An installer's output as lines. A progress bar redraws itself with carriage returns, so a line ends at
/// either; a redraw is passed on at most a few times a second.
fn pump(stream: impl Read, sink: &(dyn Fn(String) + Sync)) {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    let mut last = std::time::Instant::now() - Duration::from_secs(1);
    let mut flush = |line: &mut Vec<u8>, redraw: bool| {
        let text = String::from_utf8_lossy(line).trim().to_string();
        line.clear();
        if text.is_empty() || (redraw && last.elapsed() < Duration::from_millis(200)) {
            return;
        }
        last = std::time::Instant::now();
        sink(text);
    };
    while let Ok(1) = reader.read(&mut byte) {
        match byte[0] {
            b'\n' => flush(&mut line, false),
            b'\r' => flush(&mut line, true),
            b => line.push(b),
        }
    }
    flush(&mut line, false);
}

/// Why an installation failed, in words the user can act on.
fn install_failure(tail: &[String], code: Option<i32>) -> String {
    if tail.iter().any(|line| CERTIFICATE_MARKS.iter().any(|mark| line.contains(mark))) {
        return CERTIFICATE_REFUSED.to_string();
    }
    failure(&tail.join("\n"), code)
}

/// Run one step to its end, passing its output on. `Err("Cancelled.")` when it was cancelled.
fn run_install(mut command: Command, cancel: &AtomicBool, sink: &(dyn Fn(String) + Sync)) -> Result<(), String> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Its own process group: the installer starts children of its own, and a cancel must reach them too.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().map_err(|e| format!("Could not start the installer: {e}"))?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let tail: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let keep = |line: String| {
        {
            let mut tail = tail.lock().unwrap();
            if tail.len() >= INSTALL_TAIL_LINES {
                tail.remove(0);
            }
            tail.push(line.clone());
        }
        sink(line);
    };
    let keep: &(dyn Fn(String) + Sync) = &keep;
    let status = std::thread::scope(|scope| {
        if let Some(out) = out {
            scope.spawn(move || pump(out, keep));
        }
        if let Some(err) = err {
            scope.spawn(move || pump(err, keep));
        }
        loop {
            if cancel.load(Ordering::Relaxed) {
                // SAFETY: kill takes two integers; a negative pid names the process group started above.
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(child.id() as libc::pid_t), libc::SIGTERM);
                }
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
    });
    match status {
        None => Err("Cancelled.".to_string()),
        Some(Ok(status)) if status.success() => Ok(()),
        Some(Ok(status)) => Err(install_failure(&tail.lock().unwrap(), status.code())),
        Some(Err(e)) => Err(format!("The installer did not finish: {e}")),
    }
}

/// One installation step at a time: two would write the same cache.
fn exclusively(inner: &Inner, work: impl FnOnce(&AtomicBool) -> Result<(), String>) -> Result<(), String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = inner.install.lock().unwrap();
        if slot.is_some() {
            return Err("An installation is already running.".to_string());
        }
        *slot = Some(cancel.clone());
    }
    let result = work(&cancel);
    *inner.install.lock().unwrap() = None;
    result
}

#[cfg(test)]
fn install(inner: &Inner, command: Command, sink: &(dyn Fn(String) + Sync)) -> Result<(), String> {
    exclusively(inner, |cancel| run_install(command, cancel, sink))
}

/// Runs one step. When this network refuses a download over its certificate, the step runs again through
/// the local mirror, and so do the later ones. The kesha command itself comes from npm through Bun and is
/// not retried.
fn install_step(inner: &Inner, step: &str, languages: &[String], env: &HashMap<String, String>, sink: &(dyn Fn(String) + Sync)) -> Result<(), String> {
    let command = install_command(step, languages, env)?;
    let mirrorable = step != "cli";
    exclusively(inner, |cancel| {
        if !(mirrorable && inner.through_mirror.load(Ordering::Relaxed)) {
            match run_install(command, cancel, sink) {
                Err(e) if mirrorable && e == CERTIFICATE_REFUSED => {
                    inner.through_mirror.store(true, Ordering::Relaxed);
                    sink(RETRYING_THROUGH_MIRROR.to_string());
                }
                result => return result,
            }
        }
        match through_mirror(step, languages, env, cancel, sink) {
            Err(e) if e == CERTIFICATE_REFUSED => Err(MIRROR_REFUSED.to_string()),
            result => result,
        }
    })
}

fn through_mirror(step: &str, languages: &[String], env: &HashMap<String, String>, cancel: &AtomicBool, sink: &(dyn Fn(String) + Sync)) -> Result<(), String> {
    let mut command = install_command(step, languages, env)?;
    // Bun fetches the engine binary itself; this makes it trust the system's certificates as curl does.
    command.env("NODE_USE_SYSTEM_CA", "1");
    match step {
        "models" => {
            let mirror = voice_mirror::Mirror::start(voice_mirror::HUGGING_FACE, voice_mirror::system_curl(), env.clone())
                .map_err(|e| format!("Could not start the local mirror: {e}"))?;
            command.env("KESHA_MODEL_MIRROR", mirror.url());
            let result = run_install(command, cancel, sink);
            drop(mirror);
            result
        }
        "vad" => {
            let cache = status_json(env).as_ref().and_then(cache_of).ok_or("Kesha did not say where its models are kept.")?;
            stage(&cache.join(VAD_FILE), VAD_URL, VAD_SHA256, env, cancel, sink)?;
            run_install(command, cancel, sink)
        }
        other => Err(format!("The step \"{other}\" cannot go through the mirror.")),
    }
}

/// Puts a file Kesha downloads from outside huggingface.co where Kesha looks for it, fetched with the
/// system's `curl` and checked against the hash Kesha pins. A file that does not match is not kept.
fn stage(target: &Path, url: &str, sha256: &str, env: &HashMap<String, String>, cancel: &AtomicBool, sink: &(dyn Fn(String) + Sync)) -> Result<(), String> {
    let dir = target.parent().ok_or("The model has no folder.")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let part = target.with_extension("keryx-part");
    let mut curl = Command::new(voice_mirror::system_curl());
    curl.env_clear().envs(env).args(["-fSL", "--progress-bar", "--connect-timeout", "30", "-o"]).arg(&part).arg("--").arg(url);
    sink(format!("GET {url}"));
    let fetched = run_install(curl, cancel, sink).and_then(|()| {
        let output = Command::new("/usr/bin/shasum").args(["-a", "256"]).arg(&part).output().map_err(|e| format!("Could not check the download: {e}"))?;
        let got = String::from_utf8_lossy(&output.stdout).split_whitespace().next().unwrap_or("").to_string();
        if got != sha256 {
            return Err(format!("The downloaded {} does not match the hash Kesha expects.", target.display()));
        }
        std::fs::rename(&part, target).map_err(|e| format!("Could not put the model in place: {e}"))
    });
    if fetched.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    fetched
}

fn cancel_install(inner: &Inner) {
    if let Some(cancel) = inner.install.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::Relaxed);
    }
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

/// What of Kesha is installed here, for the Integrations settings.
#[tauri::command]
pub async fn voice_install_status(app: AppHandle, voice: State<'_, Voice>) -> Result<KeshaInstall, String> {
    let inner = voice.0.clone();
    blocking(move || {
        let status = install_status(app.state::<AppState>().environment());
        Ok(KeshaInstall { through_mirror: inner.through_mirror.load(Ordering::Relaxed), ..status })
    })
    .await
}

/// Runs one installation step (`cli`, `models` with the voices' languages, `vad`). Its output reaches the
/// calling view as `voice://install` lines; this resolves when the step is over.
#[tauri::command]
pub async fn voice_install(app: AppHandle, webview: Webview, voice: State<'_, Voice>, step: String, languages: Vec<String>) -> Result<(), String> {
    let inner = voice.0.clone();
    let label = webview.label().to_string();
    blocking(move || {
        let env = app.state::<AppState>().environment().clone();
        let sink = |line: String| {
            let _ = app.emit_to(label.as_str(), INSTALL_EVENT, line);
        };
        install_step(&inner, &step, &languages, &env, &sink)
    })
    .await
}

#[tauri::command]
pub fn voice_install_cancel(voice: State<'_, Voice>) {
    cancel_install(&voice.0);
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
    fn kesha_is_found_in_buns_bin_folder_when_the_path_does_not_name_it() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".bun").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let kesha = bin.join("kesha");
        std::fs::write(&kesha, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&kesha, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env: HashMap<String, String> =
            [("PATH".to_string(), "/usr/bin:/bin".to_string()), ("HOME".to_string(), home.path().display().to_string())].into();
        assert_eq!(find_kesha(&env), Some(kesha.clone()));
        // A tool started from there gets that folder on PATH, so its `#!/usr/bin/env bun` resolves.
        let command = tool_command(&kesha, &env);
        let path = command.get_envs().find(|(k, _)| *k == "PATH").and_then(|(_, v)| v).unwrap().to_string_lossy().to_string();
        assert!(path.starts_with(&format!("{}:", bin.display())), "{path}");
    }

    #[test]
    fn the_status_json_says_what_is_installed() {
        let json = serde_json::json!({
            "cliVersion": "2.8.0",
            "engine": { "installed": true },
            "voices": ["en-af_alloy", "en-am_adam", "ru-vosk-m02", "macos-com.apple.voice.compact.en-US.Samantha", "xx-unknown"],
            "paths": { "cache": { "path": "/nonexistent/kesha" } }
        });
        let got = install_from_status(&json);
        assert_eq!(got.cli_version.as_deref(), Some("2.8.0"));
        assert!(got.engine && got.bun);
        assert_eq!(got.tts_languages, ["en", "ru"]);
        assert!(!got.vad);
        // Nothing installed yet: the command answers, the engine does not exist.
        let empty = install_from_status(&serde_json::json!({ "cliVersion": "2.8.0", "engine": { "installed": false }, "voices": [] }));
        assert!(!empty.engine && empty.tts_languages.is_empty() && !empty.vad);
        assert_eq!(serde_json::to_value(&empty).unwrap()["cliVersion"], "2.8.0");
        assert_eq!(serde_json::to_value(&empty).unwrap()["ttsLanguages"], serde_json::json!([]));
    }

    #[cfg(unix)]
    #[test]
    fn an_installation_step_is_a_fixed_command_with_checked_languages() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, mut env) = fake_kesha(dir.path(), "exit 0\n");
        let args = |command: &Command| command.get_args().map(|a| a.to_string_lossy().to_string()).collect::<Vec<_>>();
        let models = install_command("models", &["en".to_string(), "ru".to_string()], &env).unwrap();
        assert_eq!(models.get_program(), kesha.as_os_str());
        assert_eq!(args(&models), ["install", "--tts", "en", "ru"]);
        assert_eq!(args(&install_command("models", &[], &env).unwrap()), ["install"]);
        assert_eq!(args(&install_command("vad", &[], &env).unwrap()), ["install", "--vad"]);
        assert!(install_command("models", &["en; rm -rf ~".to_string()], &env).is_err());
        assert!(install_command("models", &["--no-cache".to_string()], &env).is_err());
        assert!(install_command("format-disk", &[], &env).is_err());
        // Without Bun the command itself cannot be installed, and the refusal says what to do.
        assert!(install_command("cli", &[], &env).unwrap_err().contains("bun.sh"));
        env.insert("PATH".to_string(), "/usr/bin:/bin".to_string());
        assert!(install_command("vad", &[], &env).unwrap_err().contains("kesha command first"));
    }

    #[cfg(unix)]
    #[test]
    fn an_installation_passes_its_output_on_and_reports_how_it_ended() {
        let dir = tempfile::tempdir().unwrap();
        let lines: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let sink = |line: String| lines.lock().unwrap().push(line);
        let (ok, env) = fake_kesha(dir.path(), "printf 'Downloading\\r 50%%\\r100%%\\n'\necho 'Install complete.'\necho 'note' >&2\n");
        let inner = Inner::default();
        assert_eq!(install(&inner, kesha_command(&ok, &env), &sink), Ok(()));
        let seen = lines.lock().unwrap().clone();
        assert!(seen.contains(&"Downloading".to_string()) && seen.contains(&"Install complete.".to_string()) && seen.contains(&"note".to_string()), "{seen:?}");
        assert!(inner.install.lock().unwrap().is_none());

        let (tls, env) = fake_kesha(dir.path(), "echo 'retrying (io: invalid peer certificate: UnknownIssuer)' >&2\necho 'error [E_MODEL_DOWNLOAD]: 2 of 3 model downloads failed' >&2\nexit 1\n");
        assert_eq!(install(&inner, kesha_command(&tls, &env), &sink), Err(CERTIFICATE_REFUSED.to_string()));

        let (broken, env) = fake_kesha(dir.path(), "echo 'error [E_DISK_FULL]: no space left' >&2\nexit 1\n");
        assert_eq!(install(&inner, kesha_command(&broken, &env), &sink), Err("error [E_DISK_FULL]: no space left".to_string()));
    }

    #[cfg(unix)]
    #[test]
    fn a_download_this_network_refuses_runs_again_through_the_local_mirror() {
        let dir = tempfile::tempdir().unwrap();
        let lines: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let sink = |line: String| lines.lock().unwrap().push(line);
        // Kesha's own TLS refuses the network's certificate; with a mirror it succeeds.
        let (_, env) = fake_kesha(
            dir.path(),
            "if [ -n \"$KESHA_MODEL_MIRROR\" ]; then echo \"via $KESHA_MODEL_MIRROR ca=$NODE_USE_SYSTEM_CA\"; exit 0; fi\n\
             echo 'retrying (io: invalid peer certificate: UnknownIssuer)' >&2\nexit 1\n",
        );
        let inner = Inner::default();
        assert_eq!(install_step(&inner, "models", &["en".to_string()], &env, &sink), Ok(()));
        let seen = lines.lock().unwrap().clone();
        assert!(seen.contains(&RETRYING_THROUGH_MIRROR.to_string()), "{seen:?}");
        assert!(seen.iter().any(|l| l.starts_with("via http://127.0.0.1:") && l.ends_with("ca=1")), "{seen:?}");
        assert!(inner.through_mirror.load(Ordering::Relaxed));

        // The next download goes through the mirror straight away.
        lines.lock().unwrap().clear();
        assert_eq!(install_step(&inner, "models", &[], &env, &sink), Ok(()));
        let seen = lines.lock().unwrap().clone();
        assert!(!seen.contains(&RETRYING_THROUGH_MIRROR.to_string()) && seen.iter().any(|l| l.starts_with("via ")), "{seen:?}");

        // A part the mirror cannot carry is still refused, and the message says the mirror was tried.
        let (_, env) = fake_kesha(dir.path(), "echo 'invalid peer certificate: UnknownIssuer' >&2\nexit 1\n");
        assert_eq!(install_step(&Inner::default(), "models", &[], &env, &sink), Err(MIRROR_REFUSED.to_string()));
    }

    #[cfg(unix)]
    #[test]
    fn a_staged_model_is_kept_only_when_its_hash_matches() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.onnx");
        std::fs::write(&source, b"vad").unwrap();
        let hash = "0".repeat(64);
        let real = String::from_utf8(Command::new("/usr/bin/shasum").args(["-a", "256"]).arg(&source).output().unwrap().stdout).unwrap();
        let real = real.split_whitespace().next().unwrap().to_string();
        assert_ne!(real, hash, "the made-up hash must not match");
        let url = format!("file://{}", source.display());
        let env: HashMap<String, String> = [("PATH".to_string(), "/usr/bin:/bin".to_string())].into();
        let cancel = AtomicBool::new(false);
        let target = dir.path().join("cache").join(VAD_FILE);

        assert!(stage(&target, &url, &hash, &env, &cancel, &|_: String| {}).unwrap_err().contains("does not match"));
        assert!(!target.exists() && !target.with_extension("keryx-part").exists());

        assert_eq!(stage(&target, &url, &real, &env, &cancel, &|_: String| {}), Ok(()));
        assert_eq!(std::fs::read(&target).unwrap(), b"vad");
    }

    #[cfg(unix)]
    #[test]
    fn a_cancelled_installation_stops_with_its_children() {
        let dir = tempfile::tempdir().unwrap();
        let (kesha, env) = fake_kesha(dir.path(), "/bin/sleep 30 &\nwait\n");
        let inner = Arc::new(Inner::default());
        let worker = {
            let (inner, command) = (inner.clone(), kesha_command(&kesha, &env));
            std::thread::spawn(move || install(&inner, command, &|_line: String| {}))
        };
        while inner.install.lock().unwrap().is_none() {
            std::thread::sleep(Duration::from_millis(5));
        }
        // A second step is refused while one runs.
        assert!(install(&inner, kesha_command(&kesha, &env), &|_line: String| {}).is_err());
        let started = std::time::Instant::now();
        cancel_install(&inner);
        assert_eq!(worker.join().unwrap(), Err("Cancelled.".to_string()));
        assert!(started.elapsed() < Duration::from_secs(5), "the background child kept the pipes open");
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
