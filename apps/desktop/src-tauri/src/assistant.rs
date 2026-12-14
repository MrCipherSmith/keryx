//! Read-only bridge to the bundled `keryx assistant status|pending --json`. No input, no write actions, no credentials.
use serde_json::Value;
use std::{io::Read, process::{Command, Stdio}, sync::mpsc, thread, time::{Duration, Instant}};

const MAX_OUTPUT: usize = 65_536;
const TIMEOUT: Duration = Duration::from_secs(20);

fn run(subcommand: &'static str) -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|_| "Cannot locate the bundled Keryx executable.")?;
    let executable = crate::locator::bundled(exe.parent()).ok_or("The bundled Keryx executable is unavailable.")?;
    let mut child = Command::new(executable).args(["assistant", subcommand, "--json"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| "Cannot start the assistant status reader.")?;
    let stdout = child.stdout.take().ok_or("Cannot read the assistant status.")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let result = stdout.take((MAX_OUTPUT + 1) as u64).read_to_end(&mut output).map(|_| output);
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("Cannot confirm the assistant status reader exit.".into()); }
            Ok(None) => {}
        }
        if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); return Err("The assistant status reader timed out; retry.".into()); }
        thread::sleep(Duration::from_millis(20));
    };
    let output = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|_| "Cannot read the assistant status.")?.map_err(|_| "Cannot read the assistant status.")?;
    if !status.success() || output.len() > MAX_OUTPUT { return Err("The assistant status reader failed.".into()); }
    serde_json::from_slice(&output).map_err(|_| "The assistant status reader returned an invalid response.".into())
}

#[tauri::command]
pub async fn assistant_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| run("status")).await.map_err(|_| "The assistant status reader failed.".to_string())?
}

#[tauri::command]
pub async fn assistant_pending() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| run("pending")).await.map_err(|_| "The assistant status reader failed.".to_string())?
}
