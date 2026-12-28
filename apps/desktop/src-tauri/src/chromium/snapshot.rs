//! The page as the agent reads it: Chrome's accessibility tree
//! (`Accessibility.getFullAXTree`) as an indented outline. Interactive nodes get
//! a ref (`e1`, `e2`, …) bound to their DOM node, for clicking and typing with
//! real input; an element keeps its ref for as long as its page is open. Frames
//! are read in their place, and an element that only a script makes pressable (a
//! `div` with a click handler) is listed as `clickable`. The format matches the
//! WebKit engine's `browser_snapshot`, so the tool reads the same on either engine.

use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const MAX_BYTES: usize = 60_000;

const INTERACTIVE: &[&str] = &[
    "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "menuitem",
    "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem",
];
/// Interactive roles whose children only repeat their name.
const LEAF: &[&str] = &["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "option", "menuitem", "switch", "slider", "spinbutton", "tab"];
/// Structure that carries nothing by itself: its children are shown in its place.
const TRANSPARENT: &[&str] = &["none", "generic", "presentation", "RootWebArea", "WebArea", "LineBreak", "InlineTextBox", "Section", "paragraph", "group", "div", "LabelText"];

#[derive(Debug, Default, PartialEq)]
pub struct Snapshot {
    pub text: String,
    pub truncated: bool,
    /// Addresses of the frames whose contents were left out because they are outside sites.
    pub outside: Vec<String>,
}

/// An element: its frame, and its backend DOM node id there.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct NodeRef {
    pub frame: String,
    pub backend: i64,
}

/// The refs of the page's current document. A number is never given to a second element, so a ref
/// from an earlier page is unknown rather than somebody else's.
#[derive(Debug, Default)]
pub struct Refs {
    by_ref: HashMap<String, NodeRef>,
    by_node: HashMap<NodeRef, String>,
    last: u64,
    /// The document they belong to (`Logs::documents`).
    document: u64,
}

impl Refs {
    /// Forget them all when the page has moved to another document since.
    pub fn follow(&mut self, document: u64) {
        if self.document != document {
            self.document = document;
            self.by_ref.clear();
            self.by_node.clear();
        }
    }

    pub fn get(&self, reference: &str) -> Option<&NodeRef> {
        self.by_ref.get(reference)
    }

    fn of(&mut self, node: NodeRef) -> String {
        if let Some(r) = self.by_node.get(&node) {
            return r.clone();
        }
        self.last += 1;
        let r = format!("e{}", self.last);
        self.by_ref.insert(r.clone(), node.clone());
        self.by_node.insert(node, r.clone());
        r
    }
}

/// One frame's document, as `build` reads it.
#[derive(Debug, Default)]
pub struct Doc {
    /// The `nodes` of `Accessibility.getFullAXTree`.
    pub nodes: Vec<Value>,
    /// Backend ids of elements a script made pressable.
    pub clickable: HashSet<i64>,
    /// The frames in it, by the backend id of their frame element.
    pub frames: HashMap<i64, Inner>,
}

/// What stands for a frame in its parent's outline.
#[derive(Debug, PartialEq)]
pub enum Inner {
    /// The id of a frame whose document was read.
    Read(String),
    /// The address of an outside site's frame, not read.
    Outside(String),
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(|x| x.get("value")).and_then(|x| x.as_str()).unwrap_or("")
}

fn prop<'a>(node: &'a Value, name: &str) -> Option<&'a Value> {
    node.get("properties")?.as_array()?.iter().find(|p| p.get("name").and_then(|n| n.as_str()) == Some(name))?.get("value")?.get("value")
}

fn clean(t: &str, max: usize) -> String {
    let one: String = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > max {
        one.chars().take(max).collect::<String>() + "…"
    } else {
        one
    }
}

/// Build the outline of the page whose main frame is `root`, from its frames' documents.
pub fn build(root: &str, docs: &HashMap<String, Doc>, refs: &mut Refs) -> Snapshot {
    let mut w = Walk { docs, refs, out: Snapshot::default(), lines: Vec::new(), size: 0 };
    w.doc(root, 0);
    w.out.text = w.lines.join("\n");
    w.out
}

type ById<'a> = HashMap<&'a str, &'a Value>;

fn children<'a>(node: &'a Value, by_id: &'a ById<'a>) -> impl Iterator<Item = &'a Value> {
    node.get("childIds").and_then(|c| c.as_array()).into_iter().flatten().filter_map(|id| id.as_str()).filter_map(|id| by_id.get(id).copied())
}

struct Walk<'a> {
    docs: &'a HashMap<String, Doc>,
    refs: &'a mut Refs,
    out: Snapshot,
    lines: Vec<String>,
    size: usize,
}

/// Where the walk is: the frame, its document, and the document's nodes by id.
struct At<'a> {
    frame: &'a str,
    doc: &'a Doc,
    by_id: &'a ById<'a>,
}

impl Walk<'_> {
    fn doc(&mut self, frame: &str, depth: usize) {
        let docs = self.docs;
        let Some(doc) = docs.get(frame) else { return };
        let by_id: ById = doc.nodes.iter().filter_map(|n| Some((n.get("nodeId")?.as_str()?, n))).collect();
        if let Some(root) = doc.nodes.iter().find(|n| n.get("parentId").is_none()).or_else(|| doc.nodes.first()) {
            self.node(root, depth, &At { frame, doc, by_id: &by_id });
        }
    }

    fn push(&mut self, depth: usize, line: &str) {
        let l = format!("{}{line}", "  ".repeat(depth.min(12)));
        self.size += l.len() + 1;
        self.lines.push(l);
    }

    fn children(&mut self, node: &Value, depth: usize, at: &At) {
        for c in children(node, at.by_id) {
            self.node(c, depth, at);
        }
    }

    /// The text of an element that only a script makes pressable; `None` when it is a box around
    /// controls of its own, or around nothing readable.
    fn pressable(&self, node: &Value, at: &At) -> Option<String> {
        if !at.doc.clickable.contains(&node.get("backendDOMNodeId")?.as_i64()?) {
            return None;
        }
        self.words(node, at)
    }

    /// The text in an element; `None` when it is long or empty, or there are controls in it.
    fn words(&self, node: &Value, at: &At) -> Option<String> {
        let mut words = Vec::new();
        let mut open: Vec<&Value> = vec![node];
        while let Some(n) = open.pop() {
            let role = s(n, "role");
            let ignored = n.get("ignored").and_then(|i| i.as_bool()).unwrap_or(false);
            if !ignored && (INTERACTIVE.contains(&role) || role == "Iframe") {
                return None;
            }
            if !ignored && matches!(role, "StaticText" | "image" | "img") {
                words.push(s(n, "name").to_string());
                if words.len() > 40 {
                    return None;
                }
                continue;
            }
            let kids: Vec<&Value> = children(n, at.by_id).collect();
            open.extend(kids.into_iter().rev());
        }
        let text = clean(&words.join(" "), 200);
        // A script often listens on a whole section; that is not something to press.
        (!text.is_empty() && !text.ends_with('…')).then_some(text)
    }

    fn node(&mut self, node: &Value, depth: usize, at: &At) {
        if self.size > MAX_BYTES {
            self.out.truncated = true;
            return;
        }
        let ignored = node.get("ignored").and_then(|i| i.as_bool()).unwrap_or(false);
        let role = s(node, "role");
        let name = clean(s(node, "name"), 120);
        let backend = node.get("backendDOMNodeId").and_then(|b| b.as_i64());

        // An editor (`contenteditable`) has no role of its own; the element the keyboard goes to is
        // its field.
        if !INTERACTIVE.contains(&role) && prop(node, "editable").and_then(Value::as_str) == Some("richtext") && prop(node, "focusable").and_then(Value::as_bool) == Some(true) {
            if let Some(backend) = backend {
                let r = self.refs.of(NodeRef { frame: at.frame.into(), backend });
                let quote = |t: &str| serde_json::to_string(t).unwrap_or_default();
                let (title, value) = (if name.is_empty() { String::new() } else { format!(" {}", quote(&name)) }, self.words(node, at).unwrap_or_default());
                let value = if value.is_empty() { String::new() } else { format!(" value={}", quote(&value)) };
                self.push(depth, &format!("textbox{title} [ref={r}]{value}"));
                return;
            }
        }
        // A press on a label is one on its field, which is listed itself.
        if !INTERACTIVE.contains(&role) && role != "LabelText" {
            if let (Some(text), Some(backend)) = (self.pressable(node, at), backend) {
                let r = self.refs.of(NodeRef { frame: at.frame.into(), backend });
                self.push(depth, &format!("clickable {} [ref={r}]", serde_json::to_string(&text).unwrap_or_default()));
                return;
            }
        }
        if ignored || (TRANSPARENT.contains(&role) && name.is_empty()) || (TRANSPARENT.contains(&role) && role != "group") {
            self.children(node, depth, at);
            return;
        }
        if role == "StaticText" {
            let t = clean(s(node, "name"), 300);
            if !t.is_empty() {
                self.push(depth, &serde_json::to_string(&t).unwrap_or_default());
            }
            return;
        }
        if role == "image" || role == "img" {
            if !name.is_empty() {
                self.push(depth, &format!("img {}", serde_json::to_string(&name).unwrap_or_default()));
            }
            return;
        }
        if role == "Iframe" {
            let title = if name.is_empty() { String::new() } else { format!(" {}", serde_json::to_string(&name).unwrap_or_default()) };
            match backend.and_then(|b| at.doc.frames.get(&b)) {
                Some(Inner::Read(frame)) => {
                    self.push(depth, &format!("iframe{title}"));
                    self.doc(frame, depth + 1);
                }
                Some(Inner::Outside(url)) => {
                    self.push(depth, &format!("iframe{title} (outside site {}, contents not read)", clean(url, 200)));
                    self.out.outside.push(url.clone());
                }
                None => self.push(depth, &format!("iframe{title} (contents not read)")),
            }
            return;
        }

        let mut line = if name.is_empty() { role.to_string() } else { format!("{role} {}", serde_json::to_string(&name).unwrap_or_default()) };
        if role == "heading" {
            if let Some(l) = prop(node, "level").and_then(|l| l.as_i64()) {
                line = format!("heading[{l}] {}", serde_json::to_string(&name).unwrap_or_default());
            }
        }
        let interactive = INTERACTIVE.contains(&role);
        if interactive {
            if let Some(backend) = backend {
                let r = self.refs.of(NodeRef { frame: at.frame.into(), backend });
                line.push_str(&format!(" [ref={r}]"));
            }
            let value = s(node, "value");
            // A password field's value comes masked; never show even that.
            if !value.is_empty() && !value.chars().all(|c| c == '•' || c == '*') {
                line.push_str(&format!(" value={}", serde_json::to_string(&clean(value, 120)).unwrap_or_default()));
            }
            match prop(node, "checked").and_then(|c| c.as_str()) {
                Some("true") => line.push_str(" [checked]"),
                Some("mixed") => line.push_str(" [mixed]"),
                _ => {}
            }
            if prop(node, "disabled").and_then(|d| d.as_bool()) == Some(true) {
                line.push_str(" [disabled]");
            }
            if let Some(e) = prop(node, "expanded").and_then(|e| e.as_bool()) {
                line.push_str(if e { " [expanded]" } else { " [collapsed]" });
            }
            if prop(node, "selected").and_then(|x| x.as_bool()) == Some(true) {
                line.push_str(" [selected]");
            }
            if let Some(url) = prop(node, "url").and_then(|u| u.as_str()) {
                line.push_str(&format!(" href={}", serde_json::to_string(&clean(url, 200)).unwrap_or_default()));
            }
        }
        self.push(depth, &line);
        // A named heading's children only repeat its name.
        if (interactive && LEAF.contains(&role)) || (role == "heading" && !name.is_empty()) {
            return;
        }
        self.children(node, depth + 1, at);
    }
}

/// What changed between two outlines: the lines that came (`+`) and went (`-`), in page order and
/// at most `max` bytes. Empty when they read the same.
pub fn changes(before: &str, after: &str, max: usize) -> String {
    let count = |text: &str| {
        let mut m: HashMap<String, i64> = HashMap::new();
        for l in text.lines() {
            *m.entry(l.trim_start().to_string()).or_default() += 1;
        }
        m
    };
    let extra = |from: &str, mut other: HashMap<String, i64>, sign: char| -> Vec<String> {
        from.lines()
            .map(str::trim_start)
            .filter(|l| {
                let n = other.entry(l.to_string()).or_default();
                *n -= 1;
                *n < 0
            })
            .map(|l| format!("{sign} {l}"))
            .collect()
    };
    let mut lines = extra(after, count(before), '+');
    lines.extend(extra(before, count(after), '-'));
    limit(&lines, max)
}

/// The first `lines` that fit into `max` bytes, and how many were left out.
pub fn limit(lines: &[String], max: usize) -> String {
    let mut size = 0;
    let kept = lines.iter().take_while(|l| { size += l.len() + 1; size <= max }).count();
    let mut text = lines[..kept].join("\n");
    if kept < lines.len() {
        text.push_str(&format!("\n[{} more lines]", lines.len() - kept));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A page of one frame, `main`.
    fn page(nodes: Vec<Value>) -> HashMap<String, Doc> {
        HashMap::from([("main".to_string(), Doc { nodes, ..Default::default() })])
    }

    fn n(id: &str, parent: Option<&str>, role: &str, name: &str, kids: &[&str], backend: i64) -> Value {
        let mut v = json!({
            "nodeId": id, "ignored": false,
            "role": { "type": "role", "value": role },
            "name": { "type": "computedString", "value": name },
            "childIds": kids, "backendDOMNodeId": backend,
        });
        if let Some(p) = parent {
            v["parentId"] = json!(p);
        }
        v
    }

    #[test]
    fn interactive_nodes_get_refs_and_structure_collapses() {
        let mut h = n("3", Some("2"), "heading", "Settings", &[], 30);
        h["properties"] = json!([{ "name": "level", "value": { "type": "integer", "value": 1 } }]);
        let mut input = n("6", Some("4"), "textbox", "Email", &[], 60);
        input["value"] = json!({ "type": "string", "value": "a@b.c" });
        let mut pass = n("8", Some("4"), "textbox", "Password", &[], 80);
        pass["value"] = json!({ "type": "string", "value": "•••••" });
        let mut check = n("9", Some("4"), "checkbox", "Remember me", &[], 90);
        check["properties"] = json!([{ "name": "checked", "value": { "type": "tristate", "value": "true" } }]);
        let mut ignored = n("10", Some("4"), "generic", "", &["11"], 100);
        ignored["ignored"] = json!(true);
        let nodes = vec![
            n("1", None, "RootWebArea", "Pick test", &["2"], 1),
            n("2", Some("1"), "generic", "", &["3", "4"], 2),
            h,
            n("4", Some("2"), "form", "", &["5", "6", "8", "9", "10"], 40),
            n("5", Some("4"), "StaticText", "Your   details", &[], 50),
            input,
            pass,
            check,
            ignored,
            n("11", Some("10"), "button", "Save changes", &["12"], 110),
            n("12", Some("11"), "StaticText", "Save changes", &[], 120),
        ];
        let mut refs = Refs::default();
        let snap = build("main", &page(nodes), &mut refs);
        assert_eq!(
            snap.text,
            [
                "heading[1] \"Settings\"",
                "form",
                "  \"Your details\"",
                "  textbox \"Email\" [ref=e1] value=\"a@b.c\"",
                "  textbox \"Password\" [ref=e2]",
                "  checkbox \"Remember me\" [ref=e3] [checked]",
                "  button \"Save changes\" [ref=e4]",
            ]
            .join("\n")
        );
        assert_eq!(refs.get("e4"), Some(&NodeRef { frame: "main".into(), backend: 110 }));
        assert_eq!(refs.get("e5"), None);
        assert!(!snap.truncated);
    }

    #[test]
    fn an_element_keeps_its_ref_and_no_number_is_used_twice() {
        let doc = |ids: &[i64]| {
            let kids: Vec<String> = ids.iter().map(|i| i.to_string()).collect();
            let mut nodes = vec![n("r", None, "RootWebArea", "", &kids.iter().map(String::as_str).collect::<Vec<_>>(), 1)];
            nodes.extend(ids.iter().map(|i| n(&i.to_string(), Some("r"), "button", &format!("b{i}"), &[], *i)));
            page(nodes)
        };
        let mut refs = Refs::default();
        assert_eq!(build("main", &doc(&[10, 20]), &mut refs).text, "button \"b10\" [ref=e1]\nbutton \"b20\" [ref=e2]");
        // One went, one came before the other: the one that stayed is still e2.
        assert_eq!(build("main", &doc(&[30, 20]), &mut refs).text, "button \"b30\" [ref=e3]\nbutton \"b20\" [ref=e2]");
        refs.follow(1);
        assert_eq!(refs.get("e2"), None);
        assert_eq!(build("main", &doc(&[20]), &mut refs).text, "button \"b20\" [ref=e4]");
    }

    #[test]
    fn frames_are_read_in_place_and_outside_ones_are_named() {
        let mut docs = page(vec![
            n("1", None, "RootWebArea", "", &["2", "3", "4"], 1),
            n("2", Some("1"), "Iframe", "Editor", &[], 20),
            n("3", Some("1"), "Iframe", "", &[], 30),
            n("4", Some("1"), "Iframe", "", &[], 40),
        ]);
        docs.get_mut("main").unwrap().frames = HashMap::from([(20, Inner::Read("child".into())), (30, Inner::Outside("https://pay.example/x".into()))]);
        docs.insert("child".into(), Doc { nodes: vec![n("1", None, "RootWebArea", "", &["2"], 1), n("2", Some("1"), "button", "Bold", &[], 20)], ..Default::default() });
        let mut refs = Refs::default();
        let snap = build("main", &docs, &mut refs);
        assert_eq!(
            snap.text,
            "iframe \"Editor\"\n  button \"Bold\" [ref=e1]\niframe (outside site https://pay.example/x, contents not read)\niframe (contents not read)"
        );
        assert_eq!(snap.outside, ["https://pay.example/x"]);
        assert_eq!(refs.get("e1"), Some(&NodeRef { frame: "child".into(), backend: 20 }));
    }

    #[test]
    fn a_scripts_pressable_box_is_listed_unless_it_holds_controls() {
        let mut docs = page(vec![
            n("1", None, "RootWebArea", "", &["2", "5"], 1),
            n("2", Some("1"), "generic", "", &["3", "4"], 20),
            n("3", Some("2"), "StaticText", "Open", &[], 21),
            n("4", Some("2"), "StaticText", "card", &[], 22),
            n("5", Some("1"), "generic", "", &["6"], 50),
            n("6", Some("5"), "button", "Save", &[], 60),
        ]);
        docs.get_mut("main").unwrap().clickable = HashSet::from([20, 50]);
        let snap = build("main", &docs, &mut Refs::default());
        assert_eq!(snap.text, "clickable \"Open card\" [ref=e1]\nbutton \"Save\" [ref=e2]");
    }

    #[test]
    fn an_editor_is_a_field_with_its_text() {
        let mut editor = n("2", Some("1"), "generic", "Note", &["3"], 20);
        let property = |name: &str, value: Value| json!({ "name": name, "value": { "value": value } });
        editor["properties"] = json!([property("focusable", json!(true)), property("editable", json!("richtext"))]);
        let mut inner = n("3", Some("2"), "generic", "", &["4"], 21);
        inner["properties"] = json!([property("editable", json!("richtext"))]);
        let docs = page(vec![n("1", None, "RootWebArea", "", &["2"], 1), editor, inner, n("4", Some("3"), "StaticText", "Hello", &[], 22)]);
        assert_eq!(build("main", &docs, &mut Refs::default()).text, "textbox \"Note\" [ref=e1] value=\"Hello\"");
    }

    #[test]
    fn changes_name_what_came_and_went() {
        let before = "heading[1] \"Cart\"\n  \"1 item\"\n  button \"Pay\" [ref=e1]";
        assert_eq!(changes(before, before, 100), "");
        // Only deeper than before: the same lines.
        assert_eq!(changes(before, &before.replace("  ", "    "), 100), "");
        let after = "heading[1] \"Cart\"\n  \"2 items\"\n  \"2 items\"\n  button \"Pay\" [ref=e1]";
        assert_eq!(changes(before, after, 100), "+ \"2 items\"\n+ \"2 items\"\n- \"1 item\"");
        assert_eq!(changes(before, after, 14), "+ \"2 items\"\n[2 more lines]");
    }

    #[test]
    fn a_huge_page_is_cut_and_says_so() {
        let mut nodes = vec![n("r", None, "RootWebArea", "", &[], 1)];
        let kids: Vec<String> = (0..5000).map(|i| format!("t{i}")).collect();
        nodes[0]["childIds"] = json!(kids);
        for (i, k) in kids.iter().enumerate() {
            nodes.push(n(k, Some("r"), "StaticText", &format!("line {i} with some text to fill the outline"), &[], 0));
        }
        let snap = build("main", &page(nodes), &mut Refs::default());
        assert!(snap.truncated);
        assert!(snap.text.len() < MAX_BYTES + 200);
    }
}
