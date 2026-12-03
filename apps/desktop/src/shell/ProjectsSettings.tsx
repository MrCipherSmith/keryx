import { useEffect, useId, useState } from "react";
import { Icon } from "../components/Icon";
import { Dialog } from "../components/ui";
import { errMessage } from "../lib/format";
import { isTauri } from "../platform/backend";
import { listLocalFolders, listSshFolders } from "../platform/commands";
import { onProjectsState, projectsState, type LiveProject } from "../platform/projects";
import { prepareProjectSettings, projectFromTarget, removeProjectRegistration } from "./projectCatalog";
import { projectTarget, rememberProject, validProject, type ProjectConfig } from "./projectConfig";
import { savedRailProjects } from "./projectRail";

interface Props {
  current?: string;
  saved: ProjectConfig[];
  recent: string[];
  removed: string[];
  onAdd: () => void;
  onOpen: (target: string) => Promise<void>;
  onCurrentSettings?: () => void;
}

export function ProjectsSettings({ current, saved, recent, removed, onAdd, onOpen, onCurrentSettings }: Props) {
  const id = useId();
  const [live, setLive] = useState<LiveProject[]>([]);
  const [dialog, setDialog] = useState<{ kind: "rename" | "remove"; project: ProjectConfig } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ target: string; message: string } | null>(null);
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    const update = (projects: LiveProject[]) => { if (alive) setLive(projects); };
    void onProjectsState(update).then(off => {
      if (alive) stop = off;
      else off();
      return projectsState();
    }).then(update).catch(() => {});
    return () => { alive = false; stop?.(); };
  }, []);

  const known = new Map(saved.map(project => [projectTarget(project), project]));
  for (const target of [current, ...recent, ...(savedRailProjects() ?? []), ...live.map(project => project.cwd)]) {
    if (!target || known.has(target)) continue;
    const project = projectFromTarget(target);
    if (project) known.set(target, project);
  }
  for (const target of removed) known.delete(target);
  const listed = [...known.values()].filter(project => isTauri() || !project.host);

  const run = async (target: string, action: () => Promise<void>) => {
    setError(null);
    setBusy(target);
    try { await action(); }
    catch (cause) { setError({ target, message: errMessage(cause) }); }
    finally { setBusy(null); }
  };

  const open = (project: ProjectConfig, configure: boolean) => {
    const target = projectTarget(project);
    if (target === current) {
      if (configure) onCurrentSettings?.();
      return;
    }
    void run(target, async () => {
      if (!live.some(entry => entry.cwd === target) && isTauri()) {
        if (project.host) await listSshFolders(project.host, project.path);
        else await listLocalFolders(project.path);
      }
      const discard = configure ? prepareProjectSettings(target) : undefined;
      try {
        await onOpen(target);
      } catch (cause) {
        discard?.();
        throw cause;
      }
    });
  };

  const save = (project: ProjectConfig) => {
    const target = projectTarget(project);
    const next = { ...project, name: name.trim() };
    setDialog(null);
    void run(target, async () => { rememberProject(next); });
  };

  const remove = (project: ProjectConfig) => {
    const target = projectTarget(project);
    setDialog(null);
    void run(target, async () => {
      const removed = await removeProjectRegistration(target);
      if (removed && target === current && !isTauri()) await onOpen("");
    });
  };

  return (
    <section aria-labelledby={id}>
      <div className="projects-settings-heading">
        <h2 id={id} className="settings-panel-title">Projects</h2>
        <button className="btn" onClick={onAdd}><Icon name="plus" size={14} /> Add Project…</button>
      </div>
      {!listed.length && <p className="settings-row-help">No projects saved. Add a local folder or connect over SSH.</p>}
      {([{ remote: false, title: "Local projects" }, { remote: true, title: "SSH projects" }]).map(({ remote, title }) => {
        const section = listed.filter(project => !!project.host === remote);
        if (!section.length) return null;
        return (
          <div className="settings-group" key={title}>
            <h3>{title}</h3>
            <ul className="projects-settings-list" aria-label={title}>
              {section.map(project => {
                const target = projectTarget(project);
                const state = live.filter(entry => entry.cwd === target);
                const status = current === target || state.some(entry => entry.visible) ? "Open" : state.length ? "In background" : "Saved";
                const location = project.host ? `${project.host}:${project.path}` : project.path;
                return (
                  <li className="projects-settings-row" key={target}>
                    <div className="projects-settings-identity">
                      <div className="projects-settings-name">
                        <Icon name={project.host ? "terminal" : "folder"} size={16} />
                        <strong>{project.name}</strong>
                        <span className="projects-settings-status">{status}</span>
                      </div>
                      <div className="settings-row-help">{location}</div>
                    </div>
                    <div className="projects-settings-actions" role="group" aria-label={`Actions for ${project.name} at ${location}`}>
                      {current !== target && <button className="btn" disabled={busy !== null} onClick={() => open(project, false)}>Open</button>}
                      <button className="btn" disabled={busy !== null} onClick={() => open(project, true)}>Project Settings</button>
                      <button className="icon-btn" aria-label="Rename" title="Rename" disabled={busy !== null}
                        onClick={() => { setName(project.name); setDialog({ kind: "rename", project }); }}><Icon name="pencil" size={15} /></button>
                      <button className="icon-btn" aria-label="Remove from Keryx" title="Remove from Keryx" disabled={busy !== null}
                        onClick={() => setDialog({ kind: "remove", project })}><Icon name="x" size={15} /></button>
                    </div>
                    {busy === target && <div className="settings-row-help" role="status">Working…</div>}
                    {error?.target === target && <div className="settings-row-help" role="alert">{error.message}</div>}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {dialog?.kind === "rename" && (
        <Dialog title="Rename project" icon="pencil" onClose={() => setDialog(null)} footer={<>
          <button className="btn" onClick={() => setDialog(null)}>Cancel</button>
          <button className="btn btn-primary" form={`${id}-rename`} type="submit" disabled={!validProject({ ...dialog.project, name: name.trim() })}>Save name</button>
        </>}>
          <form id={`${id}-rename`} onSubmit={event => { event.preventDefault(); if (validProject({ ...dialog.project, name: name.trim() })) save(dialog.project); }}>
            <label className="field">
              <span className="field-label">Project name</span>
              <input autoFocus value={name} onChange={event => setName(event.target.value)} />
            </label>
          </form>
        </Dialog>
      )}
      {dialog?.kind === "remove" && (
        <Dialog title={`Remove ${dialog.project.name} from Keryx?`} icon="folder" onClose={() => setDialog(null)} footer={<>
          <button className="btn" autoFocus onClick={() => setDialog(null)}>Cancel</button>
          <button className="btn" onClick={() => remove(dialog.project)}>Remove from Keryx</button>
        </>}>
          <p>This removes the project from your lists and closes it if open. You can add the folder again and resume saved sessions.</p>
        </Dialog>
      )}
    </section>
  );
}
