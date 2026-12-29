//! A video of a run (`browser_run` with `record`), made without holding the run up.
//!
//! - A CDP session of its own on the tab takes the pictures (`Page.startScreencast`), so the panel can
//!   show the tab, change or close meanwhile. Chrome sends one only when the page changes.
//! - One thread takes every picture at once and keeps the newest; another turns it into video, at most
//!   `RATE` times a second, in a hidden tab (`record.js`). Neither is waited for by the steps.
//! - Only what the agent may read is recorded: a picture is dropped while the page is on an outside
//!   site the user has not agreed to, or was a moment before it was taken, and outside a run. The
//!   browser's `Target.targetInfoChanged` tells that; the engine has it sent (`setDiscoverTargets`).

use super::cdp::{Cdp, Event};
use super::mp4::{self, Sample, Video};
use super::page::{Page, Shot};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const RECORD_JS: &str = include_str!("record.js");
/// Pictures a second, at most.
const RATE: u32 = 15;
/// The longer side of the page in the video, in pixels.
const LONGEST: f64 = 1440.0;
/// How long a press stays marked.
const PRESSED: Duration = Duration::from_millis(350);
/// How long the last picture stays.
const TAIL_MS: u64 = 1500;
const CALL: Duration = Duration::from_secs(10);

/// What is shown now.
#[derive(Default)]
struct Scene {
    /// The page's newest picture (base64 JPEG), until it is encoded.
    picture: Option<String>,
    /// The page's size in CSS pixels, which the pointer's place is a share of. As the page has it: what
    /// Chrome says with a picture was seen to be off by the screen's scale on a Mac.
    size: (f64, f64),
    seen: bool,
    caption: String,
    pointer: Option<(f64, f64)>,
    pressed: Option<Instant>,
    /// Counts the changes of caption and pointer.
    changes: u64,
}

/// What a running recording is told by the page it is of.
pub struct Recording {
    began: Instant,
    scene: Mutex<Scene>,
    stopped: AtomicBool,
    /// The agent is held to another site than before: a page dropped until now may be one to show.
    agreed: AtomicBool,
}

impl Recording {
    /// A step begins; the one before it may have given the page another size.
    pub(super) fn step(&self, page: &Page, text: String) {
        self.measure(page);
        self.caption(text);
    }

    fn measure(&self, page: &Page) {
        if let Ok(size) = page_size(page) {
            self.scene.lock().unwrap().size = size;
        }
    }

    pub(super) fn caption(&self, text: String) {
        let mut s = self.scene.lock().unwrap();
        s.caption = text;
        s.changes += 1;
    }

    pub(super) fn pointer(&self, at: (f64, f64), pressed: bool) {
        let mut s = self.scene.lock().unwrap();
        s.pointer = Some(at);
        if pressed {
            s.pressed = Some(Instant::now());
        }
        s.changes += 1;
    }

    pub(super) fn agreed(&self) {
        self.agreed.store(true, Ordering::SeqCst);
    }

    fn ms(&self) -> u64 {
        self.began.elapsed().as_millis() as u64
    }

    /// Take the page as it is now for the last picture, and no more after it.
    pub(super) fn close(&self, page: &Page) {
        self.measure(page);
        let mark = page.mark();
        // Not when it went anywhere meanwhile: that could be a site not to show.
        if let Some(jpeg) = page.screenshot(&Shot::Viewport, "jpeg").ok().filter(|_| page.mark().documents == mark.documents) {
            let mut s = self.scene.lock().unwrap();
            s.picture = Some(base64::engine::general_purpose::STANDARD.encode(jpeg));
            s.seen = true;
        }
        self.stopped.store(true, Ordering::SeqCst);
    }
}

struct Encoded {
    entry: [u8; 4],
    config: ([u8; 4], Vec<u8>),
    samples: Vec<Sample>,
    end: u64,
    cut: Option<String>,
}

/// A video as it was written.
#[derive(Debug)]
pub struct Saved {
    pub ms: u64,
    pub bytes: usize,
    /// Why the end of the recording is missing, when it is.
    pub cut: Option<String>,
}

/// A recording from `start` to `finish`; dropped, it ends without a file.
pub struct Recorder {
    recording: Arc<Recording>,
    page: Arc<Page>,
    cdp: Arc<Cdp>,
    /// The session the pictures come on.
    session: String,
    encoder: Encoder,
    size: (u16, u16),
    taking: Option<JoinHandle<()>>,
    encoding: Option<JoinHandle<Result<Encoded, String>>>,
}

/// The hidden tab that encodes.
#[derive(Clone)]
struct Encoder {
    cdp: Arc<Cdp>,
    context: Value,
    session: String,
}

impl Encoder {
    fn open(cdp: &Arc<Cdp>) -> Result<Encoder, String> {
        // Chrome encodes only in a page it trusts, which a blank one is not and a local folder is.
        let folder = std::env::temp_dir().join("keryx-recorder");
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let url = tauri::Url::from_directory_path(&folder).map_err(|_| "No folder for the encoder")?;
        let context = cdp.call(None, "Target.createBrowserContext", json!({ "disposeOnDetach": true }))?["browserContextId"].clone();
        let mut encoder = Encoder { cdp: cdp.clone(), context, session: String::new() };
        let opened = (|| {
            let target = cdp.call(None, "Target.createTarget", json!({ "url": "about:blank", "browserContextId": encoder.context, "background": true }))?;
            let attached = cdp.call(None, "Target.attachToTarget", json!({ "targetId": target["targetId"], "flatten": true }))?;
            encoder.session = attached["sessionId"].as_str().ok_or("No session id")?.to_string();
            encoder.call("Page.navigate", json!({ "url": url.as_str() }))?;
            let until = Instant::now() + CALL;
            while encoder.evaluate("isSecureContext && 'VideoEncoder' in globalThis").ok() != Some(json!(true)) {
                if Instant::now() >= until {
                    return Err("this Chrome cannot encode video".to_string());
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Ok(())
        })();
        match opened {
            Ok(()) => Ok(encoder),
            Err(e) => {
                encoder.close();
                Err(e)
            }
        }
    }

    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.cdp.call_within(Some(&self.session), method, params, CALL)
    }

    fn evaluate(&self, js: &str) -> Result<Value, String> {
        let r = self.call("Runtime.evaluate", json!({ "expression": js, "awaitPromise": true, "returnByValue": true }))?;
        match r.get("exceptionDetails") {
            Some(e) => Err(e.pointer("/exception/description").and_then(Value::as_str).unwrap_or("the encoder failed").lines().next().unwrap_or("").to_string()),
            None => Ok(r["result"]["value"].clone()),
        }
    }

    fn close(&self) {
        let _ = self.cdp.call_within(None, "Target.disposeBrowserContext", json!({ "browserContextId": self.context }), CALL);
    }
}

/// The size of the page in the video and of the bar with the step's name under it, for a page that
/// will have these sizes (CSS pixels) at `scale` device pixels each. H.264 wants even numbers.
fn frame_size(pages: &[(f64, f64)], scale: f64) -> (u16, u16, u16) {
    let most = |side: fn(&(f64, f64)) -> f64| pages.iter().map(side).fold(1.0, f64::max);
    let (w, h) = (most(|p| p.0), most(|p| p.1));
    let s = (LONGEST / w.max(h)).min(scale.clamp(1.0, 2.0));
    let even = |v: f64| ((v / 2.0).round().max(8.0) * 2.0) as u16;
    // Readable at the width it will be seen at, also under a narrow page.
    (even(w * s), even(h * s), even((w * s / 26.0).clamp(28.0, 44.0)))
}

/// The size of what the page shows, scroll bars included, in CSS pixels.
fn page_size(page: &Page) -> Result<(f64, f64), String> {
    let world = page.isolated_world("keryx-agent")?;
    let v = page.evaluate_in(world, "[innerWidth, innerHeight]", Duration::from_secs(1))?;
    match (v[0].as_f64(), v[1].as_f64()) {
        (Some(w), Some(h)) if w > 0.0 && h > 0.0 => Ok((w, h)),
        _ => Err("The page has no size".into()),
    }
}

impl Recorder {
    /// Begin to record `page`, held to `site` (`Page::hold_to`) from here to the end of the run. The page
    /// will take `sizes` besides the one it has.
    pub fn start(page: &Arc<Page>, site: Option<String>, sizes: &[(u32, u32)]) -> Result<Recorder, String> {
        page.hold_to(Some(site));
        let cdp = page.cdp().clone();
        let scale = page.call("Runtime.evaluate", json!({ "expression": "devicePixelRatio", "returnByValue": true }))?["result"]["value"].as_f64().unwrap_or(1.0);
        let mut pages = vec![page_size(page)?];
        pages.extend(sizes.iter().map(|(w, h)| (f64::from(*w), f64::from(*h))));
        let (width, height, bar) = frame_size(&pages, scale);

        let encoder = Encoder::open(&cdp)?;
        let begun = (|| {
            let codec = encoder.evaluate(&format!("({RECORD_JS})({width}, {height}, {bar})"))?.as_str().unwrap_or("").to_string();
            let longest = height.max(width);
            let events = cdp.subscribe();
            let attached = cdp.call(None, "Target.attachToTarget", json!({ "targetId": page.target_id, "flatten": true }))?;
            let session = attached["sessionId"].as_str().ok_or("No session id")?.to_string();
            let recording = Arc::new(Recording { began: Instant::now(), scene: Mutex::new(Scene { size: pages[0], ..Default::default() }), stopped: AtomicBool::new(false), agreed: AtomicBool::new(false) });
            let mut recorder = Recorder { recording: recording.clone(), page: page.clone(), cdp: cdp.clone(), session: session.clone(), encoder: encoder.clone(), size: (width, height + bar), taking: None, encoding: None };
            let spawn_failed = |e: std::io::Error| e.to_string();
            let (r, p, c, s) = (recording.clone(), page.clone(), cdp.clone(), session.clone());
            recorder.taking = Some(std::thread::Builder::new().name("record-take".into()).spawn(move || take(&r, &p, &c, &s, longest, &events)).map_err(spawn_failed)?);
            let (r, e) = (recording.clone(), encoder.clone());
            recorder.encoding = Some(std::thread::Builder::new().name("record-encode".into()).spawn(move || encode(&r, &e, &codec)).map_err(spawn_failed)?);
            cast(&cdp, &session, longest)?;
            page.record_to(Some(recording));
            Ok(recorder)
        })();
        if begun.is_err() {
            encoder.close();
        }
        begun
    }

    /// End the recording and write it to `path`; its length in milliseconds and size in bytes.
    pub fn finish(mut self, path: &Path) -> Result<Saved, String> {
        self.recording.stopped.store(true, Ordering::SeqCst);
        let v = self.encoding.take().ok_or("The recording has ended")?.join().map_err(|_| "The encoder stopped")??;
        if v.samples.is_empty() {
            return Err("the page showed nothing that may be recorded".into());
        }
        let (width, height) = self.size;
        let file = mp4::file(&Video { entry: v.entry, config: (v.config.0, &v.config.1), width, height, samples: &v.samples, end: v.end });
        std::fs::write(path, &file).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        Ok(Saved { ms: v.end, bytes: file.len(), cut: v.cut })
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.recording.stopped.store(true, Ordering::SeqCst);
        self.page.record_to(None);
        // The session goes, and its screencast with it.
        let _ = self.cdp.call_within(None, "Target.detachFromTarget", json!({ "sessionId": self.session }), CALL);
        if let Some(t) = self.taking.take() {
            let _ = t.join();
        }
        if let Some(t) = self.encoding.take() {
            let _ = t.join();
        }
        self.encoder.close();
    }
}

/// When the page was last seen on a site that may not be recorded, as the browser tells it.
///
/// The address at the moment a picture is handled says nothing about the moment it was taken: the page
/// can have been elsewhere and come back. So a picture counts only when it was taken a while after the
/// page was last elsewhere.
#[derive(Default)]
struct Elsewhere {
    now: bool,
    /// Seconds since the epoch, the clock of the pictures.
    last: f64,
}

impl Elsewhere {
    /// For the moment between a picture's capture and its time stamp, and for the events' way here.
    const MARGIN: f64 = 0.1;

    /// The page is at an address that may be recorded or not. True when it has just come back.
    fn moved(&mut self, allowed: bool, at: f64) -> bool {
        let back = self.now && allowed;
        if self.now || !allowed {
            self.last = at;
        }
        self.now = !allowed;
        back
    }

    fn admits(&self, taken: f64) -> bool {
        !self.now && taken > self.last + Self::MARGIN
    }
}

fn epoch() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

/// Take the pictures as they come. Each is acknowledged at once: Chrome drops the ones it cannot send,
/// and the one dropped could be the last.
fn take(r: &Recording, page: &Page, cdp: &Cdp, session: &str, size: u16, events: &Receiver<Event>) {
    let mut elsewhere = Elsewhere::default();
    // When to ask for a picture of a page that may not have changed since the last one was dropped.
    let mut again: Option<Instant> = None;
    let soon = || Some(Instant::now() + Duration::from_secs_f64(Elsewhere::MARGIN * 1.5));
    let allowed = |ev: &Event| {
        let info = &ev.params["targetInfo"];
        (ev.method == "Target.targetInfoChanged" && info["targetId"] == json!(page.target_id)).then(|| page.may_show(info["url"].as_str().unwrap_or("")))
    };
    let mut waiting: VecDeque<Event> = VecDeque::new();
    while !r.stopped.load(Ordering::SeqCst) {
        if r.agreed.swap(false, Ordering::SeqCst) {
            // The site the page is on may be recorded from now on.
            elsewhere.moved(page.on_site().is_ok(), epoch());
            again = soon();
        }
        if again.is_some_and(|t| Instant::now() >= t) {
            again = None;
            let _ = cdp.call_within(Some(session), "Page.stopScreencast", json!({}), CALL);
            let _ = cast(cdp, session, size);
        }
        let ev = match waiting.pop_front().map_or_else(|| events.recv_timeout(Duration::from_millis(50)), Ok) {
            Ok(ev) => ev,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        if let Some(allowed) = allowed(&ev) {
            if elsewhere.moved(allowed, epoch()) {
                again = soon();
            }
            continue;
        }
        if ev.session.as_deref() != Some(session) || ev.method != "Page.screencastFrame" {
            continue;
        }
        let _ = cdp.call_within(Some(session), "Page.screencastFrameAck", json!({ "sessionId": ev.params["sessionId"] }), CALL);
        let taken = ev.params["metadata"]["timestamp"].as_f64().unwrap_or(0.0);
        if !page.is_held() || page.on_site().is_err() || !elsewhere.admits(taken) {
            continue;
        }
        // The page may have left and come back since the picture came; that is told by now.
        waiting.extend(events.try_iter());
        if waiting.iter().any(|e| allowed(e) == Some(false)) {
            continue;
        }
        let Some(data) = ev.params["data"].as_str() else { continue };
        let mut s = r.scene.lock().unwrap();
        if r.stopped.load(Ordering::SeqCst) {
            return;
        }
        s.picture = Some(data.to_string());
        s.seen = true;
    }
}

/// Have pictures of the page sent, the first one at once.
fn cast(cdp: &Cdp, session: &str, longest: u16) -> Result<(), String> {
    cdp.call_within(Some(session), "Page.startScreencast", json!({ "format": "jpeg", "quality": 80, "maxWidth": longest, "maxHeight": longest }), CALL).map(|_| ())
}

/// What the encoder has given so far.
#[derive(Default)]
struct Output {
    samples: Vec<Sample>,
    /// H.264 only: comes with the first picture.
    config: Option<Vec<u8>>,
}

impl Output {
    fn keep(&mut self, v: &Value) -> Result<(), String> {
        let bytes = |v: &Value| base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap_or("")).map_err(|e| e.to_string());
        if v["config"].is_string() {
            self.config = Some(bytes(&v["config"])?);
        }
        for c in v["chunks"].as_array().into_iter().flatten() {
            self.samples.push(Sample { key: c["key"] == json!(true), at: c["at"].as_u64().unwrap_or(0), data: bytes(&c["data"])? });
        }
        Ok(())
    }
}

fn encode(r: &Recording, encoder: &Encoder, codec: &str) -> Result<Encoded, String> {
    let mut out = Output::default();
    let mut last = None;
    let mut cut = None;
    // An encoder that hangs or fails takes with it what it still holds, not the video up to there.
    if let Err(e) = feed(r, encoder, &mut out, &mut last).and_then(|_| encoder.evaluate("recorder.finish()")).and_then(|v| out.keep(&v)) {
        if out.samples.is_empty() && last.is_some() {
            return Err(e);
        }
        // Every picture gives one sample.
        let kept = out.samples.last().map(|s| s.at);
        if kept < last {
            last = kept;
            cut = Some(e);
        }
    }
    let (entry, config) = if codec.starts_with("avc1") {
        (*b"avc1", (*b"avcC", out.config.unwrap_or_default()))
    } else {
        // VP9 profile 0, level 5, 8 bits, 4:2:0, BT.709.
        (*b"vp09", (*b"vpcC", vec![1, 0, 0, 0, 0, 50, 0x82, 1, 1, 1, 0, 0]))
    };
    if config.1.is_empty() && !out.samples.is_empty() {
        return Err("The encoder gave no configuration".into());
    }
    Ok(Encoded { entry, config, samples: out.samples, end: last.unwrap_or(0) + TAIL_MS, cut })
}

/// Give the encoder what changes, until the recording ends. `last` is the time of the last picture.
fn feed(r: &Recording, encoder: &Encoder, out: &mut Output, last: &mut Option<u64>) -> Result<(), String> {
    let mut drawn = (0, false);
    loop {
        // Read before the scene: what came before the end is still drawn.
        let stopped = r.stopped.load(Ordering::SeqCst);
        let next = {
            let mut s = r.scene.lock().unwrap();
            let pressed = s.pressed.is_some_and(|t| t.elapsed() < PRESSED);
            let changed = s.picture.is_some() || drawn != (s.changes, pressed);
            (s.seen && changed).then(|| {
                drawn = (s.changes, pressed);
                let pointer = s.pointer.map(|(x, y)| json!({ "x": x / s.size.0, "y": y / s.size.1, "pressed": pressed }));
                (s.picture.take(), json!({ "caption": s.caption, "pointer": pointer }))
            })
        };
        let began = Instant::now();
        if let Some((picture, overlay)) = next {
            // The video starts with its first picture; every later one has a time of its own.
            let at = last.map_or(0, |l: u64| r.ms().max(l + 1));
            *last = Some(at);
            out.keep(&encoder.evaluate(&format!("recorder.add({at}, {}, {overlay})", json!(picture)))?)?;
        }
        if stopped {
            return Ok(());
        }
        std::thread::sleep((Duration::from_secs(1) / RATE).saturating_sub(began.elapsed()));
    }
}

/// Tells the page's recording, if there is one, about the agent.
#[derive(Default)]
pub struct Slot(Mutex<Weak<Recording>>);

impl Slot {
    pub(super) fn set(&self, r: Option<Arc<Recording>>) {
        *self.0.lock().unwrap() = r.as_ref().map(Arc::downgrade).unwrap_or_default();
    }

    pub(super) fn get(&self) -> Option<Arc<Recording>> {
        self.0.lock().unwrap().upgrade()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_counts_only_a_while_after_the_page_was_elsewhere() {
        let mut e = Elsewhere::default();
        assert!(!e.moved(true, 5.0) && e.admits(5.0));
        assert!(!e.moved(false, 10.0) && !e.admits(20.0));
        assert!(e.moved(true, 30.0));
        // Taken there, and sent or handled only after the page came back.
        assert!(!e.admits(29.9) && !e.admits(30.05) && e.admits(30.2));
        // Moves among the sites agreed to drop nothing.
        assert!(!e.moved(true, 40.0) && e.admits(40.0));
    }

    #[test]
    fn a_video_fits_every_size_the_page_takes() {
        // The panel on a Retina screen: narrow and tall, sharp, and not over the limit.
        assert_eq!(frame_size(&[(520.0, 800.0)], 2.0), (936, 1440, 36));
        // A desktop size set during the run.
        let (w, h, _) = frame_size(&[(520.0, 800.0), (1280.0, 720.0)], 2.0);
        assert_eq!((w, h), (1440, 900));
        // Never enlarged beyond the screen's pixels, and always even.
        let (w, h, bar) = frame_size(&[(901.0, 601.0)], 1.0);
        assert!(w.abs_diff(901) == 1 && h.abs_diff(601) == 1 && w % 2 + h % 2 + bar % 2 == 0);
    }
}
