import { useEffect, useRef, useState } from "react";
import { Dialog, overlayOpen, Spinner } from "../components/ui";
import { usePrefs } from "../lib/prefs";
import { setWindowTitle, windowOpenProject } from "../platform/commands";
import { AskUserDialog, PermissionDialog } from "../session/Approvals";
import { Composer, type ComposerHandle } from "../session/Composer";
import { Transcript } from "../session/Transcript";
import { modelOption, useAcpSession } from "../session/useAcpSession";

import { projectRegister, projectSwitch, returnToLocalProject } from "../platform/projects";
import { ProjectRail } from "./AppShell";
import { projectActivity, useProjectRail } from "./projectRail";
import { projectTarget, type ProjectConfig } from "./projectConfig";

export function SshProjectWindow({ project, onAddProject, onClose }: { project: ProjectConfig & { host: string }; onAddProject: () => void; onClose: () => void }) {
  const { host, path } = project;
  const s = useAcpSession(path, host, project.references);
  const { state, fatal } = s;
  const { sendKey } = usePrefs();
  const ready = state.phase === "ready" && (!fatal || fatal.kind === "leased");
  const permission = s.permissions[0];
  const ask = s.asks[0];
  const target = `${host}:${path}`;
  const identity = projectTarget(project);
  const composer = useRef<ComposerHandle>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const activity = projectActivity(s.marks);
  useEffect(() => {
    void projectRegister(identity).catch(() => {});
  }, [identity]);
  const { projects, live, removeProject } = useProjectRail(identity, activity);
  useEffect(() => {
    const openPicker = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "o" || overlayOpen()) return;
      event.preventDefault();
      onAddProject();
    };
    window.addEventListener("keydown", openPicker);
    return () => window.removeEventListener("keydown", openPicker);
  }, [onAddProject]);
  const disconnect = async () => {
    try {
      await returnToLocalProject();
      onClose();
    } catch (error) { s.notify("error", `Could not leave the remote project: ${String(error)}`); }
  };
  useEffect(() => {
    void setWindowTitle(`${project.name} — Keryx`);
    return () => { void setWindowTitle("Keryx"); };
  }, [project.name]);

  return <div className="app-shell ssh-project">
    <header className="ssh-project-bar" data-tauri-drag-region><strong className="truncate">{project.name}</strong><span className="truncate" title={target}>SSH · {target}</span><button className="btn" onClick={() => activity !== "idle" || s.hasQueuedWork || composer.current?.hasDrafts() ? setConfirmClose(true) : void disconnect()}>Disconnect</button></header>
    <ProjectRail cwd={identity} projects={projects} live={live} activity={activity} onOpenFolder={onAddProject}
      onSwitchProject={folder => { void projectSwitch(folder).catch(error => s.notify("error", String(error))); }}
      onNewWindow={folder => { void windowOpenProject(folder).catch(error => s.notify("error", String(error))); }} onRemoveProject={removeProject} />
    <main className="ssh-project-main">
      <div className="ssh-project-bar ssh-project-sessions">
        <select aria-label="Remote sessions" value={state.sessions.some(item => item.sessionId === state.sessionId) ? state.sessionId ?? "" : ""}
          disabled={!ready || state.opening} onChange={event => { if (event.target.value) void s.loadSession(event.target.value); }}>
          <option value="" disabled>Open a saved session…</option>
          {state.sessions.map(item => <option key={item.sessionId} value={item.sessionId}>{item.title?.trim() || `Session ${item.sessionId}`}</option>)}
        </select>
        <button className="btn" disabled={!ready || state.opening} onClick={() => void s.newSession()}>New session</button>
      </div>
      <section className="session-main" aria-label="Remote conversation">
        {state.phase === "starting" && !fatal && <div className="inline-banner" role="status"><Spinner /> Connecting over SSH…</div>}
        {state.banners.map(banner => <div key={banner.id} className="inline-banner" role="status">{banner.text}<button className="btn" onClick={() => s.dismissBanner(banner.id)}>Dismiss</button></div>)}
        {fatal?.kind === "leased" && <div className="inline-banner" role="alert">That session is open in another Keryx process.</div>}
        {state.phase === "exited" || (fatal && fatal.kind !== "leased") ? <div className="session-banners" role="alert"><div className="inline-banner">{fatal?.kind === "noShell" ? "Remote Keryx must support the shell profile and live sessions." : "SSH or ACP startup failed. Check the host, project path and remote Keryx version."}<button className="btn" onClick={s.restart}>Reconnect</button></div>{state.exit?.stderrTail && <pre className="exit-tail">{state.exit.stderrTail}</pre>}</div>
          : ready && state.sessionId && !state.held && !state.opening && <div className="inline-banner">Session closed.<button className="btn" onClick={s.reopen}>Reopen</button></div>}
        <Transcript key={state.sessionId ?? ""} hideLocalAttachments items={state.items} busy={state.busy} replaying={state.replaying} empty={null} />
        <div className="composer-dock"><Composer ref={composer} sessionId={state.sessionId} busy={state.busy} commands={[]} modes={state.modes}
          model={modelOption(state.configOptions)} sendKey={sendKey} disabledReason={ready && state.held && !state.replaying ? null : "Open a remote session to chat."}
          onSend={text => s.sendPrompt(text)} onStop={s.cancel} onMode={id => void s.setMode(id)} onModel={(id, value) => void s.setModel(id, value)} /></div>
      </section>
    </main>
    {permission ? <PermissionDialog key={permission.id} pending={permission} modeId={state.modes?.currentModeId ?? null} queued={s.permissions.length - 1} onAnswer={s.answerPermission} />
      : ask ? <AskUserDialog key={ask.id} pending={ask} onAnswer={s.answerAsk} /> : null}
    {confirmClose && <Dialog title="Disconnect from SSH?" onClose={() => setConfirmClose(false)} footer={<>
      <button className="btn" onClick={() => setConfirmClose(false)}>Stay connected</button>
      <button className="btn btn-danger" onClick={() => void disconnect()}>Disconnect</button>
    </>}><p>Disconnecting interrupts running turns and discards unsent drafts.</p></Dialog>}
  </div>;
}
