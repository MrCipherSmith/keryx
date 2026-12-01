use tauri::{async_runtime::channel, Window};

#[tauri::command]
pub async fn pick_folder(
    window: Window,
    title: String,
    message: Option<String>,
) -> Result<Option<String>, String> {
    let (send, mut receive) = channel(1);
    #[cfg(target_os = "macos")]
    {
        let parent = window.clone();
        let message = message.unwrap_or(title);
        window.run_on_main_thread(move || {
            let reply = send.clone();
            if let Err(problem) = macos::present(&parent, &message, move |result| { let _ = reply.try_send(result); }) {
                let _ = send.try_send(Err(problem));
            }
        }).map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_dialog::DialogExt;
        let _ = message;
        window.dialog().file().set_title(&title).set_parent(&window).pick_folder(move |selected| {
            let result = selected.map(|path| path.to_string());
            let _ = send.try_send(Ok(result));
        });
    }
    receive.recv().await.ok_or_else(|| "The folder picker closed without a response.".to_string())?
}

#[cfg(target_os = "macos")]
mod macos {
    use block2::RcBlock;
    use objc2::{msg_send, rc::Retained, ClassType, MainThreadMarker};
    use objc2_app_kit::{NSModalResponse, NSModalResponseOK, NSOpenPanel, NSWindow};
    use objc2_foundation::NSString;
    use tauri::Window;

    pub(super) fn present(window: &Window, message: &str, reply: impl Fn(Result<Option<String>, String>) + 'static) -> Result<(), String> {
        let _main = MainThreadMarker::new().ok_or("The folder picker requires the macOS main thread.")?;
        let window = window.ns_window().map_err(|error| error.to_string())?;
        // SAFETY: Tauri supplies the live NSWindow of the invoking view on the main thread.
        let window = unsafe { (window as *const NSWindow).as_ref() }.ok_or("The project window is no longer available.")?;
        // SAFETY: openPanel is called on the main thread. AppKit can return nil if its file dialog service is unavailable.
        let panel: Option<Retained<NSOpenPanel>> = unsafe { msg_send![NSOpenPanel::class(), openPanel] };
        let panel = panel.ok_or("macOS could not open the folder picker.")?;
        let selected = panel.clone();
        let complete = RcBlock::new(move |response: NSModalResponse| {
            if response != NSModalResponseOK {
                reply(Ok(None));
                return;
            }
            reply(selected.URL().and_then(|url| url.path())
                .map(|path| Some(path.to_string()))
                .ok_or_else(|| "macOS did not return a folder path.".to_string()));
        });

        // Use AppKit's ordinary sheet level so the folder chooser can accept its selection.
        panel.setMessage(Some(&NSString::from_str(message)));
        panel.setPrompt(Some(&NSString::from_str("Choose Folder")));
        panel.setCanChooseDirectories(true);
        panel.setCanChooseFiles(false);
        panel.setAllowsMultipleSelection(false);
        panel.setCanCreateDirectories(true);
        panel.beginSheetModalForWindow_completionHandler(window, &complete);
        Ok(())
    }
}
