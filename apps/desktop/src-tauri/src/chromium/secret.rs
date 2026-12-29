//! Passwords for signing in to a page of the user's own machine. The agent names an environment
//! variable and never gets its value: the value goes only into a password field, only of a local
//! page, and is taken out of what the browser tools answer, should the page show it.
//!
//! Only names with `PREFIX` work: they are the ones the user set for this, and not, say, a
//! provider's key, which a page the agent wrote could ask for.

use std::collections::HashMap;
use tauri::Url;

pub const PREFIX: &str = "KERYX_TEST_";
/// Shorter values would take ordinary words out of the answers with them.
const SHORTEST_HIDDEN: usize = 4;

/// Whether `name` is one the agent may use; seen before any step runs.
pub fn check_name(name: &str) -> Result<(), String> {
    let rest = name.strip_prefix(PREFIX).unwrap_or("");
    match !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        true => Ok(()),
        false => Err(format!("text_env takes the name of an environment variable that begins with {PREFIX}, such as {PREFIX}PASSWORD")),
    }
}

pub fn value(env: &HashMap<String, String>, name: &str) -> Result<String, String> {
    check_name(name)?;
    env.get(name).filter(|v| !v.is_empty()).cloned().ok_or_else(|| {
        format!("{name} is not set. Ask the user to export it in their shell profile and to start Keryx again; do not ask them for the value.")
    })
}

/// A page a password may go to: one of the user's own machine.
pub fn check_page(url: &str) -> Result<(), String> {
    match Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && super::consent::is_local(&u) => Ok(()),
        _ => Err("A password goes only to a page on the user's own machine, such as localhost".into()),
    }
}

/// `text` without the values of the variables the agent may name.
pub fn hide(env: &HashMap<String, String>, mut text: String) -> String {
    let mut known: Vec<_> = env.iter().filter(|(k, v)| k.starts_with(PREFIX) && v.chars().count() >= SHORTEST_HIDDEN).collect();
    // A value that holds another goes first.
    known.sort_by_key(|(k, v)| (std::cmp::Reverse(v.len()), k.as_str()));
    for (name, value) in known {
        let shown = format!("[{name}]");
        text = text.replace(value.as_str(), &shown);
        let quoted = serde_json::to_string(value).unwrap_or_default();
        // As in JSON, in the address of a form sent by GET, and as scripts put it in an address.
        for other in [quoted[1..quoted.len() - 1].to_string(), escaped(value, "*-._", true), escaped(value, "-_.!~*'()", false)] {
            if other != *value {
                text = text.replace(&other, &shown);
            }
        }
    }
    text
}

/// `value` percent-encoded but for letters, digits and `kept`.
fn escaped(value: &str, kept: &str, plus: bool) -> String {
    value.bytes().fold(String::new(), |mut out, b| {
        match b {
            b if b.is_ascii_alphanumeric() || kept.as_bytes().contains(&b) => out.push(b as char),
            b' ' if plus => out.push('+'),
            b => out.push_str(&format!("%{b:02X}")),
        }
        out
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env() -> HashMap<String, String> {
        [("KERYX_TEST_PASSWORD", "s3cret\"x"), ("KERYX_TEST_LONG", "s3cret\"x-and-more"), ("KERYX_TEST_PIN", "12"), ("KERYX_TEST_EMPTY", ""), ("ANTHROPIC_API_KEY", "sk-1")]
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .into()
    }

    #[test]
    fn only_a_variable_made_for_tests_is_used() {
        assert_eq!(value(&env(), "KERYX_TEST_PASSWORD").unwrap(), "s3cret\"x");
        for bad in ["ANTHROPIC_API_KEY", "KERYX_TEST_", "KERYX_TEST_A B", "", "keryx_test_password"] {
            assert!(value(&env(), bad).unwrap_err().contains("text_env takes"), "{bad}");
        }
        for unset in ["KERYX_TEST_NONE", "KERYX_TEST_EMPTY"] {
            assert!(value(&env(), unset).unwrap_err().contains("is not set"), "{unset}");
        }
    }

    #[test]
    fn a_password_goes_to_a_local_page_only() {
        for good in ["http://localhost:3000/login", "http://127.0.0.1/", "https://app.test/"] {
            assert!(check_page(good).is_ok(), "{good}");
        }
        for bad in ["https://shop.example/", "http://localhost.shop.example/", "about:blank", "data:text/html,x", ""] {
            assert!(check_page(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_value_in_an_address_is_hidden() {
        let env = [("KERYX_TEST_PASSWORD".to_string(), "p w!é&".to_string())].into();
        for url in ["/login?p=p+w%21%C3%A9%26&x=1", "/login?p=p%20w!%C3%A9%26&x=1"] {
            assert_eq!(hide(&env, url.into()), "/login?p=[KERYX_TEST_PASSWORD]&x=1");
        }
    }

    #[test]
    fn a_value_the_page_shows_is_hidden() {
        let hidden = hide(&env(), "typed s3cret\"x, s3cret\"x-and-more and \"s3cret\\\"x\"; pin 12; sk-1".into());
        assert_eq!(hidden, "typed [KERYX_TEST_PASSWORD], [KERYX_TEST_LONG] and \"[KERYX_TEST_PASSWORD]\"; pin 12; sk-1");
    }
}
