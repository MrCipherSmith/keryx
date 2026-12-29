//! The Chromium engine of the browser panel (Phase 1 of
//! docs/requirements/desktop-browser/analysis.md): a Chrome process per
//! project window, driven over the Chrome DevTools Protocol.
//!
//! - `launch`: find Chrome, start it with a per-project profile and a debugging
//!   port on 127.0.0.1, stop it with the window.
//! - `cdp`: a CDP client over that port's WebSocket (calls, flat sessions, events).
//! - `cancel`: whether the agent still waits for the call.
//! - `page`: one tab: navigation and waiting for it, screenshots, and console and
//!   network logs.
//! - `agent`: what the agent does on a page: locators, checked actions, frames.
//! - `scenario`: the agent's steps, one at a time or a whole run in one call.
//! - `record`: a video of a run; `mp4`: its file.
//! - `snapshot`: the accessibility tree as the outline the agent reads.
//!
//! The panel's WebKit engine stays as the fallback (owner decision 3).

pub mod agent;
pub mod cancel;
pub mod cdp;
pub mod consent;
pub mod cookies;
pub mod engine;
pub mod external;
pub mod keys;
pub mod launch;
pub mod mp4;
pub mod page;
pub mod record;
pub mod scenario;
pub mod secret;
pub mod snapshot;
pub mod tools;
pub mod ws;
