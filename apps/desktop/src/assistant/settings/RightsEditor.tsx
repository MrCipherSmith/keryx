import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Badge, Banner } from "../../components/Status";
import { Spinner } from "../../components/ui";
import { errMessage } from "../../lib/format";
import type { AssistantRightsView } from "../../platform/assistant";
import type { AssistantSettingsApi } from "./api";
import { classesNamedIn, classOrder, draftOf, FLOOR_CLASSES, levelsFor, rightsDocument, withLevel, type DefaultLevel, type RightLevel, type RightsDraft } from "./rightsDraft";

const ALL_PROJECTS = "";

function revisionText(view: AssistantRightsView): string {
  if (view.outcome !== "ok") return `The rights file cannot be used (${view.outcome}): ${view.detail}. Saving here replaces it.`;
  return view.source === "file"
    ? `Revision ${view.revision ?? "none"} · ${view.path}`
    : `No rights file yet at ${view.path}: every class is suggest-only.`;
}

/** What identifies the file a view was read from: its revision, or "unusable" when the loader refuses it. */
function revisionOf(view: AssistantRightsView): string {
  return view.outcome === "ok" ? `revision ${view.revision ?? "none"}` : "an unusable file";
}

/**
 * The rights editor (`keryx assistant rights show --json` / `rights set`). Floor classes offer only never and
 * suggest-only. keryx validates every save with the loader's rules; a refusal is shown with the class it names
 * marked, and the saved revision and the saved level of each changed row stay on screen until a save succeeds.
 */
export function RightsEditor({ api }: { api: AssistantSettingsApi }) {
  const heading = useId();
  const errorId = useId();
  const [view, setView] = useState<AssistantRightsView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saved, setSaved] = useState<RightsDraft | null>(null);
  const [draft, setDraft] = useState<RightsDraft | null>(null);
  const [scope, setScope] = useState(ALL_PROJECTS);
  const [newProject, setNewProject] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<string[]>([]);
  const [notice, setNotice] = useState("");

  const read = useCallback(async (): Promise<RightsDraft> => {
    const next = await api.rightsShow();
    const loaded = draftOf(next.outcome === "ok" ? next.rights : null);
    setView(next);
    setSaved(loaded);
    setDraft(loaded);
    // Every reload (a save, a conflict) keeps the scope valid: a project the file no longer has goes back to every
    // project, so no edit lands on a project the list does not show (review F-177).
    setScope((current) => (current !== ALL_PROJECTS && !(current in loaded.projects) ? ALL_PROJECTS : current));
    return loaded;
  }, [api]);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      await read();
    } catch (cause) {
      setLoadError(errMessage(cause));
    }
  }, [read]);

  useEffect(() => { void load(); }, [load]);

  if (!view || !draft || !saved) {
    return (
      <section className="settings-group" aria-labelledby={heading}>
        <h2 id={heading}>Rights</h2>
        {loadError ? (
          <Banner tone="danger" role="alert">
            {loadError} <Button size="sm" type="button" onClick={() => void load()}>Retry</Button>
          </Banner>
        ) : (
          <div className="loading-row" role="status" aria-busy="true"><Spinner /> Loading the rights…</div>
        )}
      </section>
    );
  }

  const floor = view.outcome === "ok" ? view.floorClasses : FLOOR_CLASSES;
  const rows = classOrder(draft, floor);
  const levels = scope === ALL_PROJECTS ? draft.classes : draft.projects[scope] ?? {};
  const savedLevels = scope === ALL_PROJECTS ? saved.classes : saved.projects[scope] ?? {};
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const inherited = (cls: string) => scope === ALL_PROJECTS ? `Default (${draft.default})` : `All projects (${draft.classes[cls] ?? draft.default})`;

  const save = async () => {
    setSaving(true);
    setError("");
    setRefused([]);
    setNotice("");
    // `rights set` replaces the whole file, so the file is re-read first: one that is no longer at the revision this
    // tab loaded was changed by another window or the CLI, and saving the stale draft would overwrite that
    // (review r1 F-011). The breaker and deadline keys are carried over from this fresh read.
    let current: AssistantRightsView;
    try {
      current = await api.rightsShow();
    } catch (cause) {
      setError(`The rights could not be re-read before saving, so nothing was changed: ${errMessage(cause)}`);
      setSaving(false);
      return;
    }
    if (revisionOf(current) !== revisionOf(view)) {
      setError(`The rights changed since this tab loaded (it had ${revisionOf(view)}, keryx now has ${revisionOf(current)}). They are reloaded: check them and save again. Nothing was overwritten.`);
      try {
        await read();
      } catch (cause) {
        setError((message) => `${message} The reload failed: ${errMessage(cause)}`);
      }
      setSaving(false);
      return;
    }
    try {
      await api.rightsSet(rightsDocument(draft, current.outcome === "ok" ? current.rights : null));
    } catch (cause) {
      const message = errMessage(cause);
      setError(message);
      setRefused(classesNamedIn(message, rows));
      setSaving(false);
      return;
    }
    try {
      await read();
      setNotice("Rights saved. The assistant uses them from its next request.");
    } catch (cause) {
      setError(`The rights were saved but could not be read back: ${errMessage(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  const addProject = () => {
    const path = newProject.trim();
    if (!path) return;
    if (!(path in draft.projects)) setDraft({ ...draft, projects: { ...draft.projects, [path]: {} } });
    setScope(path);
    setNewProject("");
  };

  const removeProject = () => {
    const { [scope]: _removed, ...projects } = draft.projects;
    setDraft({ ...draft, projects });
    setScope(ALL_PROJECTS);
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Rights</h2>
      <p className="settings-row-help">
        What the assistant may do with each kind of request, for every project or for one. Floor classes are never answered by the assistant.
        In this release <code>answer</code> is recorded, and the assistant still asks you before anything is answered.
      </p>
      {view.outcome === "ok" ? <p className="settings-row-help">{revisionText(view)}</p> : <Banner tone="warn">{revisionText(view)}</Banner>}
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">Projects</div>
        </div>
        <select className="select-compact" aria-label="Rights scope" value={scope} disabled={saving} onChange={(event) => setScope(event.currentTarget.value)}>
          <option value={ALL_PROJECTS}>All projects</option>
          {Object.keys(draft.projects).sort().map((project) => <option key={project} value={project}>{project}</option>)}
        </select>
      </div>
      <div className="field-row">
        <input className="mono" aria-label="Project path" placeholder="/path/to/project" value={newProject} disabled={saving}
          onChange={(event) => setNewProject(event.currentTarget.value)} />
        <Button type="button" disabled={saving || newProject.trim() === ""} onClick={addProject}>Add project</Button>
        {scope !== ALL_PROJECTS ? <Button variant="ghost" type="button" disabled={saving} onClick={removeProject}>Remove project overrides</Button> : null}
      </div>
      {scope === ALL_PROJECTS ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">Default</div>
            {draft.default !== saved.default ? <div className="settings-row-help">Saved: {saved.default}</div> : null}
          </div>
          <select className="select-compact" aria-label="Default right" value={draft.default} disabled={saving}
            onChange={(event) => setDraft({ ...draft, default: event.currentTarget.value as DefaultLevel })}>
            <option value="never">never</option>
            <option value="suggest-only">suggest-only</option>
          </select>
        </div>
      ) : null}
      {rows.map((cls) => {
        const isRefused = refused.includes(cls);
        const level = levels[cls] ?? "";
        const savedLevel = savedLevels[cls];
        return (
          <div className="settings-row" key={cls}>
            <div className="settings-row-text">
              <div className="settings-row-title">
                {cls} {floor.includes(cls) ? <Badge tone="neutral">Floor</Badge> : null} {isRefused ? <Badge tone="danger">Refused</Badge> : null}
              </div>
              {level !== (savedLevel ?? "") ? (
                <div className="settings-row-help">Saved: {savedLevel ?? (scope === ALL_PROJECTS ? "default" : "inherited")}</div>
              ) : null}
            </div>
            <select className="select-compact" aria-label={`${cls} right`} value={level} disabled={saving}
              aria-invalid={isRefused || undefined} aria-describedby={isRefused ? errorId : undefined}
              onChange={(event) => setDraft(withLevel(draft, scope, cls, event.currentTarget.value as RightLevel | ""))}>
              <option value="">{inherited(cls)}</option>
              {levelsFor(cls, floor).map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </div>
        );
      })}
      <div className="settings-actions">
        {error ? <p className="field-error" role="alert" id={errorId} data-rights-error="">{error}</p> : null}
        {notice && !error ? <p role="status">{notice}</p> : null}
        <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save rights"}
        </Button>
      </div>
    </section>
  );
}
