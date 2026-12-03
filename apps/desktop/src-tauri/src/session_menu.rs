//! macOS status item. Build its menu from the live project views on the AppKit thread.
use crate::projects::{self, MenuSession, SessionStatus};
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

const TRAY_ID: &str = "keryx-sessions";
const SESSION_ITEM_PREFIX: &str = "keryx-session:";

#[derive(Default)]
struct MenuState {
    scheduled: AtomicBool,
    rendered: Mutex<Vec<MenuSession>>,
}

fn status_label(status: SessionStatus) -> &'static str {
    match status {
        SessionStatus::Waiting => "Waiting for input",
        SessionStatus::Working => "Working",
        SessionStatus::Background => "Background",
    }
}

fn label_part(text: &str, limit: usize, fallback: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let line = if line.is_empty() { fallback } else { &line };
    let mut chars = line.chars().filter(|c| !c.is_control());
    let mut label: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() { label.push('…'); }
    // Native menu titles treat a single ampersand as a keyboard mnemonic.
    label.replace('&', "&&")
}

#[derive(Debug, PartialEq, Eq)]
enum Row {
    Label(&'static str),
    Separator,
    Session { id: String, title: String },
}

fn rows(sessions: &[MenuSession]) -> Vec<Row> {
    if sessions.is_empty() { return vec![Row::Label("No active sessions")]; }
    let mut rows = Vec::new();
    let mut group = None;
    for session in sessions {
        if group != Some(session.status) {
            if group.is_some() { rows.push(Row::Separator); }
            rows.push(Row::Label(status_label(session.status)));
            group = Some(session.status);
        }
        let project = label_part(&session.project, 24, "Project");
        let title = label_part(&session.title, 44, "Untitled session");
        // Host-generated view labels are project-N. An ACP session id can contain '/'.
        let id = format!("{SESSION_ITEM_PREFIX}{}/{}", session.view_label, session.id);
        rows.push(Row::Session { id, title: format!("{project}  —  {title}") });
    }
    rows
}

fn selected_session(menu_id: &str) -> Option<(&str, &str)> {
    let (view, id) = menu_id.strip_prefix(SESSION_ITEM_PREFIX)?.split_once('/')?;
    if view.is_empty() || id.is_empty() { return None; }
    Some((view, id))
}

fn build_menu(app: &AppHandle, sessions: &[MenuSession]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for row in rows(sessions) {
        match row {
            Row::Label(label) => menu.append(&MenuItem::new(app, label, false, None::<&str>)?)?,
            Row::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
            Row::Session { id, title } => menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?,
        }
    }
    Ok(menu)
}

fn indicator(sessions: &[MenuSession]) -> (String, String) {
    let count = sessions.len();
    if count == 0 { return (String::new(), "Keryx · No active sessions".into()); }
    let noun = if count == 1 { "session" } else { "sessions" };
    let mut tooltip = format!("Keryx · {count} active {noun}");
    let waiting = sessions.iter().filter(|s| s.status == SessionStatus::Waiting).count();
    if waiting > 0 { tooltip.push_str(&format!(" · {waiting} waiting for input")); }
    (count.to_string(), tooltip)
}

pub(crate) fn setup(app: &AppHandle) -> tauri::Result<()> {
    let (badge, tooltip) = indicator(&[]);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("icons/session-menu.png"))
        .icon_as_template(true)
        .title(badge)
        .tooltip(tooltip)
        .menu(&build_menu(app, &[])?)
        .on_menu_event(|app, event| {
            if let Some((view, session)) = selected_session(event.id().as_ref()) {
                if let Err(error) = projects::open_menu_session(app, view, session) {
                    eprintln!("Could not open the selected Keryx session: {error}");
                    refresh(app);
                }
            }
        })
        .build(app)?;
    app.manage(MenuState::default());
    // Reconcile after both tray and state exist, including updates during startup.
    refresh(app);
    Ok(())
}

pub(crate) fn refresh(app: &AppHandle) {
    let Some(state) = app.try_state::<MenuState>() else { return };
    if state.scheduled.swap(true, Ordering::AcqRel) { return; }
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let state = handle.state::<MenuState>();
        // Clear before reading: an update arriving during the rebuild schedules another pass.
        state.scheduled.store(false, Ordering::Release);
        let sessions = projects::menu_sessions(&handle);
        if *state.rendered.lock().unwrap() == sessions { return; }
        let Some(tray) = handle.tray_by_id(TRAY_ID) else { return };
        let (badge, tooltip) = indicator(&sessions);
        let result = build_menu(&handle, &sessions)
            .and_then(|menu| tray.set_menu(Some(menu)))
            .and_then(|_| tray.set_title(Some(badge)))
            .and_then(|_| tray.set_tooltip(Some(tooltip)));
        match result {
            Ok(()) => *state.rendered.lock().unwrap() = sessions,
            Err(error) => eprintln!("Could not update the Keryx session menu: {error}"),
        }
    }) {
        state.scheduled.store(false, Ordering::Release);
        eprintln!("Could not schedule the Keryx session menu update: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(status: SessionStatus, view: &str) -> MenuSession {
        MenuSession {
            view_label: view.into(), project: "R&D".into(), id: "shared/id".into(),
            title: "Plan\nnext steps".into(), status,
        }
    }

    #[test]
    fn idle_keeps_an_explicit_empty_menu_and_no_number() {
        assert_eq!(rows(&[]), [Row::Label("No active sessions")]);
        assert_eq!(indicator(&[]), (String::new(), "Keryx · No active sessions".into()));
    }

    #[test]
    fn status_sections_badge_and_click_targets_match_the_visible_sessions() {
        use SessionStatus::*;
        let sessions = [
            session(Waiting, "project-1"), session(Working, "project-2"), session(Background, "project-3"),
        ];
        assert_eq!(indicator(&sessions), ("3".into(), "Keryx · 3 active sessions · 1 waiting for input".into()));
        let rows = rows(&sessions);
        assert_eq!(rows.len(), 8);
        assert_eq!(rows[0], Row::Label("Waiting for input"));
        assert_eq!(rows[2], Row::Separator);
        assert_eq!(rows[3], Row::Label("Working"));
        assert_eq!(rows[6], Row::Label("Background"));
        for (row_index, view) in [(1, "project-1"), (4, "project-2"), (7, "project-3")] {
            let Row::Session { id, title } = &rows[row_index] else { panic!("missing session row") };
            assert_eq!(title, "R&&D  —  Plan next steps");
            assert_eq!(selected_session(id), Some((view, "shared/id")));
        }
        assert_eq!(selected_session("panel-terminal"), None);
        assert_eq!(selected_session("keryx-session:project-1/"), None);
    }
}
