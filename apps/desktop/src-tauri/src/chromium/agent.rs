//! How the agent finds and uses what is on a page: the outline with its refs,
//! locators, and actions that say what happened.
//!
//! An action first checks what a user would see (`actions.js`): the element is
//! there, visible, enabled, not moving, and nothing covers the point that will be
//! pressed. It waits a little for that to become true, and otherwise fails naming
//! what was in the way, so a press that reaches something else is never reported
//! as done. The input itself is real (`Input.dispatch*`).
//!
//! Frames are part of the page. One in a process of its own is attached when it is
//! first read. A frame of another outside site is left out until the user allows it.

use super::consent;
use super::keys;
use super::page::Page;
use super::snapshot::{self, Doc, Inner, NodeRef, Snapshot};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

const ACTIONS_JS: &str = include_str!("actions.js");
const WORLD: &str = "keryx-agent";
/// Remote objects of one action, released when it ends.
const OBJECTS: &str = "keryx-agent";
const POLL: Duration = Duration::from_millis(50);
/// How many matches of a locator are named in an error.
const NAMED: usize = 5;

/// How to find an element: by `ref`, or by exactly one way of describing it (`role` with `name`).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Locator {
    #[serde(default, rename = "ref")]
    pub reference: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub testid: Option<String>,
    #[serde(default)]
    pub css: Option<String>,
    /// Match whole text only, case included.
    #[serde(default)]
    pub exact: bool,
    /// Which of several matches, from 0; without it several matches are an error.
    #[serde(default)]
    pub nth: Option<usize>,
}

impl From<&str> for Locator {
    fn from(reference: &str) -> Locator {
        Locator { reference: Some(reference.into()), ..Default::default() }
    }
}

impl From<&String> for Locator {
    fn from(reference: &String) -> Locator {
        reference.as_str().into()
    }
}

impl From<&Locator> for Locator {
    fn from(l: &Locator) -> Locator {
        l.clone()
    }
}

impl std::fmt::Display for Locator {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let quoted = |s: &str| serde_json::to_string(s).unwrap_or_default();
        if let Some(r) = &self.reference {
            return write!(f, "{r}");
        }
        if let Some(role) = &self.role {
            write!(f, "{role}")?;
            if let Some(name) = &self.name {
                write!(f, " {}", quoted(name))?;
            }
        }
        for (kind, value) in [("text", &self.text), ("label", &self.label), ("placeholder", &self.placeholder), ("testid", &self.testid), ("css", &self.css)] {
            if let Some(v) = value {
                write!(f, "{kind} {}", quoted(v))?;
            }
        }
        match self.nth {
            Some(n) => write!(f, " (nth {n})"),
            None => Ok(()),
        }
    }
}

impl Locator {
    /// One way of finding, no more and no less.
    pub fn check(&self) -> Result<(), String> {
        let ways = [&self.reference, &self.role, &self.text, &self.label, &self.placeholder, &self.testid, &self.css];
        match ways.iter().filter(|w| w.is_some()).count() {
            _ if self.name.is_some() && self.role.is_none() => Err("name goes with role (for a form field use label, for other text use text)".into()),
            0 => Err("a target needs ref, role (with name), text, label, placeholder, testid or css".into()),
            1 => Ok(()),
            _ => Err("a target takes one of ref, role (with name), text, label, placeholder, testid and css".into()),
        }
    }
}

/// The outside sites whose frames the agent may read.
#[derive(Debug, Default)]
pub struct FrameGrants {
    /// Those the user allowed for the session.
    session: HashSet<String>,
    /// Those the user allowed for this tab's page, and the document (`Logs::documents`) that was: the
    /// answer ends with it.
    page: HashSet<String>,
    document: u64,
}

impl FrameGrants {
    fn now(&mut self, document: u64) -> HashSet<String> {
        if self.document != document {
            self.page.clear();
        }
        self.session.union(&self.page).cloned().collect()
    }

    fn add(&mut self, site: String, document: u64) {
        self.now(document);
        self.document = document;
        self.page.insert(site);
    }
}

/// A frame of the page.
#[derive(Clone, Debug)]
struct Frame {
    id: String,
    /// The CDP session its document is reached on.
    session: String,
    url: String,
    /// The frame element in its parent, for every frame but the main one.
    owner: Option<NodeRef>,
}

/// Whether the agent may read a frame: a frame without an address of its own belongs to its parent,
/// and otherwise it must be a local page, of the page's own site, or one the user allowed.
fn readable(url: &str, page: &str, allowed: &HashSet<String>) -> bool {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return true;
    }
    match consent::origin_key(url) {
        None => true,
        Some(origin) => consent::origin_key(page).as_ref() == Some(&origin) || allowed.contains(&origin),
    }
}

/// Why an element could not be used, in words, from what `actions.js` answered.
fn refusal(v: &Value, target: &Locator) -> String {
    let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("");
    let what = match text("what") {
        "" => target.to_string(),
        w => format!("{target} ({w})"),
    };
    match text("state") {
        "gone" => format!("{target} is no longer on the page; take a new browser_snapshot"),
        "hidden" => format!("{what} is not visible"),
        "disabled" => format!("{what} is disabled"),
        "moving" => format!("{what} keeps moving"),
        "offscreen" => format!("{what} cannot be scrolled into view"),
        "covered" => format!("{what} is covered by {}", text("by")),
        "password" => NO_PASSWORDS.into(),
        "not-password" => format!("{what} is not a password field; text_env is only for one"),
        "select" => format!("{target} is a select: choose an option with browser_select"),
        "not-text" => format!("{what} does not take text"),
        "readonly" => format!("{what} is read-only"),
        "rejected" => format!("{what} does not take this value (a {} field needs its own format, such as 2026-01-31 for a date or 09:30 for a time)", text("type")),
        "single" => format!("{target} takes one option"),
        "option-disabled" => format!("The option {:?} of {target} is disabled", text("wanted")),
        "missing" => format!("{target} has no option {:?}; it has: {}", text("wanted"), list(v.get("options"))),
        "unfocusable" => format!("{what} does not take the keyboard"),
        other => format!("{what}: {other}"),
    }
}

fn list(v: Option<&Value>) -> String {
    let items: Vec<String> = v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(|s| format!("{s:?}")).collect();
    items.join(", ")
}

fn state(v: &Value) -> &str {
    v.get("state").and_then(Value::as_str).unwrap_or("")
}

/// Backend ids of the elements a user can press although nothing says so: a click handler on them,
/// or the hand cursor (where it starts, not on everything inside). From `DOMSnapshot.captureSnapshot`
/// with the `cursor` style; the ids are unique within one process, so its documents share the set.
fn clickable(snapshot: &Value) -> HashSet<i64> {
    let ints = |v: Option<&Value>| -> Vec<i64> { v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_i64).collect() };
    let strings = snapshot.get("strings").and_then(Value::as_array);
    let is_hand = |i: i64| strings.and_then(|s| s.get(usize::try_from(i).ok()?)).and_then(Value::as_str) == Some("pointer");
    let mut found = HashSet::new();
    for doc in snapshot.get("documents").and_then(Value::as_array).into_iter().flatten() {
        let backend = ints(doc.pointer("/nodes/backendNodeId"));
        let parent = ints(doc.pointer("/nodes/parentIndex"));
        let kind = ints(doc.pointer("/nodes/nodeType"));
        let boxes = ints(doc.pointer("/layout/nodeIndex"));
        let styles = doc.pointer("/layout/styles").and_then(Value::as_array);
        let hand: HashSet<i64> = boxes
            .iter()
            .zip(styles.into_iter().flatten())
            .filter(|(node, style)| usize::try_from(**node).ok().and_then(|n| kind.get(n)) == Some(&1) && style.get(0).and_then(Value::as_i64).is_some_and(is_hand))
            .map(|(node, _)| *node)
            .collect();
        let starts = hand.iter().copied().filter(|n| !usize::try_from(*n).ok().and_then(|n| parent.get(n)).is_some_and(|p| hand.contains(p)));
        found.extend(starts.chain(ints(doc.pointer("/nodes/isClickable/index"))).filter_map(|n| backend.get(usize::try_from(n).ok()?)).copied());
    }
    found
}

const NO_PASSWORDS: &str = "The agent does not type into password fields. On a local page, text_env fills one from an environment variable the user set (KERYX_TEST_…)";

/// What is about to be typed.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Typing {
    /// A key that types nothing.
    Nothing,
    Text,
    Password,
}

impl Page {
    // ---- frames ----

    /// The outside sites (`consent::origin_key`) the user allowed for the session: their frames too.
    pub fn allow_frames(&self, origins: impl IntoIterator<Item = String>) {
        self.allowed_frames.lock().unwrap().session = origins.into_iter().collect();
    }

    /// Let the agent read frames of this outside site for as long as the tab shows `document`
    /// (`Mark::documents`), the page the user was asked about.
    pub fn allow_frame_on(&self, document: u64, origin: String) {
        self.allowed_frames.lock().unwrap().add(origin, document);
    }

    /// The page's frames, the main one first, each parent before its children.
    fn frames(&self) -> Result<Vec<Frame>, String> {
        let mut found = self.local_frames(&self.session, None)?;
        let targets = self.call_browser("Target.getTargets", json!({ "filter": [{ "type": "iframe" }] })).unwrap_or(Value::Null);
        let mut remote: Vec<(String, Option<String>)> = targets
            .get("targetInfos")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|t| Some((t.get("targetId")?.as_str()?.to_string(), t.get("parentFrameId").and_then(Value::as_str).map(String::from))))
            .collect();
        self.frame_sessions.lock().unwrap().retain(|id, _| remote.iter().any(|(t, _)| t == id));
        // A frame may sit in another remote frame: go on while a pass finds a parent for one.
        loop {
            let before = remote.len();
            let mut waiting = Vec::new();
            for (id, parent) in std::mem::take(&mut remote) {
                let owner = match &parent {
                    Some(p) => found.iter().find(|f| f.id == *p).and_then(|f| self.frame_owner(f, &id)),
                    None => found.iter().find_map(|f| self.frame_owner(f, &id)),
                };
                match owner {
                    Some(owner) => {
                        if let Ok(session) = self.frame_session(&id) {
                            found.extend(self.local_frames(&session, Some(owner)).unwrap_or_default());
                        }
                    }
                    None => waiting.push((id, parent)),
                }
            }
            if waiting.is_empty() || waiting.len() == before {
                return Ok(found);
            }
            remote = waiting;
        }
    }

    /// The frames of one process: `session`'s own frame, which sits in `owner`, and those below it.
    fn local_frames(&self, session: &str, owner: Option<NodeRef>) -> Result<Vec<Frame>, String> {
        let tree = self.call_on(session, "Page.getFrameTree", json!({}))?;
        let mut found: Vec<Frame> = Vec::new();
        let mut open = vec![(tree.get("frameTree").cloned().unwrap_or(Value::Null), None::<Frame>)];
        while let Some((node, parent)) = open.pop() {
            let text = |k: &str| node.pointer(&format!("/frame/{k}")).and_then(Value::as_str).unwrap_or("").to_string();
            let mut frame = Frame { id: text("id"), session: session.into(), url: text("url"), owner: owner.clone() };
            if let Some(parent) = &parent {
                // A frame that is going away has no element any more.
                let Some(element) = self.frame_owner(parent, &frame.id) else { continue };
                frame.owner = Some(element);
            }
            for child in node.get("childFrames").and_then(Value::as_array).into_iter().flatten() {
                open.push((child.clone(), Some(frame.clone())));
            }
            found.push(frame);
        }
        Ok(found)
    }

    /// The element of frame `id` in `parent`, if that is its parent.
    fn frame_owner(&self, parent: &Frame, id: &str) -> Option<NodeRef> {
        let r = self.call_on(&parent.session, "DOM.getFrameOwner", json!({ "frameId": id })).ok()?;
        Some(NodeRef { frame: parent.id.clone(), backend: r.get("backendNodeId")?.as_i64()? })
    }

    /// The session of a frame in a process of its own, attached on first use.
    fn frame_session(&self, target: &str) -> Result<String, String> {
        if let Some(s) = self.frame_sessions.lock().unwrap().get(target) {
            return Ok(s.clone());
        }
        let r = self.call_browser("Target.attachToTarget", json!({ "targetId": target, "flatten": true }))?;
        let session = r.get("sessionId").and_then(Value::as_str).ok_or("No session id")?.to_string();
        self.listen_to(&session);
        for domain in ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "DOM.enable", "Accessibility.enable"] {
            self.call_on(&session, domain, json!({}))?;
        }
        self.frame_sessions.lock().unwrap().insert(target.into(), session.clone());
        Ok(session)
    }

    /// The frames the agent may read, and the addresses of those it may not.
    fn readable_frames(&self) -> Result<(Vec<Frame>, Vec<Frame>), String> {
        let frames = self.frames()?;
        let page = self.url();
        let allowed = self.allowed_frames.lock().unwrap().now(self.mark().documents);
        let mut closed: HashSet<String> = HashSet::new();
        // Parents come before their children, and a frame in one that is not read is not read either.
        Ok(frames.into_iter().partition(|f| {
            let open = f.owner.is_none() || (readable(&f.url, &page, &allowed) && !f.owner.as_ref().is_some_and(|o| closed.contains(&o.frame)));
            if !open {
                closed.insert(f.id.clone());
            }
            open
        }))
    }

    // ---- the outline ----

    /// The page's outline. Elements keep the refs they had in earlier ones.
    pub fn snapshot(&self) -> Result<Snapshot, String> {
        self.on_site()?;
        let (frames, closed) = self.readable_frames()?;
        let mut docs: HashMap<String, Doc> = HashMap::new();
        let mut pressable: HashMap<&str, HashSet<i64>> = HashMap::new();
        for f in &frames {
            let tree = match self.call_on(&f.session, "Accessibility.getFullAXTree", json!({ "frameId": f.id })) {
                Ok(tree) => tree,
                Err(e) if f.owner.is_none() => return Err(e),
                Err(_) => continue,
            };
            if !pressable.contains_key(f.session.as_str()) {
                // Without it the outline only lacks its `clickable` lines.
                let shot = self.call_on(&f.session, "DOMSnapshot.captureSnapshot", json!({ "computedStyles": ["cursor"] })).unwrap_or(Value::Null);
                pressable.insert(&f.session, clickable(&shot));
            }
            let nodes = tree.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
            docs.insert(f.id.clone(), Doc { nodes, clickable: pressable[f.session.as_str()].clone(), frames: HashMap::new() });
        }
        for f in &frames {
            if let Some(owner) = f.owner.as_ref().filter(|_| docs.contains_key(&f.id)) {
                if let Some(parent) = docs.get_mut(&owner.frame) {
                    parent.frames.insert(owner.backend, Inner::Read(f.id.clone()));
                }
            }
        }
        for f in &closed {
            if let Some((owner, parent)) = f.owner.as_ref().and_then(|o| Some((o, docs.get_mut(&o.frame)?))) {
                parent.frames.insert(owner.backend, Inner::Outside(f.url.clone()));
            }
        }
        // What was read may be a page that came meanwhile.
        self.on_site()?;
        let document = self.mark().documents;
        let snap = {
            let mut refs = self.refs.lock().unwrap();
            refs.follow(document);
            snapshot::build(&self.target_id, &docs, &mut refs)
        };
        *self.outline.lock().unwrap() = Some(snap.text.clone());
        Ok(snap)
    }

    /// What changed on the page since the agent last read it (at most `max` bytes), read again now;
    /// `None` when it has not read the page yet.
    pub fn changes(&self, max: usize) -> Option<String> {
        let before = self.outline.lock().unwrap().clone()?;
        let after = self.snapshot().ok()?;
        Some(snapshot::changes(&before, &after.text, max))
    }

    // ---- scripts in the page ----

    fn frame_of(&self, node: &NodeRef) -> Result<Frame, String> {
        if node.frame == self.target_id {
            return Ok(Frame { id: node.frame.clone(), session: self.session.clone(), url: String::new(), owner: None });
        }
        self.frames()?.into_iter().find(|f| f.id == node.frame).ok_or_else(|| "The element's frame is gone".into())
    }

    /// The execution context of the agent's isolated world in a frame.
    fn frame_world(&self, frame: &Frame) -> Result<i64, String> {
        let w = self.call_on(&frame.session, "Page.createIsolatedWorld", json!({ "frameId": frame.id, "worldName": WORLD }))?;
        w.get("executionContextId").and_then(Value::as_i64).ok_or_else(|| "The page is gone".into())
    }

    /// Call `actions.js`'s `name` in a frame with `args` (`Runtime.CallArgument`s).
    fn action(&self, frame: &Frame, world: i64, name: &str, args: Vec<Value>, by_value: bool) -> Result<Value, String> {
        const CALL: &str = r#"function (name, ...args) {
            const actions = globalThis[Symbol.for("keryx.agent-actions")];
            return actions ? actions[name](...args) : "keryx:load";
        }"#;
        let mut arguments = vec![json!({ "value": name })];
        arguments.extend(args);
        let call = json!({
            "executionContextId": world, "functionDeclaration": CALL, "arguments": arguments,
            "returnByValue": by_value, "awaitPromise": true, "objectGroup": OBJECTS,
        });
        for _ in 0..2 {
            let r = self.call_on(&frame.session, "Runtime.callFunctionOn", call.clone())?;
            if let Some(e) = r.get("exceptionDetails") {
                let text = e.pointer("/exception/description").or_else(|| e.get("text")).and_then(Value::as_str).unwrap_or("The page's script failed");
                return Err(text.lines().next().unwrap_or("").to_string());
            }
            let result = r.get("result").cloned().unwrap_or(Value::Null);
            if result.get("value").and_then(Value::as_str) != Some("keryx:load") {
                return Ok(if by_value { result.get("value").cloned().unwrap_or(Value::Null) } else { result });
            }
            self.call_on(&frame.session, "Runtime.evaluate", json!({ "expression": ACTIONS_JS, "contextId": world, "objectGroup": OBJECTS }))?;
        }
        Err("The page did not take the agent's script".into())
    }

    /// `action` on an element; one that is gone answers `{ state: "gone" }`.
    fn on_node(&self, node: &NodeRef, name: &str, args: &[Value]) -> Result<Value, String> {
        self.on_site()?;
        let gone = || Ok(json!({ "state": "gone" }));
        let Ok(frame) = self.frame_of(node) else { return gone() };
        let Ok(world) = self.frame_world(&frame) else { return gone() };
        let resolved = self.call_on(&frame.session, "DOM.resolveNode", json!({ "backendNodeId": node.backend, "executionContextId": world, "objectGroup": OBJECTS }));
        let Some(object) = resolved.ok().and_then(|r| r.pointer("/object/objectId").cloned()) else { return gone() };
        let mut all = vec![json!({ "objectId": object })];
        all.extend(args.iter().map(|a| json!({ "value": a })));
        self.action(&frame, world, name, all, true)
    }

    // ---- locators ----

    /// The elements `locator` matches now, in the frames the agent may read.
    fn matches(&self, locator: &Locator) -> Result<Vec<NodeRef>, String> {
        self.on_site()?;
        if let Some(r) = &locator.reference {
            let document = self.mark().documents;
            let mut refs = self.refs.lock().unwrap();
            refs.follow(document);
            return refs.get(r).cloned().map(|n| vec![n]).ok_or_else(|| format!("Unknown or stale ref {r}; take a new browser_snapshot"));
        }
        let mut found = Vec::new();
        for frame in self.readable_frames()?.0 {
            let here = match &locator.role {
                Some(role) if role != "clickable" => self.by_role(&frame, role, locator),
                _ => self.by_script(&frame, locator),
            };
            match here {
                Ok(here) => found.extend(here),
                // A wrong selector is the caller's to mend; a frame that is going away is not.
                Err(e) if e.contains("SyntaxError") => return Err(e),
                Err(_) => {}
            }
        }
        Ok(found)
    }

    fn by_role(&self, frame: &Frame, role: &str, locator: &Locator) -> Result<Vec<NodeRef>, String> {
        let r = if frame.session == self.session {
            let world = self.frame_world(frame)?;
            let doc = self.call_on(&frame.session, "Runtime.evaluate", json!({ "expression": "document", "contextId": world, "objectGroup": OBJECTS }))?;
            let doc = doc.pointer("/result/objectId").cloned().ok_or("The page is gone")?;
            self.call_on(&frame.session, "Accessibility.queryAXTree", json!({ "objectId": doc, "role": role }))?
        } else {
            // In a frame's own process Chrome does not answer the query while the frame is off screen.
            self.call_on(&frame.session, "Accessibility.getFullAXTree", json!({ "frameId": frame.id }))?
        };
        let squash = |t: &str| t.split_whitespace().collect::<Vec<_>>().join(" ");
        let wanted = locator.name.as_deref().map(squash);
        let mut whole = Vec::new();
        let mut part = Vec::new();
        for n in r.get("nodes").and_then(Value::as_array).into_iter().flatten() {
            if n.get("ignored").and_then(Value::as_bool) == Some(true) || n.pointer("/role/value").and_then(Value::as_str) != Some(role) {
                continue;
            }
            let Some(backend) = n.get("backendDOMNodeId").and_then(Value::as_i64) else { continue };
            let node = NodeRef { frame: frame.id.clone(), backend };
            let name = squash(n.pointer("/name/value").and_then(Value::as_str).unwrap_or(""));
            match &wanted {
                None => whole.push(node),
                Some(w) if name == *w => whole.push(node),
                Some(w) if !locator.exact && name.to_lowercase().contains(&w.to_lowercase()) => part.push(node),
                _ => {}
            }
        }
        Ok(if whole.is_empty() { part } else { whole })
    }

    fn by_script(&self, frame: &Frame, l: &Locator) -> Result<Vec<NodeRef>, String> {
        let query = match (&l.text, &l.label, &l.placeholder, &l.testid, &l.css) {
            (Some(v), ..) => json!({ "text": v }),
            (_, Some(v), ..) => json!({ "label": v }),
            (_, _, Some(v), ..) => json!({ "placeholder": v }),
            (.., Some(v), _) => json!({ "testid": v }),
            (.., Some(v)) => json!({ "css": v }),
            // The outline's `clickable` lines, by their text.
            _ => json!({ "text": l.name.as_deref().unwrap_or("") }),
        };
        let mut query = query;
        query["exact"] = json!(l.exact);
        let world = self.frame_world(frame)?;
        let r = self.action(frame, world, "find", vec![json!({ "value": query })], false)?;
        let Some(array) = r.get("objectId") else { return Ok(Vec::new()) };
        let props = self.call_on(&frame.session, "Runtime.getProperties", json!({ "objectId": array, "ownProperties": true }))?;
        let mut found = Vec::new();
        for p in props.get("result").and_then(Value::as_array).into_iter().flatten() {
            let index = p.get("name").and_then(Value::as_str).and_then(|n| n.parse::<usize>().ok());
            let (Some(_), Some(object)) = (index, p.pointer("/value/objectId")) else { continue };
            // Enough for any `nth` a caller can mean, and for telling that there are several.
            if found.len() > l.nth.unwrap_or(0) + NAMED {
                break;
            }
            let node = self.call_on(&frame.session, "DOM.describeNode", json!({ "objectId": object }))?;
            if let Some(backend) = node.pointer("/node/backendNodeId").and_then(Value::as_i64) {
                found.push(NodeRef { frame: frame.id.clone(), backend });
            }
        }
        Ok(found)
    }

    /// The one element `locator` means among those it matches now; `Ok(None)` when there is none yet.
    fn one(&self, locator: &Locator) -> Result<Option<NodeRef>, String> {
        let mut found = self.matches(locator)?;
        if let Some(n) = locator.nth {
            return Ok((n < found.len()).then(|| found.swap_remove(n)));
        }
        if found.len() > 1 {
            let names: Vec<String> = found.iter().take(NAMED).map(|n| self.describe(n)).collect();
            let more = if found.len() > NAMED { ", …" } else { "" };
            return Err(format!("{locator} matches several elements ({}{more}); add nth (from 0) or describe it more closely", names.join(", ")));
        }
        Ok(found.pop())
    }

    fn describe(&self, node: &NodeRef) -> String {
        let v = self.on_node(node, "inspect", &[]).unwrap_or(Value::Null);
        v.get("what").and_then(Value::as_str).unwrap_or("an element").to_string()
    }

    /// Repeat `attempt` on the element `locator` means until it succeeds or `deadline` passes. An
    /// attempt fails with a reason that may pass (`Again`) or one that will not (`Stop`).
    fn with_element<T>(&self, locator: &Locator, deadline: Instant, mut attempt: impl FnMut(&NodeRef) -> Result<T, Problem>) -> Result<T, String> {
        locator.check()?;
        loop {
            let problem = match self.one(locator)? {
                None => format!("Nothing on the page matches {locator}"),
                Some(node) => match attempt(&node) {
                    Ok(v) => return Ok(v),
                    Err(Problem::Stop(e)) => return Err(e),
                    Err(Problem::Again(e)) => e,
                },
            };
            if Instant::now() >= deadline {
                self.on_site()?;
                return Err(problem);
            }
            std::thread::sleep(POLL);
        }
    }

    // ---- where to press ----

    /// The point of the page's viewport where a press reaches the element.
    fn point(&self, node: &NodeRef, locator: &Locator, options: Value) -> Result<(f64, f64), Problem> {
        let mut at = self.probe(node, locator, options)?;
        let mut frame = self.frame_of(node).map_err(Problem::Again)?;
        while let Some(owner) = frame.owner.clone() {
            let v = self.on_node(&owner, "framePoint", &[json!(at.0), json!(at.1)]).map_err(Problem::Again)?;
            if state(&v) == "offscreen" {
                // The element was scrolled to inside its frame; now the frame itself.
                self.on_node(&owner, "scroll", &[json!({})]).map_err(Problem::Again)?;
            }
            if state(&v) != "ok" {
                return Err(Problem::Again(refusal(&v, locator)));
            }
            at = xy(&v);
            frame = self.frame_of(&owner).map_err(Problem::Again)?;
        }
        Ok(at)
    }

    fn probe(&self, node: &NodeRef, locator: &Locator, options: Value) -> Result<(f64, f64), Problem> {
        let v = self.on_node(node, "probe", &[options]).map_err(Problem::Again)?;
        match state(&v) {
            "ok" => Ok(xy(&v)),
            // A ref's element does not come back; another locator finds the new one.
            "gone" if locator.reference.is_some() => Err(Problem::Stop(refusal(&v, locator))),
            _ => Err(Problem::Again(refusal(&v, locator))),
        }
    }

    fn mouse(&self, kind: &str, (x, y): (f64, f64), clicks: i64, held: bool) -> Result<(), String> {
        // A held button is always let go, wherever the press led.
        if kind != "mouseReleased" {
            self.on_site()?;
        }
        if let Some(r) = self.recording() {
            r.pointer((x, y), kind == "mousePressed");
        }
        let mut p = json!({ "type": kind, "x": x, "y": y, "button": "left", "buttons": i64::from(held), "clickCount": clicks });
        if kind == "mouseMoved" && !held {
            p["button"] = json!("none");
        }
        self.call("Input.dispatchMouseEvent", p).map(|_| ())
    }

    /// Move onto the element, then see that it is still what is there (a hover can open something).
    fn approach(&self, node: &NodeRef, locator: &Locator, enabled: bool) -> Result<(f64, f64), Problem> {
        let at = self.point(node, locator, json!({ "enabled": enabled }))?;
        self.mouse("mouseMoved", at, 0, false).map_err(Problem::Stop)?;
        self.point(node, locator, json!({ "enabled": enabled, "settle": false }))
    }

    // ---- actions ----

    /// Press the element (`count` 2 is a double click).
    pub fn click(&self, target: impl Into<Locator>, count: i64, wait: Duration) -> Result<(), String> {
        let locator = target.into();
        self.with_element(&locator, Instant::now() + wait, |node| {
            let at = self.approach(node, &locator, true)?;
            for n in 1..=count.clamp(1, 3) {
                self.mouse("mousePressed", at, n, true).map_err(Problem::Stop)?;
                self.mouse("mouseReleased", at, n, false).map_err(Problem::Stop)?;
            }
            Ok(())
        })
    }

    /// Move the pointer over the element (hover menus, tooltips).
    pub fn hover(&self, target: impl Into<Locator>, wait: Duration) -> Result<(), String> {
        let locator = target.into();
        self.with_element(&locator, Instant::now() + wait, |node| self.approach(node, &locator, false).map(|_| ()))
    }

    /// Set a checkbox, radio button or switch; true when it had to be pressed.
    pub fn check(&self, target: impl Into<Locator>, on: bool, wait: Duration) -> Result<bool, String> {
        let locator = target.into();
        let is_on = |node: &NodeRef| {
            let v = self.on_node(node, "inspect", &[]).map_err(Problem::Again)?;
            v.get("checked").and_then(Value::as_bool).ok_or_else(|| Problem::Stop(format!("{locator} is not a checkbox, radio button or switch")))
        };
        let deadline = Instant::now() + wait;
        let mut pressed = false;
        self.with_element(&locator, deadline, |node| {
            if is_on(node)? == on {
                return Ok(());
            }
            if pressed {
                return Err(Problem::Again(format!("{locator} was pressed and is still {}", if on { "not checked" } else { "checked" })));
            }
            let at = self.approach(node, &locator, true)?;
            self.mouse("mousePressed", at, 1, true).map_err(Problem::Stop)?;
            self.mouse("mouseReleased", at, 1, false).map_err(Problem::Stop)?;
            pressed = true;
            Err(Problem::Again(format!("{locator} did not change")))
        })?;
        Ok(pressed)
    }

    /// Replace the text of a field with `text`, as typed input; `submit` presses Enter. Returns what
    /// the field holds when that is something else (it formats, shortens or refuses what is typed).
    pub fn type_text(&self, target: impl Into<Locator>, text: &str, submit: bool, wait: Duration) -> Result<Option<String>, String> {
        self.type_into(target.into(), text, false, submit, wait)
    }

    /// The same with a password (`secret`): into a password field of a local page and nothing else,
    /// and never read back.
    pub fn type_password(&self, target: impl Into<Locator>, value: &str, submit: bool, wait: Duration) -> Result<(), String> {
        self.type_into(target.into(), value, true, submit, wait).map(|_| ())
    }

    fn type_into(&self, locator: Locator, text: &str, secret: bool, submit: bool, wait: Duration) -> Result<Option<String>, String> {
        let now = self.with_element(&locator, Instant::now() + wait, |node| {
            // Typing goes to the frame that has the keyboard, which only a press gives a frame
            // reliably. In the page itself the field is focused without one.
            if node.frame != self.target_id {
                let v = self.on_node(node, "inspect", &[]).map_err(Problem::Again)?;
                if v.get("value").is_some_and(|v| !v.is_null()) || v.get("text").is_some() {
                    let at = self.approach(node, &locator, true)?;
                    self.mouse("mousePressed", at, 1, true).map_err(Problem::Stop)?;
                    self.mouse("mouseReleased", at, 1, false).map_err(Problem::Stop)?;
                }
            }
            let v = self.on_node(node, "prepareText", &[json!(if secret { "" } else { text }), json!(secret)]).map_err(Problem::Again)?;
            match state(&v) {
                "set" => return Ok(None),
                "ok" => {}
                "disabled" | "readonly" => return Err(Problem::Again(refusal(&v, &locator))),
                "gone" if locator.reference.is_none() => return Err(Problem::Again(refusal(&v, &locator))),
                _ => return Err(Problem::Stop(refusal(&v, &locator))),
            }
            if text.is_empty() {
                self.press_key("Backspace").map_err(Problem::Stop)?;
            } else {
                // The page may have moved the keyboard on when the field got it.
                self.check_keyboard(if secret { Typing::Password } else { Typing::Text }).map_err(Problem::Stop)?;
                self.call("Input.insertText", json!({ "text": text })).map_err(Problem::Stop)?;
            }
            if secret {
                return Ok(None);
            }
            let now = self.on_node(node, "readText", &[]).unwrap_or(Value::Null);
            Ok(now.as_str().map(String::from))
        })?;
        if submit {
            self.press_key("Enter")?;
        }
        let same = |a: &str, b: &str| a.replace("\r\n", "\n").trim_end_matches('\n') == b.replace("\r\n", "\n").trim_end_matches('\n');
        Ok(now.filter(|n| !same(n, text)))
    }

    /// Choose `options` (labels or values) of a select. A list the page draws itself is opened with a
    /// press, and its option pressed. Returns the labels now chosen.
    pub fn select(&self, target: impl Into<Locator>, options: &[String], wait: Duration) -> Result<Vec<String>, String> {
        let locator = target.into();
        let deadline = Instant::now() + wait;
        let chosen = self.with_element(&locator, deadline, |node| {
            let v = self.on_node(node, "choose", &[json!(options)]).map_err(Problem::Again)?;
            match state(&v) {
                "ok" => Ok(Some(v.get("chosen").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect())),
                "custom" => Ok(None),
                "single" | "option-disabled" => Err(Problem::Stop(refusal(&v, &locator))),
                "gone" if locator.reference.is_some() => Err(Problem::Stop(refusal(&v, &locator))),
                // The page may still be filling the list.
                _ => Err(Problem::Again(refusal(&v, &locator))),
            }
        })?;
        if let Some(chosen) = chosen {
            return Ok(chosen);
        }
        for option in options {
            let item = Locator { role: Some("option".into()), name: Some(option.clone()), ..Default::default() };
            if self.matches(&item)?.is_empty() {
                self.click(&locator, 1, deadline.saturating_duration_since(Instant::now()))?;
            }
            self.click(&item, 1, deadline.saturating_duration_since(Instant::now()).max(Duration::from_secs(1)))
                .map_err(|e| format!("{locator} is not a native select; after opening it: {e}"))?;
        }
        Ok(options.to_vec())
    }

    /// Give the element the keyboard.
    pub fn focus(&self, target: &Locator, wait: Duration) -> Result<(), String> {
        self.with_element(target, Instant::now() + wait, |node| {
            let v = self.on_node(node, "focus", &[]).map_err(Problem::Again)?;
            if state(&v) == "ok" { Ok(()) } else { Err(Problem::Again(refusal(&v, target))) }
        })
    }

    /// Press a key or a chord (`keys::parse`) on whatever has the keyboard.
    pub fn press_key(&self, chord: &str) -> Result<(), String> {
        let key = keys::parse(chord)?;
        self.check_keyboard(if key.types() { Typing::Text } else { Typing::Nothing })?;
        for event in key.events() {
            self.call("Input.dispatchKeyEvent", event)?;
        }
        Ok(())
    }

    /// Whether a key may go to what has the keyboard now: not to a page or a frame the user has not
    /// let the agent use, no text to a password field, and a password to nothing but one on a local page.
    fn check_keyboard(&self, typing: Typing) -> Result<(), String> {
        self.on_site()?;
        if typing == Typing::Password {
            super::secret::check_page(&self.url())?;
        }
        let mut frame = Frame { id: self.target_id.clone(), session: self.session.clone(), url: String::new(), owner: None };
        let mut known: Option<(Vec<Frame>, Vec<Frame>)> = None;
        loop {
            let world = self.frame_world(&frame)?;
            let focused = self.action(&frame, world, "focused", Vec::new(), false)?;
            let Some(object) = focused.get("objectId") else {
                return if typing == Typing::Password { Err("Nothing on the page has the keyboard; nothing was typed".into()) } else { Ok(()) };
            };
            // Pierced: a closed shadow root shows a script its host only.
            let node = self.call_on(&frame.session, "DOM.describeNode", json!({ "objectId": object, "depth": -1, "pierce": true }))?;
            let node = node.get("node").cloned().unwrap_or(Value::Null);
            if typing == Typing::Text && may_be_password(&node) {
                return Err(NO_PASSWORDS.into());
            }
            if !matches!(node.get("localName").and_then(Value::as_str), Some("iframe" | "frame")) {
                return match typing {
                    Typing::Password if !may_be_password(&node) => Err("The page moved the keyboard out of the password field; nothing was typed".into()),
                    _ => Ok(()),
                };
            }
            let owner = NodeRef { frame: frame.id.clone(), backend: node.get("backendNodeId").and_then(Value::as_i64).unwrap_or(0) };
            if known.is_none() {
                known = Some(self.readable_frames()?);
            }
            let open = known.as_ref().and_then(|(open, _)| open.iter().find(|f| f.owner.as_ref() == Some(&owner)));
            frame = open.cloned().ok_or("The keyboard is in a frame of an outside site; browser_snapshot with frames asks the user to allow it")?;
            // One without an address of its own belongs to its parent.
            if typing == Typing::Password && frame.url.starts_with("http") {
                super::secret::check_page(&frame.url)?;
            }
        }
    }

    /// Scroll: the element into view; or, with `to` ("top" or "bottom") or a distance, the area it is
    /// in; without an element, the page. Returns where that area is now and how far it goes.
    pub fn scroll(&self, target: Option<Locator>, to: Option<&str>, dx: f64, dy: f64, wait: Duration) -> Result<(i64, i64), String> {
        let how = json!({ "to": to, "dx": dx, "dy": dy });
        let v = match target {
            Some(locator) => self.with_element(&locator, Instant::now() + wait, |node| {
                let v = self.on_node(node, "scroll", std::slice::from_ref(&how)).map_err(Problem::Again)?;
                if state(&v) == "ok" { Ok(v) } else { Err(Problem::Again(refusal(&v, &locator))) }
            })?,
            None => {
                let main = Frame { id: self.target_id.clone(), session: self.session.clone(), url: String::new(), owner: None };
                let world = self.frame_world(&main)?;
                self.action(&main, world, "scroll", vec![json!({ "value": null }), json!({ "value": how })], true)?
            }
        };
        let int = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0) as i64;
        Ok((int("top"), int("of")))
    }

    /// Drag one element onto another. A native drag (`draggable`) is carried on with drag events,
    /// since the pointer no longer moves in the page once it starts.
    pub fn drag(&self, from: impl Into<Locator>, to: impl Into<Locator>, wait: Duration) -> Result<(), String> {
        let (from, to) = (from.into(), to.into());
        let deadline = Instant::now() + wait;
        self.logs.lock().unwrap().dragged = None;
        self.call("Input.setInterceptDrags", json!({ "enabled": true }))?;
        let result = self.drag_between(&from, &to, deadline);
        let _ = self.call("Input.setInterceptDrags", json!({ "enabled": false }));
        result
    }

    fn drag_between(&self, from: &Locator, to: &Locator, deadline: Instant) -> Result<(), String> {
        // Both are looked at before anything is pressed: a target that is not there leaves nothing held.
        let end = self.with_element(to, deadline, |n| self.point(n, to, json!({ "enabled": false })))?;
        let start = self.with_element(from, deadline, |n| self.approach(n, from, true))?;
        self.mouse("mousePressed", start, 1, true)?;
        let result = (|| {
            const STEPS: i32 = 10;
            // The element being dragged often follows the pointer, so what is at the end point then
            // says nothing; the target is measured again only for having moved.
            let mut end = end;
            for i in 1..=STEPS {
                if i == STEPS / 2 {
                    if let Ok(Some(node)) = self.one(to) {
                        end = self.centre(&node).unwrap_or(end);
                    }
                }
                let part = f64::from(i) / f64::from(STEPS);
                self.mouse("mouseMoved", (start.0 + (end.0 - start.0) * part, start.1 + (end.1 - start.1) * part), 0, true)?;
                std::thread::sleep(Duration::from_millis(8));
                let data = self.logs.lock().unwrap().dragged.take();
                if let Some(data) = data {
                    for kind in ["dragEnter", "dragOver", "drop"] {
                        self.on_site()?;
                        self.call("Input.dispatchDragEvent", json!({ "type": kind, "x": end.0, "y": end.1, "data": data }))?;
                    }
                    return Ok(end);
                }
            }
            Ok::<_, String>(end)
        })();
        // Whatever happened, the button does not stay held.
        self.mouse("mouseReleased", *result.as_ref().unwrap_or(&end), 1, false)?;
        result.map(|_| ())
    }

    /// The middle of the element's box in the page's viewport, whatever may cover it.
    fn centre(&self, node: &NodeRef) -> Option<(f64, f64)> {
        let (x, y, w, h) = self.node_box(node).ok()?;
        Some((x + w / 2.0, y + h / 2.0))
    }

    /// Give a file input its files, or press what opens the page's file chooser and answer that.
    /// `permit` names the files for a page at the addresses it is given, or refuses; it is asked once
    /// before anything is pressed, and again, with the frames the input is in, when they are handed over.
    pub fn upload(&self, target: impl Into<Locator>, permit: Permit, wait: Duration) -> Result<(), String> {
        let locator = target.into();
        let deadline = Instant::now() + wait;
        permit(&[self.url()])?;
        let input = self.with_element(&locator, deadline, |node| self.file_input(node).map_err(Problem::Again))?;
        let input = match input {
            Some(found) => found,
            None => {
                self.logs.lock().unwrap().chooser = None;
                self.uploading.store(true, Ordering::SeqCst);
                let chosen = self.call("Page.setInterceptFileChooserDialog", json!({ "enabled": true })).and_then(|_| {
                    self.click(&locator, 1, deadline.saturating_duration_since(Instant::now()))?;
                    let until = Instant::now() + Duration::from_secs(2);
                    loop {
                        if let Some((frame, backend)) = self.logs.lock().unwrap().chooser.take() {
                            return Ok(NodeRef { frame, backend });
                        }
                        if Instant::now() >= until {
                            return Err(format!("{locator} is not a file input, and pressing it opened no file chooser"));
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                });
                self.uploading.store(false, Ordering::SeqCst);
                if self.answers_dialogs() {
                    // A tab of the user's own Chrome shows its file choosers again.
                    let _ = self.call("Page.setInterceptFileChooserDialog", json!({ "enabled": false }));
                }
                chosen?
            }
        };
        let (session, addresses) = self.addresses(&input)?;
        let files = permit(&addresses)?;
        self.on_site()?;
        self.call_on(&session, "DOM.setFileInputFiles", json!({ "files": files, "backendNodeId": input.backend })).map(|_| ())
    }

    /// The file input `node` stands for (`actions.js` `fileInput`), if any.
    fn file_input(&self, node: &NodeRef) -> Result<Option<NodeRef>, String> {
        let frame = self.frame_of(node)?;
        let world = self.frame_world(&frame)?;
        let r = self.call_on(&frame.session, "DOM.resolveNode", json!({ "backendNodeId": node.backend, "executionContextId": world, "objectGroup": OBJECTS }))?;
        let object = r.pointer("/object/objectId").cloned().ok_or("The element is gone")?;
        let input = self.action(&frame, world, "fileInput", vec![json!({ "objectId": object })], false)?;
        let Some(input) = input.get("objectId") else { return Ok(None) };
        let d = self.call_on(&frame.session, "DOM.describeNode", json!({ "objectId": input }))?;
        Ok(d.pointer("/node/backendNodeId").and_then(Value::as_i64).map(|backend| NodeRef { frame: frame.id, backend }))
    }

    /// The session of `node`'s frame, and the addresses of the page and of every frame from it down to
    /// `node`. A frame without an address of its own is its parent's.
    fn addresses(&self, node: &NodeRef) -> Result<(String, Vec<String>), String> {
        let frames = self.frames()?;
        let mut urls = vec![self.url()];
        let find = |id: &str| frames.iter().find(|f| f.id == id).ok_or("The element's frame is gone");
        let first = find(&node.frame)?;
        let mut frame = first;
        while let Some(owner) = &frame.owner {
            if !matches!(frame.url.as_str(), "about:srcdoc" | "about:blank") {
                urls.push(frame.url.clone());
            }
            frame = find(&owner.frame)?;
        }
        Ok((first.session.clone(), urls))
    }

    /// Let go of what the last action looked up.
    pub fn release(&self) {
        let sessions: Vec<String> = self.frame_sessions.lock().unwrap().values().cloned().collect();
        for s in std::iter::once(&self.session).chain(&sessions) {
            let _ = self.call_on(s, "Runtime.releaseObjectGroup", json!({ "objectGroup": OBJECTS }));
        }
    }

    // ---- what an element is like now ----

    /// The states (`actions.js` `inspect`) of the elements `locator` matches now.
    pub fn inspect(&self, locator: &Locator) -> Result<Vec<Value>, String> {
        locator.check()?;
        let nodes = match self.matches(locator) {
            Err(_) if locator.reference.is_some() => Vec::new(),
            other => other?,
        };
        let nodes: Vec<NodeRef> = match locator.nth {
            Some(n) => nodes.into_iter().skip(n).take(1).collect(),
            None => nodes,
        };
        Ok(nodes.iter().filter_map(|n| self.on_node(n, "inspect", &[]).ok()).filter(|v| v.get("gone").is_none()).collect())
    }

    /// The element's box in the page's viewport, scrolled into view: (x, y, width, height).
    pub(super) fn element_box(&self, target: impl Into<Locator>) -> Result<(f64, f64, f64, f64), String> {
        let locator = target.into();
        locator.check()?;
        let node = self.one(&locator)?.ok_or_else(|| format!("Nothing on the page matches {locator}"))?;
        let v = self.on_node(&node, "scroll", &[json!({})])?;
        if state(&v) != "ok" {
            return Err(refusal(&v, &locator));
        }
        self.node_box(&node)
    }

    fn node_box(&self, node: &NodeRef) -> Result<(f64, f64, f64, f64), String> {
        let mut frame = self.frame_of(node)?;
        let v = self.on_node(node, "box", &[])?;
        let n = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        let (mut x, mut y, w, h) = (n("x"), n("y"), n("width"), n("height"));
        if w <= 0.0 || h <= 0.0 {
            return Err("The element has no box (it is hidden or gone)".into());
        }
        while let Some(owner) = frame.owner.clone() {
            let v = self.on_node(&owner, "frameOrigin", &[json!(x), json!(y)])?;
            (x, y) = xy(&v);
            frame = self.frame_of(&owner)?;
        }
        Ok((x, y, w, h))
    }
}

/// Whether text typed on this focused element (`DOM.describeNode`, pierced) could go to a password
/// field: it is one, or has one in a shadow root, where the page alone sees which part is focused.
fn may_be_password(node: &Value) -> bool {
    is_password(node) || parts(node, "shadowRoots").any(holds_password)
}

fn holds_password(node: &Value) -> bool {
    is_password(node) || parts(node, "children").chain(parts(node, "shadowRoots")).any(holds_password)
}

fn is_password(node: &Value) -> bool {
    let attributes: Vec<&str> = parts(node, "attributes").filter_map(Value::as_str).collect();
    node.get("localName").and_then(Value::as_str) == Some("input")
        && attributes.chunks(2).any(|a| a[0].eq_ignore_ascii_case("type") && a.get(1).is_some_and(|v| v.trim().eq_ignore_ascii_case("password")))
}

fn parts<'a>(node: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    node.get(key).and_then(Value::as_array).into_iter().flatten()
}

fn xy(v: &Value) -> (f64, f64) {
    let n = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    (n("x"), n("y"))
}

/// Names the files for a page at the given addresses, or refuses.
type Permit<'a> = &'a dyn Fn(&[String]) -> Result<Vec<String>, String>;

/// Why an attempt failed.
enum Problem {
    /// The page may still get there.
    Again(String),
    /// It will not.
    Stop(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locator(v: Value) -> Locator {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn a_locator_describes_an_element_one_way() {
        for good in [json!({ "ref": "e1" }), json!({ "role": "button" }), json!({ "role": "button", "name": "Save" }), json!({ "text": "Hi", "nth": 1 }), json!({ "css": "#a", "exact": true })] {
            assert!(locator(good.clone()).check().is_ok(), "{good}");
        }
        for bad in [json!({}), json!({ "name": "Save" }), json!({ "text": "a", "css": "b" }), json!({ "ref": "e1", "role": "button" })] {
            assert!(locator(bad.clone()).check().is_err(), "{bad}");
        }
        assert!(serde_json::from_value::<Locator>(json!({ "xpath": "//a" })).is_err());
        assert_eq!(locator(json!({ "role": "button", "name": "Save", "nth": 2 })).to_string(), "button \"Save\" (nth 2)");
        assert_eq!(locator(json!({ "label": "Email" })).to_string(), "label \"Email\"");
    }

    #[test]
    fn a_frame_of_another_outside_site_needs_the_users_word() {
        let none = HashSet::new();
        let shop = "https://shop.example/cart";
        assert!(readable("http://localhost:3000/editor", shop, &none));
        assert!(readable("about:srcdoc", shop, &none));
        assert!(readable("https://shop.example/help", shop, &none));
        assert!(!readable("https://pay.example/form", shop, &none));
        assert!(!readable("https://pay.example/form", "http://localhost:3000/", &none));
        assert!(readable("https://pay.example/form", shop, &HashSet::from(["https://pay.example".to_string()])));
    }

    #[test]
    fn pressable_boxes_come_from_handlers_and_the_hand_cursor() {
        // html > div(hand) > span(hand, inherited); div with a handler; text under it.
        let shot = json!({
            "strings": ["auto", "pointer"],
            "documents": [{
                "nodes": { "backendNodeId": [1, 2, 3, 4, 5], "parentIndex": [-1, 0, 1, 0, 3], "nodeType": [1, 1, 1, 1, 3], "isClickable": { "index": [3] } },
                "layout": { "nodeIndex": [0, 1, 2, 3, 4], "styles": [[0], [1], [1], [0], []] },
            }],
        });
        assert_eq!(clickable(&shot), HashSet::from([2, 4]));
        assert!(clickable(&Value::Null).is_empty());
    }

    #[test]
    fn a_password_field_is_seen_also_in_a_shadow_root() {
        let field = |t: &str| json!({ "nodeType": 1, "localName": "input", "attributes": ["id", "p", "type", t] });
        assert!(may_be_password(&field("PassWord")));
        assert!(!may_be_password(&field("text")));
        let host = |inner: Value| json!({ "nodeType": 1, "localName": "x-login", "shadowRoots": [{ "nodeType": 11, "children": [{ "nodeType": 1, "localName": "div", "children": [inner] }] }] });
        assert!(may_be_password(&host(field("password"))));
        assert!(!may_be_password(&host(field("email"))));
        // A focused box around a field in the open: the field itself does not have the keyboard.
        assert!(!may_be_password(&json!({ "nodeType": 1, "localName": "div", "children": [field("password")] })));
    }

    #[test]
    fn a_frame_allowed_for_the_page_ends_with_it() {
        let mut g = FrameGrants { session: HashSet::from(["https://a.example".to_string()]), ..Default::default() };
        g.add("https://pay.example".into(), 3);
        assert_eq!(g.now(3).len(), 2);
        assert_eq!(g.now(4), HashSet::from(["https://a.example".to_string()]));
        assert_eq!(g.now(3).len(), 1);
    }

    #[test]
    fn a_refusal_says_what_is_in_the_way() {
        let at = Locator::from("e3");
        assert_eq!(refusal(&json!({ "state": "covered", "what": "button \"Pay\"", "by": "div.overlay" }), &at), "e3 (button \"Pay\") is covered by div.overlay");
        assert!(refusal(&json!({ "state": "missing", "wanted": "Mars", "options": ["Earth", "Venus"] }), &at).ends_with("it has: \"Earth\", \"Venus\""));
    }
}
