//! The assistant chat (flow 541, T10, AC12): one `keryx acp --profile assistant`
//! process for the whole app, kept apart from project sessions.
//!
//! The process lives on a bridge *channel*, not in a webview of its own: it is
//! installed in `bridge::AppState` under the key [`CHANNEL`], which no webview
//! label can take (views are `project-N`, windows `main`/`window-N`, browser
//! tabs carry their own prefix). Nothing here touches `projects`, so the
//! assistant is never registered as a project and never shown in the rail.
//! A dedicated child webview was the other option; it was not taken because it
//! needs its own native layout over every host window (rail offset, resize,
//! z-order against the project view's dialogs, reparenting on window switch),
//! none of which can be tested here, while the channel reuses the start/stop
//! machinery project views already have.
//!
//! **Ownership.** The chat's ACP client runs in one project view at a time, the
//! *owner*: the view of the newest `assistant_acp_start` (numbered as invoked,
//! the order launches follow too; an older start that comes late takes
//! nothing and its view is told it is detached). Agent lines go to
//! the owner only; only the owner may send. When another view takes the chat,
//! the previous owner gets [`DETACHED_EVENT`]. keryx allows a second
//! `initialize` on a live connection and `session/load` of a session it already
//! holds replays its transcript, so the new owner rebuilds the transcript from
//! keryx; the agent → client requests nobody has answered yet (an approval
//! card) are kept here and handed to the new owner in the start answer
//! (`pendingRequests`), so a pending approval is never lost.
//!
//! **Attaching on its own.** While the assistant service runs the chat, a view attaches without the operator opening
//! the Assistant view, so the chat can give work to projects (ADR-0002 slice 5). Such a *background* start takes the
//! chat from no view, launches nothing but `assistant attach`, and is refused when no service listens
//! ([`ChatInner::free_for_background`]).
//!
//! **`_keryx/assistant/send_to_project`.** The owner's client hands the agent
//! request to [`assistant_send_to_project`] with its JSON-RPC id, and from then
//! on the host owns it: the id is *claimed* (a second call for it, from a replay
//! or from a view that took the chat over, runs nothing), it is left out of the
//! requests handed to a new owner, and the host writes keryx's answer itself, so
//! the answer does not depend on which view drives the chat when it is ready.
//! The target project is opened, or its view brought forward, through the same
//! path as a rail switch (`projects::show_project_for_assistant`); the chat's
//! own view is reused when it already shows the project. The open is bounded
//! ([`OPEN_TIMEOUT`]) and so is the wait for a session ([`DELIVERY_TIMEOUT`]);
//! their sum, [`SEND_ANSWER_BOUND`], is stated to keryx at `initialize`, and
//! keryx's own wait is derived from it (review r1 F-034). A delivery is queued
//! for that view (oldest first), and the view's own session submits the text
//! when it is ready (`assistant_take_delivery`, which marks it taken, then
//! `assistant_delivery_result`). A session running a turn takes the text into
//! its queue (the composer's), sent once that turn ends; a paused queue keeps it
//! until the operator resumes that queue. The answer is
//! `{opened: true, sessionId, queued?: true, paused?: true}` or `{opened: false, reason}`, where
//! the reason starts with a stable word: `invalid`, `path-missing`,
//! `open-failed`, `queue-full`, `not-ready`, `cancelled`, `closed` or
//! `timeout`; every one of them means nothing was sent. A text the view took
//! and then never reported on (it closed, or its report did not come) may have
//! gone out: that is answered with a JSON-RPC error saying so, never with
//! "nothing was sent". keryx's `$/cancel_request` (a stopped turn, or its own
//! wait running out) drops a text no view took yet. When the chat's process ends
//! (it exits, is stopped or is relaunched) every send it asked for goes with it: a
//! text no view took is dropped and answered `cancelled`, one a view took leaves
//! the line, so the view, which asks [`assistant_delivery_wanted`] just before it
//! submits, never submits it; nothing is answered to a later process. The answer
//! is final: a queued text the view drops later (it or its session closed first)
//! is not reported again.
//!
//! **The reply.** keryx, told at `initialize` that this client returns replies
//! (`assistantProjectReplies`), waits on the session's answer to a text it sent.
//! A text a view reported delivered is *awaited* here: the view watches the turn
//! the text starts, and when it ends hands over how it ended and the session's
//! final message ([`assistant_project_reply`]). The host writes that to keryx as
//! the notification `_keryx/assistant/project_reply` with the `send_to_project`
//! request id, once, and only to the process that sent it; keryx starts a turn of
//! the assistant chat on it. A view that closes or reloads before its awaited
//! turns end has them answered `closed` here, so keryx never waits in silence.
//!
//! **Attention.** While a pending approval or a running turn waits in the chat,
//! every view hears [`ATTENTION_EVENT`], so the rail's Assistant item can say so
//! in whichever view is in front, also when the chat's own view is hidden.

use crate::bridge::{self, AppState, EventSink, ExitPayload, StartInfo};
use crate::locator;
use crate::process::{AcpProcess, SpawnConfig};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

/// The `bridge::AppState` key of the assistant chat's process.
pub const CHANNEL: &str = "assistant";

pub const MESSAGE_EVENT: &str = "assistant://message";
pub const EXIT_EVENT: &str = "assistant://exit";
pub const ERROR_EVENT: &str = "assistant://error";
/// To the view that drove the chat until another view took it: `{ owner }`.
pub const DETACHED_EVENT: &str = "assistant://detached";
/// To a project view with a delivery waiting: take it with `assistant_take_delivery`.
pub const DELIVERY_EVENT: &str = "assistant://delivery";
/// To every view: the chat's [`Attention`] changed.
pub const ATTENTION_EVENT: &str = "assistant://attention";

/// How long `send_to_project` waits for the project to open (its window opened, or its view brought forward) before it
/// answers `open-failed`. The open itself goes on; nothing is queued for it, so nothing is sent.
pub const OPEN_TIMEOUT: Duration = Duration::from_secs(30);
/// How long `send_to_project` waits, once the project is open, for its session to take the text.
pub const DELIVERY_TIMEOUT: Duration = Duration::from_secs(45);
/// The longest the host takes to answer a `send_to_project` whose text no session took: the open, then the wait for a
/// session (review r1 F-034). Every start answer carries it ([`AssistantStartInfo::send_to_project_answer_ms`]); the
/// chat's client states it to keryx at `initialize` (`assistantSendToProjectAnswerMs`), and keryx waits that long plus
/// a grace, so keryx hears the host's reason instead of running out first.
pub const SEND_ANSWER_BOUND: Duration = Duration::from_secs(OPEN_TIMEOUT.as_secs() + DELIVERY_TIMEOUT.as_secs());
/// How much longer the send waits for the view's report once the view took the text. The text may be out by
/// then, so the host never answers "nothing was sent" for it; keryx's own wait usually ends first and says the
/// outcome is unknown, and the real report, answered here when it comes, is reported in the assistant chat by keryx.
pub const TAKEN_REPORT_TIMEOUT: Duration = Duration::from_secs(120);
/// Texts that may wait for one project view at a time; more are refused as `queue-full`.
pub const MAX_DELIVERIES_PER_VIEW: usize = 16;
/// Unanswered agent → client requests kept for a new owner.
const MAX_PENDING_REQUESTS: usize = 256;
/// `send_to_project` ids answered or withdrawn lately, remembered so a replay of one runs nothing.
const MAX_SETTLED: usize = 256;
/// The largest text one `send_to_project` carries.
pub const MAX_SEND_TEXT_BYTES: usize = 256 * 1024;
const CANCEL_REQUEST_METHOD: &str = "$/cancel_request";
const SEND_TO_PROJECT_METHOD: &str = "_keryx/assistant/send_to_project";
/// Client → agent notification: the turn a `send_to_project` started ended (see the module's **The reply**).
const PROJECT_REPLY_METHOD: &str = "_keryx/assistant/project_reply";
/// Texts whose reply keryx may still wait on; past this the oldest is forgotten.
const MAX_AWAITED: usize = 64;
/// The largest reply text handed to keryx (keryx bounds it again).
pub const MAX_REPLY_TEXT_BYTES: usize = 16 * 1024;
const REPLY_VIEW_CLOSED: &str = "the project was closed before its session answered";
const REPLY_VIEW_RELOADED: &str = "the project view reloaded before its session answered";
const PROMPT_METHOD: &str = "session/prompt";
/// The JSON-RPC error code of an answer that cannot say whether the text went out.
const UNKNOWN_OUTCOME_CODE: i64 = -32000;

const CANCELLED: &str = "cancelled: the send was withdrawn before the project's session took the text; nothing was sent";
const CLOSED_UNTAKEN: &str = "closed: the project was closed before its session took the text; nothing was sent";
const CLOSED_TAKEN: &str = "closed: the project was closed after its session took the text; whether it was sent is unknown";
const CHAT_ENDED_TAKEN: &str = "closed: the assistant chat ended after the project's session took the text; it is not submitted if it was not yet";
const RELOADED_TAKEN: &str = "closed: the project view reloaded after its session took the text; whether it was sent is unknown";
/// The start answer of a start a newer one overtook; its view was told it is detached.
const START_OVERTAKEN: &str = "A newer start of the assistant chat took it over.";

/// The top-level fields that tell a request, a response and a notification apart.
#[derive(Deserialize)]
struct Envelope {
    method: Option<String>,
    id: Option<Value>,
}

#[derive(Deserialize)]
struct CancelNotice {
    params: Option<CancelParams>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelParams {
    request_id: Option<Value>,
}

/// What one agent line is to the chat, read before the chat's lock is taken (review r1 F-023): a line can be as large
/// as a frame, and the sync commands that send and report wait on that lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AgentLine {
    /// An agent → client request, kept until answered.
    Request { key: String, method: String },
    /// `$/cancel_request`: the request with this id key is withdrawn.
    Cancel { key: String },
    /// keryx's answer to one of the client's own requests.
    Response { key: String },
    /// A notification, or a line that is no JSON-RPC message.
    Other,
}

impl AgentLine {
    pub(crate) fn classify(line: &str) -> Self {
        // A request and a response carry a top-level `"id"` and a withdrawal names its method; a line with neither,
        // the bulk of a stream (`session/update`), is a notification, known without parsing it.
        if !line.contains("\"id\"") && !line.contains(CANCEL_REQUEST_METHOD) {
            return Self::Other;
        }
        let Ok(envelope) = serde_json::from_str::<Envelope>(line) else { return Self::Other };
        match (envelope.method, envelope.id) {
            (Some(method), Some(id)) => Self::Request { key: id.to_string(), method },
            (None, Some(id)) => Self::Response { key: id.to_string() },
            (Some(method), None) if method == CANCEL_REQUEST_METHOD => serde_json::from_str::<CancelNotice>(line)
                .ok()
                .and_then(|notice| notice.params?.request_id)
                .map_or(Self::Other, |id| Self::Cancel { key: id.to_string() }),
            _ => Self::Other,
        }
    }
}

#[derive(Debug)]
struct PendingRequest {
    key: String,
    method: String,
    line: String,
}

/// The agent → client requests not answered yet, in arrival order, by JSON-RPC id.
#[derive(Default, Debug)]
pub(crate) struct PendingRequests {
    lines: Vec<PendingRequest>,
}

impl PendingRequests {
    /// An agent line `kind` (see [`AgentLine::classify`]): a request is kept until answered; `$/cancel_request`
    /// withdraws one, whose id key is returned.
    fn note(&mut self, kind: &AgentLine, line: &str) -> Option<String> {
        match kind {
            AgentLine::Request { key, method } => {
                self.answered(key);
                if self.lines.len() >= MAX_PENDING_REQUESTS {
                    self.lines.remove(0);
                }
                self.lines.push(PendingRequest { key: key.clone(), method: method.clone(), line: line.to_string() });
                None
            }
            AgentLine::Cancel { key } => {
                self.answered(key);
                Some(key.clone())
            }
            AgentLine::Response { .. } | AgentLine::Other => None,
        }
    }

    #[cfg(test)]
    fn note_agent_line(&mut self, line: &str) -> Option<String> {
        self.note(&AgentLine::classify(line), line)
    }

    /// The request with id `key` was answered (or withdrawn).
    pub fn answered(&mut self, key: &str) {
        self.lines.retain(|r| r.key != key);
    }

    /// The requests as keryx sent them, without those `skip` names by id key.
    pub fn snapshot_without(&self, skip: impl Fn(&str) -> bool) -> Vec<String> {
        self.lines.iter().filter(|r| !skip(&r.key)).map(|r| r.line.clone()).collect()
    }

    /// Requests waiting for the operator (an approval card, a question): all but `send_to_project`.
    fn operator_requests(&self) -> usize {
        self.lines.iter().filter(|r| r.method != SEND_TO_PROJECT_METHOD).count()
    }

    pub fn clear(&mut self) {
        self.lines.clear();
    }
}

/// What a project view's session did with a delivery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DeliveryReport {
    /// `queued`: the session was running a turn; the text waits in its queue. `paused`: that queue is paused, so the
    /// text waits until the operator resumes it.
    /// `model`: the model a new session was asked to run on, and whether it does.
    Delivered { session_id: String, queued: bool, paused: bool, model: Option<ModelOutcome> },
    /// An ask or a stop the view answered (`project_session_ask` / `project_session_stop`): `control` is what keryx is
    /// told beside `opened: true` (bounded, see [`control_fields`]). `awaits_reply`: a stop's text was taken, so the turn
    /// it starts is watched like a send's.
    Controlled { session_id: String, queued: bool, paused: bool, control: Map<String, Value>, awaits_reply: bool },
    /// Nothing was sent.
    Failed { reason: String },
    /// The view took the text and nobody can say whether it went out.
    Unknown { reason: String },
}

/// What the project view takes from `assistant_take_delivery`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRequest {
    pub id: u64,
    pub text: String,
    pub new_session: bool,
    /// The assistant chat's permission mode, for a new session to start in (owner decision 2026-12-18). Absent: the
    /// session's own default. Only a mode named in [`SESSION_MODES`] is ever set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    /// The model a new session runs on (`provider/model`): the assistant chat's, or one the assistant named. Absent: the
    /// project's default. Only a value [`delivery_model`] admits is ever passed on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// A model switch, not a text (`project_session_set_model`): `target_session` goes onto `model`, between turns and
    /// for that session only. The view sends no prompt and watches no reply.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub set_model: bool,
    /// The session a switch or a stop is for. On a plain text: the only session that may take it; the view refuses the
    /// text when it shows another.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_session: Option<String>,
    /// An ask, not a text (`project_session_ask`): the shown session answers `question` on its Side path. Nothing is
    /// sent, queued or watched.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ask: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    /// A stop (`project_session_stop`, which the operator confirmed): `target_session`'s (or the shown session's) running
    /// turn ends; `text`, when not empty, goes next (Send now).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stop: bool,
    /// Where the work of `text` began, in keryx's word: the view sends it to the project's keryx with the prompt, which
    /// decides by it whether the turn asks before every action. Absent: an older keryx did not say, and the turn asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_origin: Option<String>,
}

/// The words keryx has for where work began (`WORK_ORIGINS` in `work-origin.ts`; its test compares the two lists). Another
/// is not passed on, and the session then asks before everything.
const WORK_ORIGINS: [&str; 5] = ["session", "assistant", "unknown", "hub", "telegram"];

/// The model a new session the assistant opened was asked to run on, and whether it does: `applied: false` with
/// `reason` when the project could not run it, and the session stays on the project's default model.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelOutcome {
    pub value: String,
    pub applied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// The most characters a model value, or a reason it was not applied, may have.
const MODEL_VALUE_MAX: usize = 200;
const MODEL_REASON_MAX: usize = 500;

fn plain(text: &str, max: usize) -> bool {
    !text.is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
}

/// `model` for a new session when it is a short plain value, else None: a model is never passed on for a send to the
/// shown session, and a malformed one leaves the session on its default, it never fails the send.
pub(crate) fn delivery_model(model: Option<String>, new_session: bool) -> Option<String> {
    let model = model?.trim().to_string();
    (new_session && plain(&model, MODEL_VALUE_MAX)).then_some(model)
}

/// The most characters a project session id a model switch names may have.
const SESSION_ID_MAX: usize = 200;

/// A model switch's target session and model, or why it is refused (nothing is queued then): both must be short plain values.
pub(crate) fn check_switch(project: &str, target_session: Option<&str>, model: Option<&str>) -> Result<(String, String), SendOutcome> {
    if project.trim().is_empty() || !Path::new(project).is_absolute() {
        return Err(SendOutcome::refused("invalid: the project must be an absolute path"));
    }
    let session = target_session.map(str::trim).filter(|s| plain(s, SESSION_ID_MAX));
    let Some(session) = session else { return Err(SendOutcome::refused("invalid: a model switch needs the project session's id; nothing was changed")) };
    let model = model.map(str::trim).filter(|m| plain(m, MODEL_VALUE_MAX));
    let Some(model) = model else { return Err(SendOutcome::refused("invalid: a model switch needs a model value; nothing was changed")) };
    if !Path::new(project).is_dir() {
        return Err(SendOutcome::refused(format!("path-missing: {project} is not a folder on this machine")));
    }
    Ok((session.to_string(), model.to_string()))
}

/// The one session a plain text is for, when it names one, or why the send is refused: a malformed id, or one beside a new
/// session, is never dropped, since the text would then reach whichever session is shown.
pub(crate) fn check_target(target_session: Option<&str>, new_session: bool) -> Result<Option<String>, SendOutcome> {
    match target_session.map(str::trim) {
        None => Ok(None),
        Some(session) if !new_session && plain(session, SESSION_ID_MAX) => Ok(Some(session.to_string())),
        Some(_) => Err(SendOutcome::refused("invalid: the session the text is for is not an open session's id; nothing was sent")),
    }
}

/// The most characters a question for a session's Side path may have; keryx's own bound.
const QUESTION_MAX: usize = 4_000;

/// An ask or a stop: a send that controls a project session instead of giving it a text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Control {
    Ask { question: String },
    Stop { session: Option<String> },
}

/// A view's report on an ask or a stop, as the host keeps it. `stop_text`: a stop that carried a text, whose turn is
/// watched unless the text was not sent. A report without its fields (or too large) cannot be passed on: unknown.
pub(crate) fn controlled_report(stop_text: bool, session_id: String, queued: bool, paused: bool, fields: Option<Map<String, Value>>) -> DeliveryReport {
    match fields {
        Some(control) => DeliveryReport::Controlled { awaits_reply: stop_text && !control.contains_key("sent"), session_id, queued, paused, control },
        None => DeliveryReport::Unknown { reason: "not-ready: the project's session gave an answer Desktop could not pass on".into() },
    }
}

/// An ask's or a stop's checked control, or why it is refused (nothing is queued then).
pub(crate) fn check_control(project: &str, ask: bool, question: Option<&str>, stop: bool, target_session: Option<&str>) -> Result<Control, SendOutcome> {
    if project.trim().is_empty() || !Path::new(project).is_absolute() {
        return Err(SendOutcome::refused("invalid: the project must be an absolute path"));
    }
    if ask {
        let question = question.map(str::trim).unwrap_or_default();
        if question.is_empty() || question.chars().count() > QUESTION_MAX {
            return Err(SendOutcome::refused(format!("invalid: an ask needs a question of 1–{QUESTION_MAX} characters; nothing was asked")));
        }
        return Ok(Control::Ask { question: question.to_string() });
    }
    debug_assert!(stop);
    match target_session.map(str::trim) {
        None => Ok(Control::Stop { session: None }),
        Some(session) if plain(session, SESSION_ID_MAX) => Ok(Control::Stop { session: Some(session.to_string()) }),
        Some(_) => Err(SendOutcome::refused("invalid: the session to stop is not a session id; nothing was stopped")),
    }
}

/// A view's model report as keryx is told it: a value outside the bounds is dropped, an over-long reason cut short.
pub(crate) fn model_outcome(model: Option<ModelOutcome>) -> Option<ModelOutcome> {
    let model = model?;
    if !plain(&model.value, MODEL_VALUE_MAX) {
        return None;
    }
    let reason = model
        .reason
        .map(|reason| reason.chars().filter(|c| !c.is_control()).take(MODEL_REASON_MAX).collect::<String>())
        .filter(|reason| !reason.is_empty());
    Some(ModelOutcome { value: model.value, applied: model.applied, reason: if model.applied { None } else { reason } })
}

/// The session modes a delivery may carry: keryx's `session/set_mode` ids.
pub(crate) const SESSION_MODES: [&str; 3] = ["ask", "trust", "auto"];

/// `mode` when it names a session mode, else None: an unknown mode starts the session in its default, it never fails the send.
pub(crate) fn session_mode(mode: Option<String>) -> Option<String> {
    mode.filter(|mode| SESSION_MODES.contains(&mode.as_str()))
}

struct Delivery {
    request: DeliveryRequest,
    reply: SyncSender<DeliveryReport>,
    /// The page (mount) of the view that took it: it may be out, so it is never dropped as "nothing was sent".
    taken_by: Option<String>,
}

impl Delivery {
    fn taken(&self) -> bool {
        self.taken_by.is_some()
    }
}

/// The result of `_keryx/assistant/send_to_project`, exactly as keryx reads it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SendOutcome {
    pub opened: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Only `Some(true)`: the text waits in the session's queue, sent when its running turn ends.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
    /// Only `Some(true)`, beside `queued`: that queue is paused; the text waits until the operator resumes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    /// The model a new session was asked to run on, and whether it does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// An ask's or a stop's own fields (`ask`, `stop`, `sent`, `sendReason`), beside the rest.
    #[serde(flatten)]
    pub control: Option<Box<Map<String, Value>>>,
}

impl SendOutcome {
    fn opened(session_id: String, queued: bool, paused: bool, model: Option<ModelOutcome>) -> Self {
        Self {
            opened: true,
            session_id: Some(session_id),
            queued: queued.then_some(true),
            paused: (queued && paused).then_some(true),
            model,
            reason: None,
            control: None,
        }
    }

    pub(crate) fn refused(reason: impl Into<String>) -> Self {
        Self { opened: false, session_id: None, queued: None, paused: None, model: None, reason: Some(reason.into()), control: None }
    }
}

/// The most bytes an ask's or a stop's fields may take, serialized; a larger report is refused, never passed on.
const CONTROL_MAX_BYTES: usize = 16 * 1024;

/// The fields of an ask's or a stop's report keryx is told: `ask`, `stop` (objects), and a stop's `sent: false` with its
/// `sendReason`. None when the report carries none of them or is too large.
pub(crate) fn control_fields(ask: Option<Value>, stop: Option<Value>, sent: Option<bool>, send_reason: Option<String>) -> Option<Map<String, Value>> {
    let mut fields = Map::new();
    if let Some(ask) = ask.filter(Value::is_object) {
        fields.insert("ask".into(), ask);
    }
    if let Some(stop) = stop.filter(Value::is_object) {
        fields.insert("stop".into(), stop);
    }
    if fields.is_empty() {
        return None;
    }
    if sent == Some(false) {
        fields.insert("sent".into(), Value::Bool(false));
        let reason: String = send_reason.unwrap_or_default().chars().filter(|c| !c.is_control()).take(MODEL_REASON_MAX).collect();
        fields.insert("sendReason".into(), Value::String(if reason.is_empty() { "the session did not take the text".into() } else { reason }));
    }
    (Value::Object(fields.clone()).to_string().len() <= CONTROL_MAX_BYTES).then_some(fields)
}

/// What keryx is told about one `send_to_project`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SendAnswer {
    Outcome(SendOutcome),
    /// The view took the text and nobody can say whether it went out: a JSON-RPC error, which keryx reports
    /// without claiming that nothing was sent.
    Unknown(String),
}

impl SendAnswer {
    /// The JSON-RPC response to request `id`.
    fn line(&self, id: &Value) -> String {
        match self {
            Self::Outcome(outcome) => json!({ "jsonrpc": "2.0", "id": id, "result": outcome }),
            Self::Unknown(reason) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": UNKNOWN_OUTCOME_CODE, "message": reason } }),
        }
        .to_string()
    }
}

/// Maps what the wait for the project view produced to the answer keryx gets. A timeout here is for a text the
/// view never took (a taken one is waited for further, see [`await_report`]).
pub(crate) fn outcome_of(waited: Result<DeliveryReport, RecvTimeoutError>, timeout: Duration) -> SendAnswer {
    SendAnswer::Outcome(match waited {
        Ok(DeliveryReport::Delivered { session_id, queued, paused, model }) => SendOutcome::opened(session_id, queued, paused, model),
        Ok(DeliveryReport::Controlled { session_id, queued, paused, control, .. }) => SendOutcome { control: Some(Box::new(control)), ..SendOutcome::opened(session_id, queued, paused, None) },
        Ok(DeliveryReport::Failed { reason }) => SendOutcome::refused(reason),
        Ok(DeliveryReport::Unknown { reason }) => return SendAnswer::Unknown(reason),
        Err(RecvTimeoutError::Timeout) => SendOutcome::refused(format!(
            "timeout: the project's session did not take the text within {} s; nothing was sent",
            timeout.as_secs()
        )),
        Err(RecvTimeoutError::Disconnected) => SendOutcome::refused(CLOSED_UNTAKEN),
    })
}

/// The checks `send_to_project` makes before opening anything.
pub(crate) fn check_send(project: &str, text: &str) -> Result<(), SendOutcome> {
    if project.trim().is_empty() || !Path::new(project).is_absolute() {
        return Err(SendOutcome::refused("invalid: the project must be an absolute path"));
    }
    if text.trim().is_empty() {
        return Err(SendOutcome::refused("invalid: the text is empty"));
    }
    if text.len() > MAX_SEND_TEXT_BYTES {
        return Err(SendOutcome::refused(format!("invalid: the text is larger than {} KiB", MAX_SEND_TEXT_BYTES / 1024)));
    }
    if !Path::new(project).is_dir() {
        return Err(SendOutcome::refused(format!("path-missing: {project} is not a folder on this machine")));
    }
    Ok(())
}

/// A `send_to_project` the host is answering.
struct InFlight {
    /// The process it came from ([`ChatInner::generation`]): an answer is written only to that process.
    generation: u64,
    /// The JSON-RPC id as keryx sent it, for the answer.
    id: Value,
    /// The delivery queued for it, once the project view is known: (view label, delivery id).
    delivery: Option<(String, u64)>,
    /// keryx withdrew it before a delivery was queued.
    withdrawn: bool,
}

/// A delivered text whose session's reply goes back to keryx (see the module's **The reply**).
#[derive(Debug, Clone)]
struct Awaited {
    /// The project view that took it, and its page: only that page reports the reply.
    label: String,
    mount: String,
    /// The process that sent it ([`ChatInner::generation`]): the reply is written only to that process.
    generation: u64,
    /// The `send_to_project` request's id, as keryx sent it.
    request_id: Value,
}

/// One `_keryx/assistant/project_reply` line, for the process of `generation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReplyNotice {
    generation: u64,
    line: String,
}

/// The notification line keryx reads; `text` is cut to [`MAX_REPLY_TEXT_BYTES`] on a character boundary.
fn reply_line(request_id: &Value, session_id: Option<&str>, status: &str, text: Option<&str>, reason: Option<&str>) -> String {
    let mut params = serde_json::Map::new();
    params.insert("requestId".into(), request_id.clone());
    params.insert("status".into(), json!(status));
    if let Some(session_id) = session_id.filter(|s| !s.is_empty()) {
        params.insert("projectSessionId".into(), json!(session_id));
    }
    if let Some(text) = text.filter(|t| !t.is_empty()) {
        let mut end = text.len().min(MAX_REPLY_TEXT_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        params.insert("text".into(), json!(&text[..end]));
    }
    if let Some(reason) = reason.filter(|r| !r.is_empty()) {
        params.insert("reason".into(), json!(reason));
    }
    json!({ "jsonrpc": "2.0", "method": PROJECT_REPLY_METHOD, "params": params }).to_string()
}

/// What the rail's Assistant item shows while the chat is not on screen.
#[derive(Serialize, Debug, Clone, Copy, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    /// Approval cards and questions waiting for the operator.
    pub pending: usize,
    /// A turn is running.
    pub turn: bool,
}

#[derive(Default)]
struct ChatInner {
    owner: Option<String>,
    /// The start (`bridge::AppState::begin_start`) that made `owner` the owner: an older start never takes the chat
    /// from it, so ownership and launch follow the same order (review r1 F-026).
    owner_start: u64,
    /// By view label: the newest start that view invoked (noted when invoked, not when its worker attaches), so a
    /// superseded older start knows whether the same view has a newer one under way (review r3 logic F-002).
    view_start: HashMap<String, u64>,
    info: Option<StartInfo>,
    pending: PendingRequests,
    /// By target project view label: the texts waiting for that view, oldest first.
    deliveries: HashMap<String, VecDeque<Delivery>>,
    next_delivery: u64,
    /// Bumped by every launch.
    generation: u64,
    /// By JSON-RPC id key: the `send_to_project` requests the host is answering.
    in_flight: HashMap<String, InFlight>,
    /// `send_to_project` id keys answered or withdrawn lately: a replay of one from an older snapshot runs nothing.
    settled: VecDeque<String>,
    /// Id keys of the client's `session/prompt` requests keryx has not answered: a turn is running.
    turns: HashSet<String>,
    /// By delivery id: texts a view delivered whose turn's reply keryx waits on.
    awaited: HashMap<u64, Awaited>,
    /// What every view was last told.
    attention: Attention,
    /// The process launched last is `assistant attach`, not a chat of the app's own.
    via_service: bool,
}

/// What [`ChatInner::attach`] did with a start.
#[derive(Debug, PartialEq, Eq)]
enum Attach {
    /// The start's view drives the chat now; `previous` is the other view it replaced.
    Owner { previous: Option<String> },
    /// A newer start owns the chat: this one is over, and its view (when it is not `owner`) is told it is detached.
    Superseded { owner: String },
}

impl ChatInner {
    /// Start `start` (from `bridge::AppState::begin_start`) of view `label` asks for the chat. Starts are numbered as
    /// they were invoked and only the newest one launches (an older one is refused as superseded), so the chat goes to
    /// the newest start whatever order their workers reach it in; an older one that comes late takes nothing.
    fn note_start(&mut self, label: &str, start: u64) {
        let newest = self.view_start.entry(label.to_string()).or_insert(0);
        *newest = (*newest).max(start);
    }

    /// Whether a superseded `start` of view `label` tells its view that `owner` has the chat. Not when the view owns
    /// it, and not when the view has invoked a newer start: its listener then belongs to that newer connection, which
    /// must not take a detach meant for the older one (its own start answers START_OVERTAKEN instead).
    fn tells_superseded(&self, label: &str, start: u64, owner: &str) -> bool {
        owner != label && self.view_start.get(label).map_or(true, |newest| *newest <= start)
    }

    fn attach(&mut self, label: &str, start: u64) -> Attach {
        if let Some(owner) = self.owner.as_ref().filter(|_| start < self.owner_start) {
            return Attach::Superseded { owner: owner.clone() };
        }
        // Never back: with no owner an older start may come late, and it must not make a newer one look still under way.
        self.owner_start = self.owner_start.max(start);
        Attach::Owner { previous: self.owner.replace(label.to_string()).filter(|previous| previous != label) }
    }

    /// Whether view `label` may take the chat without the operator asking: no other view has it or is about to (its
    /// start is noted, and its worker has not attached yet), and the process, when one is `running`, is the attachment
    /// to the service and not a chat of the app's own.
    fn free_for_background(&self, label: &str, running: bool) -> bool {
        let coming = self.view_start.iter().any(|(view, start)| view != label && *start > self.owner_start);
        !coming && self.owner.as_deref().map_or(true, |owner| owner == label) && (!running || self.via_service)
    }

    /// View `label` left the chat but stays open: another view may attach on its own. A chat of the app's own keeps its
    /// owner, as nothing attaches to that one by itself.
    fn release(&mut self, label: &str) {
        if self.via_service && self.owner.as_deref() == Some(label) {
            self.owner = None;
        }
    }

    /// A new process runs: nothing of the last one is answered or handed over, and what it asked for is withdrawn.
    fn launched(&mut self) {
        self.withdraw_sends();
        self.generation += 1;
        self.pending.clear();
        self.in_flight.clear();
        self.settled.clear();
        self.turns.clear();
        self.awaited.clear();
    }

    /// The process exited or was stopped: no request waits, no turn runs, and every send it asked for is withdrawn.
    /// The generation moves on, so an answer to one of its sends is never written, also not to a process launched
    /// before that send's wait returns.
    fn ended(&mut self) {
        self.withdraw_sends();
        self.generation += 1;
        self.pending.clear();
        self.turns.clear();
        // Nobody is left to tell: the process that waited on these replies is gone.
        self.awaited.clear();
    }

    /// The process that asked for the sends in flight is gone: a text no view took is dropped and answered
    /// `cancelled` ([`Self::withdraw`]), and one a view took leaves the line too, so the view never submits it
    /// ([`Self::delivery_wanted`]) and its late report is refused. A send still opening its project queues nothing.
    fn withdraw_sends(&mut self) {
        let keys: Vec<String> = self.in_flight.keys().cloned().collect();
        for key in &keys {
            self.withdraw(key);
        }
        for (_, waiting) in self.deliveries.drain() {
            for delivery in waiting {
                let _ = delivery.reply.try_send(DeliveryReport::Unknown { reason: CHAT_ENDED_TAKEN.into() });
            }
        }
    }

    /// An agent line, classified before the lock was taken: requests and withdrawals (see [`PendingRequests`]), and
    /// the answer that ends a turn.
    fn apply_agent_line(&mut self, kind: &AgentLine, line: &str) {
        if let AgentLine::Response { key } = kind {
            self.turns.remove(key);
        }
        if let Some(key) = self.pending.note(kind, line) {
            self.withdraw(&key);
        }
    }

    #[cfg(test)]
    fn note_agent_line(&mut self, line: &str) {
        self.apply_agent_line(&AgentLine::classify(line), line);
    }

    /// A client line: a response answers the request with its id; a `session/prompt` starts a turn.
    fn note_client_line(&mut self, line: &str) {
        let Ok(envelope) = serde_json::from_str::<Envelope>(line) else { return };
        match (envelope.method.as_deref(), envelope.id) {
            (None, Some(id)) => self.pending.answered(&id.to_string()),
            (Some(PROMPT_METHOD), Some(id)) => {
                self.turns.insert(id.to_string());
            }
            _ => {}
        }
    }

    /// The requests a new owner answers: those the host is not answering already.
    fn handover(&self) -> Vec<String> {
        self.pending.snapshot_without(|key| self.in_flight.contains_key(key))
    }

    /// The host takes `send_to_project` request `key` (`id` as keryx sent it). None when it is being answered
    /// already or was answered or withdrawn: the caller runs nothing. Else the generation to answer under.
    fn claim_send(&mut self, key: &str, id: Value) -> Option<u64> {
        if self.in_flight.contains_key(key) || self.settled.iter().any(|k| k == key) {
            return None;
        }
        self.in_flight.insert(key.to_string(), InFlight { generation: self.generation, id, delivery: None, withdrawn: false });
        Some(self.generation)
    }

    /// Queue the text of claimed request `key` for `target`, unless keryx withdrew the request meanwhile.
    /// A request no longer in flight (its process ended or a new one runs) counts as withdrawn.
    fn queue_send(&mut self, key: &str, target: &str, text: String, new_session: bool) -> Result<(u64, Receiver<DeliveryReport>), SendOutcome> {
        if !self.in_flight.get(key).is_some_and(|flight| !flight.withdrawn) {
            return Err(SendOutcome::refused(CANCELLED));
        }
        let (id, waiter) = self.queue_delivery(target, text, new_session)?;
        if let Some(flight) = self.in_flight.get_mut(key) {
            flight.delivery = Some((target.to_string(), id));
        }
        Ok((id, waiter))
    }

    /// keryx withdrew request `key` (`$/cancel_request`: its turn stopped, or its wait ran out). A text no view
    /// took yet is dropped and its send answered `cancelled`; a text already taken is reported as it turns out.
    fn withdraw(&mut self, key: &str) {
        self.remember_settled(key);
        let Some(flight) = self.in_flight.get_mut(key) else { return };
        flight.withdrawn = true;
        let Some((target, id)) = flight.delivery.clone() else { return };
        let Some(waiting) = self.deliveries.get_mut(&target) else { return };
        let Some(at) = waiting.iter().position(|d| d.request.id == id && !d.taken()) else { return };
        if let Some(delivery) = waiting.remove(at) {
            let _ = delivery.reply.try_send(DeliveryReport::Failed { reason: CANCELLED.into() });
        }
        if waiting.is_empty() {
            self.deliveries.remove(&target);
        }
    }

    fn remember_settled(&mut self, key: &str) {
        if self.settled.iter().any(|k| k == key) {
            return;
        }
        if self.settled.len() >= MAX_SETTLED {
            self.settled.pop_front();
        }
        self.settled.push_back(key.to_string());
    }

    /// The send of `key` claimed under `generation` is over: the id to answer keryx with, or None when the
    /// process it came from no longer runs.
    fn finish_send(&mut self, key: &str, generation: u64) -> Option<Value> {
        if generation != self.generation || !self.in_flight.get(key).is_some_and(|flight| flight.generation == generation) {
            return None;
        }
        let flight = self.in_flight.remove(key)?;
        self.remember_settled(key);
        self.pending.answered(key);
        Some(flight.id)
    }

    /// The send of `key` claimed under `generation` is over: keryx's id and the process to write the answer to, or None
    /// when the process it came from no longer runs. `running` (the channel's process) is looked up under the chat's
    /// lock, which a launch takes to move the generation on before its process is registered, so a process launched
    /// after the claim is never the one answered (review r2 F-017).
    fn answer_to<P>(&mut self, key: &str, generation: u64, running: impl FnOnce() -> Option<P>) -> Option<(Value, P)> {
        let id = self.finish_send(key, generation)?;
        Some((id, running()?))
    }

    /// Queue a text for `target`, behind any text already waiting for it.
    fn queue_delivery(&mut self, target: &str, text: String, new_session: bool) -> Result<(u64, Receiver<DeliveryReport>), SendOutcome> {
        let waiting = self.deliveries.entry(target.to_string()).or_default();
        if waiting.len() >= MAX_DELIVERIES_PER_VIEW {
            return Err(SendOutcome::refused(format!(
                "queue-full: {MAX_DELIVERIES_PER_VIEW} texts already wait for this project; nothing was sent"
            )));
        }
        self.next_delivery += 1;
        let id = self.next_delivery;
        let (reply, waiter) = mpsc::sync_channel(1);
        waiting.push_back(Delivery {
            request: DeliveryRequest { id, text, new_session, mode: None, model: None, set_model: false, target_session: None, ask: false, question: None, stop: false, work_origin: None },
            reply,
            taken_by: None,
        });
        Ok((id, waiter))
    }

    /// The mode a new session opened for delivery `id` to `target` starts in, and the model it runs on. A delivery
    /// already taken keeps what it had.
    fn set_delivery_mode(&mut self, target: &str, id: u64, mode: Option<String>, model: Option<String>) {
        let Some(waiting) = self.deliveries.get_mut(target) else { return };
        if let Some(delivery) = waiting.iter_mut().find(|d| d.request.id == id && !d.taken()) {
            delivery.request.mode = session_mode(mode);
            delivery.request.model = delivery_model(model, delivery.request.new_session);
        }
    }

    /// Delivery `id` to `target` is a text for `session` only, when it names one.
    fn set_delivery_target(&mut self, target: &str, id: u64, session: Option<String>) {
        let Some(waiting) = self.deliveries.get_mut(target) else { return };
        if let Some(delivery) = waiting.iter_mut().find(|d| d.request.id == id && !d.taken()) {
            delivery.request.target_session = session;
        }
    }

    /// The work of delivery `id`'s text to `target` began in `origin`.
    fn set_delivery_origin(&mut self, target: &str, id: u64, origin: Option<String>) {
        let Some(waiting) = self.deliveries.get_mut(target) else { return };
        if let Some(delivery) = waiting.iter_mut().find(|d| d.request.id == id && !d.taken()) {
            delivery.request.work_origin = origin.filter(|origin| {
                let known = WORK_ORIGINS.contains(&origin.as_str());
                if !known {
                    eprintln!("assistant: keryx said the work of delivery {id} began in {origin:?}, a word this Desktop does not know; the session will ask before everything");
                }
                known
            });
        }
    }

    /// Delivery `id` to `target` is a model switch of `session` onto `model` (`project_session_set_model`), not a text.
    fn set_delivery_switch(&mut self, target: &str, id: u64, session: String, model: String) {
        let Some(waiting) = self.deliveries.get_mut(target) else { return };
        if let Some(delivery) = waiting.iter_mut().find(|d| d.request.id == id && !d.taken()) {
            delivery.request.set_model = true;
            delivery.request.target_session = Some(session);
            delivery.request.model = Some(model);
        }
    }

    /// Delivery `id` to `target` is an ask or a stop (`project_session_ask` / `project_session_stop`), not a plain text.
    fn set_delivery_control(&mut self, target: &str, id: u64, control: &Control) {
        let Some(waiting) = self.deliveries.get_mut(target) else { return };
        if let Some(delivery) = waiting.iter_mut().find(|d| d.request.id == id && !d.taken()) {
            match control {
                Control::Ask { question } => {
                    delivery.request.ask = true;
                    delivery.request.question = Some(question.clone());
                }
                Control::Stop { session } => {
                    delivery.request.stop = true;
                    delivery.request.target_session = session.clone();
                }
            }
        }
    }

    /// The oldest text waiting for `label`, now taken by its page `mount`; None while that page still has one taken.
    /// A text an earlier page of the view took is settled first: that page reloaded (the label stays, so
    /// [`Self::view_closed`] never ran), so its report will not come, and the texts behind it must not wait for the
    /// sender's long wait to run out (review r2 F-016). It may have gone out, so it is answered as unknown.
    fn take_delivery(&mut self, label: &str, mount: &str) -> Option<DeliveryRequest> {
        let waiting = self.deliveries.get_mut(label)?;
        while waiting.front().is_some_and(|d| d.taken_by.as_deref().is_some_and(|by| by != mount)) {
            if let Some(lost) = waiting.pop_front() {
                let _ = lost.reply.try_send(DeliveryReport::Unknown { reason: RELOADED_TAKEN.into() });
            }
        }
        if waiting.is_empty() {
            self.deliveries.remove(label);
            return None;
        }
        let front = waiting.front_mut()?;
        if front.taken() {
            return None;
        }
        front.taken_by = Some(mount.to_string());
        Some(front.request.clone())
    }

    /// Delivery `id` still waits for `label`'s report: the view asks just before it submits a text it took, so a
    /// text whose chat ended meanwhile is never submitted.
    fn delivery_wanted(&self, label: &str, id: u64) -> bool {
        self.deliveries.get(label).is_some_and(|waiting| waiting.iter().any(|d| d.request.id == id))
    }

    /// Whether delivery `id` waiting for `label` is an ask or a stop: None for a plain text or a model switch (or an
    /// unknown id); Some(true) for a stop carrying a text, whose turn is watched; Some(false) otherwise.
    fn delivery_control(&self, label: &str, id: u64) -> Option<bool> {
        let delivery = self.deliveries.get(label)?.iter().find(|d| d.request.id == id)?;
        let request = &delivery.request;
        (request.ask || request.stop).then(|| request.stop && !request.text.trim().is_empty())
    }

    /// The view reported on delivery `id`; false when it is not the oldest one waiting (or was answered already).
    fn finish_delivery(&mut self, label: &str, id: u64, report: DeliveryReport) -> bool {
        let Some(waiting) = self.deliveries.get_mut(label) else { return false };
        if !waiting.front().is_some_and(|d| d.request.id == id) {
            return false;
        }
        let delivery = waiting.pop_front();
        if waiting.is_empty() {
            self.deliveries.remove(label);
        }
        if let Some(delivery) = delivery {
            // A text the session took: the turn it starts is watched, and its reply goes back to keryx.
            let watched = matches!(report, DeliveryReport::Delivered { .. } | DeliveryReport::Controlled { awaits_reply: true, .. });
            if let (true, Some(mount)) = (watched, delivery.taken_by.as_deref()) {
                self.await_reply(label, id, mount);
            }
            let _ = delivery.reply.try_send(report);
        }
        true
    }

    /// Delivery `id`, which page `mount` of `label` delivered, awaits its session's reply: keyed to the request it came
    /// from, which is still in flight here (its answer is written after this report). The oldest goes past the bound.
    fn await_reply(&mut self, label: &str, id: u64, mount: &str) {
        let Some(flight) = self.in_flight.values().find(|f| f.delivery.as_ref().is_some_and(|(l, d)| l == label && *d == id)) else {
            return;
        };
        let awaited = Awaited { label: label.to_string(), mount: mount.to_string(), generation: flight.generation, request_id: flight.id.clone() };
        self.awaited.insert(id, awaited);
        while self.awaited.len() > MAX_AWAITED {
            let Some(oldest) = self.awaited.keys().min().copied() else { break };
            self.awaited.remove(&oldest);
        }
    }

    /// The reply view `label` reports for delivery `id`, as the line keryx is sent; None when no reply is awaited for
    /// it from that view (already answered, the chat ended, another view).
    fn take_reply(&mut self, label: &str, id: u64, session_id: &str, status: &str, text: Option<&str>, reason: Option<&str>) -> Option<ReplyNotice> {
        if !self.awaited.get(&id).is_some_and(|a| a.label == label) {
            return None;
        }
        let awaited = self.awaited.remove(&id)?;
        Some(ReplyNotice { generation: awaited.generation, line: reply_line(&awaited.request_id, Some(session_id), status, text, reason) })
    }

    /// The replies awaited from `label` that will not come: its view closed (`mount` None) or another page of it took
    /// over (`mount` the new page). Each goes to keryx as `closed`.
    fn abandon_replies(&mut self, label: &str, mount: Option<&str>) -> Vec<ReplyNotice> {
        let gone: Vec<u64> = self
            .awaited
            .iter()
            .filter(|(_, a)| a.label == label && mount.map_or(true, |m| a.mount != m))
            .map(|(id, _)| *id)
            .collect();
        let reason = if mount.is_some() { REPLY_VIEW_RELOADED } else { REPLY_VIEW_CLOSED };
        let mut notices: Vec<(u64, ReplyNotice)> = gone
            .into_iter()
            .filter_map(|id| self.awaited.remove(&id).map(|a| (id, ReplyNotice { generation: a.generation, line: reply_line(&a.request_id, None, "closed", None, Some(reason)) })))
            .collect();
        notices.sort_by_key(|(id, _)| *id);
        notices.into_iter().map(|(_, notice)| notice).collect()
    }

    /// The lines of `notices` that may still be written: those of the process running now.
    fn current_notices(&self, notices: Vec<ReplyNotice>) -> Vec<String> {
        notices.into_iter().filter(|n| n.generation == self.generation).map(|n| n.line).collect()
    }

    /// The sender's first wait for delivery `id` ran out. A text the view took is waited for further (true);
    /// one it never took leaves the line (false), so the view never takes it.
    fn expire_delivery(&mut self, label: &str, id: u64) -> bool {
        let taken = self.deliveries.get(label).and_then(|waiting| waiting.iter().find(|d| d.request.id == id)).is_some_and(Delivery::taken);
        if !taken {
            self.drop_delivery(label, id);
        }
        taken
    }

    /// The sender stopped waiting for delivery `id`: it leaves the line, and a late report on it is refused.
    fn drop_delivery(&mut self, label: &str, id: u64) {
        if let Some(waiting) = self.deliveries.get_mut(label) {
            waiting.retain(|d| d.request.id != id);
            if waiting.is_empty() {
                self.deliveries.remove(label);
            }
        }
    }

    /// A project view closed: it no longer drives the chat, and every text waiting for it is answered: nothing
    /// was sent for one it never took, unknown for one it took. A text its session already queued was answered
    /// when it was queued; the reply keryx awaits for it is answered `closed` (the notices returned).
    fn view_closed(&mut self, label: &str) -> Vec<ReplyNotice> {
        self.view_start.remove(label);
        if self.owner.as_deref() == Some(label) {
            self.owner = None;
        }
        for delivery in self.deliveries.remove(label).unwrap_or_default() {
            let report = if delivery.taken() {
                DeliveryReport::Unknown { reason: CLOSED_TAKEN.into() }
            } else {
                DeliveryReport::Failed { reason: CLOSED_UNTAKEN.into() }
            };
            let _ = delivery.reply.try_send(report);
        }
        self.abandon_replies(label, None)
    }

    fn attention_now(&self) -> Attention {
        Attention { pending: self.pending.operator_requests(), turn: !self.turns.is_empty() }
    }

    /// The attention state, when it changed since every view was last told.
    fn attention_change(&mut self) -> Option<Attention> {
        let now = self.attention_now();
        (now != self.attention).then(|| {
            self.attention = now;
            now
        })
    }
}

/// Blocks until the project view reports on delivery `id` or the waits run out. A text the view never took is
/// dropped after `untaken` (a timeout: nothing was sent). A taken one is waited for `taken` longer, then dropped
/// and answered as unknown. A report that lands as a wait runs out is still the answer.
fn await_report(
    chat: &Mutex<ChatInner>,
    target: &str,
    id: u64,
    waiter: Receiver<DeliveryReport>,
    untaken: Duration,
    taken: Duration,
) -> Result<DeliveryReport, RecvTimeoutError> {
    match waiter.recv_timeout(untaken) {
        Err(RecvTimeoutError::Timeout) => {}
        other => return other,
    }
    {
        let mut inner = chat.lock().unwrap();
        // The view answers under this lock, so a report is either here already or not sent yet.
        if let Ok(report) = waiter.try_recv() {
            return Ok(report);
        }
        if !inner.expire_delivery(target, id) {
            return Err(RecvTimeoutError::Timeout);
        }
    }
    match waiter.recv_timeout(taken) {
        Err(RecvTimeoutError::Timeout) => {}
        other => return other,
    }
    let mut inner = chat.lock().unwrap();
    if let Ok(report) = waiter.try_recv() {
        return Ok(report);
    }
    inner.drop_delivery(target, id);
    Ok(DeliveryReport::Unknown {
        reason: format!(
            "timeout: the project's session took the text but did not say within {} s whether it was sent",
            (untaken + taken).as_secs()
        ),
    })
}

/// The launch `start_or_attach` runs for the chat, under the channel's start lock: the chat moves to a new generation
/// before the process exists, so by the time `start_or_attach` registers it, nothing the replaced process asked for can
/// be answered (review r2 F-017; [`ChatInner::answer_to`] looks the process up under the chat's lock). The replaced
/// process was stopped before this runs.
fn launch_with<P, T>(chat: &Mutex<ChatInner>, launch: impl FnOnce() -> Result<(P, T), String>) -> Result<(P, T), String> {
    chat.lock().unwrap().launched();
    launch()
}

#[derive(Default)]
pub struct AssistantChat {
    inner: Mutex<ChatInner>,
}

impl AssistantChat {
    /// The project view that drives the chat now; `projects` never closes it to keep the background under its cap.
    pub(crate) fn owner(&self) -> Option<String> {
        self.inner.lock().unwrap().owner.clone()
    }

    /// Run `f` with the owner while the chat's lock is held, so the owner cannot change under `f`. Lock order: the
    /// chat's lock comes before the project registry's, never the reverse; `projects` takes the registry inside `f`
    /// and nothing here takes the registry (review r3 highload F-002).
    pub(crate) fn with_owner<R>(&self, f: impl FnOnce(Option<&str>) -> R) -> R {
        let inner = self.inner.lock().unwrap();
        f(inner.owner.as_deref())
    }

    #[cfg(test)]
    fn is_locked(&self) -> bool {
        self.inner.try_lock().is_err()
    }

    #[cfg(test)]
    pub(crate) fn own_for_test(&self, label: &str) {
        self.inner.lock().unwrap().attach(label, 1);
    }

    /// Called by `projects` whenever a project view is released. The replies keryx awaited from it are answered `closed`.
    pub fn view_closed(&self, app: &AppHandle, label: &str) {
        let notices = self.inner.lock().unwrap().view_closed(label);
        send_reply_notices(app, notices);
    }
}

/// Write `notices` to the chat's process, those of the process running now only. Never waits.
fn send_reply_notices(app: &AppHandle, notices: Vec<ReplyNotice>) -> usize {
    if notices.is_empty() {
        return 0;
    }
    // Looked up under the chat's lock, as answers are (`answer_to`): a process launched after the send is never told.
    let (lines, proc) = {
        let chat = app.state::<AssistantChat>();
        let inner = chat.inner.lock().unwrap();
        (inner.current_notices(notices), app.state::<AppState>().session(CHANNEL))
    };
    let Some(proc) = proc else { return 0 };
    lines.iter().filter(|line| proc.send_line(line).is_ok()).count()
}

fn emit_attention(app: &AppHandle, change: Option<Attention>) {
    if let Some(attention) = change {
        let _ = app.emit(ATTENTION_EVENT, attention);
    }
}

// ---- the chat's process ----

/// The argv of the assistant chat's process: always the assistant profile (flow 541, R20).
const ASSISTANT_ACP_ARGS: [&str; 3] = ["acp", "--profile", "assistant"];

/// The argv while the assistant service runs the chat (the `service` switch, ADR-0002 slice 2): the app
/// attaches to it over its socket and speaks the same ACP.
const ASSISTANT_ATTACH_ARGS: [&str; 2] = ["assistant", "attach"];

/// Overrides the `service` switch from the login environment, as keryx reads it: `1` on, `0` off.
const ASSISTANT_SERVICE_ENV: &str = "KERYX_ASSISTANT_SERVICE";

/// Where the assistant service takes apps (keryx `serviceSocketPath`): `<keryx config>/assistant/service.sock`, the
/// config directory being `$XDG_DATA_HOME/keryx` or `~/.local/share/keryx`. None with the service off, and on Windows,
/// where the service takes no apps yet.
fn assistant_service_socket(login_env: &HashMap<String, String>) -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let base = login_env
        .get("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| login_env.get("HOME").filter(|v| !v.is_empty()).map(|home| Path::new(home).join(".local").join("share")))?;
    let dir = base.join("keryx").join("assistant");
    let on = match login_env.get(ASSISTANT_SERVICE_ENV).map(|v| v.trim()) {
        Some("1") => true,
        Some("0") => false,
        _ => service_switch(&dir),
    };
    on.then(|| dir.join("service.sock"))
}

/// `switches.service` of keryx's assistant `config.json` (keryx `src/assistant/switches.ts`). On when the file, the
/// `switches` block or the key is not there, or the file cannot be used: keryx then runs on its defaults, and
/// `service` defaults to on since assistant v2 P3. Only a stored `false` is off.
fn service_switch(assistant_dir: &Path) -> bool {
    std::fs::read(assistant_dir.join("config.json"))
        .ok()
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
        .and_then(|config| config.get("switches")?.get("service")?.as_bool())
        .unwrap_or(true)
}

/// The chat process's argv: `assistant attach` while the service is on and listening, `acp --profile assistant`
/// otherwise (the flag off, or no service running: the app runs the chat itself, as before).
fn assistant_args(login_env: &HashMap<String, String>, listening: impl Fn(&Path) -> bool) -> Vec<String> {
    let attach = assistant_service_socket(login_env).is_some_and(|socket| listening(&socket));
    let args: &[&str] = if attach { &ASSISTANT_ATTACH_ARGS } else { &ASSISTANT_ACP_ARGS };
    args.iter().map(|a| a.to_string()).collect()
}

/// Whether an assistant service takes apps now. A socket a killed service left behind takes none.
fn service_listens(login_env: &HashMap<String, String>) -> bool {
    #[cfg(unix)]
    return assistant_service_socket(login_env).is_some_and(|socket| std::os::unix::net::UnixStream::connect(socket).is_ok());
    #[cfg(not(unix))]
    return assistant_service_socket(login_env).is_some();
}

/// How the assistant chat's keryx is started: the app's bundled executable,
/// never the project's or PATH's, with its directory first on PATH (like a
/// bundled project launch), working in the assistant workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
struct AssistantLaunch {
    program: PathBuf,
    args: Vec<String>,
    /// `~/.keryx/assistant` (keryx's `assistantWorkspaceDir`): `KERYX_HOME`, else `HOME`.
    workspace: PathBuf,
    env: HashMap<String, String>,
}

/// The launch for the assistant chat, from the app's own directory and the
/// login environment. Refuses when the app has no bundled keryx: the profile
/// needs the CLI the app ships with (a PATH keryx may predate it).
fn assistant_launch(exe_dir: Option<&Path>, login_env: &HashMap<String, String>) -> Result<AssistantLaunch, String> {
    let program = locator::bundled(exe_dir)
        .ok_or("The assistant chat runs on the keryx bundled with Keryx Desktop, and this app has none. Reinstall Keryx Desktop.")?;
    let home = ["KERYX_HOME", "HOME"]
        .iter()
        .find_map(|key| login_env.get(*key).filter(|v| !v.is_empty()))
        .ok_or("The assistant workspace cannot be placed: neither KERYX_HOME nor HOME is set.")?;
    let workspace = Path::new(home).join(".keryx").join("assistant");
    let mut env = login_env.clone();
    if let Some(dir) = program.parent() {
        let inherited = env.get("PATH").map(String::as_str).unwrap_or_default();
        let paths = std::iter::once(dir.to_owned()).chain(std::env::split_paths(inherited));
        let joined = std::env::join_paths(paths).map_err(|e| e.to_string())?;
        env.insert("PATH".into(), joined.to_string_lossy().into_owned());
    }
    let args = assistant_args(login_env, |socket| socket.exists());
    Ok(AssistantLaunch { program, args, workspace, env })
}

/// The chat's side of its process's events (`bridge` routes them here without naming this module, review r1 F-049).
const SINK: EventSink = EventSink { line: agent_line, error: agent_error, exited: agent_exited };

/// Spawn the assistant chat's keryx; the caller installs it under [`CHANNEL`]. Not a project view: nothing is
/// registered in `projects`, and its events go to whichever view drives the chat. The answer says whether it is the
/// attachment to the service; with `attach_only` nothing else is started.
fn launch_assistant(app: &AppHandle, attach_only: bool) -> Result<(Arc<AcpProcess>, (StartInfo, bool)), String> {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    let spec = assistant_launch(exe_dir.as_deref(), app.state::<AppState>().environment())?;
    let via_service = spec.args == ASSISTANT_ATTACH_ARGS;
    if attach_only && !via_service {
        return Err(NOT_FREE.into());
    }
    // keryx creates the workspace (owner-only, with its root pin) on the first
    // `session/new`; the process needs it as its directory before that.
    create_private_dir(&spec.workspace)
        .map_err(|e| format!("The assistant workspace {} cannot be created: {e}", spec.workspace.display()))?;
    let log_path = app.path().app_log_dir().map(|d| d.join("keryx-acp-assistant.log")).map_err(|e| e.to_string())?;
    let config = SpawnConfig {
        program: spec.program.clone(),
        args: spec.args,
        cwd: spec.workspace.clone(),
        env: spec.env,
        log_path: Some(log_path.clone()),
        ssh_supervised: false,
    };
    let proc = bridge::spawn_with_sink(app, SINK, config, spec.workspace)?;
    Ok((proc, (StartInfo::bundled(&spec.program, &log_path), via_service)))
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

// ---- process events (from `bridge`, through [`SINK`]) ----

fn agent_line(app: &AppHandle, line: String) {
    // Read before the lock: the sync send and report commands wait on it, and a line can be as large as a frame.
    let kind = AgentLine::classify(&line);
    let chat = app.state::<AssistantChat>();
    let (owner, change) = {
        let mut inner = chat.inner.lock().unwrap();
        inner.apply_agent_line(&kind, &line);
        (inner.owner.clone(), inner.attention_change())
    };
    emit_attention(app, change);
    if let Some(owner) = owner {
        let _ = app.emit_to(owner.as_str(), MESSAGE_EVENT, line);
    }
}

fn agent_error(app: &AppHandle, message: &str) {
    if let Some(owner) = app.state::<AssistantChat>().owner() {
        let _ = app.emit_to(owner.as_str(), ERROR_EVENT, message);
    }
}

fn agent_exited(app: &AppHandle, proc: &Arc<AcpProcess>, payload: ExitPayload) {
    // A process a stop or a relaunch replaced was ended there; its late exit must not end the one running now.
    let current = app.state::<AppState>().forget_exited(CHANNEL, proc);
    let chat = app.state::<AssistantChat>();
    let (owner, change) = {
        let mut inner = chat.inner.lock().unwrap();
        if current {
            inner.ended();
        }
        (inner.owner.clone(), inner.attention_change())
    };
    emit_attention(app, change);
    if let Some(owner) = owner {
        let _ = app.emit_to(owner.as_str(), EXIT_EVENT, payload);
    }
}

// ---- commands ----

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AssistantStartInfo {
    #[serde(flatten)]
    pub start: StartInfo,
    /// The process was already running: initialize again and `session/load` the chat's session.
    pub attached: bool,
    /// Agent → client requests still unanswered, as keryx sent them: hand each to the client.
    pub pending_requests: Vec<String>,
    /// [`SEND_ANSWER_BOUND`] in milliseconds: the client states it to keryx at `initialize`.
    pub send_to_project_answer_ms: u64,
}

/// The answer of a start: every one carries the host's send bound, so whichever view initializes states the same one.
fn start_answer(start: StartInfo, attached: bool, pending_requests: Vec<String>) -> AssistantStartInfo {
    // 75 000 ms fits a u64 with room to spare: the cast cannot truncate.
    AssistantStartInfo { start, attached, pending_requests, send_to_project_answer_ms: SEND_ANSWER_BOUND.as_millis() as u64 }
}

const NOT_FREE: &str = "The assistant does not run in the background now, or its chat is open in another view.";

fn chat_runs(app: &AppHandle) -> bool {
    app.state::<AppState>().session(CHANNEL).is_some_and(|proc| !proc.is_stopped())
}

/// Whether the calling view may attach to the assistant service on its own now (a `background` start).
#[tauri::command]
pub async fn assistant_background_available(app: AppHandle, webview: Webview) -> bool {
    let label = webview.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let running = chat_runs(&app);
        let free = app.state::<AssistantChat>().inner.lock().unwrap().free_for_background(&label, running);
        free && service_listens(app.state::<AppState>().environment())
    })
    .await
    .unwrap_or(false)
}

/// The calling view no longer shows the chat, and stays open.
#[tauri::command]
pub fn assistant_acp_release(webview: Webview, chat: State<'_, AssistantChat>) {
    chat.inner.lock().unwrap().release(webview.label());
}

/// Start the assistant chat's keryx, or attach the calling view to the running one. `background`: nobody asked for it,
/// so it only attaches to the assistant service, and only while no other view has the chat.
#[tauri::command]
pub async fn assistant_acp_start(app: AppHandle, webview: Webview, background: Option<bool>) -> Result<AssistantStartInfo, String> {
    let label = webview.label().to_string();
    let background = background == Some(true);
    let start = {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        // Before the start is numbered: a refused one must not overtake a start the operator made.
        if background && !inner.free_for_background(&label, chat_runs(&app)) {
            return Err(NOT_FREE.into());
        }
        let start = app.state::<AppState>().begin_start(CHANNEL);
        inner.note_start(&label, start);
        if background {
            // Taken in the same step as the check: of two views that attach on their own, one does.
            inner.attach(&label, start);
        }
        start
    };
    tauri::async_runtime::spawn_blocking(move || {
        let chat = app.state::<AssistantChat>();
        // The owner is set before a launch so the first lines already reach it.
        let (attached, tell) = {
            let mut inner = chat.inner.lock().unwrap();
            let attached = inner.attach(&label, start);
            let tell = matches!(&attached, Attach::Superseded { owner } if inner.tells_superseded(&label, start, owner));
            (attached, tell)
        };
        match attached {
            Attach::Owner { previous: Some(previous) } => {
                let _ = app.emit_to(previous.as_str(), DETACHED_EVENT, serde_json::json!({ "owner": label }));
            }
            Attach::Owner { previous: None } => {}
            Attach::Superseded { owner } => {
                if tell {
                    let _ = app.emit_to(label.as_str(), DETACHED_EVENT, serde_json::json!({ "owner": owner }));
                }
                return Err(START_OVERTAKEN.to_string());
            }
        }
        let launched = app.state::<AppState>().start_or_attach(CHANNEL, start, || launch_with(&chat.inner, || launch_assistant(&app, background)))?;
        let mut inner = chat.inner.lock().unwrap();
        let answer = match launched {
            // `launch_with` moved the chat to the new process's generation before it was registered.
            Some((info, via_service)) => {
                inner.via_service = via_service;
                inner.info = Some(info.clone());
                start_answer(info, false, Vec::new())
            }
            None => {
                let info = inner.info.clone().ok_or("The assistant chat is still starting. Try again.")?;
                start_answer(info, true, inner.handover())
            }
        };
        let change = inner.attention_change();
        drop(inner);
        emit_attention(&app, change);
        Ok(answer)
    })
    .await
    .map_err(|e| format!("The assistant chat could not start: {e}"))?
}

const NOT_OWNER: &str = "The assistant chat is open in another view; open it here again to continue.";

/// Queue a message for the assistant chat's keryx. Sync, for send order (see `bridge::acp_send`).
#[tauri::command]
pub fn assistant_acp_send(app: AppHandle, webview: Webview, chat: State<'_, AssistantChat>, state: State<'_, AppState>, message: String) -> Result<(), String> {
    let change = {
        let mut inner = chat.inner.lock().unwrap();
        if inner.owner.as_deref() != Some(webview.label()) {
            return Err(NOT_OWNER.into());
        }
        let proc = state.session(CHANNEL).ok_or("The assistant chat is not running.")?;
        proc.send_line(&message)?;
        inner.note_client_line(&message);
        inner.attention_change()
    };
    emit_attention(&app, change);
    Ok(())
}

/// Stop the assistant chat's keryx (the owner's Stop or restart).
#[tauri::command]
pub async fn assistant_acp_stop(app: AppHandle, webview: Webview) -> Result<(), String> {
    let change = {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        if inner.owner.as_deref().is_some_and(|owner| owner != webview.label()) {
            return Err(NOT_OWNER.into());
        }
        inner.ended();
        inner.attention_change()
    };
    emit_attention(&app, change);
    let through = app.state::<AppState>().begin_stop(CHANNEL);
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().stop_session(CHANNEL, through))
        .await
        .map_err(|e| format!("The assistant chat could not stop: {e}"))
}

/// The chat's attention state now (a view that just mounted; [`ATTENTION_EVENT`] says each change).
#[tauri::command]
pub fn assistant_attention(chat: State<'_, AssistantChat>) -> Attention {
    chat.inner.lock().unwrap().attention_now()
}

/// The owner hands `_keryx/assistant/send_to_project` request `request_id` to the host, which opens or brings
/// forward the project, waits for its session to take the text, and answers keryx itself. True when this call
/// ran the send; false when the request is answered elsewhere (a replay of it): the caller answers nothing.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn assistant_send_to_project(
    app: AppHandle,
    webview: Webview,
    project: String,
    text: String,
    new_session: Option<bool>,
    mode: Option<String>,
    model: Option<String>,
    set_model: Option<bool>,
    target_session: Option<String>,
    ask: Option<bool>,
    question: Option<String>,
    stop: Option<bool>,
    work_origin: Option<String>,
    request_id: Value,
) -> Result<bool, String> {
    let key = request_id.to_string();
    let claimed = {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        if inner.owner.as_deref() != Some(webview.label()) {
            return Err(NOT_OWNER.into());
        }
        inner.claim_send(&key, request_id)
    };
    let Some(generation) = claimed else { return Ok(false) };
    let (ask, stop) = (ask.unwrap_or(false), stop.unwrap_or(false));
    let answer = if ask || stop {
        control_claimed(&app, &key, project, text, ask, question, stop, target_session, work_origin).await
    } else {
        let (switch, only) = if set_model.unwrap_or(false) { (Some(target_session), None) } else { (None, target_session) };
        send_claimed(&app, webview, &key, project, text, new_session.unwrap_or(false), mode, model, switch, only, work_origin).await
    };
    answer_keryx(&app, &key, generation, &answer).await;
    Ok(true)
}

/// The project view `opened` names, once the open sends its result, or why the send is refused: the open failed, ended
/// without a word, or did not finish within `timeout` (review r1 F-034). Nothing is queued in any refused case, so
/// nothing was sent.
pub(crate) fn opened_within(project: &str, opened: &Receiver<Result<String, String>>, timeout: Duration) -> Result<String, SendOutcome> {
    match opened.recv_timeout(timeout) {
        Ok(Ok(label)) => Ok(label),
        Ok(Err(error)) => Err(SendOutcome::refused(format!("open-failed: {project} could not be opened: {error}"))),
        Err(RecvTimeoutError::Timeout) => Err(SendOutcome::refused(format!(
            "open-failed: {project} did not open within {} s; nothing was sent",
            timeout.as_secs()
        ))),
        Err(RecvTimeoutError::Disconnected) => Err(SendOutcome::refused(format!("open-failed: {project} could not be opened; nothing was sent"))),
    }
}

/// Opens or brings forward `project` the way a rail switch does, waiting at most [`OPEN_TIMEOUT`] for it. An open that
/// takes longer goes on by itself; the send is refused and queues nothing.
async fn open_project(app: &AppHandle, webview: Webview, project: &str) -> Result<String, SendOutcome> {
    let (done, opened) = mpsc::sync_channel(1);
    let opening = app.clone();
    let path = project.to_string();
    tauri::async_runtime::spawn(async move {
        // A send that stopped waiting dropped the receiver: the open's result has no one to go to.
        let _ = done.send(crate::projects::show_project_for_assistant(opening, webview, path).await);
    });
    let project = project.to_string();
    tauri::async_runtime::spawn_blocking(move || opened_within(&project, &opened, OPEN_TIMEOUT))
        .await
        .unwrap_or_else(|error| Err(SendOutcome::refused(format!("open-failed: the wait for the project ended: {error}"))))
}

#[allow(clippy::too_many_arguments)]
async fn send_claimed(
    app: &AppHandle,
    webview: Webview,
    key: &str,
    project: String,
    text: String,
    new_session: bool,
    mode: Option<String>,
    model: Option<String>,
    switch: Option<Option<String>>,
    only: Option<String>,
    work_origin: Option<String>,
) -> SendAnswer {
    let only = match check_target(only.as_deref(), new_session) {
        Ok(only) => only,
        Err(refused) => return SendAnswer::Outcome(refused),
    };
    // A model switch carries no text: its session and model are checked instead.
    let switching = match &switch {
        Some(session) => match check_switch(&project, session.as_deref(), model.as_deref()) {
            Ok(checked) => Some(checked),
            Err(refused) => return SendAnswer::Outcome(refused),
        },
        None => {
            if let Err(refused) = check_send(&project, &text) {
                return SendAnswer::Outcome(refused);
            }
            None
        }
    };
    let target = match open_project(app, webview, &project).await {
        Ok(label) => label,
        Err(refused) => return SendAnswer::Outcome(refused),
    };
    let queued = {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        let queued = inner.queue_send(key, &target, text, new_session && switching.is_none());
        if let Ok((id, _)) = &queued {
            match switching {
                Some((session, model)) => inner.set_delivery_switch(&target, *id, session, model),
                None => {
                    inner.set_delivery_mode(&target, *id, mode, model);
                    inner.set_delivery_target(&target, *id, only);
                    inner.set_delivery_origin(&target, *id, work_origin);
                }
            }
        }
        queued
    };
    let (id, waiter) = match queued {
        Ok(queued) => queued,
        Err(refused) => return SendAnswer::Outcome(refused),
    };
    let _ = app.emit_to(target.as_str(), DELIVERY_EVENT, ());
    let waiting = app.clone();
    let waited = tauri::async_runtime::spawn_blocking(move || {
        await_report(&waiting.state::<AssistantChat>().inner, &target, id, waiter, DELIVERY_TIMEOUT, TAKEN_REPORT_TIMEOUT)
    })
    .await
    .unwrap_or(Err(RecvTimeoutError::Disconnected));
    outcome_of(waited, DELIVERY_TIMEOUT)
}

/// An ask or a stop: only a project a view already shows is reached, and nothing is opened or brought forward for it
/// (the operator's screen does not change). The view answers from its session and the host passes that on.
#[allow(clippy::too_many_arguments)]
async fn control_claimed(
    app: &AppHandle,
    key: &str,
    project: String,
    text: String,
    ask: bool,
    question: Option<String>,
    stop: bool,
    target_session: Option<String>,
    work_origin: Option<String>,
) -> SendAnswer {
    let control = match check_control(&project, ask, question.as_deref(), stop, target_session.as_deref()) {
        Ok(control) => control,
        Err(refused) => return SendAnswer::Outcome(refused),
    };
    let nothing = if ask { "nothing was asked" } else { "nothing was stopped" };
    let Some(target) = crate::projects::open_view_for_assistant(app, &project) else {
        return SendAnswer::Outcome(SendOutcome::refused(format!(
            "not-open: {project} is not open in Keryx Desktop, so no session of it runs; {nothing}"
        )));
    };
    let text = if stop { text } else { String::new() };
    let queued = {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        let queued = inner.queue_send(key, &target, text, false);
        if let Ok((id, _)) = &queued {
            inner.set_delivery_control(&target, *id, &control);
            inner.set_delivery_origin(&target, *id, work_origin);
        }
        queued
    };
    let (id, waiter) = match queued {
        Ok(queued) => queued,
        Err(refused) => return SendAnswer::Outcome(refused),
    };
    let _ = app.emit_to(target.as_str(), DELIVERY_EVENT, ());
    let waiting = app.clone();
    let waited = tauri::async_runtime::spawn_blocking(move || {
        await_report(&waiting.state::<AssistantChat>().inner, &target, id, waiter, DELIVERY_TIMEOUT, TAKEN_REPORT_TIMEOUT)
    })
    .await
    .unwrap_or(Err(RecvTimeoutError::Disconnected));
    outcome_of(waited, DELIVERY_TIMEOUT)
}

/// Write keryx's answer to the claimed request `key`, unless the process it came from no longer runs.
async fn answer_keryx(app: &AppHandle, key: &str, generation: u64, answer: &SendAnswer) {
    let target = app.state::<AssistantChat>().inner.lock().unwrap().answer_to(key, generation, || app.state::<AppState>().session(CHANNEL));
    let Some((id, proc)) = target else { return };
    let line = answer.line(&id);
    let _ = tauri::async_runtime::spawn_blocking(move || proc.send_response(line)).await;
}

/// The oldest delivery waiting for the calling project view, now taken by it (it stays until reported). A take from a
/// new page of the view (it reloaded) also answers the replies its old page was watching for: they will not come.
#[tauri::command]
pub fn assistant_take_delivery(app: AppHandle, webview: Webview, chat: State<'_, AssistantChat>, mount: Option<String>) -> Option<DeliveryRequest> {
    let mount = mount.unwrap_or_default();
    let (taken, notices) = {
        let mut inner = chat.inner.lock().unwrap();
        let notices = inner.abandon_replies(webview.label(), Some(&mount));
        (inner.take_delivery(webview.label(), &mount), notices)
    };
    send_reply_notices(&app, notices);
    taken
}

/// The calling project view's report on the turn delivery `id` started: how it ended (`answered`, `failed`,
/// `cancelled`, `closed`) and the session's final message. Written to keryx once as `_keryx/assistant/project_reply`;
/// false when no reply is awaited for it from this view, or the process that asked no longer runs.
#[tauri::command]
pub fn assistant_project_reply(
    app: AppHandle,
    webview: Webview,
    id: u64,
    session_id: String,
    status: String,
    text: Option<String>,
    reason: Option<String>,
) -> bool {
    if !matches!(status.as_str(), "answered" | "failed" | "cancelled" | "closed") {
        return false;
    }
    let notice = app.state::<AssistantChat>().inner.lock().unwrap().take_reply(webview.label(), id, &session_id, &status, text.as_deref(), reason.as_deref());
    notice.is_some_and(|notice| send_reply_notices(&app, vec![notice]) > 0)
}

/// Whether delivery `id`, which the calling view took, is still wanted: false once the chat that asked for it ended.
#[tauri::command]
pub fn assistant_delivery_wanted(webview: Webview, chat: State<'_, AssistantChat>, id: u64) -> bool {
    chat.inner.lock().unwrap().delivery_wanted(webview.label(), id)
}

/// The calling project view's result for delivery `id`: the session that took the text (`queued`: into its queue,
/// behind the running turn; `paused`: that queue is paused; `model`: the model a new session runs on), or why it could
/// not.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn assistant_delivery_result(
    webview: Webview,
    chat: State<'_, AssistantChat>,
    id: u64,
    session_id: Option<String>,
    queued: Option<bool>,
    paused: Option<bool>,
    model: Option<ModelOutcome>,
    ask: Option<Value>,
    stop: Option<Value>,
    sent: Option<bool>,
    send_reason: Option<String>,
    error: Option<String>,
) -> bool {
    let mut inner = chat.inner.lock().unwrap();
    let control = inner.delivery_control(webview.label(), id);
    let report = match (session_id, error) {
        (Some(session_id), None) if !session_id.is_empty() && control.is_some() => controlled_report(
            control == Some(true),
            session_id,
            queued.unwrap_or(false),
            paused.unwrap_or(false),
            control_fields(ask, stop, sent, send_reason),
        ),
        (Some(session_id), None) if !session_id.is_empty() => DeliveryReport::Delivered {
            session_id,
            queued: queued.unwrap_or(false),
            paused: paused.unwrap_or(false),
            model: model_outcome(model),
        },
        (_, Some(reason)) if !reason.is_empty() => DeliveryReport::Failed { reason },
        _ => DeliveryReport::Failed { reason: "not-ready: the project's session gave no answer; nothing was sent".into() },
    };
    inner.finish_delivery(webview.label(), id, report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The page (mount) of a project view that takes deliveries in these tests.
    const PAGE: &str = "page-1";

    /// The result keryx gets, for a wait that produced one.
    fn outcome(waited: Result<DeliveryReport, RecvTimeoutError>, timeout: Duration) -> SendOutcome {
        match outcome_of(waited, timeout) {
            SendAnswer::Outcome(outcome) => outcome,
            unknown => panic!("expected a result, got {unknown:?}"),
        }
    }

    fn send_line(id: Value, text: &str) -> String {
        json!({"jsonrpc":"2.0","id":id,"method":SEND_TO_PROJECT_METHOD,"params":{"sessionId":"chat","project":"/p","text":text}}).to_string()
    }

    fn permission_line(id: Value) -> String {
        json!({"jsonrpc":"2.0","id":id,"method":"session/request_permission","params":{}}).to_string()
    }

    #[test]
    fn assistant_channel_is_no_view_label() {
        // Views are `project-N`, host windows `main`/`window-N`: none can take the channel's key.
        assert!(!CHANNEL.starts_with("project-") && CHANNEL != crate::projects::MAIN_WINDOW && !CHANNEL.starts_with("window-"));
    }

    // The launch spec moved here from `bridge` with these tests unchanged (review r1 F-049).
    #[cfg(unix)]
    #[test]
    fn assistant_launch_runs_the_bundled_keryx_with_the_assistant_profile_in_its_workspace() {
        let app_dir = tempfile::tempdir().unwrap();
        let bundled = app_dir.path().join(locator::SIDECAR_NAME);
        std::fs::write(&bundled, "#!/bin/sh\n").unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        // A keryx on PATH (a project's) is never chosen.
        let path_dir = tempfile::tempdir().unwrap();
        let env: HashMap<String, String> = [
            ("HOME".to_string(), "/home/op".to_string()),
            ("PATH".to_string(), path_dir.path().display().to_string()),
        ]
        .into();
        let launch = assistant_launch(Some(app_dir.path()), &env).unwrap();
        assert_eq!(launch.program, bundled);
        assert_eq!(launch.args, vec!["acp", "--profile", "assistant"]);
        assert_eq!(launch.workspace, Path::new("/home/op/.keryx/assistant"));
        let path: Vec<PathBuf> = std::env::split_paths(&launch.env["PATH"]).collect();
        assert_eq!(path[0], app_dir.path(), "the bundled directory comes first on PATH");
        assert_eq!(path[1], path_dir.path());

        let with_home: HashMap<String, String> = [("HOME".into(), "/home/op".into()), ("KERYX_HOME".into(), "/data/k".into())].into();
        assert_eq!(assistant_launch(Some(app_dir.path()), &with_home).unwrap().workspace, Path::new("/data/k/.keryx/assistant"));
    }

    #[cfg(unix)]
    #[test]
    fn assistant_chat_attaches_to_the_service_only_with_the_flag_and_a_listening_service() {
        let home: HashMap<String, String> = [("HOME".to_string(), "/home/op".to_string())].into();
        let socket = Path::new("/home/op/.local/share/keryx/assistant/service.sock");
        let acp = vec!["acp", "--profile", "assistant"];
        let attach = vec!["assistant", "attach"];
        // Nothing set: the service is on by default (no config.json under /home/op), so a listening service is attached to.
        assert_eq!(assistant_args(&home, |p| p == socket), attach);
        // The flag off: the app runs the chat itself, whatever is listening.
        let mut off = home.clone();
        off.insert("KERYX_ASSISTANT_SERVICE".into(), "0".into());
        assert_eq!(assistant_args(&off, |_| true), acp);
        let mut on = home.clone();
        on.insert("KERYX_ASSISTANT_SERVICE".into(), "1".into());
        assert_eq!(assistant_service_socket(&on).as_deref(), Some(socket));
        assert_eq!(assistant_args(&on, |p| p == socket), attach);
        // The flag on but no service running: the old spawn.
        assert_eq!(assistant_args(&on, |_| false), acp);
        // Only `1` and `0` decide; anything else leaves it to the setting, which is on by default.
        let mut other = home.clone();
        other.insert("KERYX_ASSISTANT_SERVICE".into(), "true".into());
        assert_eq!(assistant_args(&other, |p| p == socket), attach);
        // XDG_DATA_HOME places keryx's directory, as keryx's own `keryxConfigDir` does.
        on.insert("XDG_DATA_HOME".into(), "/data/xdg".into());
        assert_eq!(assistant_service_socket(&on).as_deref(), Some(Path::new("/data/xdg/keryx/assistant/service.sock")));
    }

    #[test]
    fn assistant_background_start_takes_the_chat_from_no_view_and_leaves_the_apps_own_chat_alone() {
        let mut inner = ChatInner::default();
        assert!(inner.free_for_background("a", false));
        // The app's own chat runs: nothing attaches by itself, also after its view left it.
        inner.attach("a", 1);
        inner.release("a");
        assert_eq!(inner.owner.as_deref(), Some("a"));
        assert!(!inner.free_for_background("a", true));
        inner.view_closed("a");
        assert!(!inner.free_for_background("b", true));
        // Attached to the service: the view that has the chat keeps it until it leaves or closes.
        inner.via_service = true;
        inner.attach("a", 2);
        assert!(inner.free_for_background("a", true));
        assert!(!inner.free_for_background("b", true));
        assert!(!inner.free_for_background("b", false), "the view whose attachment ended comes back itself");
        inner.release("b");
        assert!(!inner.free_for_background("b", true), "only the view that has it can leave it");
        inner.release("a");
        assert!(inner.free_for_background("b", true));
        inner.attach("b", 3);
        inner.view_closed("b");
        assert!(inner.free_for_background("a", true));
    }

    /// Between the numbering of an operator's start in one view and its worker's attach, no other view attaches by itself:
    /// its newer number would take the chat from the view the operator just opened.
    #[test]
    fn assistant_background_start_does_not_overtake_a_view_the_operator_is_opening() {
        let mut inner = ChatInner::default();
        inner.note_start("b", 1);
        assert!(!inner.free_for_background("a", false));
        assert!(inner.free_for_background("b", false), "its own start does not hold the view back");
        inner.attach("b", 1);
        inner.via_service = true;
        inner.release("b");
        assert!(inner.free_for_background("a", true));
        // The window that was opening it closed first.
        inner.note_start("b", 2);
        assert!(!inner.free_for_background("a", true));
        inner.view_closed("b");
        assert!(inner.free_for_background("a", true));
        // A late older start, after the newer one's view left, does not make that newer one look under way for ever.
        inner.note_start("c", 3);
        inner.note_start("d", 4);
        inner.attach("d", 4);
        inner.release("d");
        inner.attach("c", 3);
        inner.release("c");
        assert!(inner.free_for_background("a", true));
    }

    #[cfg(unix)]
    #[test]
    fn assistant_service_listens_only_with_the_switch_on_and_a_live_socket() {
        // A short path: a Unix socket's is limited to about 100 bytes.
        let data = tempfile::Builder::new().prefix("kx").tempdir_in("/tmp").unwrap();
        let assistant = data.path().join("keryx").join("assistant");
        std::fs::create_dir_all(&assistant).unwrap();
        let mut env: HashMap<String, String> = [("XDG_DATA_HOME".to_string(), data.path().display().to_string())].into();
        assert!(!service_listens(&env), "no socket");
        let listener = std::os::unix::net::UnixListener::bind(assistant.join("service.sock")).unwrap();
        assert!(service_listens(&env));
        env.insert("KERYX_ASSISTANT_SERVICE".into(), "0".into());
        assert!(!service_listens(&env), "the switch is off");
        env.remove("KERYX_ASSISTANT_SERVICE");
        drop(listener);
        assert!(assistant.join("service.sock").exists());
        assert!(!service_listens(&env), "a socket nobody listens on");
    }

    #[cfg(unix)]
    #[test]
    fn assistant_service_switch_is_read_from_the_settings_and_the_environment_wins() {
        let data = tempfile::tempdir().unwrap();
        let assistant = data.path().join("keryx").join("assistant");
        std::fs::create_dir_all(&assistant).unwrap();
        let mut env: HashMap<String, String> = [("XDG_DATA_HOME".to_string(), data.path().display().to_string())].into();
        let config = |text: &str| std::fs::write(assistant.join("config.json"), text).unwrap();
        let socket = Some(assistant.join("service.sock"));
        // keryx's default is on: no file gives the same answer keryx's daemon acts on.
        assert_eq!(assistant_service_socket(&env), socket, "no config.json");
        config(r#"{"switches":{"service":true}}"#);
        assert_eq!(assistant_service_socket(&env), socket);
        env.insert("KERYX_ASSISTANT_SERVICE".into(), "0".into());
        assert_eq!(assistant_service_socket(&env), None);
        env.remove("KERYX_ASSISTANT_SERVICE");
        config(r#"{"switches":{"service":false}}"#);
        assert_eq!(assistant_service_socket(&env), None, "a stored false is off");
        // A missing block or key, a value that is not a boolean and a file keryx cannot read all leave keryx on its default.
        for on in [r#"{"switches":{}}"#, r#"{"tiers":{}}"#, r#"{"switches":{"addressBook":false}}"#, r#"{"switches":{"service":"on"}}"#, "{"] {
            config(on);
            assert_eq!(assistant_service_socket(&env), socket, "{on}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn assistant_launch_attaches_through_the_bundled_keryx_while_the_service_listens() {
        let app_dir = tempfile::tempdir().unwrap();
        let bundled = app_dir.path().join(locator::SIDECAR_NAME);
        std::fs::write(&bundled, "#!/bin/sh\n").unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let data = tempfile::tempdir().unwrap();
        let assistant = data.path().join("keryx").join("assistant");
        std::fs::create_dir_all(&assistant).unwrap();
        std::fs::write(assistant.join("service.sock"), "").unwrap();
        let env: HashMap<String, String> = [
            ("HOME".to_string(), "/home/op".to_string()),
            ("XDG_DATA_HOME".to_string(), data.path().display().to_string()),
            ("KERYX_ASSISTANT_SERVICE".to_string(), "1".to_string()),
        ]
        .into();
        let launch = assistant_launch(Some(app_dir.path()), &env).unwrap();
        assert_eq!(launch.program, bundled);
        assert_eq!(launch.args, vec!["assistant", "attach"]);
        assert_eq!(launch.workspace, Path::new("/home/op/.keryx/assistant"));
    }

    #[cfg(unix)]
    #[test]
    fn assistant_launch_refuses_without_a_bundled_keryx_or_a_home() {
        let empty = tempfile::tempdir().unwrap();
        let env: HashMap<String, String> = [("HOME".to_string(), "/home/op".to_string())].into();
        assert!(assistant_launch(Some(empty.path()), &env).unwrap_err().contains("bundled"));
        assert!(assistant_launch(None, &env).unwrap_err().contains("bundled"));
    }

    #[test]
    fn assistant_pending_requests_are_kept_until_answered_or_withdrawn() {
        let mut inner = ChatInner::default();
        let permission = permission_line(json!(7));
        let send = send_line(json!("s1"), "hi");
        inner.note_agent_line(&permission);
        inner.note_agent_line(&send);
        // Notifications and responses to the client's own requests are not requests.
        inner.note_agent_line(&json!({"jsonrpc":"2.0","method":"session/update","params":{"id":3}}).to_string());
        inner.note_agent_line(&json!({"jsonrpc":"2.0","id":1,"result":{}}).to_string());
        assert_eq!(inner.handover(), vec![permission.clone(), send.clone()]);

        // The client's own request with the same id is not an answer.
        inner.note_client_line(&json!({"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{}}).to_string());
        assert_eq!(inner.handover().len(), 2);
        inner.note_client_line(&json!({"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"cancelled"}}}).to_string());
        assert_eq!(inner.handover(), vec![send.clone()]);
        inner.note_agent_line(&json!({"jsonrpc":"2.0","method":"$/cancel_request","params":{"requestId":"s1"}}).to_string());
        assert!(inner.handover().is_empty());
    }

    #[test]
    fn assistant_pending_requests_are_bounded() {
        let mut pending = PendingRequests::default();
        for id in 0..(MAX_PENDING_REQUESTS + 5) {
            pending.note_agent_line(&json!({"jsonrpc":"2.0","id":id,"method":"x","params":{}}).to_string());
        }
        let all = pending.snapshot_without(|_| false);
        assert_eq!(all.len(), MAX_PENDING_REQUESTS);
        assert!(all[0].contains("\"id\":5"), "the oldest are dropped first");
    }

    #[test]
    fn assistant_ownership_moves_to_the_last_view_and_closing_the_owner_releases_it() {
        let mut inner = ChatInner::default();
        assert_eq!(inner.attach("project-1", 1), Attach::Owner { previous: None });
        assert_eq!(inner.attach("project-1", 2), Attach::Owner { previous: None }, "re-attaching the owner detaches nobody");
        assert_eq!(inner.attach("project-2", 3), Attach::Owner { previous: Some("project-1".into()) });
        inner.view_closed("project-1");
        assert_eq!(inner.owner.as_deref(), Some("project-2"));
        inner.view_closed("project-2");
        assert_eq!(inner.owner, None);
    }

    #[test]
    fn assistant_delivery_carries_the_chats_mode_and_only_a_known_one() {
        let mut inner = ChatInner::default();
        let (id, _waiter) = inner.queue_delivery("project-3", "update keryx".into(), true).unwrap();
        inner.set_delivery_mode("project-3", id, Some("trust".into()), None);
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert_eq!(taken.mode.as_deref(), Some("trust"));
        assert_eq!(serde_json::to_value(&taken).unwrap()["mode"], "trust");
        let (other, _w) = inner.queue_delivery("project-5", "x".into(), true).unwrap();
        inner.set_delivery_mode("project-5", other, Some("root".into()), None);
        let unknown = inner.take_delivery("project-5", PAGE).unwrap();
        assert_eq!(unknown.mode, None, "an unknown mode is dropped, never passed on");
        assert!(serde_json::to_value(&unknown).unwrap().get("mode").is_none(), "an absent mode is left out of the JSON");
    }

    #[test]
    fn a_model_switch_is_a_delivery_with_no_text_that_names_its_session_and_model() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", String::new(), false).unwrap();
        inner.set_delivery_switch("project-3", id, "s-7".into(), "openai-codex/gpt-6.1-terra".into());
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert_eq!(
            serde_json::to_value(&taken).unwrap(),
            json!({ "id": id, "text": "", "newSession": false, "model": "openai-codex/gpt-6.1-terra", "setModel": true, "targetSession": "s-7" })
        );
        let kept = ModelOutcome { value: "openai-codex/gpt-6.1-terra".into(), applied: false, reason: Some("the session is running a turn".into()) };
        let report = DeliveryReport::Delivered { session_id: "s-7".into(), queued: false, paused: false, model: model_outcome(Some(kept)) };
        assert!(inner.finish_delivery("project-3", id, report));
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(
            serde_json::to_value(&outcome).unwrap(),
            json!({ "opened": true, "sessionId": "s-7", "model": { "value": "openai-codex/gpt-6.1-terra", "applied": false, "reason": "the session is running a turn" } })
        );
        // A plain send leaves both fields out of the JSON.
        let (plain_id, _w) = inner.queue_delivery("project-4", "hi".into(), false).unwrap();
        let plain = serde_json::to_value(inner.take_delivery("project-4", PAGE).unwrap()).unwrap();
        assert_eq!(plain["id"], plain_id);
        assert!(plain.get("setModel").is_none() && plain.get("targetSession").is_none());
    }

    #[test]
    fn a_text_for_one_session_names_it_to_the_view_and_a_malformed_id_is_refused_never_dropped() {
        assert_eq!(check_target(None, true), Ok(None));
        assert_eq!(check_target(Some(" s-1 "), false), Ok(Some("s-1".to_string())));
        assert!(check_target(Some("s\n1"), false).is_err());
        assert!(check_target(Some(""), false).is_err());
        assert!(check_target(Some("s-1"), true).is_err());
        let mut inner = ChatInner::default();
        let (id, _w) = inner.queue_delivery("project-3", "Continue.".into(), false).unwrap();
        inner.set_delivery_target("project-3", id, Some("s-1".into()));
        assert_eq!(
            serde_json::to_value(inner.take_delivery("project-3", PAGE).unwrap()).unwrap(),
            json!({ "id": id, "text": "Continue.", "newSession": false, "targetSession": "s-1" })
        );
    }

    #[test]
    fn a_model_switch_needs_an_absolute_folder_a_plain_session_id_and_a_plain_model() {
        let dir = std::env::temp_dir();
        let folder = dir.to_str().unwrap();
        assert_eq!(check_switch(folder, Some(" s-1 "), Some("a/b")), Ok(("s-1".to_string(), "a/b".to_string())));
        assert!(check_switch("relative/path", Some("s-1"), Some("a/b")).is_err());
        assert!(check_switch(folder, None, Some("a/b")).is_err());
        assert!(check_switch(folder, Some("s\n1"), Some("a/b")).is_err());
        assert!(check_switch(folder, Some("s-1"), None).is_err());
        assert!(check_switch(folder, Some("s-1"), Some(&"m".repeat(201))).is_err());
        let missing = dir.join("keryx-no-such-folder-for-a-switch");
        assert!(check_switch(missing.to_str().unwrap(), Some("s-1"), Some("a/b")).is_err());
    }

    #[test]
    fn assistant_delivery_carries_the_chats_model_for_a_new_session_only_and_reports_how_it_went() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "update keryx".into(), true).unwrap();
        inner.set_delivery_mode("project-3", id, None, Some(" openai-codex/gpt-6.1-terra ".into()));
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert_eq!(taken.model.as_deref(), Some("openai-codex/gpt-6.1-terra"));
        assert_eq!(serde_json::to_value(&taken).unwrap()["model"], "openai-codex/gpt-6.1-terra");
        let refused = ModelOutcome { value: "openai-codex/gpt-6.1-terra".into(), applied: false, reason: Some("not connected\u{1b}[31m".into()) };
        let report = DeliveryReport::Delivered { session_id: "s-1".into(), queued: false, paused: false, model: model_outcome(Some(refused)) };
        assert!(inner.finish_delivery("project-3", id, report));
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(
            serde_json::to_value(&outcome).unwrap(),
            json!({ "opened": true, "sessionId": "s-1", "model": { "value": "openai-codex/gpt-6.1-terra", "applied": false, "reason": "not connected[31m" } })
        );

        let (shown, _w) = inner.queue_delivery("project-5", "x".into(), false).unwrap();
        inner.set_delivery_mode("project-5", shown, None, Some("a/b".into()));
        assert_eq!(inner.take_delivery("project-5", PAGE).unwrap().model, None, "the shown session keeps its own model");
        let (bad, _w2) = inner.queue_delivery("project-6", "x".into(), true).unwrap();
        inner.set_delivery_mode("project-6", bad, None, Some("a\nb".into()));
        let untaken = inner.take_delivery("project-6", PAGE).unwrap();
        assert_eq!(untaken.model, None, "a malformed model is dropped, never passed on");
        assert!(serde_json::to_value(&untaken).unwrap().get("model").is_none());
        assert_eq!(model_outcome(Some(ModelOutcome { value: "x".repeat(201), applied: true, reason: None })), None);
        assert_eq!(
            model_outcome(Some(ModelOutcome { value: "a/b".into(), applied: true, reason: Some("ignored".into()) })),
            Some(ModelOutcome { value: "a/b".into(), applied: true, reason: None })
        );
    }

    #[test]
    fn assistant_delivery_is_taken_by_its_view_and_answered_once() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "run the tests".into(), true).unwrap();
        assert_eq!(inner.take_delivery("project-4", PAGE), None, "another view gets nothing");
        assert_eq!(
            inner.take_delivery("project-3", PAGE),
            Some(DeliveryRequest { id, text: "run the tests".into(), new_session: true, mode: None, model: None, set_model: false, target_session: None, ask: false, question: None, stop: false, work_origin: None })
        );
        let sent = || DeliveryReport::Delivered { session_id: "s-9".into(), queued: false, paused: false, model: None };
        assert!(!inner.finish_delivery("project-3", id + 1, sent()));
        assert!(inner.finish_delivery("project-3", id, sent()));
        assert!(!inner.finish_delivery("project-3", id, sent()), "answered once");
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(outcome, SendOutcome { opened: true, session_id: Some("s-9".into()), queued: None, paused: None, model: None, reason: None, control: None });
        assert_eq!(serde_json::to_value(&outcome).unwrap(), json!({ "opened": true, "sessionId": "s-9" }));
    }

    #[test]
    fn a_delivery_says_where_its_work_began_in_one_of_keryx_words_or_not_at_all() {
        let mut inner = ChatInner::default();
        let words = WORK_ORIGINS.map(|word| (Some(word), Some(word)));
        assert!(words.contains(&(Some("assistant"), Some("assistant"))), "the owner's own Telegram message");
        for (said, kept) in words.into_iter().chain([(Some("desktop"), None), (Some(""), None), (None, None)]) {
            let (id, _waiter) = inner.queue_delivery("project-3", "run the tests".into(), false).unwrap();
            inner.set_delivery_origin("project-3", id, said.map(str::to_owned));
            let taken = inner.take_delivery("project-3", PAGE).unwrap();
            assert_eq!(serde_json::to_value(&taken).unwrap().get("workOrigin").and_then(Value::as_str), kept);
            // What the view has already is not rewritten.
            inner.set_delivery_origin("project-3", id, Some("session".into()));
            assert_eq!(inner.deliveries["project-3"].back().unwrap().request.work_origin.as_deref(), kept);
            assert!(inner.finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s".into(), queued: false, paused: false, model: None }));
        }
    }

    #[test]
    fn assistant_text_queued_behind_a_running_turn_is_answered_at_once_and_only_once() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "after the turn".into(), false).unwrap();
        assert!(inner.finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s-1".into(), queued: true, paused: false, model: None }));
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&outcome).unwrap(), json!({ "opened": true, "sessionId": "s-1", "queued": true }));
        // The text now waits in the view's own queue: closing the view drops it and says nothing more.
        assert_eq!(inner.take_delivery("project-3", PAGE), None, "the view does not take it again");
        inner.view_closed("project-3");
        assert!(waiter.try_recv().is_err(), "no second answer");
    }

    #[test]
    fn assistant_texts_for_one_view_wait_in_line_oldest_first() {
        let mut inner = ChatInner::default();
        let (first, first_waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        let (second, second_waiter) = inner.queue_delivery("project-3", "b".into(), false).unwrap();
        assert_eq!(inner.take_delivery("project-3", PAGE).map(|d| d.id), Some(first));
        assert!(!inner.finish_delivery("project-3", second, DeliveryReport::Failed { reason: "x".into() }), "only the oldest is answered");
        assert!(inner.finish_delivery("project-3", first, DeliveryReport::Delivered { session_id: "s".into(), queued: false, paused: false, model: None }));
        assert!(first_waiter.try_recv().is_ok());
        // A timed-out text the view never took leaves the line; the view never takes it.
        assert!(!inner.expire_delivery("project-3", second));
        assert_eq!(inner.take_delivery("project-3", PAGE), None);
        assert!(second_waiter.try_recv().is_err());

        for n in 0..MAX_DELIVERIES_PER_VIEW {
            inner.queue_delivery("project-4", format!("t{n}"), false).unwrap();
        }
        let refused = inner.queue_delivery("project-4", "one too many".into(), false).unwrap_err();
        assert!(!refused.opened && refused.reason.unwrap().starts_with("queue-full:"));
        // Closing the view fails every text still waiting for it.
        let waiters: Vec<_> = (0..2).map(|_| inner.queue_delivery("project-5", "x".into(), false).unwrap().1).collect();
        inner.view_closed("project-5");
        for waiter in waiters {
            assert!(outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).reason.unwrap().starts_with("closed:"));
        }
    }

    #[test]
    fn assistant_send_errors_map_to_opened_false_with_a_reason() {
        let mut inner = ChatInner::default();
        // The view reports a failure.
        let (id, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        inner.finish_delivery("project-3", id, DeliveryReport::Failed { reason: "not-ready: no session".into() });
        let failed = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&failed).unwrap(), json!({ "opened": false, "reason": "not-ready: no session" }));

        // The view closes while the text waits.
        let (_, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        inner.view_closed("project-3");
        let closed = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert!(closed.reason.unwrap().starts_with("closed:"));

        // Nobody answers in time; the waiting delivery is dropped so the view never takes it.
        let (id, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        let timeout = outcome(waiter.recv_timeout(Duration::from_millis(1)), DELIVERY_TIMEOUT);
        assert!(!timeout.opened && timeout.reason.unwrap().starts_with("timeout:"));
        inner.drop_delivery("project-3", id);
        assert_eq!(inner.take_delivery("project-3", PAGE), None);

        // A dropped reply channel reads as closed.
        let (tx, rx) = mpsc::sync_channel::<DeliveryReport>(1);
        drop(tx);
        assert!(outcome(rx.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).reason.unwrap().starts_with("closed:"));
    }

    #[test]
    fn assistant_send_checks_the_project_path_and_text_before_opening_anything() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().display().to_string();
        assert!(check_send(&project, "hello").is_ok());
        let missing = dir.path().join("gone").display().to_string();
        assert!(check_send(&missing, "hello").unwrap_err().reason.unwrap().starts_with("path-missing:"));
        assert!(check_send("relative/path", "hello").unwrap_err().reason.unwrap().starts_with("invalid:"));
        assert!(check_send(&project, "  ").unwrap_err().reason.unwrap().starts_with("invalid:"));
        let huge = "x".repeat(MAX_SEND_TEXT_BYTES + 1);
        assert!(check_send(&project, &huge).unwrap_err().reason.unwrap().starts_with("invalid:"));
    }

    // ---- review round 1 (flow 541) regressions ----

    /// F-006/F-007/F-008/F-009: a takeover never delivers twice. The send the old owner is running is claimed: it is
    /// left out of what the new owner is handed, a replay of it (an older snapshot, or the attach window where the
    /// line also arrived live) runs nothing, and once answered it is never run again. The host answers keryx itself.
    #[test]
    fn assistant_send_to_project_is_claimed_so_a_takeover_never_delivers_twice() {
        let mut inner = ChatInner::default();
        inner.launched();
        inner.attach("project-1", 4);
        let permission = permission_line(json!(9));
        let send = send_line(json!("100"), "run the tests");
        inner.note_agent_line(&permission);
        inner.note_agent_line(&send);
        // The owner hands the request to the host, which queues one delivery.
        let key = json!("100").to_string();
        let generation = inner.claim_send(&key, json!("100")).expect("the first call claims it");
        let (_, waiter) = inner.queue_send(&key, "project-3", "run the tests".into(), false).unwrap();

        // Another view takes the chat: it is handed the approval, not the send the host is running.
        assert_eq!(inner.attach("project-2", 5), Attach::Owner { previous: Some("project-1".into()) });
        assert_eq!(inner.handover(), vec![permission.clone()]);
        // A replay of the send (a snapshot taken before the claim, or the same line seen live) runs nothing.
        assert_eq!(inner.claim_send(&key, json!("100")), None);
        assert_eq!(inner.deliveries.get("project-3").map(VecDeque::len), Some(1), "one delivery for one request");

        // The project's session takes it; the host answers keryx with the request's own id.
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert!(inner.finish_delivery("project-3", taken.id, DeliveryReport::Delivered { session_id: "p-9".into(), queued: false, paused: false, model: None }));
        let answer = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        let id = inner.finish_send(&key, generation).expect("the process it came from still runs");
        let line: Value = serde_json::from_str(&answer.line(&id)).unwrap();
        assert_eq!(line, json!({"jsonrpc":"2.0","id":"100","result":{"opened":true,"sessionId":"p-9"}}));
        assert_eq!(inner.finish_send(&key, generation), None, "answered once");
        // Answered: no longer handed over, and a stale replay still runs nothing.
        assert_eq!(inner.handover(), vec![permission]);
        assert_eq!(inner.claim_send(&key, json!("100")), None);
    }

    #[test]
    fn assistant_send_claimed_under_an_older_process_is_not_answered_to_a_new_one() {
        let mut inner = ChatInner::default();
        inner.launched();
        let key = json!(4).to_string();
        let old = inner.claim_send(&key, json!(4)).unwrap();
        inner.launched();
        // The new process may reuse the id: it is a new request, claimed and answered on its own.
        let new = inner.claim_send(&key, json!(4)).unwrap();
        assert_eq!(inner.finish_send(&key, old), None);
        assert_eq!(inner.finish_send(&key, new), Some(json!(4)));
    }

    /// F-018: the view's take claims the delivery. A taken text is not dropped as "nothing was sent" when the first
    /// wait runs out: the real report, even a late one, is the answer.
    #[test]
    fn assistant_taken_delivery_is_answered_from_the_real_report_after_the_first_wait() {
        let chat = Arc::new(Mutex::new(ChatInner::default()));
        let (id, waiter) = chat.lock().unwrap().queue_delivery("project-3", "run the tests".into(), true).unwrap();
        assert_eq!(chat.lock().unwrap().take_delivery("project-3", PAGE).map(|d| d.id), Some(id));
        assert_eq!(chat.lock().unwrap().take_delivery("project-3", PAGE), None, "a taken text is not handed out again");
        // The first wait running out leaves a taken text in line, so its report is still accepted.
        assert!(chat.lock().unwrap().expire_delivery("project-3", id));
        let waiting = Arc::clone(&chat);
        // The first wait runs out at once (the view's session/new of a new session takes longer than it).
        let sender = std::thread::spawn(move || await_report(&waiting, "project-3", id, waiter, Duration::ZERO, Duration::from_secs(5)));
        assert!(chat.lock().unwrap().finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s-2".into(), queued: false, paused: false, model: None }),
            "the late report is accepted");
        let answer = outcome_of(sender.join().unwrap(), DELIVERY_TIMEOUT);
        assert_eq!(answer, SendAnswer::Outcome(SendOutcome { opened: true, session_id: Some("s-2".into()), queued: None, paused: None, model: None, reason: None, control: None }));
    }

    /// F-018: a taken text whose report never comes, or whose view closes, is answered as unknown: a JSON-RPC error
    /// that never says nothing was sent. A text no view took still times out as nothing sent.
    #[test]
    fn assistant_taken_delivery_without_a_report_is_never_answered_as_nothing_sent() {
        let chat = Mutex::new(ChatInner::default());
        let (id, waiter) = chat.lock().unwrap().queue_delivery("project-3", "a".into(), false).unwrap();
        chat.lock().unwrap().take_delivery("project-3", PAGE);
        let silent = outcome_of(await_report(&chat, "project-3", id, waiter, Duration::ZERO, Duration::ZERO), DELIVERY_TIMEOUT);
        let SendAnswer::Unknown(reason) = &silent else { panic!("expected unknown, got {silent:?}") };
        assert!(reason.starts_with("timeout:") && !reason.contains("nothing was sent"), "{reason}");
        assert!(!chat.lock().unwrap().finish_delivery("project-3", id, DeliveryReport::Failed { reason: "late".into() }), "settled");
        let line: Value = serde_json::from_str(&silent.line(&json!(5))).unwrap();
        assert_eq!(line["error"]["code"], json!(UNKNOWN_OUTCOME_CODE));
        assert!(line.get("result").is_none());

        // The view closes after taking it.
        let (_, waiter) = chat.lock().unwrap().queue_delivery("project-4", "b".into(), false).unwrap();
        chat.lock().unwrap().take_delivery("project-4", PAGE);
        chat.lock().unwrap().view_closed("project-4");
        let closed = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(closed, SendAnswer::Unknown(CLOSED_TAKEN.into()));

        // Never taken: the first wait drops it and says nothing was sent.
        let (id, waiter) = chat.lock().unwrap().queue_delivery("project-5", "c".into(), false).unwrap();
        let untaken = outcome(await_report(&chat, "project-5", id, waiter, Duration::ZERO, Duration::from_secs(5)), DELIVERY_TIMEOUT);
        assert!(untaken.reason.unwrap().ends_with("nothing was sent"));
        assert_eq!(chat.lock().unwrap().take_delivery("project-5", PAGE), None);
    }

    /// F-020: keryx's `$/cancel_request` for a send drops a text no view took yet, answered `cancelled`; one already
    /// taken stays and is answered from its real report. A withdrawal before the delivery is queued queues nothing.
    #[test]
    fn assistant_withdrawn_send_drops_its_untaken_delivery_and_reports_a_taken_one_truthfully() {
        let cancel = |id: &str| json!({"jsonrpc":"2.0","method":"$/cancel_request","params":{"requestId":id}}).to_string();
        let mut inner = ChatInner::default();
        inner.launched();

        // Queued, not taken: withdrawn.
        inner.note_agent_line(&send_line(json!("1"), "stopped prompt"));
        let key = json!("1").to_string();
        inner.claim_send(&key, json!("1")).unwrap();
        let (_, waiter) = inner.queue_send(&key, "project-3", "stopped prompt".into(), false).unwrap();
        inner.note_agent_line(&cancel("1"));
        assert_eq!(inner.take_delivery("project-3", PAGE), None, "the project never gets it");
        let answer = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert!(answer.reason.unwrap().starts_with("cancelled:"));
        assert!(inner.handover().is_empty());

        // Withdrawn while the project still opens: nothing is queued.
        let key = json!("2").to_string();
        inner.note_agent_line(&send_line(json!("2"), "too late"));
        inner.claim_send(&key, json!("2")).unwrap();
        inner.note_agent_line(&cancel("2"));
        assert!(inner.queue_send(&key, "project-3", "too late".into(), false).unwrap_err().reason.unwrap().starts_with("cancelled:"));
        assert_eq!(inner.take_delivery("project-3", PAGE), None);

        // Already taken: it stays, and its report is the answer.
        let key = json!("3").to_string();
        inner.note_agent_line(&send_line(json!("3"), "on its way"));
        inner.claim_send(&key, json!("3")).unwrap();
        let (id, waiter) = inner.queue_send(&key, "project-4", "on its way".into(), false).unwrap();
        inner.take_delivery("project-4", PAGE).unwrap();
        inner.note_agent_line(&cancel("3"));
        assert!(inner.finish_delivery("project-4", id, DeliveryReport::Delivered { session_id: "s-4".into(), queued: false, paused: false, model: None }));
        assert!(outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).opened);

        // A withdrawn request never runs from a replay.
        inner.note_agent_line(&send_line(json!("4"), "never"));
        inner.note_agent_line(&cancel("4"));
        assert_eq!(inner.claim_send(&json!("4").to_string(), json!("4")), None);
    }

    // ---- review round 2 (flow 541) regressions ----

    /// R2 F-015: the chat's process ends (it exited, or Stop): a send it asked for and no view took yet is withdrawn,
    /// its wait answered `cancelled`, and it is never answered to a later process.
    #[test]
    fn assistant_ended_process_withdraws_its_untaken_sends() {
        let mut inner = ChatInner::default();
        inner.launched();
        let key = json!("7").to_string();
        let generation = inner.claim_send(&key, json!("7")).unwrap();
        let (_, waiter) = inner.queue_send(&key, "project-3", "run the tests".into(), false).unwrap();
        inner.ended();
        assert_eq!(inner.take_delivery("project-3", PAGE), None, "the project never gets it");
        let answer = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert!(answer.reason.unwrap().starts_with("cancelled:"));
        assert_eq!(inner.finish_send(&key, generation), None, "nothing is answered for a process that ended");
        inner.launched();
        assert_eq!(inner.finish_send(&key, generation), None, "nor to the next one");
    }

    /// R2 F-015: a send still opening its project when the process ends queues nothing afterwards.
    #[test]
    fn assistant_send_still_opening_when_the_process_ends_queues_nothing() {
        let mut inner = ChatInner::default();
        inner.launched();
        let key = json!("8").to_string();
        inner.claim_send(&key, json!("8")).unwrap();
        inner.ended();
        let refused = inner.queue_send(&key, "project-3", "late".into(), false).unwrap_err();
        assert!(refused.reason.unwrap().starts_with("cancelled:"));
        assert_eq!(inner.take_delivery("project-3", PAGE), None);
    }

    /// R2 F-015: a relaunch (Restart) withdraws what the last process asked for, even with no exit noticed first.
    #[test]
    fn assistant_relaunch_withdraws_the_last_process_untaken_sends() {
        let mut inner = ChatInner::default();
        inner.launched();
        let key = json!("9").to_string();
        inner.claim_send(&key, json!("9")).unwrap();
        let (_, waiter) = inner.queue_send(&key, "project-4", "x".into(), false).unwrap();
        inner.launched();
        assert_eq!(inner.take_delivery("project-4", PAGE), None);
        assert!(outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).reason.unwrap().starts_with("cancelled:"));
    }

    /// R2 F-015: a text the view took before the process ended leaves with the process: the view, asking just before
    /// it submits, hears it is no longer wanted, and its late report is refused.
    #[test]
    fn assistant_taken_delivery_is_dropped_with_the_process_that_asked() {
        let mut inner = ChatInner::default();
        inner.launched();
        let key = json!("10").to_string();
        let generation = inner.claim_send(&key, json!("10")).unwrap();
        let (id, _waiter) = inner.queue_send(&key, "project-5", "in a new session".into(), true).unwrap();
        assert_eq!(inner.take_delivery("project-5", PAGE).map(|d| d.id), Some(id));
        assert!(inner.delivery_wanted("project-5", id), "wanted while the chat that asked runs");
        inner.ended();
        assert!(!inner.delivery_wanted("project-5", id), "the view does not submit it");
        assert!(!inner.finish_delivery("project-5", id, DeliveryReport::Failed { reason: "cancelled".into() }));
        assert_eq!(inner.finish_send(&key, generation), None);
        assert!(!inner.delivery_wanted("project-6", id), "another view's id is never wanted");
    }

    /// R2 F-028 (Desktop half): a text queued into a paused queue says so; an unpaused queue keeps `queued: true`.
    #[test]
    fn assistant_text_queued_into_a_paused_queue_is_answered_paused() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "after resume".into(), false).unwrap();
        assert!(inner.finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s-1".into(), queued: true, paused: true, model: None }));
        let paused = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&paused).unwrap(), json!({ "opened": true, "sessionId": "s-1", "queued": true, "paused": true }));
        let (id, waiter) = inner.queue_delivery("project-3", "after the turn".into(), false).unwrap();
        assert!(inner.finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s-1".into(), queued: true, paused: false, model: None }));
        let queued = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&queued).unwrap(), json!({ "opened": true, "sessionId": "s-1", "queued": true }));
    }

    /// F-005: every view hears whether the chat has an approval waiting or a turn running, so the rail can say so
    /// while the chat's own view is hidden. A send the host is running is not the operator's to answer.
    #[test]
    fn assistant_attention_counts_waiting_approvals_and_running_turns() {
        let mut inner = ChatInner::default();
        inner.launched();
        assert_eq!(inner.attention_change(), None, "idle at first, nothing to say");
        inner.note_agent_line(&send_line(json!("s"), "x"));
        assert_eq!(inner.attention_change(), None, "a send is not an approval");
        inner.note_agent_line(&permission_line(json!(7)));
        assert_eq!(inner.attention_change(), Some(Attention { pending: 1, turn: false }));
        inner.note_client_line(&json!({"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"selected","optionId":"allow"}}}).to_string());
        assert_eq!(inner.attention_change(), Some(Attention { pending: 0, turn: false }));

        inner.note_client_line(&json!({"jsonrpc":"2.0","id":"c:3","method":"session/prompt","params":{}}).to_string());
        assert_eq!(inner.attention_change(), Some(Attention { pending: 0, turn: true }));
        // Streaming updates and other answers leave the turn running; its own answer ends it.
        inner.note_agent_line(&json!({"jsonrpc":"2.0","method":"session/update","params":{"update":{"result":1}}}).to_string());
        inner.note_agent_line(&json!({"jsonrpc":"2.0","id":"c:2","result":{}}).to_string());
        assert_eq!(inner.attention_change(), None);
        inner.note_agent_line(&json!({"jsonrpc":"2.0","id":"c:3","result":{"stopReason":"end_turn"}}).to_string());
        assert_eq!(inner.attention_change(), Some(Attention::default()));

        // A process that ends leaves nothing waiting.
        inner.note_agent_line(&permission_line(json!(8)));
        inner.note_client_line(&json!({"jsonrpc":"2.0","id":"c:4","method":"session/prompt","params":{}}).to_string());
        assert_eq!(inner.attention_change(), Some(Attention { pending: 1, turn: true }));
        inner.ended();
        assert_eq!(inner.attention_change(), Some(Attention::default()));
        assert_eq!(serde_json::to_value(Attention { pending: 2, turn: true }).unwrap(), json!({ "pending": 2, "turn": true }));
    }

    // ---- flow 542 (T8): deferred minors of the flow 541 review ----

    /// R1 F-023/F-078: an agent line is read before the chat's lock is taken (a streamed line can be as large as a
    /// frame, and the sync send and report commands wait on that lock); under it the line is only applied. This test
    /// pins the classification and that applying it does what parsing under the lock did; that `agent_line` classifies
    /// before locking is structural: `AgentLine::classify` is a free function with no access to the chat. A
    /// notification is no request even when its params carry an `id`.
    #[test]
    fn assistant_agent_lines_classify_then_apply_as_reading_them_under_the_lock_did() {
        let chat = Mutex::new(ChatInner::default());
        let lines = [
            permission_line(json!(7)),
            json!({"jsonrpc":"2.0","method":CANCEL_REQUEST_METHOD,"params":{"requestId":"s1"}}).to_string(),
            json!({"jsonrpc":"2.0","id":"c:3","result":{"stopReason":"end_turn"}}).to_string(),
            json!({"jsonrpc":"2.0","id":"c:4","error":{"code":-32603,"message":"x"}}).to_string(),
            json!({"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk"}}}).to_string(),
            json!({"jsonrpc":"2.0","method":"session/update","params":{"id":3}}).to_string(),
            "not json".to_string(),
        ];
        let kinds: Vec<AgentLine> = lines.iter().map(|line| AgentLine::classify(line)).collect();
        assert_eq!(
            kinds,
            vec![
                AgentLine::Request { key: "7".into(), method: "session/request_permission".into() },
                AgentLine::Cancel { key: "\"s1\"".into() },
                AgentLine::Response { key: "\"c:3\"".into() },
                AgentLine::Response { key: "\"c:4\"".into() },
                AgentLine::Other,
                AgentLine::Other,
                AgentLine::Other,
            ]
        );
        // Applied under the lock, a classified line does what reading it there did.
        let mut inner = chat.lock().unwrap();
        inner.launched();
        inner.note_client_line(&json!({"jsonrpc":"2.0","id":"c:3","method":"session/prompt","params":{}}).to_string());
        for (kind, line) in kinds.iter().zip(&lines) {
            inner.apply_agent_line(kind, line);
        }
        assert_eq!(inner.handover(), vec![lines[0].clone()]);
        assert_eq!(inner.attention_now(), Attention { pending: 1, turn: false }, "the turn's own answer ended it");
    }

    /// Review r3 logic F-002: view A invokes start 1, view B start 2, then A reconnects with start 3. Start 1 lands
    /// after B took the chat and is superseded; the detach it would send reaches A's newer connection, which would
    /// drop its client. A view with a newer start under way is not told; one without is.
    #[test]
    fn a_superseded_start_does_not_detach_a_view_that_has_a_newer_start() {
        let mut inner = ChatInner::default();
        inner.note_start("project-1", 1);
        inner.note_start("project-2", 2);
        inner.note_start("project-1", 3);
        assert_eq!(inner.attach("project-2", 2), Attach::Owner { previous: None });
        assert_eq!(inner.attach("project-1", 1), Attach::Superseded { owner: "project-2".into() });
        assert!(!inner.tells_superseded("project-1", 1, "project-2"), "start 3 of the same view is under way");
        // Without a newer start of its own the view is told, as before; the owner's own view never is.
        inner.note_start("project-3", 1);
        assert!(inner.tells_superseded("project-3", 1, "project-2"));
        assert!(!inner.tells_superseded("project-2", 1, "project-2"));
        // A closed view forgets its starts.
        inner.view_closed("project-1");
        assert!(inner.tells_superseded("project-1", 1, "project-2"));
    }

    /// Review r3 highload F-002: `with_owner` keeps the chat's lock for the whole of `f`, so an attach cannot move the
    /// owner between the read and what `projects` chooses from it.
    #[test]
    fn with_owner_holds_the_chat_lock_while_it_runs() {
        let chat = AssistantChat::default();
        chat.own_for_test("project-1");
        assert!(!chat.is_locked());
        let seen = chat.with_owner(|owner| (owner.map(str::to_owned), chat.is_locked()));
        assert_eq!(seen, (Some("project-1".to_string()), true));
        assert!(!chat.is_locked());
    }

    /// R1 F-026/F-069: two views start the chat at about the same moment. The chat goes to the newest start, the one
    /// whose launch goes through, whatever order their workers reach it in; an older start that comes late takes
    /// nothing and its view is told it is detached. A view's own older start detaches nobody.
    #[test]
    fn assistant_ownership_follows_the_newest_start_whatever_order_the_workers_attach_in() {
        let mut inner = ChatInner::default();
        assert_eq!(inner.attach("project-2", 2), Attach::Owner { previous: None });
        assert_eq!(inner.attach("project-1", 1), Attach::Superseded { owner: "project-2".into() });
        assert_eq!(inner.owner.as_deref(), Some("project-2"), "the view whose start launches keeps the chat");

        let mut inner = ChatInner::default();
        assert_eq!(inner.attach("project-1", 1), Attach::Owner { previous: None });
        assert_eq!(inner.attach("project-2", 2), Attach::Owner { previous: Some("project-1".into()) });
        // A later start (Use here) takes it back; that view's own older start, landing late, changes nothing.
        assert_eq!(inner.attach("project-1", 4), Attach::Owner { previous: Some("project-2".into()) });
        assert_eq!(inner.attach("project-1", 3), Attach::Superseded { owner: "project-1".into() });
        assert_eq!(inner.attach("project-2", 3), Attach::Superseded { owner: "project-1".into() });
        // Once the owner's view closed, any start takes the chat.
        inner.view_closed("project-1");
        assert_eq!(inner.attach("project-2", 3), Attach::Owner { previous: None });
    }

    /// R2 F-016: a text an earlier page of a view took and never reported on (the page reloaded, or its report was lost)
    /// no longer holds up the texts behind it: the view's next page answers it as unknown (it may have gone out, so
    /// never "nothing was sent"), and takes the next one. The same page still waits for its own report.
    #[test]
    fn assistant_reloaded_view_settles_the_text_its_earlier_page_took_and_takes_the_next() {
        let mut inner = ChatInner::default();
        let (first, first_waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        let (second, second_waiter) = inner.queue_delivery("project-3", "b".into(), false).unwrap();
        assert_eq!(inner.take_delivery("project-3", "page-1").map(|d| d.id), Some(first));
        assert_eq!(inner.take_delivery("project-3", "page-1"), None, "the page that took it waits for its own report");
        assert_eq!(inner.take_delivery("project-3", "page-2").map(|d| d.id), Some(second), "a reloaded page moves the line on");
        let answer = outcome_of(first_waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(answer, SendAnswer::Unknown(RELOADED_TAKEN.into()));
        assert!(!RELOADED_TAKEN.contains("nothing was sent"));
        assert!(!inner.delivery_wanted("project-3", first));
        assert!(!inner.finish_delivery("project-3", first, DeliveryReport::Failed { reason: "late".into() }), "the lost page's late report is refused");
        assert!(inner.finish_delivery("project-3", second, DeliveryReport::Delivered { session_id: "s-1".into(), queued: false, paused: false, model: None }));
        assert!(outcome(second_waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).opened);
        // A page with nothing taken before it changes nothing for a text no page took.
        let (third, _third_waiter) = inner.queue_delivery("project-3", "c".into(), false).unwrap();
        assert_eq!(inner.take_delivery("project-3", "page-3").map(|d| d.id), Some(third));
    }

    /// R2 F-017: a restart registers the new process as soon as its launch returns. A send the replaced process asked
    /// for whose report lands right then is not answered to the new process: the chat moved on before the new one could
    /// be found, and the process to answer is looked up under the chat's lock.
    #[test]
    fn assistant_send_of_a_replaced_process_is_never_answered_to_the_process_that_replaced_it() {
        let chat = Mutex::new(ChatInner::default());
        let running: Mutex<Option<&str>> = Mutex::new(None);
        let register = |launched: Result<(&'static str, ()), String>| *running.lock().unwrap() = Some(launched.unwrap().0);
        register(launch_with(&chat, || Ok(("p1", ()))));
        let key = json!(4).to_string();
        let generation = chat.lock().unwrap().claim_send(&key, json!(4)).unwrap();

        register(launch_with(&chat, || Ok(("p2", ()))));
        assert_eq!(chat.lock().unwrap().answer_to(&key, generation, || *running.lock().unwrap()), None);

        let key = json!(5).to_string();
        let generation = chat.lock().unwrap().claim_send(&key, json!(5)).unwrap();
        assert_eq!(chat.lock().unwrap().answer_to(&key, generation, || *running.lock().unwrap()), Some((json!(5), "p2")));
        // A launch that fails still leaves nothing of the replaced process to answer.
        let key = json!(6).to_string();
        let generation = chat.lock().unwrap().claim_send(&key, json!(6)).unwrap();
        assert!(launch_with::<&str, ()>(&chat, || Err("spawn failed".into())).is_err());
        assert_eq!(chat.lock().unwrap().answer_to(&key, generation, || *running.lock().unwrap()), None);
    }

    /// R1 F-034 (owner decision 2026-12-16): the host bounds the open as well as the wait for a session, and the whole
    /// bound reaches the chat's client in every start answer, which states it to keryx at `initialize`; keryx's own wait
    /// is derived from it, so no second copy of the figure exists.
    #[test]
    fn assistant_send_answer_bound_is_the_open_and_the_session_wait_and_every_start_answer_carries_it() {
        assert_eq!(SEND_ANSWER_BOUND, OPEN_TIMEOUT + DELIVERY_TIMEOUT);
        let info = StartInfo::bundled(Path::new("/app/keryx"), Path::new("/logs/keryx-acp-assistant.log"));
        for (attached, pending) in [(false, Vec::new()), (true, vec![permission_line(json!(1))])] {
            let answer = serde_json::to_value(start_answer(info.clone(), attached, pending.clone())).unwrap();
            assert_eq!(answer["sendToProjectAnswerMs"], json!(SEND_ANSWER_BOUND.as_millis() as u64));
            assert_eq!(answer["attached"], json!(attached));
            assert_eq!(answer["pendingRequests"], json!(pending));
        }
    }

    /// R1 F-034: an open that does not finish within its bound is answered `open-failed` (nothing was queued, so
    /// nothing was sent); an open that fails or ends without a word is refused the same way.
    #[test]
    fn assistant_open_that_does_not_finish_in_time_is_refused_and_nothing_is_queued() {
        let (_held, never) = mpsc::sync_channel::<Result<String, String>>(1);
        let late = opened_within("/work/alpha", &never, Duration::from_millis(20)).unwrap_err();
        assert!(!late.opened);
        let reason = late.reason.unwrap();
        assert!(reason.starts_with("open-failed: /work/alpha did not open within"), "{reason}");
        assert!(reason.ends_with("nothing was sent"), "{reason}");

        let (failing, failed) = mpsc::sync_channel(1);
        failing.send(Err("the window could not be created".to_string())).unwrap();
        let refused = opened_within("/work/alpha", &failed, OPEN_TIMEOUT).unwrap_err().reason.unwrap();
        assert_eq!(refused, "open-failed: /work/alpha could not be opened: the window could not be created");

        let (gone, dropped) = mpsc::sync_channel::<Result<String, String>>(1);
        drop(gone);
        assert!(opened_within("/work/alpha", &dropped, OPEN_TIMEOUT).unwrap_err().reason.unwrap().starts_with("open-failed:"));

        let (opening, opened) = mpsc::sync_channel(1);
        opening.send(Ok("project-2".to_string())).unwrap();
        assert_eq!(opened_within("/work/alpha", &opened, OPEN_TIMEOUT).unwrap(), "project-2");
    }

    /// A send `key` keryx made (request id `id`), delivered to `label` and taken by page `PAGE`: its delivery id.
    /// An ask is checked, carried to the view as `ask` with its question and no text, and the view's answer reaches
    /// keryx beside `opened: true`; nothing is watched for a reply.
    #[test]
    fn assistant_ask_is_carried_to_the_view_and_its_answer_passed_on_unwatched() {
        let project = std::env::temp_dir().to_string_lossy().to_string();
        assert_eq!(check_control(&project, true, Some("  what now?  "), false, None), Ok(Control::Ask { question: "what now?".into() }));
        assert!(check_control(&project, true, Some(" "), false, None).is_err());
        assert!(check_control(&project, true, Some(&"x".repeat(QUESTION_MAX + 1)), false, None).is_err());
        assert!(check_control("relative", true, Some("hi"), false, None).is_err());
        let mut inner = ChatInner::default();
        inner.claim_send("1", json!(1)).unwrap();
        let (id, waiter) = inner.queue_send("1", "project-3", String::new(), false).unwrap();
        inner.set_delivery_control("project-3", id, &Control::Ask { question: "what now?".into() });
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert!(taken.ask && !taken.stop);
        assert_eq!(serde_json::to_value(&taken).unwrap(), json!({ "id": id, "text": "", "newSession": false, "ask": true, "question": "what now?" }));
        assert_eq!(inner.delivery_control("project-3", id), Some(false));
        let fields = control_fields(Some(json!({ "answer": "tests", "status": { "busy": true } })), None, None, None);
        let report = controlled_report(false, "s-1".into(), false, false, fields);
        assert!(inner.finish_delivery("project-3", id, report));
        assert!(inner.awaited.is_empty(), "an ask starts no turn");
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&outcome).unwrap(), json!({ "opened": true, "sessionId": "s-1", "ask": { "answer": "tests", "status": { "busy": true } } }));
    }

    /// A stop names its session or none; with a text that went out, the turn it starts is watched for its reply, and
    /// one whose text was not sent is not.
    #[test]
    fn assistant_stop_with_a_text_is_watched_for_its_reply_but_not_when_the_text_was_not_sent() {
        let project = std::env::temp_dir().to_string_lossy().to_string();
        assert_eq!(check_control(&project, false, None, true, None), Ok(Control::Stop { session: None }));
        assert_eq!(check_control(&project, false, None, true, Some(" s-1 ")), Ok(Control::Stop { session: Some("s-1".into()) }));
        assert!(check_control(&project, false, None, true, Some("a\u{7}b")).is_err());
        let mut inner = ChatInner::default();
        inner.claim_send("1", json!(1)).unwrap();
        let (id, waiter) = inner.queue_send("1", "project-3", "run only lint".into(), false).unwrap();
        inner.set_delivery_control("project-3", id, &Control::Stop { session: Some("s-1".into()) });
        let taken = inner.take_delivery("project-3", PAGE).unwrap();
        assert!(taken.stop && taken.target_session.as_deref() == Some("s-1"));
        assert_eq!(inner.delivery_control("project-3", id), Some(true));
        let fields = control_fields(None, Some(json!({ "stopped": true, "queueLength": 1, "queuePaused": false })), None, None);
        assert!(inner.finish_delivery("project-3", id, controlled_report(true, "s-1".into(), true, false, fields)));
        assert!(inner.awaited.contains_key(&id), "the text's turn is watched");
        let outcome = outcome(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(
            serde_json::to_value(&outcome).unwrap(),
            json!({ "opened": true, "sessionId": "s-1", "queued": true, "stop": { "stopped": true, "queueLength": 1, "queuePaused": false } })
        );
        // Not sent: no watch, and keryx hears why.
        let unsent = control_fields(None, Some(json!({ "stopped": false })), Some(false), Some("full\u{7}".into())).unwrap();
        assert_eq!(unsent.get("sendReason"), Some(&json!("full")));
        assert!(matches!(controlled_report(true, "s-1".into(), false, false, Some(unsent)), DeliveryReport::Controlled { awaits_reply: false, .. }));
        // A plain text is not a control; a report without its fields, or too large, is not passed on.
        assert_eq!(control_fields(None, None, None, None), None);
        assert_eq!(control_fields(Some(json!({ "answer": "x".repeat(CONTROL_MAX_BYTES) })), None, None, None), None);
        assert!(matches!(controlled_report(false, "s-1".into(), false, false, None), DeliveryReport::Unknown { .. }));
    }

    fn delivered(inner: &mut ChatInner, key: &str, id: Value, label: &str, queued: bool) -> u64 {
        inner.claim_send(key, id).unwrap();
        let (delivery, _waiter) = inner.queue_send(key, label, "how is it?".into(), false).unwrap();
        inner.take_delivery(label, PAGE).unwrap();
        assert!(inner.finish_delivery(label, delivery, DeliveryReport::Delivered { session_id: "s-1".into(), queued, paused: false, model: None }));
        delivery
    }

    fn line_of(notice: &ReplyNotice) -> Value {
        serde_json::from_str(&notice.line).unwrap()
    }

    #[test]
    fn assistant_reply_goes_to_keryx_once_with_the_send_request_id() {
        let mut inner = ChatInner::default();
        let delivery = delivered(&mut inner, "\"s1\"", json!("acp-agent-4"), "project-3", false);
        assert_eq!(inner.take_reply("project-4", delivery, "s-1", "answered", Some("ok"), None), None, "another view reports nothing");
        let notice = inner.take_reply("project-3", delivery, "s-1", "answered", Some("3 open review requests."), None).unwrap();
        assert_eq!(notice.generation, inner.generation);
        assert_eq!(
            line_of(&notice),
            json!({"jsonrpc":"2.0","method":PROJECT_REPLY_METHOD,"params":{"requestId":"acp-agent-4","status":"answered","projectSessionId":"s-1","text":"3 open review requests."}})
        );
        assert_eq!(inner.take_reply("project-3", delivery, "s-1", "answered", Some("again"), None), None, "once");
    }

    #[test]
    fn assistant_reply_is_awaited_for_a_queued_text_but_not_for_a_refused_one() {
        let mut inner = ChatInner::default();
        let queued = delivered(&mut inner, "1", json!(1), "project-3", true);
        assert!(inner.awaited.contains_key(&queued));

        inner.claim_send("2", json!(2)).unwrap();
        let (refused, _waiter) = inner.queue_send("2", "project-3", "x".into(), false).unwrap();
        inner.take_delivery("project-3", PAGE).unwrap();
        assert!(inner.finish_delivery("project-3", refused, DeliveryReport::Failed { reason: "not-ready".into() }));
        assert!(!inner.awaited.contains_key(&refused));
    }

    #[test]
    fn assistant_reply_of_a_closed_or_reloaded_view_is_answered_closed_and_a_new_process_hears_none() {
        let mut inner = ChatInner::default();
        let first = delivered(&mut inner, "1", json!(1), "project-3", false);
        // The same page taking again abandons nothing; a reloaded page answers its predecessor's watches.
        assert!(inner.abandon_replies("project-3", Some(PAGE)).is_empty());
        let reloaded = inner.abandon_replies("project-3", Some("page-2"));
        assert_eq!(reloaded.len(), 1);
        assert_eq!(line_of(&reloaded[0])["params"], json!({"requestId":1,"status":"closed","reason":REPLY_VIEW_RELOADED}));
        assert_eq!(inner.take_reply("project-3", first, "s-1", "answered", None, None), None);

        let second = delivered(&mut inner, "2", json!(2), "project-3", false);
        let closed = inner.view_closed("project-3");
        assert_eq!(line_of(&closed[0])["params"]["reason"], json!(REPLY_VIEW_CLOSED));
        assert_eq!(inner.take_reply("project-3", second, "s-1", "answered", None, None), None);

        // A reply the process that asked never hears is not written to its successor.
        let notice = ReplyNotice { generation: inner.generation, line: "x".into() };
        inner.generation += 1;
        assert!(inner.current_notices(vec![notice]).is_empty());
    }

    #[test]
    fn assistant_reply_waits_are_bounded_and_the_text_cut_on_a_character() {
        let mut inner = ChatInner::default();
        let mut ids = Vec::new();
        for n in 0..(MAX_AWAITED + 2) {
            ids.push(delivered(&mut inner, &n.to_string(), json!(n), "project-3", false));
        }
        assert_eq!(inner.awaited.len(), MAX_AWAITED);
        assert!(!inner.awaited.contains_key(&ids[0]) && !inner.awaited.contains_key(&ids[1]), "the oldest are forgotten");

        let long = "é".repeat(MAX_REPLY_TEXT_BYTES);
        let line: Value = serde_json::from_str(&reply_line(&json!(1), None, "answered", Some(&long), None)).unwrap();
        let text = line["params"]["text"].as_str().unwrap();
        assert!(text.len() <= MAX_REPLY_TEXT_BYTES && text.chars().all(|c| c == 'é'));
    }
}
