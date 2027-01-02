//! The few WKWebView calls Tauri does not expose, for the browser panel (D-13):
//! JavaScript with a result in a chosen content world, a snapshot as PNG, and
//! back/forward, and positioning in the window's content area. WebKit calls
//! run on the main thread through `Webview::with_webview`. Callers waiting for
//! a result over a channel must call from another thread.

use crate::browser::Bounds;
use std::sync::mpsc;
use std::time::Duration;
use tauri::Webview;

pub const JS_TIMEOUT: Duration = Duration::from_secs(15);

/// Where page JavaScript runs: `Page` sees the page's own globals (the console
/// shim lives there); `Client` shares the DOM but not the page's globals, so a
/// page cannot tamper with the agent's helpers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum World {
    Page,
    Client,
}

/// The major macOS version (14 for Sonoma), 0 when unknown.
#[cfg(target_os = "macos")]
pub fn macos_major() -> isize {
    objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion().majorVersion
}

#[cfg(not(target_os = "macos"))]
pub fn macos_major() -> isize {
    0
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect, NSSize, NSString};
    use objc2_web_kit::{WKContentWorld, WKSnapshotConfiguration, WKWebView};
    use std::sync::Mutex;

    fn content_frame(content: NSRect, bounds: Bounds) -> NSRect {
        // The panel uses a top-left origin. AppKit's window coordinates use bottom-left.
        NSRect::new(
            NSPoint::new(
                content.origin.x + bounds.x,
                content.origin.y + content.size.height - bounds.y - bounds.height,
            ),
            NSSize::new(bounds.width, bounds.height),
        )
    }

    pub fn show_in_content(webview: &Webview, bounds: Bounds) -> tauri::Result<()> {
        webview.with_webview(move |pw| {
            // SAFETY: `with_webview` supplies a live WKWebView on the main thread.
            let wk = unsafe { &*(pw.inner() as *const WKWebView) };
            // SAFETY: the view hierarchy is accessed on the main thread.
            let Some(parent) = (unsafe { wk.superview() }) else { return };
            let Some(window) = wk.window() else { return };
            // The project page starts below the title bar, while the tabs' parent can span
            // the full window. Use AppKit's content area, which also follows fullscreen.
            let frame = content_frame(window.contentLayoutRect(), bounds);
            wk.setFrame(parent.convertRect_fromView(frame, None));
            wk.setHidden(false);
        })
    }

    fn on_webview<T: Send + 'static>(
        webview: &Webview,
        timeout: Duration,
        f: impl FnOnce(&WKWebView, MainThreadMarker, mpsc::Sender<Result<T, String>>) + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = mpsc::channel();
        let err_tx = tx.clone();
        webview
            .with_webview(move |pw| {
                // SAFETY: `with_webview` runs this on the main thread.
                let mtm = unsafe { MainThreadMarker::new_unchecked() };
                // SAFETY: on macOS `inner()` is the WKWebView, alive for this call.
                let wk = unsafe { &*(pw.inner() as *const WKWebView) };
                f(wk, mtm, tx);
            })
            .map_err(|e| {
                let _ = err_tx.send(Err(e.to_string()));
                e.to_string()
            })?;
        rx.recv_timeout(timeout).unwrap_or_else(|_| Err("The page did not answer in time".into()))
    }

    fn error_text(error: *mut NSError) -> String {
        // SAFETY: WebKit passes a valid NSError or null.
        match unsafe { error.as_ref() } {
            Some(e) => e.localizedDescription().to_string(),
            None => "unknown error".into(),
        }
    }

    /// Run `body` as the body of an async function; it must `return` a string
    /// (JSON for structured results).
    pub fn call_js(webview: &Webview, body: String, world: World) -> Result<String, String> {
        call_js_within(webview, body, world, JS_TIMEOUT)
    }

    /// `call_js` with its own time limit, for a script that waits on the user (the element picker).
    pub fn call_js_within(webview: &Webview, body: String, world: World, timeout: Duration) -> Result<String, String> {
        on_webview(webview, timeout, move |wk, mtm, tx| {
            let tx = Mutex::new(Some(tx));
            let block = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
                let Some(tx) = tx.lock().unwrap().take() else { return };
                if !error.is_null() {
                    let _ = tx.send(Err(error_text(error)));
                    return;
                }
                // SAFETY: a non-null result is a valid object for the block's duration.
                let text = unsafe { result.as_ref() }
                    .and_then(|o| o.downcast_ref::<NSString>())
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                let _ = tx.send(Ok(text));
            });
            let body = NSString::from_str(&body);
            let args: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
            // SAFETY: plain WebKit calls on the main thread with valid arguments.
            unsafe {
                let world = match world {
                    World::Page => WKContentWorld::pageWorld(mtm),
                    World::Client => WKContentWorld::defaultClientWorld(mtm),
                };
                wk.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                    &body,
                    Some(&args),
                    None,
                    &world,
                    Some(&block),
                );
            }
        })
    }

    /// The visible part of the page as PNG bytes.
    pub fn snapshot_png(webview: &Webview) -> Result<Vec<u8>, String> {
        snapshot(webview, None)
    }

    /// A PNG of one rectangle of the page, in the view's points (the page's CSS pixels at zoom 1).
    pub fn snapshot_png_rect(webview: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<Vec<u8>, String> {
        snapshot(webview, Some(NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))))
    }

    fn snapshot(webview: &Webview, rect: Option<NSRect>) -> Result<Vec<u8>, String> {
        on_webview(webview, JS_TIMEOUT, move |wk, mtm, tx| {
            let tx = Mutex::new(Some(tx));
            let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let Some(tx) = tx.lock().unwrap().take() else { return };
                // SAFETY: a non-null image is valid for the block's duration.
                let Some(image) = (unsafe { image.as_ref() }) else {
                    let _ = tx.send(Err(error_text(error)));
                    return;
                };
                let png = image.TIFFRepresentation().and_then(|tiff| {
                    let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
                    // SAFETY: an empty properties dictionary is valid.
                    unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
                });
                let _ = tx.send(png.map(|d| d.to_vec()).ok_or_else(|| "Could not encode the snapshot".to_string()));
            });
            // SAFETY: a nil configuration snapshots the visible bounds; a configured rect only narrows it.
            unsafe {
                let config = rect.map(|r| {
                    let c = WKSnapshotConfiguration::new(mtm);
                    c.setRect(r);
                    c
                });
                wk.takeSnapshotWithConfiguration_completionHandler(config.as_deref(), &block)
            };
        })
    }

    /// Switch WebRTC off for every page and frame that `webview` loads from now on. Returns once it
    /// is off. WebKit has no public switch for it, and no content policy stops it there.
    pub fn disable_webrtc(webview: &Webview) -> Result<(), String> {
        on_webview(webview, JS_TIMEOUT, move |wk, _mtm, tx| {
            // SAFETY: plain calls on the main thread. The two private accessors (a BOOL property of
            // WKPreferences since macOS 10.13.4) are only sent when this WebKit has them.
            let off = unsafe {
                // The configuration is a copy, but its preferences are the view's own object.
                let preferences = wk.configuration().preferences();
                preferences.respondsToSelector(sel!(_setPeerConnectionEnabled:))
                    && preferences.respondsToSelector(sel!(_peerConnectionEnabled))
                    && {
                        let _: () = msg_send![&*preferences, _setPeerConnectionEnabled: false];
                        let on: bool = msg_send![&*preferences, _peerConnectionEnabled];
                        !on
                    }
            };
            let _ = tx.send(off.then_some(()).ok_or_else(|| "This version of macOS has no switch for WebRTC".to_string()));
        })
    }

    pub fn go(webview: &Webview, forward: bool) -> Result<(), String> {
        on_webview(webview, JS_TIMEOUT, move |wk, _mtm, tx| {
            // SAFETY: plain WebKit calls on the main thread.
            unsafe {
                if forward {
                    wk.goForward();
                } else {
                    wk.goBack();
                }
            }
            let _ = tx.send(Ok(()));
        })
    }
}

#[cfg(target_os = "macos")]
pub use imp::{call_js, call_js_within, disable_webrtc, go, show_in_content, snapshot_png, snapshot_png_rect};

#[cfg(not(target_os = "macos"))]
pub fn show_in_content(webview: &Webview, bounds: Bounds) -> tauri::Result<()> {
    webview.set_bounds(tauri::Rect {
        position: tauri::LogicalPosition::new(bounds.x, bounds.y).into(),
        size: tauri::LogicalSize::new(bounds.width, bounds.height).into(),
    })?;
    webview.show()
}

/// WebKitGTK keeps WebRTC off unless an app turns it on, and nothing here does.
#[cfg(not(target_os = "macos"))]
pub fn disable_webrtc(_: &Webview) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn call_js(_: &Webview, _: String, _: World) -> Result<String, String> {
    Err("The browser panel's agent tools need macOS".into())
}

#[cfg(not(target_os = "macos"))]
pub fn call_js_within(_: &Webview, _: String, _: World, _: Duration) -> Result<String, String> {
    Err("The browser panel's agent tools need macOS".into())
}

#[cfg(not(target_os = "macos"))]
pub fn snapshot_png_rect(_: &Webview, _: f64, _: f64, _: f64, _: f64) -> Result<Vec<u8>, String> {
    Err("Screenshots need macOS".into())
}

#[cfg(not(target_os = "macos"))]
pub fn snapshot_png(_: &Webview) -> Result<Vec<u8>, String> {
    Err("Screenshots need macOS".into())
}

#[cfg(not(target_os = "macos"))]
pub fn go(webview: &Webview, forward: bool) -> Result<(), String> {
    webview.eval(if forward { "history.forward()" } else { "history.back()" }).map_err(|e| e.to_string())
}
