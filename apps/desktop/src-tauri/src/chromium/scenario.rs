//! What the agent does on a page, one step at a time: the same step is one
//! `browser_*` action, or one of the many that `browser_run` performs in a single
//! call. A run stops at the first step that fails, and its answer holds what the
//! agent needs next and no more: each step's outcome, what changed on the page,
//! new console errors and failed requests, and a screenshot only of a failure.

use super::agent::Locator;
use super::consent;
use super::page::{DialogAnswer, Mark, Page, Shot};
use super::snapshot;
use serde::Deserialize;
use serde_json::Value;
use std::time::{Duration, Instant};

/// How long an action waits for its element, and an expectation to come true.
pub const STEP_WAIT: Duration = Duration::from_secs(5);
/// How long what an action started may take before the answer is given without it.
const SETTLE: Duration = Duration::from_secs(5);
/// A run's whole time: under the 60 seconds an MCP client waits for an answer.
pub const RUN_LIMIT: Duration = Duration::from_secs(50);
pub const MAX_STEPS: usize = 60;
/// How much of what changed on the page is told.
const MAX_CHANGES: usize = 4000;
const MAX_REPORT: usize = 2000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Navigate,
    Back,
    Forward,
    Reload,
    Click,
    DoubleClick,
    Hover,
    Fill,
    Check,
    Uncheck,
    Select,
    Press,
    Scroll,
    Drag,
    Upload,
    Resize,
    Expect,
    Screenshot,
}

/// Every action, as `browser_run`'s schema lists them.
pub const ACTIONS: &[&str] = &[
    "navigate", "back", "forward", "reload", "click", "double_click", "hover", "fill", "check", "uncheck", "select", "press", "scroll", "drag",
    "upload", "resize", "expect", "screenshot",
];

/// What an expectation can ask of an element.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Expected {
    Visible,
    Hidden,
    Enabled,
    Disabled,
    Checked,
    Unchecked,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub action: Action,
    #[serde(default)]
    pub target: Option<Locator>,
    /// Where `drag` ends.
    #[serde(default)]
    pub onto: Option<Locator>,
    #[serde(default)]
    pub text: Option<String>,
    /// `fill`: the environment variable a password is taken from (`secret`).
    #[serde(default)]
    pub text_env: Option<String>,
    #[serde(default)]
    pub submit: bool,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    /// `scroll`: "top" or "bottom".
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub dx: f64,
    #[serde(default)]
    pub dy: f64,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub full_page: bool,
    /// How a dialog this step opens is answered; it is dismissed otherwise.
    #[serde(default)]
    pub accept_dialog: Option<bool>,
    #[serde(default)]
    pub dialog_text: Option<String>,
    #[serde(default)]
    pub state: Option<Expected>,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub count: Option<usize>,
    #[serde(default)]
    pub no_console_errors: bool,
    #[serde(default)]
    pub no_failed_requests: bool,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

impl Step {
    pub fn new(action: Action) -> Step {
        Step {
            action,
            target: None,
            onto: None,
            text: None,
            text_env: None,
            submit: false,
            options: Vec::new(),
            key: None,
            url: None,
            files: Vec::new(),
            to: None,
            dx: 0.0,
            dy: 0.0,
            width: None,
            height: None,
            full_page: false,
            accept_dialog: None,
            dialog_text: None,
            state: None,
            value: None,
            count: None,
            no_console_errors: false,
            no_failed_requests: false,
            timeout_ms: None,
        }
    }

    /// Whether the step has what its action needs, seen before any step runs.
    pub fn check(&self) -> Result<(), String> {
        for l in [&self.target, &self.onto].into_iter().flatten() {
            l.check()?;
        }
        let need = |ok: bool, what: &str| if ok { Ok(()) } else { Err(format!("needs {what}")) };
        let target = self.target.is_some();
        match self.action {
            Action::Navigate => need(self.url.is_some(), "url"),
            Action::Click | Action::DoubleClick | Action::Hover | Action::Check | Action::Uncheck => need(target, "target"),
            Action::Fill => {
                need(target && (self.text.is_some() != self.text_env.is_some()), "target and either text or text_env")?;
                self.text_env.as_deref().map_or(Ok(()), super::secret::check_name)
            }
            Action::Select => need(target && !self.options.is_empty(), "target and options"),
            Action::Press => need(self.key.is_some(), "key"),
            Action::Drag => need(target && self.onto.is_some(), "target and onto"),
            Action::Upload => need(target && !self.files.is_empty(), "target and files"),
            Action::Resize => need(self.width.is_some() == self.height.is_some(), "both width and height, or neither for the panel's own size"),
            Action::Scroll => match self.to.as_deref() {
                None | Some("top" | "bottom") => need(target || self.to.is_some() || self.dx != 0.0 || self.dy != 0.0, "target, to, dx or dy"),
                Some(other) => Err(format!("scrolls to \"top\" or \"bottom\", not {other:?}")),
            },
            Action::Expect => {
                need(target || self.text.is_some() || (self.state.is_none() && self.count.is_none()), "target or text for state and count")?;
                need(target || self.value.is_none(), "target for value")?;
                need(target || self.text.is_some() || self.url.is_some() || self.no_console_errors || self.no_failed_requests, "target, text, url, no_console_errors or no_failed_requests")
            }
            Action::Back | Action::Forward | Action::Reload | Action::Screenshot => Ok(()),
        }
    }

    fn wait(&self) -> Duration {
        self.timeout_ms.map_or(STEP_WAIT, |ms| Duration::from_millis(ms.min(30_000)))
    }

    /// The step in a few words, as the answer lists it.
    fn title(&self) -> String {
        let name = ACTIONS[self.action as usize];
        let target = self.target.as_ref().map(|t| format!(" {t}")).unwrap_or_default();
        let quoted = |s: &str| serde_json::to_string(&s.chars().take(60).collect::<String>()).unwrap_or_default();
        match self.action {
            Action::Navigate => format!("{name} {}", self.url.as_deref().unwrap_or("")),
            Action::Fill if self.text_env.is_some() => format!("{name}{target} with ${}", self.text_env.as_deref().unwrap_or("")),
            Action::Fill => format!("{name}{target} with {}", quoted(self.text.as_deref().unwrap_or(""))),
            Action::Select => format!("{name} {} in{target}", self.options.iter().map(|o| quoted(o)).collect::<Vec<_>>().join(", ")),
            Action::Press => format!("{name} {}{}", self.key.as_deref().unwrap_or(""), if target.is_empty() { String::new() } else { format!(" on{target}") }),
            Action::Drag => format!("{name}{target} onto {}", self.onto.as_ref().map(|t| t.to_string()).unwrap_or_default()),
            Action::Upload => format!("{name} {} to{target}", self.files.join(", ")),
            Action::Resize => match (self.width, self.height) {
                (Some(w), Some(h)) => format!("{name} to {w}×{h}"),
                _ => format!("{name} to the panel's size"),
            },
            Action::Expect => {
                let mut wants: Vec<String> = Vec::new();
                if let Some(s) = self.state {
                    wants.push(format!("{s:?}").to_lowercase());
                }
                if let Some(v) = &self.value {
                    wants.push(format!("value {}", quoted(v)));
                }
                if let Some(t) = &self.text {
                    wants.push(format!("text {}", quoted(t)));
                }
                if let Some(n) = self.count {
                    wants.push(format!("count {n}"));
                }
                if let Some(u) = &self.url {
                    wants.push(format!("url {}", quoted(u)));
                }
                if self.no_console_errors {
                    wants.push("no console errors".into());
                }
                if self.no_failed_requests {
                    wants.push("no failed requests".into());
                }
                if wants.is_empty() {
                    wants.push("visible".into());
                }
                format!("{name}{target}: {}", wants.join(", "))
            }
            _ => format!("{name}{target}"),
        }
    }
}

/// What a step needs from the app around the page.
pub trait Host {
    /// The agent may still act here: asks the user when the page has moved to another outside site.
    fn allow(&self, page: &Page) -> Result<(), String>;
    /// The agent may read the page without a new question.
    fn may_read(&self, page: &Page) -> bool;
    /// The outside site the user has agreed to, if any (`consent::origin_key`).
    fn site(&self) -> Option<String>;
    /// Open an address, with the checks a navigation gets.
    fn open(&self, page: &Page, url: &str) -> Result<(), String>;
    /// Give the page a size of its own, or (`None`) the panel's again.
    fn resize(&self, page: &Page, size: Option<(u32, u32)>) -> Result<(), String>;
    /// The files to upload, as absolute paths the agent may hand to a page at `addresses`.
    fn files(&self, names: &[String], addresses: &[String]) -> Result<Vec<String>, String>;
    /// The value of the environment variable `name`, for a password field.
    fn secret(&self, name: &str) -> Result<String, String> {
        Err(format!("{name} cannot be used here"))
    }
    /// Step `at` (from 1) of a run of `of` steps begins; for the user to see.
    fn step(&self, _at: usize, _of: usize, _title: &str) {}
    /// Save a screenshot and return its path.
    fn screenshot(&self, page: &Page, shot: &Shot) -> Result<String, String>;
}

/// Do one step; `run` is where the run began, which expectations about errors look back to.
/// `Ok` holds what is worth saying beyond that it is done.
pub fn perform(page: &Page, host: &dyn Host, step: &Step, run: &Mark) -> Result<Vec<String>, String> {
    super::cancel::check()?;
    let leaves = leaves_unread(page, host, step);
    let mut mark = page.mark();
    page.hold_to(Some(host.site()));
    // A dialog this step opens is the agent's to answer, also just after the user's own input.
    let answer = DialogAnswer { accept: step.accept_dialog.unwrap_or(step.dialog_text.is_some()), text: step.dialog_text.clone() };
    let verdict = if answer.accept { "accepted" } else { "dismissed; accept_dialog accepts it" };
    page.answer_dialogs(Some(answer));
    let done = act(page, host, step, run);
    if leaves {
        mark = page.mark_opened(&mark);
    }
    let mut notes = Vec::new();
    if done.is_ok() && !matches!(step.action, Action::Expect | Action::Screenshot | Action::Resize) {
        if let Some(busy) = page.settle(&mark, SETTLE) {
            notes.push(format!("still loading after {} s: {busy}", SETTLE.as_secs()));
        }
    }
    page.answer_dialogs(None);
    page.release();
    notes.splice(0..0, done?);
    // Stopped while the page was still at it: the step is not known to be done.
    super::cancel::check()?;
    // Another site's words are not read on the way either.
    if host.may_read(page) {
        notes.extend(page.dialogs_since(&mark).into_iter().map(|text| format!("{text} ({verdict})")));
    }
    Ok(notes)
}

/// The step opens an address from a page the agent may not read. It is not asked about that page, so
/// it is told nothing of what that page reported.
fn leaves_unread(page: &Page, host: &dyn Host, step: &Step) -> bool {
    step.action == Action::Navigate && !host.may_read(page)
}

fn act(page: &Page, host: &dyn Host, step: &Step, run: &Mark) -> Result<Vec<String>, String> {
    let wait = step.wait();
    let target = || step.target.clone().ok_or_else(|| "target is required".to_string());
    let quiet = |_| Vec::new();
    match step.action {
        Action::Navigate => {
            host.open(page, step.url.as_deref().unwrap_or(""))?;
            page.hold_to(Some(host.site()));
            Ok(Vec::new())
        }
        Action::Back | Action::Forward => match page.history(if step.action == Action::Back { -1 } else { 1 })? {
            true => Ok(Vec::new()),
            false => Err("there is no such page in the tab's history".into()),
        },
        Action::Reload => page.reload().map(quiet),
        Action::Click => page.click(target()?, 1, wait).map(quiet),
        Action::DoubleClick => page.click(target()?, 2, wait).map(quiet),
        Action::Hover => page.hover(target()?, wait).map(quiet),
        Action::Fill if step.text_env.is_some() => {
            let value = host.secret(step.text_env.as_deref().unwrap_or(""))?;
            page.type_password(target()?, &value, step.submit, wait).map(quiet)
        }
        Action::Fill => {
            let now = page.type_text(target()?, step.text.as_deref().unwrap_or(""), step.submit, wait)?;
            Ok(now.map(|n| format!("the field now holds {}", serde_json::to_string(&n.chars().take(200).collect::<String>()).unwrap_or_default())).into_iter().collect())
        }
        Action::Check | Action::Uncheck => {
            let pressed = page.check(target()?, step.action == Action::Check, wait)?;
            Ok(if pressed { Vec::new() } else { vec!["it already was".into()] })
        }
        Action::Select => page.select(target()?, &step.options, wait).map(|chosen| vec![format!("chosen: {}", chosen.join(", "))]),
        Action::Press => {
            if let Some(target) = &step.target {
                page.focus(target, wait)?;
            }
            page.press_key(step.key.as_deref().unwrap_or("")).map(quiet)
        }
        Action::Scroll => page
            .scroll(step.target.clone(), step.to.as_deref(), step.dx, step.dy, wait)
            .map(|(top, of)| vec![format!("at {top} of {of} px")]),
        Action::Drag => page.drag(target()?, step.onto.clone().ok_or("onto is required")?, wait).map(quiet),
        Action::Upload => {
            let target = target()?;
            page.upload(target, &|addresses| host.files(&step.files, addresses), wait).map(quiet)
        }
        Action::Resize => host.resize(page, step.width.zip(step.height)).map(quiet),
        Action::Expect => expect(page, step, run, wait).map(quiet),
        Action::Screenshot => {
            let shot = match (&step.target, step.full_page) {
                (Some(l), _) => Shot::Element(l.clone()),
                (None, true) => Shot::FullPage,
                (None, false) => Shot::Viewport,
            };
            host.screenshot(page, &shot).map(|path| vec![format!("saved {path}")])
        }
    }
}

/// Wait for everything the step expects to be true at once.
fn expect(page: &Page, step: &Step, run: &Mark, wait: Duration) -> Result<(), String> {
    let deadline = Instant::now() + wait;
    if step.no_console_errors || step.no_failed_requests {
        // A request still on its way has not failed yet.
        page.settle(run, wait);
        page.on_site()?;
        let activity = page.activity_since(run);
        if let Some(e) = activity.errors.first().filter(|_| step.no_console_errors) {
            return Err(format!("{} console errors, the first: {e}", activity.errors.len()));
        }
        if let Some(r) = activity.failed.first().filter(|_| step.no_failed_requests) {
            return Err(format!("{} failed requests, the first: {r}", activity.failed.len()));
        }
    }
    loop {
        let problem = unmet(page, step)?;
        let Some(problem) = problem else { return Ok(()) };
        if Instant::now() >= deadline {
            return Err(problem);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// What the step expects and is not so now.
fn unmet(page: &Page, step: &Step) -> Result<Option<String>, String> {
    if let Some(part) = &step.url {
        let url = page.url();
        if !url.contains(part.as_str()) {
            return Ok(Some(format!("the address is {url}")));
        }
    }
    let locator = match (&step.target, &step.text) {
        (Some(l), _) => l.clone(),
        (None, Some(text)) => Locator { text: Some(text.clone()), ..Default::default() },
        (None, None) => return Ok(None),
    };
    let seen: Vec<Value> = page.inspect(&locator)?.into_iter().filter(|v| v["visible"].as_bool() == Some(true)).collect();
    Ok(judge(step, &locator, &seen))
}

/// The first expectation the visible matches of `locator` do not meet.
fn judge(step: &Step, locator: &Locator, seen: &[Value]) -> Option<String> {
    let hidden = step.state == Some(Expected::Hidden) || step.count == Some(0);
    if let Some(n) = step.count.filter(|n| *n != seen.len()) {
        return Some(format!("{} visible elements match {locator}, not {n}", seen.len()));
    }
    let Some(first) = seen.first() else {
        return (!hidden).then(|| format!("nothing visible matches {locator}"));
    };
    if hidden {
        return Some(format!("{locator} is visible ({})", first["what"].as_str().unwrap_or("")));
    }
    let is = |k: &str| first[k].as_bool();
    let state = match step.state {
        Some(Expected::Enabled) if is("enabled") != Some(true) => Some("disabled"),
        Some(Expected::Disabled) if is("enabled") != Some(false) => Some("enabled"),
        Some(Expected::Checked) if is("checked") != Some(true) => Some("not checked"),
        Some(Expected::Unchecked) if is("checked") != Some(false) => Some("not an unchecked box"),
        _ => None,
    };
    if let Some(state) = state {
        return Some(format!("{locator} is {state}"));
    }
    if let Some(want) = step.value.as_deref().filter(|w| first["value"].as_str() != Some(w)) {
        return Some(match first["value"].as_str() {
            Some(v) => format!("{locator} has the value {v:?}, not {want:?}"),
            None => format!("{locator} has no value to read"),
        });
    }
    if let (Some(want), true) = (&step.text, step.target.is_some()) {
        let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        let has = |v: &Value| squash(v["text"].as_str().unwrap_or("")).contains(&squash(want));
        if !seen.iter().any(has) {
            return Some(format!("{locator} reads {:?}", first["text"].as_str().unwrap_or("")));
        }
    }
    None
}

/// What the page reported since `mark`: console errors and failed requests. Nothing when the agent may
/// not read where it is now.
fn reported(page: &Page, host: &dyn Host, mark: &Mark) -> Vec<String> {
    if !host.may_read(page) {
        return Vec::new();
    }
    let activity = page.activity_since(mark);
    let mut lines = Vec::new();
    for (title, entries) in [("console errors", activity.errors), ("failed requests", activity.failed)] {
        if !entries.is_empty() {
            lines.push(format!("{title}:\n{}", snapshot::limit(&entries, MAX_REPORT)));
        }
    }
    lines
}

/// What changed on the page, for an answer; nothing when the agent may not read where it is now.
/// A page that `opened` since is told whole (as far as it fits): none of it was read before.
fn changed(page: &Page, host: &dyn Host, opened: bool) -> Option<String> {
    if !host.may_read(page) {
        return Some("The page is on another site now; browser_snapshot asks the user before it is read.".into());
    }
    if opened {
        let lines: Vec<String> = page.snapshot().ok()?.text.lines().map(String::from).collect();
        return Some(format!("the page now:\n{}", snapshot::limit(&lines, MAX_CHANGES)));
    }
    let changes = page.changes(MAX_CHANGES)?;
    Some(if changes.is_empty() { "nothing changed on the page".into() } else { format!("changes on the page:\n{changes}") })
}

/// One step as an action of its own: the answer says what it did and what came of it.
pub fn single(page: &Page, host: &dyn Host, step: &Step) -> Result<String, String> {
    let answer = one_step(page, host, step);
    page.hold_to(None);
    answer
}

fn one_step(page: &Page, host: &dyn Host, step: &Step) -> Result<String, String> {
    step.check().map_err(|e| format!("{} {e}", ACTIONS[step.action as usize]))?;
    let mark = page.mark();
    let notes = perform(page, host, step, &mark)?;
    let mut lines = vec![format!("done: {}", step.title())];
    lines.extend(notes);
    lines.extend(reported(page, host, &mark));
    lines.extend(changed(page, host, page.mark().documents != mark.documents));
    Ok(lines.join("\n"))
}

/// Whether a run can begin: every step has what it needs.
pub fn check(steps: &[Step]) -> Result<(), String> {
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return Err(format!("steps takes 1 to {MAX_STEPS} steps"));
    }
    for (i, s) in steps.iter().enumerate() {
        s.check().map_err(|e| format!("step {}: {} {e}; nothing was done", i + 1, ACTIONS[s.action as usize]))?;
    }
    Ok(())
}

/// Do `steps` in order until one fails, and tell how it went. `Err` holds the same account for a run
/// that failed, so that nobody takes it for a pass.
pub fn run(page: &Page, host: &dyn Host, steps: &[Step], limit: Duration) -> Result<String, String> {
    check(steps)?;
    page.hold_to(Some(host.site()));
    let answer = all_steps(page, host, steps, limit);
    if let Some(r) = page.recording() {
        r.close(page);
    }
    page.hold_to(None);
    answer
}

fn all_steps(page: &Page, host: &dyn Host, steps: &[Step], limit: Duration) -> Result<String, String> {
    let began = Instant::now();
    let waited = consent::waited();
    // The user's time to answer is not the run's, but the agent waits for one answer's length at most.
    let spent = || began.elapsed().saturating_sub((consent::waited() - waited).min(consent::WAIT));
    let mut mark = page.mark();
    // What the changes at the end are told against.
    if let Err(e) = page.snapshot() {
        // A run that opens a page of its own needs nothing of the one before it.
        if steps[0].action != Action::Navigate {
            return Err(format!("The page cannot be read; nothing was done: {e}"));
        }
    }
    // Where a run that opens no page of its own begins: for doing it again (`browserRun.ts`).
    let from = (steps[0].action != Action::Navigate && host.may_read(page)).then(|| page.url());
    let mut lines = Vec::new();
    let mut failure = None;
    // The last step opened a new page.
    let mut opened = false;
    for (i, step) in steps.iter().enumerate() {
        host.step(i + 1, steps.len(), &step.title());
        if let Some(r) = page.recording() {
            r.step(page, format!("{}/{}  {}", i + 1, steps.len(), step.title()));
        }
        let before = page.mark();
        let leaves = leaves_unread(page, host, step);
        let at = Instant::now();
        let done = if spent() >= limit {
            Err(format!("the run took longer than {} s; do the rest in another call", limit.as_secs()))
        } else {
            // Opening an address asks for that address, not for the page it leaves.
            let allowed = if step.action == Action::Navigate { Ok(()) } else { host.allow(page) };
            allowed.and_then(|_| {
                page.hold_to(Some(host.site()));
                if opened {
                    // From here on the changes are told against the page the last step opened.
                    let _ = page.snapshot();
                }
                // The last steps get what is left of the run's time.
                let mut step = step.clone();
                step.timeout_ms = Some(step.wait().min(limit.saturating_sub(spent())).as_millis() as u64);
                perform(page, host, &step, &mark)
            })
        };
        let ms = at.elapsed().as_millis();
        opened = page.mark().documents != before.documents;
        if leaves {
            mark = page.mark_opened(&before);
        }
        match done {
            Ok(notes) => {
                let notes = if notes.is_empty() { String::new() } else { format!(": {}", notes.join("; ")) };
                lines.push(format!("{} ok {} ({ms} ms){notes}", i + 1, step.title()));
            }
            Err(e) => {
                let how = if super::cancel::stopped() { "STOPPED" } else { "FAILED" };
                lines.push(format!("{} {how} {} ({ms} ms): {e}", i + 1, step.title()));
                if let Some(r) = page.recording() {
                    r.caption(format!("{}/{}  {how}  {}", i + 1, steps.len(), step.title()));
                }
                failure = Some(i);
                break;
            }
        }
    }
    let total = began.elapsed().as_millis();
    lines.insert(
        0,
        match failure {
            None => format!("PASSED: {} steps in {total} ms", steps.len()),
            Some(i) if super::cancel::stopped() => {
                format!("STOPPED by the user at step {} of {} after {total} ms. Do not run it again by yourself: ask the user how to go on.", i + 1, steps.len())
            }
            Some(i) => format!("FAILED at step {} of {} after {total} ms{}", i + 1, steps.len(), if i + 1 < steps.len() { "; the steps after it were not done" } else { "" }),
        },
    );
    if let Some(url) = from {
        lines.insert(1, format!("began at {url}"));
    }
    lines.extend(reported(page, host, &mark));
    lines.extend(changed(page, host, opened));
    if failure.is_some() && !super::cancel::stopped() && host.may_read(page) {
        // Right after the outcome: a long page can take the end of the answer with it, and none of
        // its words come before this.
        lines.insert(1, match host.screenshot(page, &Shot::Viewport) {
            Ok(path) => format!("screenshot of the failure: {path}"),
            Err(e) => format!("no screenshot of the failure: {e}"),
        });
    }
    let text = lines.join("\n");
    if failure.is_some() {
        Err(text)
    } else {
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn step(v: Value) -> Step {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn the_listed_actions_are_the_ones_there_are() {
        for (i, name) in ACTIONS.iter().enumerate() {
            assert_eq!(step(json!({ "action": name })).action as usize, i, "{name}");
        }
        assert_eq!(ACTIONS.len(), Action::Screenshot as usize + 1);
        assert!(serde_json::from_value::<Step>(json!({ "action": "tap" })).is_err());
        assert!(serde_json::from_value::<Step>(json!({ "action": "click", "ref": "e1" })).is_err());
    }

    #[test]
    fn a_step_without_what_it_needs_is_refused_before_the_run() {
        for bad in [
            json!({ "action": "click" }),
            json!({ "action": "click", "target": {} }),
            json!({ "action": "fill", "target": { "label": "Email" } }),
            json!({ "action": "press" }),
            json!({ "action": "scroll", "to": "middle" }),
            json!({ "action": "resize", "width": 390 }),
            json!({ "action": "expect" }),
            json!({ "action": "expect", "value": "x" }),
        ] {
            assert!(step(bad.clone()).check().is_err(), "{bad}");
        }
        for good in [
            json!({ "action": "fill", "target": { "label": "Email" }, "text": "" }),
            json!({ "action": "resize" }),
            json!({ "action": "scroll", "dy": 300 }),
            json!({ "action": "expect", "no_console_errors": true }),
            json!({ "action": "expect", "text": "Saved" }),
        ] {
            assert!(step(good.clone()).check().is_ok(), "{good}");
        }
    }

    #[test]
    fn an_expectation_names_what_it_found_instead() {
        let button = Locator { role: Some("button".into()), name: Some("Pay".into()), ..Default::default() };
        let seen = [json!({ "what": "button", "visible": true, "enabled": false, "checked": null, "value": "2", "text": "Pay  now" })];
        let judge = |v: Value, seen: &[Value]| {
            let mut v = v;
            v["action"] = json!("expect");
            v["target"] = json!({ "role": "button", "name": "Pay" });
            super::judge(&step(v), &button, seen)
        };
        assert_eq!(judge(json!({}), &seen), None);
        assert_eq!(judge(json!({}), &[]).as_deref(), Some("nothing visible matches button \"Pay\""));
        assert_eq!(judge(json!({ "state": "hidden" }), &[]), None);
        assert_eq!(judge(json!({ "count": 0 }), &[]), None);
        assert!(judge(json!({ "state": "hidden" }), &seen).is_some());
        assert_eq!(judge(json!({ "state": "enabled" }), &seen).as_deref(), Some("button \"Pay\" is disabled"));
        assert_eq!(judge(json!({ "state": "disabled", "value": "2", "text": "pay now", "count": 1 }), &seen), None);
        assert!(judge(json!({ "state": "unchecked" }), &seen).is_some());
        assert!(judge(json!({ "value": "3" }), &seen).unwrap().contains("\"2\""));
        assert!(judge(json!({ "text": "Refund" }), &seen).unwrap().contains("Pay  now"));
        assert!(judge(json!({ "count": 2 }), &seen).is_some());
    }
}
