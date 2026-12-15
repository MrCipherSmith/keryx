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
//! *owner*: the view that last called `assistant_acp_start`. Agent lines go to
//! the owner only; only the owner may send. When another view takes the chat,
//! the previous owner gets [`DETACHED_EVENT`]. keryx allows a second
//! `initialize` on a live connection and `session/load` of a session it already
//! holds replays its transcript, so the new owner rebuilds the transcript from
//! keryx; the agent → client requests nobody has answered yet (an approval
//! card, a `send_to_project`) are kept here and handed to the new owner in the
//! start answer (`pendingRequests`), so a pending approval is never lost.
//!
//! **`_keryx/assistant/send_to_project`.** The owner's client answers the agent
//! request by calling [`assistant_send_to_project`]: the target project is
//! opened, or its view brought forward, through the same path as a rail switch
//! (`projects::show_project_for_assistant`), a delivery is queued for that
//! view (oldest first), and the view's own session submits the text when it is
//! ready (`assistant_take_delivery` / `assistant_delivery_result`). A session
//! running a turn takes the text into its queue (the composer's), sent once
//! that turn ends. The answer is `{opened: true, sessionId, queued?: true}` or
//! `{opened: false, reason}`, where the reason starts with a stable word:
//! `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`,
//! `closed` or `timeout`. The answer is final: a queued text the view drops
//! later (it or its session closed first) is not reported again.

use crate::bridge::{self, AppState, ExitPayload, StartInfo};
use crate::process::AcpProcess;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::path::Path;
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

/// How long `send_to_project` waits for the project's session to take the text.
/// Below keryx's own 60 s wait (`SEND_TO_PROJECT_TIMEOUT_MS`), so keryx gets a reason, not a silence.
pub const DELIVERY_TIMEOUT: Duration = Duration::from_secs(45);
/// Texts that may wait for one project view at a time; more are refused as `queue-full`.
pub const MAX_DELIVERIES_PER_VIEW: usize = 16;
/// Unanswered agent → client requests kept for a new owner.
const MAX_PENDING_REQUESTS: usize = 256;
/// The largest text one `send_to_project` carries.
pub const MAX_SEND_TEXT_BYTES: usize = 256 * 1024;
const CANCEL_REQUEST_METHOD: &str = "$/cancel_request";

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

/// The agent → client requests not answered yet, in arrival order, by JSON-RPC id.
#[derive(Default, Debug)]
pub(crate) struct PendingRequests {
    lines: Vec<(String, String)>,
}

impl PendingRequests {
    /// An agent line: a request is kept until answered; `$/cancel_request` withdraws one.
    pub fn note_agent_line(&mut self, line: &str) {
        // Cheap precheck: most lines are notifications without a top-level id.
        if !line.contains("\"method\"") {
            return;
        }
        let Ok(envelope) = serde_json::from_str::<Envelope>(line) else { return };
        match (envelope.method.as_deref(), envelope.id) {
            (Some(_), Some(id)) => {
                let key = id.to_string();
                self.lines.retain(|(k, _)| *k != key);
                if self.lines.len() >= MAX_PENDING_REQUESTS {
                    self.lines.remove(0);
                }
                self.lines.push((key, line.to_string()));
            }
            (Some(CANCEL_REQUEST_METHOD), None) => {
                let withdrawn = serde_json::from_str::<CancelNotice>(line).ok().and_then(|n| n.params).and_then(|p| p.request_id);
                if let Some(id) = withdrawn {
                    let key = id.to_string();
                    self.lines.retain(|(k, _)| *k != key);
                }
            }
            _ => {}
        }
    }

    /// A client line: a response answers the request with its id.
    pub fn note_client_line(&mut self, line: &str) {
        let Ok(envelope) = serde_json::from_str::<Envelope>(line) else { return };
        if let (None, Some(id)) = (envelope.method, envelope.id) {
            let key = id.to_string();
            self.lines.retain(|(k, _)| *k != key);
        }
    }

    pub fn snapshot(&self) -> Vec<String> {
        self.lines.iter().map(|(_, line)| line.clone()).collect()
    }

    pub fn clear(&mut self) {
        self.lines.clear();
    }
}

/// What a project view's session did with a delivery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DeliveryReport {
    /// `queued`: the session was running a turn; the text waits in its queue.
    Delivered { session_id: String, queued: bool },
    Failed { reason: String },
}

/// What the project view takes from `assistant_take_delivery`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRequest {
    pub id: u64,
    pub text: String,
    pub new_session: bool,
}

struct Delivery {
    request: DeliveryRequest,
    reply: SyncSender<DeliveryReport>,
}

/// The answer to `_keryx/assistant/send_to_project`, exactly as keryx reads it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SendOutcome {
    pub opened: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Only `Some(true)`: the text waits in the session's queue, sent when its running turn ends.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl SendOutcome {
    fn opened(session_id: String, queued: bool) -> Self {
        Self { opened: true, session_id: Some(session_id), queued: queued.then_some(true), reason: None }
    }

    pub(crate) fn refused(reason: impl Into<String>) -> Self {
        Self { opened: false, session_id: None, queued: None, reason: Some(reason.into()) }
    }
}

/// Maps what the wait for the project view produced to the answer keryx gets.
pub(crate) fn outcome_of(waited: Result<DeliveryReport, RecvTimeoutError>, timeout: Duration) -> SendOutcome {
    match waited {
        Ok(DeliveryReport::Delivered { session_id, queued }) => SendOutcome::opened(session_id, queued),
        Ok(DeliveryReport::Failed { reason }) => SendOutcome::refused(reason),
        Err(RecvTimeoutError::Timeout) => SendOutcome::refused(format!(
            "timeout: the project's session did not take the text within {} s; nothing was sent",
            timeout.as_secs()
        )),
        Err(RecvTimeoutError::Disconnected) => {
            SendOutcome::refused("closed: the project was closed before its session took the text; nothing was sent")
        }
    }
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

#[derive(Default)]
struct ChatInner {
    owner: Option<String>,
    info: Option<StartInfo>,
    pending: PendingRequests,
    /// By target project view label: the texts waiting for that view, oldest first.
    deliveries: HashMap<String, VecDeque<Delivery>>,
    next_delivery: u64,
}

impl ChatInner {
    /// `label` drives the chat from now on; returns the view it replaces.
    fn attach(&mut self, label: &str) -> Option<String> {
        self.owner.replace(label.to_string()).filter(|previous| previous != label)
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
        waiting.push_back(Delivery { request: DeliveryRequest { id, text, new_session }, reply });
        Ok((id, waiter))
    }

    /// The oldest text waiting for `label`.
    fn take_delivery(&self, label: &str) -> Option<DeliveryRequest> {
        self.deliveries.get(label).and_then(|waiting| waiting.front()).map(|d| d.request.clone())
    }

    /// The view reported on delivery `id`; false when it is not the oldest one waiting (or was answered already).
    fn finish_delivery(&mut self, label: &str, id: u64, report: DeliveryReport) -> bool {
        let Some(waiting) = self.deliveries.get_mut(label) else { return false };
        if !waiting.front().is_some_and(|d| d.request.id == id) {
            return false;
        }
        if let Some(delivery) = waiting.pop_front() {
            let _ = delivery.reply.try_send(report);
        }
        if waiting.is_empty() {
            self.deliveries.remove(label);
        }
        true
    }

    /// The sender stopped waiting for delivery `id` (timed out): the view never takes it.
    fn drop_delivery(&mut self, label: &str, id: u64) {
        if let Some(waiting) = self.deliveries.get_mut(label) {
            waiting.retain(|d| d.request.id != id);
            if waiting.is_empty() {
                self.deliveries.remove(label);
            }
        }
    }

    /// A project view closed: it no longer drives the chat, and every text waiting for it fails.
    /// A text its session already queued was answered when it was queued; nothing more is said about it.
    fn view_closed(&mut self, label: &str) {
        if self.owner.as_deref() == Some(label) {
            self.owner = None;
        }
        for delivery in self.deliveries.remove(label).unwrap_or_default() {
            let _ = delivery.reply.try_send(DeliveryReport::Failed {
                reason: "closed: the project was closed before its session took the text; nothing was sent".into(),
            });
        }
    }
}

#[derive(Default)]
pub struct AssistantChat {
    inner: Mutex<ChatInner>,
}

impl AssistantChat {
    fn owner(&self) -> Option<String> {
        self.inner.lock().unwrap().owner.clone()
    }

    /// Called by `projects` whenever a project view is released.
    pub fn view_closed(&self, label: &str) {
        self.inner.lock().unwrap().view_closed(label);
    }
}

// ---- process events (from `bridge::spawn_bridge`, Route::Assistant) ----

pub(crate) fn agent_line(app: &AppHandle, line: String) {
    let chat = app.state::<AssistantChat>();
    let owner = {
        let mut inner = chat.inner.lock().unwrap();
        inner.pending.note_agent_line(&line);
        inner.owner.clone()
    };
    if let Some(owner) = owner {
        let _ = app.emit_to(owner.as_str(), MESSAGE_EVENT, line);
    }
}

pub(crate) fn agent_error(app: &AppHandle, message: &str) {
    if let Some(owner) = app.state::<AssistantChat>().owner() {
        let _ = app.emit_to(owner.as_str(), ERROR_EVENT, message);
    }
}

pub(crate) fn agent_exited(app: &AppHandle, proc: &Arc<AcpProcess>, payload: ExitPayload) {
    app.state::<AppState>().forget_exited(CHANNEL, proc);
    let chat = app.state::<AssistantChat>();
    let owner = {
        let mut inner = chat.inner.lock().unwrap();
        inner.pending.clear();
        inner.owner.clone()
    };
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
}

/// Start the assistant chat's keryx, or attach the calling view to the running one.
#[tauri::command]
pub async fn assistant_acp_start(app: AppHandle, webview: Webview) -> Result<AssistantStartInfo, String> {
    let label = webview.label().to_string();
    let start = app.state::<AppState>().begin_start(CHANNEL);
    tauri::async_runtime::spawn_blocking(move || {
        let chat = app.state::<AssistantChat>();
        // The owner is set before a launch so the first lines already reach it.
        let previous = chat.inner.lock().unwrap().attach(&label);
        if let Some(previous) = previous {
            let _ = app.emit_to(previous.as_str(), DETACHED_EVENT, serde_json::json!({ "owner": label }));
        }
        let launched = app.state::<AppState>().start_or_attach(CHANNEL, start, || bridge::launch_assistant(&app))?;
        let mut inner = chat.inner.lock().unwrap();
        match launched {
            Some(info) => {
                inner.pending.clear();
                inner.info = Some(info.clone());
                Ok(AssistantStartInfo { start: info, attached: false, pending_requests: Vec::new() })
            }
            None => {
                let info = inner.info.clone().ok_or("The assistant chat is still starting. Try again.")?;
                Ok(AssistantStartInfo { start: info, attached: true, pending_requests: inner.pending.snapshot() })
            }
        }
    })
    .await
    .map_err(|e| format!("The assistant chat could not start: {e}"))?
}

const NOT_OWNER: &str = "The assistant chat is open in another view; open it here again to continue.";

/// Queue a message for the assistant chat's keryx. Sync, for send order (see `bridge::acp_send`).
#[tauri::command]
pub fn assistant_acp_send(webview: Webview, chat: State<'_, AssistantChat>, state: State<'_, AppState>, message: String) -> Result<(), String> {
    let mut inner = chat.inner.lock().unwrap();
    if inner.owner.as_deref() != Some(webview.label()) {
        return Err(NOT_OWNER.into());
    }
    let proc = state.session(CHANNEL).ok_or("The assistant chat is not running.")?;
    proc.send_line(&message)?;
    inner.pending.note_client_line(&message);
    Ok(())
}

/// Stop the assistant chat's keryx (the owner's Stop or restart).
#[tauri::command]
pub async fn assistant_acp_stop(app: AppHandle, webview: Webview) -> Result<(), String> {
    {
        let chat = app.state::<AssistantChat>();
        let mut inner = chat.inner.lock().unwrap();
        if inner.owner.as_deref().is_some_and(|owner| owner != webview.label()) {
            return Err(NOT_OWNER.into());
        }
        inner.pending.clear();
    }
    let through = app.state::<AppState>().begin_stop(CHANNEL);
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().stop_session(CHANNEL, through))
        .await
        .map_err(|e| format!("The assistant chat could not stop: {e}"))
}

/// The owner's answer to `_keryx/assistant/send_to_project`: open or bring forward
/// the project, wait for its session to take the text, and say what happened.
#[tauri::command]
pub async fn assistant_send_to_project(app: AppHandle, webview: Webview, project: String, text: String, new_session: Option<bool>) -> Result<SendOutcome, String> {
    if app.state::<AssistantChat>().owner().as_deref() != Some(webview.label()) {
        return Err(NOT_OWNER.into());
    }
    if let Err(refused) = check_send(&project, &text) {
        return Ok(refused);
    }
    let target = match crate::projects::show_project_for_assistant(app.clone(), webview, project.clone()).await {
        Ok(label) => label,
        Err(error) => return Ok(SendOutcome::refused(format!("open-failed: {project} could not be opened: {error}"))),
    };
    let queued = app.state::<AssistantChat>().inner.lock().unwrap().queue_delivery(&target, text, new_session.unwrap_or(false));
    let (id, waiter) = match queued {
        Ok(queued) => queued,
        Err(refused) => return Ok(refused),
    };
    let _ = app.emit_to(target.as_str(), DELIVERY_EVENT, ());
    let waited = tauri::async_runtime::spawn_blocking(move || waiter.recv_timeout(DELIVERY_TIMEOUT))
        .await
        .map_err(|e| format!("The send to {project} could not be awaited: {e}"))?;
    if waited.is_err() {
        app.state::<AssistantChat>().inner.lock().unwrap().drop_delivery(&target, id);
    }
    Ok(outcome_of(waited, DELIVERY_TIMEOUT))
}

/// The delivery waiting for the calling project view, if any (it stays until reported).
#[tauri::command]
pub fn assistant_take_delivery(webview: Webview, chat: State<'_, AssistantChat>) -> Option<DeliveryRequest> {
    chat.inner.lock().unwrap().take_delivery(webview.label())
}

/// The calling project view's result for delivery `id`: the session that took the text (`queued`: into its queue,
/// behind the running turn), or why it could not.
#[tauri::command]
pub fn assistant_delivery_result(
    webview: Webview,
    chat: State<'_, AssistantChat>,
    id: u64,
    session_id: Option<String>,
    queued: Option<bool>,
    error: Option<String>,
) -> bool {
    let report = match (session_id, error) {
        (Some(session_id), None) if !session_id.is_empty() => DeliveryReport::Delivered { session_id, queued: queued.unwrap_or(false) },
        (_, Some(reason)) if !reason.is_empty() => DeliveryReport::Failed { reason },
        _ => DeliveryReport::Failed { reason: "not-ready: the project's session gave no answer; nothing was sent".into() },
    };
    chat.inner.lock().unwrap().finish_delivery(webview.label(), id, report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn assistant_channel_is_no_view_label() {
        // Views are `project-N`, host windows `main`/`window-N`: none can take the channel's key.
        assert!(!CHANNEL.starts_with("project-") && CHANNEL != crate::projects::MAIN_WINDOW && !CHANNEL.starts_with("window-"));
    }

    #[test]
    fn assistant_pending_requests_are_kept_until_answered_or_withdrawn() {
        let mut pending = PendingRequests::default();
        let permission = json!({"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{}}).to_string();
        let send = json!({"jsonrpc":"2.0","id":"s1","method":"_keryx/assistant/send_to_project","params":{"project":"/p","text":"hi"}}).to_string();
        pending.note_agent_line(&permission);
        pending.note_agent_line(&send);
        // Notifications and responses to the client's own requests are not requests.
        pending.note_agent_line(&json!({"jsonrpc":"2.0","method":"session/update","params":{"id":3}}).to_string());
        pending.note_agent_line(&json!({"jsonrpc":"2.0","id":1,"result":{}}).to_string());
        assert_eq!(pending.snapshot(), vec![permission.clone(), send.clone()]);

        // The client's own request with the same id is not an answer.
        pending.note_client_line(&json!({"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{}}).to_string());
        assert_eq!(pending.snapshot().len(), 2);
        pending.note_client_line(&json!({"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"cancelled"}}}).to_string());
        assert_eq!(pending.snapshot(), vec![send.clone()]);
        pending.note_agent_line(&json!({"jsonrpc":"2.0","method":"$/cancel_request","params":{"requestId":"s1"}}).to_string());
        assert!(pending.snapshot().is_empty());
    }

    #[test]
    fn assistant_pending_requests_are_bounded() {
        let mut pending = PendingRequests::default();
        for id in 0..(MAX_PENDING_REQUESTS + 5) {
            pending.note_agent_line(&json!({"jsonrpc":"2.0","id":id,"method":"x","params":{}}).to_string());
        }
        assert_eq!(pending.snapshot().len(), MAX_PENDING_REQUESTS);
        assert!(pending.snapshot()[0].contains("\"id\":5"), "the oldest are dropped first");
    }

    #[test]
    fn assistant_ownership_moves_to_the_last_view_and_closing_the_owner_releases_it() {
        let mut inner = ChatInner::default();
        assert_eq!(inner.attach("project-1"), None);
        assert_eq!(inner.attach("project-1"), None, "re-attaching the owner detaches nobody");
        assert_eq!(inner.attach("project-2").as_deref(), Some("project-1"));
        inner.view_closed("project-1");
        assert_eq!(inner.owner.as_deref(), Some("project-2"));
        inner.view_closed("project-2");
        assert_eq!(inner.owner, None);
    }

    #[test]
    fn assistant_delivery_is_taken_by_its_view_and_answered_once() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "run the tests".into(), true).unwrap();
        assert_eq!(inner.take_delivery("project-4"), None, "another view gets nothing");
        assert_eq!(inner.take_delivery("project-3"), Some(DeliveryRequest { id, text: "run the tests".into(), new_session: true }));
        let sent = || DeliveryReport::Delivered { session_id: "s-9".into(), queued: false };
        assert!(!inner.finish_delivery("project-3", id + 1, sent()));
        assert!(inner.finish_delivery("project-3", id, sent()));
        assert!(!inner.finish_delivery("project-3", id, sent()), "answered once");
        let outcome = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(outcome, SendOutcome { opened: true, session_id: Some("s-9".into()), queued: None, reason: None });
        assert_eq!(serde_json::to_value(&outcome).unwrap(), json!({ "opened": true, "sessionId": "s-9" }));
    }

    #[test]
    fn assistant_text_queued_behind_a_running_turn_is_answered_at_once_and_only_once() {
        let mut inner = ChatInner::default();
        let (id, waiter) = inner.queue_delivery("project-3", "after the turn".into(), false).unwrap();
        assert!(inner.finish_delivery("project-3", id, DeliveryReport::Delivered { session_id: "s-1".into(), queued: true }));
        let outcome = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&outcome).unwrap(), json!({ "opened": true, "sessionId": "s-1", "queued": true }));
        // The text now waits in the view's own queue: closing the view drops it and says nothing more.
        assert_eq!(inner.take_delivery("project-3"), None, "the view does not take it again");
        inner.view_closed("project-3");
        assert!(waiter.try_recv().is_err(), "no second answer");
    }

    #[test]
    fn assistant_texts_for_one_view_wait_in_line_oldest_first() {
        let mut inner = ChatInner::default();
        let (first, first_waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        let (second, second_waiter) = inner.queue_delivery("project-3", "b".into(), false).unwrap();
        assert_eq!(inner.take_delivery("project-3").map(|d| d.id), Some(first));
        assert!(!inner.finish_delivery("project-3", second, DeliveryReport::Failed { reason: "x".into() }), "only the oldest is answered");
        assert!(inner.finish_delivery("project-3", first, DeliveryReport::Delivered { session_id: "s".into(), queued: false }));
        assert_eq!(inner.take_delivery("project-3").map(|d| d.text), Some("b".into()));
        assert!(first_waiter.try_recv().is_ok());
        // A timed-out text leaves the line; the view never takes it.
        inner.drop_delivery("project-3", second);
        assert_eq!(inner.take_delivery("project-3"), None);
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
            assert!(outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).reason.unwrap().starts_with("closed:"));
        }
    }

    #[test]
    fn assistant_send_errors_map_to_opened_false_with_a_reason() {
        let mut inner = ChatInner::default();
        // The view reports a failure.
        let (id, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        inner.finish_delivery("project-3", id, DeliveryReport::Failed { reason: "not-ready: no session".into() });
        let failed = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert_eq!(serde_json::to_value(&failed).unwrap(), json!({ "opened": false, "reason": "not-ready: no session" }));

        // The view closes while the text waits.
        let (_, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        inner.view_closed("project-3");
        let closed = outcome_of(waiter.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT);
        assert!(closed.reason.unwrap().starts_with("closed:"));

        // Nobody answers in time; the waiting delivery is dropped so the view never takes it.
        let (id, waiter) = inner.queue_delivery("project-3", "a".into(), false).unwrap();
        let timeout = outcome_of(waiter.recv_timeout(Duration::from_millis(1)), DELIVERY_TIMEOUT);
        assert!(!timeout.opened && timeout.reason.unwrap().starts_with("timeout:"));
        inner.drop_delivery("project-3", id);
        assert_eq!(inner.take_delivery("project-3"), None);

        // A dropped reply channel reads as closed.
        let (tx, rx) = mpsc::sync_channel::<DeliveryReport>(1);
        drop(tx);
        assert!(outcome_of(rx.recv_timeout(Duration::from_secs(1)), DELIVERY_TIMEOUT).reason.unwrap().starts_with("closed:"));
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
}
