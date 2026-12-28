//! Keys by name for the agent: one key (`Enter`, `a`, `F5`) or a chord (`Meta+Shift+K`).

use super::engine::editing_command;
use serde_json::{json, Value};

const ALT: i64 = 1;
const CTRL: i64 = 2;
const META: i64 = 4;
const SHIFT: i64 = 8;

#[derive(Debug, PartialEq)]
pub struct Key {
    pub key: String,
    pub code: String,
    /// The Windows virtual key code, which pages read as `keyCode`.
    pub vk: i64,
    /// What the key types; empty for a key that types nothing.
    pub text: String,
    /// CDP's modifier bit mask.
    pub modifiers: i64,
}

fn modifier(name: &str) -> Option<i64> {
    Some(match name.to_ascii_lowercase().as_str() {
        "alt" | "option" => ALT,
        "control" | "ctrl" => CTRL,
        "meta" | "cmd" | "command" => META,
        "shift" => SHIFT,
        // The platform's own shortcut key, as pages test for it.
        "mod" | "controlormeta" => if cfg!(target_os = "macos") { META } else { CTRL },
        _ => return None,
    })
}

fn named(key: &str) -> Option<(&'static str, i64)> {
    Some(match key.to_ascii_lowercase().as_str() {
        "enter" | "return" => ("Enter", 13),
        "tab" => ("Tab", 9),
        "escape" | "esc" => ("Escape", 27),
        "backspace" => ("Backspace", 8),
        "delete" => ("Delete", 46),
        "insert" => ("Insert", 45),
        "arrowup" | "up" => ("ArrowUp", 38),
        "arrowdown" | "down" => ("ArrowDown", 40),
        "arrowleft" | "left" => ("ArrowLeft", 37),
        "arrowright" | "right" => ("ArrowRight", 39),
        "home" => ("Home", 36),
        "end" => ("End", 35),
        "pageup" => ("PageUp", 33),
        "pagedown" => ("PageDown", 34),
        _ => return None,
    })
}

/// The US keyboard's punctuation: (plain, shifted, code, virtual key code).
const PUNCTUATION: &[(char, char, &str, i64)] = &[
    ('`', '~', "Backquote", 192),
    ('-', '_', "Minus", 189),
    ('=', '+', "Equal", 187),
    ('[', '{', "BracketLeft", 219),
    (']', '}', "BracketRight", 221),
    ('\\', '|', "Backslash", 220),
    (';', ':', "Semicolon", 186),
    ('\'', '"', "Quote", 222),
    (',', '<', "Comma", 188),
    ('.', '>', "Period", 190),
    ('/', '?', "Slash", 191),
    ('0', ')', "Digit0", 48),
    ('1', '!', "Digit1", 49),
    ('2', '@', "Digit2", 50),
    ('3', '#', "Digit3", 51),
    ('4', '$', "Digit4", 52),
    ('5', '%', "Digit5", 53),
    ('6', '^', "Digit6", 54),
    ('7', '&', "Digit7", 55),
    ('8', '*', "Digit8", 56),
    ('9', '(', "Digit9", 57),
];

/// Read a key or a chord: modifiers and one key, joined by `+`.
pub fn parse(chord: &str) -> Result<Key, String> {
    let unknown = || format!("Unknown key {chord:?}: use a character, Enter, Tab, Escape, Backspace, Delete, Insert, Space, Home, End, PageUp, PageDown, ArrowUp/Down/Left/Right or F1–F12, after any of Shift+, Control+, Alt+, Meta+ or Mod+");
    let mut modifiers = 0;
    let mut rest = chord;
    // A lone "+" (also after a modifier) is the key itself.
    while let Some((first, more)) = rest.split_once('+').filter(|(first, more)| !first.is_empty() && !more.is_empty()) {
        modifiers |= modifier(first.trim()).ok_or_else(unknown)?;
        rest = more;
    }
    let name = if rest == " " { rest } else { rest.trim() };
    if let Some((key, vk)) = named(name) {
        let text = if key == "Enter" { "\r" } else { "" };
        return Ok(Key { key: key.into(), code: key.into(), vk, text: text.into(), modifiers });
    }
    if name == " " || name.eq_ignore_ascii_case("space") {
        return Ok(Key { key: " ".into(), code: "Space".into(), vk: 32, text: " ".into(), modifiers });
    }
    if let Some(n) = name.strip_prefix(['F', 'f']).and_then(|n| n.parse::<i64>().ok()).filter(|n| (1..=12).contains(n)) {
        return Ok(Key { key: format!("F{n}"), code: format!("F{n}"), vk: 111 + n, text: String::new(), modifiers });
    }
    let mut chars = name.chars();
    let (Some(c), None) = (chars.next(), chars.next()) else { return Err(unknown()) };
    if let Some((plain, shifted, code, vk)) = PUNCTUATION.iter().find(|(p, s, ..)| *p == c || *s == c) {
        if c == *shifted {
            modifiers |= SHIFT;
        }
        let c = if modifiers & SHIFT != 0 { *shifted } else { *plain };
        return Ok(Key { key: c.into(), code: (*code).into(), vk: *vk, text: c.into(), modifiers });
    }
    if c.is_ascii_alphabetic() {
        // `Meta+K` means the shortcut, not a capital letter: only a letter alone brings its Shift.
        if c.is_ascii_uppercase() && modifiers == 0 {
            modifiers |= SHIFT;
        }
        let upper = c.to_ascii_uppercase();
        let typed = if modifiers & SHIFT != 0 { upper } else { c.to_ascii_lowercase() };
        return Ok(Key { key: typed.into(), code: format!("Key{upper}"), vk: upper as i64, text: typed.into(), modifiers });
    }
    if c.is_control() {
        return Err(unknown());
    }
    // Another alphabet: the character, without a place on the keyboard.
    Ok(Key { key: c.into(), code: String::new(), vk: 0, text: c.into(), modifiers })
}

impl Key {
    /// Whether it puts a character into a field: a chord is a shortcut, and Enter submits.
    pub fn types(&self) -> bool {
        self.sends_text() && self.key != "Enter"
    }

    fn sends_text(&self) -> bool {
        !self.text.is_empty() && self.modifiers & (CTRL | META | ALT) == 0
    }

    /// The `Input.dispatchKeyEvent` calls that press and release it.
    pub fn events(&self) -> [Value; 2] {
        let types = self.sends_text();
        let base = json!({ "key": self.key, "code": self.code, "windowsVirtualKeyCode": self.vk, "nativeVirtualKeyCode": self.vk, "modifiers": self.modifiers });
        let mut down = base.clone();
        down["type"] = json!(if types { "keyDown" } else { "rawKeyDown" });
        if types {
            down["text"] = json!(self.text);
            down["unmodifiedText"] = json!(self.text);
        }
        // Chrome without a window leaves macOS editing chords to its driver. The clipboard is the
        // user's, so the agent's chords neither fill it nor (they have no such command) read it.
        if let Some(c) = editing_command(&self.key, &self.code, self.modifiers).filter(|c| !matches!(*c, "copy" | "cut")) {
            down["commands"] = json!([c]);
        }
        let mut up = base;
        up["type"] = json!("keyUp");
        [down, up]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn short(chord: &str) -> (String, String, i64, String, i64) {
        let k = parse(chord).unwrap();
        (k.key, k.code, k.vk, k.text, k.modifiers)
    }

    #[test]
    fn keys_and_chords_are_read() {
        let k = |key: &str, code: &str, vk, text: &str, m| (key.to_string(), code.to_string(), vk, text.to_string(), m);
        assert_eq!(short("Enter"), k("Enter", "Enter", 13, "\r", 0));
        assert_eq!(short("a"), k("a", "KeyA", 65, "a", 0));
        assert_eq!(short("A"), k("A", "KeyA", 65, "A", SHIFT));
        assert_eq!(short("Control+A"), k("a", "KeyA", 65, "a", CTRL));
        assert_eq!(short("Meta+Shift+K"), k("K", "KeyK", 75, "K", META | SHIFT));
        assert_eq!(short("?"), k("?", "Slash", 191, "?", SHIFT));
        assert_eq!(short("Shift+/"), k("?", "Slash", 191, "?", SHIFT));
        assert_eq!(short("+"), k("+", "Equal", 187, "+", SHIFT));
        assert_eq!(short("Control++"), k("+", "Equal", 187, "+", CTRL | SHIFT));
        assert_eq!(short("Space"), k(" ", "Space", 32, " ", 0));
        assert_eq!(short("F5"), k("F5", "F5", 116, "", 0));
        assert_eq!(short("ф"), k("ф", "", 0, "ф", 0));
        for bad in ["", "F13", "Hyper+a", "word", "Shift+"] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_shortcut_types_nothing_and_leaves_the_clipboard_alone() {
        let [down, up] = parse("Meta+a").unwrap().events();
        assert_eq!((down["type"].as_str(), down.get("text"), down["commands"][0].as_str()), (Some("rawKeyDown"), None, Some("selectAll")));
        assert_eq!(up["type"], "keyUp");
        for clipboard in ["Meta+c", "Meta+x", "Meta+v"] {
            assert_eq!(parse(clipboard).unwrap().events()[0].get("commands"), None, "{clipboard}");
        }
        assert_eq!(parse("b").unwrap().events()[0]["text"], "b");
        assert!(["b", "Space", "Shift+1"].iter().all(|k| parse(k).unwrap().types()));
        assert!(!["Enter", "Tab", "Meta+a", "Backspace"].iter().any(|k| parse(k).unwrap().types()));
    }
}
