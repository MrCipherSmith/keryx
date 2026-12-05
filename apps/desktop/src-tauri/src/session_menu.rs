//! macOS status item. Build its menu from the live project views on the AppKit thread.
pub(crate) mod decisions;
mod host;

use crate::projects::{self, MenuSession, MenuTarget, SessionStatus};
use std::{collections::{HashMap, HashSet}, path::Path};
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

pub(super) const TRAY_ID: &str = "keryx-sessions";
const SESSION_ITEM_PREFIX: &str = "keryx-session:";

const UPDATE_ITEM: &str = "update-keryx-desktop";

#[derive(Default)]
struct MenuState {
    scheduled: AtomicBool,
    stopped: AtomicBool,
    external: Mutex<Vec<MenuSession>>,
    update_available: AtomicBool,
    rendered: Mutex<(Vec<MenuSession>, bool)>,
}

fn status_label(status: SessionStatus) -> &'static str {
    match status {
        SessionStatus::QuestionAndPermission => "Questions and approvals",
        SessionStatus::Question => "Questions to answer",
        SessionStatus::Permission => "Approval needed",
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
    Action { id: &'static str, title: &'static str },
    Separator,
    Session { id: String, title: String },
}

fn project_location(identity: &str) -> (Option<&str>, &Path) {
    let (host, path) = match identity.strip_prefix("ssh:").and_then(|target| target.split_once(':')) {
        Some((host, path)) => (Some(host), path),
        None => (None, identity),
    };
    (host, Path::new(path))
}

// Preserve the host independently of the folder's display budget.
fn project_label(identity: &str, relative_to: Option<&Path>) -> String {
    let (host, folder) = project_location(identity);
    let basename = folder.file_name().and_then(|name| name.to_str()).unwrap_or("/");
    let displayed = match relative_to.and_then(|base| folder.strip_prefix(base).ok()).and_then(|p| p.to_str()) {
        Some(relative) if !relative.is_empty() => label_part(relative, 64, "Project"),
        _ => label_part(basename, 24, "Project"),
    };
    match host {
        Some(host) => format!("{displayed} ({})", label_part(host, if relative_to.is_some() { 64 } else { 28 }, "SSH")),
        None => displayed,
    }
}

fn repeated(titles: &[String]) -> Vec<bool> {
    let mut counts = HashMap::new();
    for title in titles { *counts.entry(title).or_insert(0) += 1; }
    titles.iter().map(|title| counts[title] > 1).collect()
}

fn session_row_titles(group: &[MenuSession]) -> Vec<String> {
    let title = |s: &MenuSession, base: Option<&Path>| format!("{}  —  {}", project_label(&s.project, base),
        label_part(&s.title, 44, "Untitled session"));
    let mut labels: Vec<_> = group.iter().map(|s| title(s, None)).collect();
    // Only ambiguous rows need more context. Resolve project collisions first,
    // then identify same-titled sessions within the same project.
    let mut conflicts = HashMap::<&str, Vec<usize>>::new();
    for (i, label) in labels.iter().enumerate() { conflicts.entry(label).or_default().push(i); }
    let collisions: Vec<_> = conflicts.into_values().filter(|ids| ids.len() > 1).collect();
    if collisions.is_empty() { return labels; }
    for ids in collisions {
        let path = |i: usize| project_location(&group[i].project).1;
        let first = path(ids[0]);
        if ids.iter().all(|&i| group[i].project == group[ids[0]].project) { continue; }
        let common = first.ancestors().find(|dir| ids.iter().all(|&i| path(i).starts_with(dir)));
        for i in ids { labels[i] = title(&group[i], common); }
    }
    for (i, duplicate) in repeated(&labels).into_iter().enumerate() {
        if duplicate { labels[i].push_str(&format!(" · {}", label_part(&group[i].id, 16, "Session"))); }
    }
    // Separate views of the same session and IDs with identical display prefixes.
    let duplicates = repeated(&labels);
    if !duplicates.iter().any(|v| *v) { return labels; }
    let mut used: HashSet<_> = labels.iter().cloned().collect();
    let mut suffixes = HashMap::new();
    for (label, duplicate) in labels.iter_mut().zip(duplicates) {
        if duplicate {
            let number = suffixes.entry(label.clone()).or_insert(0);
            loop {
                *number += 1;
                let candidate = format!("{label} [#{number}]");
                if used.insert(candidate.clone()) { *label = candidate; break; }
            }
        }
    }
    labels
}

fn rows(sessions: &[MenuSession], update_available: bool) -> Vec<Row> {
    let mut rows = Vec::new();
    for group in sessions.chunk_by(|a, b| a.status == b.status) {
        if !rows.is_empty() { rows.push(Row::Separator); }
        rows.push(Row::Label(status_label(group[0].status)));
        for (session, title) in group.iter().zip(session_row_titles(group)) {
            let id = match &session.target {
                MenuTarget::Desktop(view) => format!("{SESSION_ITEM_PREFIX}{view}/{}", session.id),
                MenuTarget::LocalDecision(id) => format!("keryx-decision:{id}"),
            };
            rows.push(Row::Session { id, title });
        }
    }
    if sessions.is_empty() { rows.push(Row::Label("No active sessions")); }
    rows.push(Row::Separator);
    if update_available {
        rows.push(Row::Action { id: UPDATE_ITEM, title: "Update and Relaunch Keryx" });
    }
    rows.push(Row::Action { id: crate::QUIT_MENU_ITEM, title: "Quit Keryx" });
    rows
}

fn selected_session(menu_id: &str) -> Option<(&str, &str)> {
    let (view, id) = menu_id.strip_prefix(SESSION_ITEM_PREFIX)?.split_once('/')?;
    if view.is_empty() || id.is_empty() { return None; }
    Some((view, id))
}

fn build_menu(app: &AppHandle, sessions: &[MenuSession], update_available: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for row in rows(sessions, update_available) {
        match row {
            Row::Action { id, title } => menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?,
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
    let questions = sessions.iter().filter(|s| matches!(s.status, SessionStatus::Question | SessionStatus::QuestionAndPermission)).count();
    let approvals = sessions.iter().filter(|s| matches!(s.status, SessionStatus::Permission | SessionStatus::QuestionAndPermission)).count();
    // The count is always the total number of active sessions. Symbols describe pending input.
    let mut badge = count.to_string();
    if questions > 0 {
        badge.push('?');
        tooltip.push_str(&format!(" · {questions} with questions"));
    }
    if approvals > 0 {
        badge.push('!');
        tooltip.push_str(&format!(" · {approvals} awaiting approval"));
    }
    let waiting = sessions.iter().filter(|s| s.status == SessionStatus::Waiting).count();
    if waiting > 0 { tooltip.push_str(&format!(" · {waiting} waiting for input")); }
    (badge, tooltip)
}

pub(crate) fn setup(app: &AppHandle) -> tauri::Result<()> {
    let (badge, tooltip) = indicator(&[]);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("icons/session-menu.png"))
        .icon_as_template(true)
        .title(badge)
        .tooltip(tooltip)
        .menu(&build_menu(app, &[], false)?)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == UPDATE_ITEM {
                if app.state::<MenuState>().update_available.load(Ordering::Acquire) {
                    projects::request_update(app);
                }
                return;
            }
            if let Some(id) = event.id().as_ref().strip_prefix("keryx-decision:") {
                decisions::open(app, id);
                return;
            }
            if let Some((view, session)) = selected_session(event.id().as_ref()) {
                if let Err(error) = projects::open_menu_session(app, view, session) {
                    eprintln!("Could not open the selected Keryx session: {error}");
                    refresh(app);
                }
            }
        })
        .build(app)?;
    app.manage(MenuState::default());
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<MenuState>();
        let dir = decisions::directory(&handle);
        while !state.stopped.load(Ordering::Acquire) {
            let next = decisions::sessions(&dir);
            let changed = {
                let mut current = state.external.lock().unwrap();
                if *current == next { false } else { *current = next; true }
            };
            if changed { refresh(&handle); }
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
    // Reconcile after both tray and state exist, including updates during startup.
    refresh(app);
    Ok(())
}

pub(crate) fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<MenuState>() {
        state.stopped.store(true, Ordering::Release);
    }
    app.remove_tray_by_id(TRAY_ID);
}

pub(crate) fn set_update_available(app: &AppHandle, available: bool) {
    if let Some(state) = app.try_state::<MenuState>() {
        if state.update_available.swap(available, Ordering::AcqRel) != available {
            refresh(app);
        }
    }
}

pub(crate) fn refresh(app: &AppHandle) {
    let Some(state) = app.try_state::<MenuState>() else { return };
    if state.scheduled.swap(true, Ordering::AcqRel) { return; }
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let state = handle.state::<MenuState>();
        // Clear before reading: an update arriving during the rebuild schedules another pass.
        state.scheduled.store(false, Ordering::Release);
        let mut sessions = projects::menu_sessions(&handle);
        sessions.extend(state.external.lock().unwrap().iter().cloned());
        // Desktop rows are already sorted within each group.
        sessions.sort_by_key(|s| s.status);
        let available = state.update_available.load(Ordering::Acquire);
        {
            let rendered = state.rendered.lock().unwrap();
            if rendered.0 == sessions && rendered.1 == available { return; }
        }
        let Some(tray) = handle.tray_by_id(TRAY_ID) else { return };
        let (badge, tooltip) = indicator(&sessions);
        let result = build_menu(&handle, &sessions, available)
            .and_then(|menu| tray.set_menu(Some(menu)))
            .and_then(|_| tray.set_title(Some(badge)))
            .and_then(|_| tray.set_tooltip(Some(tooltip)));
        match result {
            Ok(()) => *state.rendered.lock().unwrap() = (sessions, available),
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
            target: MenuTarget::Desktop(view.into()), project: "R&D".into(), id: "shared/id".into(),
            title: "Plan\nnext steps".into(), status,
        }
    }

    #[test]
    fn colliding_rows_retain_project_session_and_window_distinctions() {
        let mut first = session(SessionStatus::Working, "project-1");
        first.project = "/work/one/client".into();
        let mut second = first.clone();
        second.project = "/work/two/client".into();
        let mut third = second.clone();
        third.id = "second-session".into();
        let mut fourth = third.clone();
        fourth.target = MenuTarget::Desktop("project-4".into());
        let labels = session_row_titles(&[first, second, third, fourth]);
        assert!(labels[0].starts_with("one/client"));
        assert!(labels[1].starts_with("two/client") && labels[1].contains("shared/id"));
        assert_eq!(labels.iter().collect::<HashSet<_>>().len(), 4);
    }

    #[test]
    fn long_remote_folder_keeps_the_ssh_host_visible() {
        let project = "ssh:build-box:/projects/a-folder-name-longer-than-the-available-width";
        assert!(project_label(project, None).ends_with("… (build-box)"));
    }

    #[test]
    fn visible_badge_tracks_unanswered_questions_and_pending_permissions() {
        use SessionStatus::*;
        let sessions = |states: &[SessionStatus]| states.iter().map(|&s| session(s, "view")).collect::<Vec<_>>();
        for (states, expected) in [
            (vec![Working], "1"),
            (vec![Question, Background], "2?"),
            (vec![Permission], "1!"),
            (vec![QuestionAndPermission], "1?!"),
            (vec![Question, Permission], "2?!"),
        ] {
            assert_eq!(indicator(&sessions(&states)).0, expected);
        }
        assert_eq!(rows(&sessions(&[Question]), false)[0], Row::Label("Questions to answer"));
        assert_eq!(rows(&sessions(&[Permission]), false)[0], Row::Label("Approval needed"));
    }

    #[test]
    fn idle_keeps_an_explicit_empty_menu_and_no_number() {
        let idle = Row::Label("No active sessions");
        let quit = || Row::Action { id: crate::QUIT_MENU_ITEM, title: "Quit Keryx" };
        assert_eq!(rows(&[], false), [idle, Row::Separator, quit()]);
        let update = Row::Action { id: UPDATE_ITEM, title: "Update and Relaunch Keryx" };
        assert_eq!(rows(&[], true), [Row::Label("No active sessions"), Row::Separator, update, quit()]);
        assert_eq!(indicator(&[]), (String::new(), "Keryx · No active sessions".into()));
    }

    #[test]
    fn status_sections_badge_and_click_targets_match_the_visible_sessions() {
        use SessionStatus::*;
        let sessions = [
            session(Waiting, "project-1"), session(Working, "project-2"), session(Background, "project-3"),
        ];
        assert_eq!(indicator(&sessions), ("3".into(), "Keryx · 3 active sessions · 1 waiting for input".into()));
        let rows = rows(&sessions, false);
        assert_eq!(rows.len(), 10);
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
