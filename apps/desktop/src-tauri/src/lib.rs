pub mod appupdate;
pub mod bridge;
pub mod browser;
pub mod child;
pub mod chromium;
pub mod dev_server;
pub mod framing;
pub mod flows;
pub mod files;
pub mod folio;
mod folder_picker;
pub mod fs;
pub mod images;
pub mod gitcompare;
pub mod gitinfo;
pub mod issues;
pub mod locator;
pub mod metaproject;
pub mod navigation;
pub mod panel_mcp;
pub mod panels;
pub mod process;
pub mod projects;
pub mod pullrequest;
pub mod review;
pub mod review_window;
pub mod pty;
pub mod settings;
pub mod telegram_serve;
pub mod schedules;
pub mod telegram_channel;
pub mod assistant;
pub mod assistant_chat;
pub mod shellenv;
#[cfg(target_os = "macos")]
mod session_menu;
#[cfg(not(target_os = "macos"))]
mod session_menu {
    pub(crate) fn refresh(_: &tauri::AppHandle) {}
}
mod slots;
mod ssh;
mod ssh_workspace;
pub mod version;
pub mod voice;
mod voice_mirror;
pub mod webkit;

use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

const PANEL_MENU_PALETTE: &str = "panel-palette";
const PANEL_MENU_TERMINAL: &str = "panel-terminal";
const PANEL_MENU_BROWSER: &str = "panel-browser";
const QUIT_MENU_ITEM: &str = "quit-keryx";

pub fn run() {
    // An import interrupted by a crash leaves a private copy of Chrome's cookie database behind.
    chromium::cookies::remove_stale_copies();
    #[cfg(target_os = "macos")]
    let project_windows = projects::ProjectWindows::with_session_observer(session_menu::refresh);
    #[cfg(not(target_os = "macos"))]
    let project_windows = projects::ProjectWindows::default();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(bridge::AppState::default())
        .manage(assistant_chat::AssistantChat::default())
        .manage(std::sync::Arc::new(telegram_serve::TelegramServe::default()))
        .manage(issues::IssueTransfers::default())
        .manage(flows::watch::FlowWatchers::default())
        .manage(pty::PtyManager::default())
        .manage(panels::PanelRoots::default())
        .manage(images::ChatImages::default())
        .manage(browser::Browsers::default())
        .manage(chromium::engine::Engines::default())
        .manage(chromium::consent::Consents::default())
        .manage(chromium::tools::Runs::default())
        .manage(dev_server::DevServers::default())
        .manage(chromium::external::UserChrome::default())
        .manage(panel_mcp::PanelMcp::default())
        .manage(voice::Voice::default())
        .manage(project_windows)
        .setup(|app| {
            // The main window is declared in tauri.conf.json with `create: false`
            // and built here as a bare host window with one project view (the
            // welcome screen), like every other window (see `projects`).
            let handle = app.handle();
            projects::create_main_window(handle)?;

            // Panel shortcuts as menu key equivalents: they also fire while a browser tab of the side
            // panel has the keyboard, where the app page's own key handler never sees the keys.
            let menu = Menu::default(handle)?;
            #[cfg(target_os = "macos")]
            if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                // Tauri's default macOS application menu ends with the built-in Quit selector.
                if let Some(last) = app_menu.items()?.len().checked_sub(1) {
                    app_menu.remove_at(last)?;
                    app_menu.append(&MenuItem::with_id(handle, QUIT_MENU_ITEM, "Quit Keryx", true, Some("CmdOrCtrl+Q"))?)?;
                }
            }
            let panels = Submenu::with_items(
                handle,
                "Panels",
                true,
                &[
                    &MenuItem::with_id(handle, PANEL_MENU_PALETTE, "Commands…", true, Some("CmdOrCtrl+K"))?,
                    &MenuItem::with_id(handle, PANEL_MENU_TERMINAL, "Terminal", true, Some("Ctrl+`"))?,
                    &MenuItem::with_id(handle, PANEL_MENU_BROWSER, "Browser", true, Some("CmdOrCtrl+Shift+B"))?,
                ],
            )?;
            menu.append(&panels)?;
            app.set_menu(menu)?;
            #[cfg(target_os = "macos")]
            session_menu::setup(handle)?;

            // Capture the login-shell environment in the background so the
            // first project window does not wait for it.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let _ = handle.state::<bridge::AppState>().environment();
            });
            // Setup runs once per launch, whatever the number of windows: the assistant starts at most once.
            assistant::autostart(app.handle().clone());
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == QUIT_MENU_ITEM {
                projects::request_quit(app);
                return;
            }
            if ![PANEL_MENU_PALETTE, PANEL_MENU_TERMINAL, PANEL_MENU_BROWSER].contains(&id) {
                return;
            }
            // To the project in front of the focused window: the others of that window are hidden.
            let focused = app.windows().into_values().find(|w| w.is_focused().unwrap_or(false));
            let front = focused.and_then(|w| app.state::<projects::ProjectWindows>().front_of(w.label()));
            if let Some(view) = front {
                let _ = app.emit_to(view.as_str(), "menu://panel", id.trim_start_matches("panel-"));
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Only the project in front closes while the window holds another one.
                projects::on_close_requested(window.app_handle(), window, api);
            }
            if let WindowEvent::Destroyed = event {
                projects::on_window_destroyed(window.app_handle(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            session_menu::decisions::menu_decision_read,
            #[cfg(target_os = "macos")]
            session_menu::decisions::menu_decision_answer,
            #[cfg(target_os = "macos")]
            session_menu::decisions::menu_decision_close,
            telegram_channel::telegram_channel_status,
            telegram_channel::telegram_channel_action,
            assistant::assistant_status,
            assistant::assistant_pending,
            assistant::assistant_history,
            assistant::assistant_settings,
            assistant_chat::assistant_acp_start,
            assistant_chat::assistant_acp_release,
            assistant_chat::assistant_background_available,
            assistant_chat::assistant_acp_send,
            assistant_chat::assistant_acp_stop,
            assistant_chat::assistant_send_to_project,
            assistant_chat::assistant_take_delivery,
            assistant_chat::assistant_delivery_result,
            assistant_chat::assistant_delivery_wanted,
            assistant_chat::assistant_project_reply,
            assistant_chat::assistant_attention,
                telegram_serve::telegram_serve_status,
            telegram_serve::telegram_serve_start,
            telegram_serve::telegram_serve_stop,
            telegram_serve::telegram_serve_restart,
            ssh::ssh_list_folders,
            ssh::ssh_check_folder,
            #[cfg(target_os = "macos")]
            ssh::unlock::ssh_unlock_key,
            bridge::acp_start,
            bridge::acp_send,
            bridge::acp_stop,
            settings::settings_get,
            settings::settings_set,
            settings::settings_set_changes_review,
            settings::settings_set_assistant_autostart,
            settings::settings_add_recent,
            settings::settings_restore_project,
            bridge::version_check,
            bridge::window_open_project,
            bridge::window_initial_cwd,
            folder_picker::list_local_folders,
            folder_picker::pick_folder,
            projects::project_register,
            projects::project_activity,
            projects::project_exit_work,
            projects::project_switch,
            projects::project_return_local,
            projects::project_title,
            projects::projects_state,
            projects::project_request_close,
            projects::project_request_background_close,
            projects::project_remove,
            projects::project_take_settings,
            projects::project_live_sessions,
            projects::project_open_session,
            projects::project_take_session,
            projects::attention_next,
            projects::session_shown,
            projects::not_viewed_list,
            projects::session_forgotten,
            review_window::review_detach,
            review_window::review_reattach,
            review_window::review_close,
            review_window::review_can_comment,
            review_window::review_comment,
            review_window::review_comment_result,
            review_window::review_owner_state,
            review_window::review_turn_ended,
            flows::flows_create,
            flows::flows_draft,
            flows::flows_list,
            flows::flows_get,
            flows::flows_action,
            flows::flows_watch,
            gitinfo::git_info,
            gitinfo::git_repository,
            files::project_files,
            files::project_file_read,
            folio::folio_list,
            folio::folio_open,
            folio::folio_save,
            folio::folio_hub,
            gitinfo::git_changes,
            gitinfo::git_file_diff,
            gitcompare::bases::git_compare_bases,
            gitcompare::diff::git_compare_changes,
            gitcompare::diff::git_compare_file_diff,
            gitcompare::blame::git_blame,
            gitcompare::fetch::git_fetch_pr_head,
            pullrequest::pr_info,
            review::github_accounts,
            review::ssh_github_repositories,
            review::linked_projects,
            review::github_login,
            metaproject::metaproject_request,
            issues::issues_request,
            issues::issues_transfer,
            issues::issues_take_transfer,
            schedules::schedules_request,
            review::review_board,
            review::review_run,
            review::review_publish,
            review::review_watcher,
            review::review_rules,
            panels::pty_open,
            panels::pty_open_run,
            panels::pty_open_command,
            panels::pty_tail,
            panels::pty_attach,
            panels::pty_write,
            panels::pty_resize,
            panels::pty_close,
            panels::pty_list,
            browser::browser_open,
            browser::browser_navigate,
            browser::browser_pick,
            browser::browser_pick_cancel,
            browser::browser_go,
            browser::browser_close,
            browser::browser_select,
            browser::browser_layout,
            browser::browser_list,
            browser::browser_engine,
            browser::browser_engine_retry,
            browser::browser_dialog_answer,
            browser::browser_select_pick,
            browser::browser_show_download,
            browser::browser_picker_set,
            chromium::external::user_chrome_status,
            chromium::external::user_chrome_connect,
            chromium::external::user_chrome_disconnect,
            chromium::external::user_chrome_open_settings,
            browser::browser_run_stop,
            browser::browser_run_again,
            browser::browser_save_test,
            dev_server::browser_project,
            dev_server::browser_set_self_check,
            browser::browser_resize,
            browser::browser_recording,
            browser::browser_show_recording,
            browser::browser_frames,
            browser::browser_frame,
            browser::browser_input,
            images::local_image,
            images::save_chat_image,
            images::save_chat_file,
            images::discard_chat_attachment,
            images::commit_chat_attachments,
            chromium::consent::browser_consent_answer,
            chromium::cookies::cookie_profiles,
            chromium::cookies::cookie_scan,
            chromium::cookies::cookie_import,
            chromium::cookies::cookie_hint,
            panel_mcp::panel_mcp_entry,
            panel_mcp::panel_mcp_discard,
            panel_mcp::panel_session_close,
            appupdate::app_update_check,
            appupdate::app_update_run,
            voice::voice_status,
            voice::voice_dictate,
            voice::voice_dictate_stop,
            voice::voice_speak,
            voice::voice_speak_stop,
            voice::voice_install_status,
            voice::voice_install,
            voice::voice_install_cancel,
            voice::voice_latest_version,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Keryx app");

    app.run(|handle, event| match event {
        RunEvent::ExitRequested { code: None, api, .. } if projects::has_exit_work(handle) => {
            api.prevent_exit();
            projects::request_quit(handle);
        }
        RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            session_menu::shutdown(handle);
            handle.state::<std::sync::Arc<telegram_serve::TelegramServe>>().shutdown();
            handle.state::<pty::PtyManager>().close_all();
            handle.state::<voice::Voice>().shutdown();
            chromium::engine::close_all(handle);
            let _ = std::fs::remove_file(std::env::temp_dir().join(format!("keryx-panels-{}.sock", std::process::id())));
            handle.state::<bridge::AppState>().stop_all();
            handle.state::<images::ChatImages>().clear();
        }
        _ => {}
    });
}
