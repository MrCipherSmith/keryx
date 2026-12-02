use serde::Serialize;
use std::{fs, path::Path};
use tauri::{async_runtime::channel, Manager, Webview, Window};

#[derive(Debug, Serialize)]
pub struct LocalFolders {
    path: String,
    parent: Option<String>,
    folders: Vec<String>,
}

const TOO_MANY_ENTRIES: &str = "This folder has too many entries to browse. Enter a more specific path.";

fn read_local_folders(path: &Path) -> Result<LocalFolders, String> {
    fn usable_path(path: &Path) -> Option<&str> {
        path.to_str().filter(|text| !text.chars().any(char::is_control))
    }
    if !path.is_absolute() || usable_path(path).is_none() {
        return Err("Enter an absolute folder path.".into());
    }
    let path = path.canonicalize().map_err(|error| format!("Could not open the folder: {error}"))?;
    let selected = usable_path(&path).ok_or("The folder path cannot be displayed.")?;
    let entries = fs::read_dir(&path).map_err(|error| format!("Could not list the folder: {error}"))?;
    let mut folders = Vec::new();
    for (index, entry) in entries.enumerate() {
        if index == 16_384 {
            return Err(TOO_MANY_ENTRIES.into());
        }
        let entry = entry.map_err(|error| format!("Could not list the folder: {error}"))?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.chars().any(char::is_control) {
            continue;
        }
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() || (kind.is_symlink() && entry.path().is_dir()) {
            if folders.len() == 4096 {
                return Err(TOO_MANY_ENTRIES.into());
            }
            folders.push(name);
        }
    }
    folders.sort_unstable();
    Ok(LocalFolders {
        path: selected.to_owned(),
        parent: path.parent().and_then(usable_path).map(str::to_owned),
        folders,
    })
}

#[tauri::command]
pub async fn list_local_folders(webview: Webview, path: Option<String>) -> Result<LocalFolders, String> {
    let app = webview.app_handle();
    let url = webview.url().map_err(|error| error.to_string())?;
    if !crate::navigation::navigation_allowed(&url, crate::navigation::dev_url(app).as_ref()) {
        return Err("Choose local folders from the Keryx desktop.".into());
    }
    let path = match path {
        Some(path) => path.into(),
        None => app.path().home_dir().map_err(|_| "Could not locate the home directory.")?,
    };
    tauri::async_runtime::spawn_blocking(move || read_local_folders(&path))
        .await
        .map_err(|error| error.to_string())?
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_only_usable_folders_in_a_temporary_directory() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("Project with spaces")).unwrap();
        fs::create_dir(root.path().join("docs")).unwrap();
        fs::write(root.path().join("file.txt"), "").unwrap();
        #[cfg(unix)]
        {
            fs::create_dir(root.path().join("line\nbreak")).unwrap();
            std::os::unix::fs::symlink("docs", root.path().join("docs-alias")).unwrap();
        }

        let result = read_local_folders(root.path()).unwrap();
        let canonical = root.path().canonicalize().unwrap();
        assert_eq!(Path::new(&result.path), canonical);
        assert_eq!(result.parent.as_deref().map(Path::new), canonical.parent());
        let expected = [
            "Project with spaces",
            "docs",
            #[cfg(unix)]
            "docs-alias",
        ];
        assert_eq!(result.folders, expected);
    }

    #[test]
    fn rejects_relative_paths_and_non_directories() {
        let file = tempfile::NamedTempFile::new().unwrap();
        assert!(read_local_folders(Path::new("relative")).is_err());
        assert!(read_local_folders(file.path()).is_err());
        assert!(read_local_folders(&file.path().with_extension("missing")).is_err());
    }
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
