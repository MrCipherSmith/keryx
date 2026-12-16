import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Button } from "../../components/Button";
import { Badge, Banner } from "../../components/Status";
import { Spinner } from "../../components/ui";
import { errMessage } from "../../lib/format";
import { isStaleRefusal, type AssistantRightsView } from "../../platform/assistant";
import { absolutePath, projectConfigs, watchProjectConfigs } from "../../shell/projectConfig";
import { useProjectCatalog } from "../../shell/projectCatalog";
import type { AssistantSettingsApi } from "./api";
import { SettingsField } from "./SettingsField";
import { classesNamedIn, classOrder, draftOf, draftsEqual, FLOOR_CLASSES, levelsFor, rebaseDraft, rightsDocument, withLevel, type DefaultLevel, type RightLevel, type RightsDraft } from "./rightsDraft";

const ALL_PROJECTS = "";

/**
 * A list of known projects, or why there is none yet: `loading` while it is read, `failed` when it could not be read.
 * Only a list that was read can say a project is unknown (review 2026-12-16 UX-101).
 */
export type KnownProjects = readonly string[] | "loading" | "failed";

/**
 * The local projects Desktop knows: the ones it opened lately and the ones it saved a configuration for, minus the ones
 * the operator removed; `loading` until the catalog is read. A remote (`ssh:`) project is not here: keryx matches an
 * override by the project's own path. The saved configurations are read once and again on each change, not on every
 * render. Used only when the app hands no list down (review 2026-12-16 architecture-w3 F-001).
 */
function useDesktopProjects(): KnownProjects {
  const catalog = useProjectCatalog();
  const [configs, setConfigs] = useState(projectConfigs);
  useEffect(() => watchProjectConfigs(() => setConfigs(projectConfigs())), []);
  return useMemo(() => {
    if (!catalog.ready) return "loading";
    const removed = new Set(catalog.removed);
    return [...catalog.recent, ...configs.filter((project) => project.host === undefined).map((project) => project.path)]
      .filter((path) => absolutePath(path) && !removed.has(path));
  }, [catalog, configs]);
}

const listed = (projects: KnownProjects): readonly string[] => (typeof projects === "string" ? [] : projects);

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

/** The revision `rights set --expected-revision` is given: the one this view was read at (0: none), or no check for an unusable file. */
function expectedRevisionOf(view: AssistantRightsView): number | undefined {
  return view.outcome === "ok" ? view.revision ?? 0 : undefined;
}

/**
 * The rights editor (`keryx assistant rights show --json` / `rights set`). Floor classes offer only never and
 * suggest-only. keryx validates every save with the loader's rules; a refusal is shown with the class it names
 * marked, and the saved revision and the saved level of each changed row stay on screen until a save succeeds.
 * Every save is conditional on the revision this tab read (review r1 F-011): keryx refuses it inside its write lock
 * when another editor saved since, and the editor then keeps the operator's edits on top of the newly read file, with
 * the levels saved elsewhere beside them (review r2 F-049).
 */
type RightsEditorProps = {
  api: AssistantSettingsApi;
  /** The projects Desktop knows; the app's own list when absent (tests pass theirs). */
  desktopProjects?: KnownProjects;
  /**
   * The projects keryx knows, as the exact keys an override matches: `status --json` `projects`, the registered
   * projects and the live sessions' projects, raw (review 2026-12-16 security-code-w3 F-001).
   */
  keryxProjects?: KnownProjects;
};

export function RightsEditor(props: RightsEditorProps) {
  // A list handed down is used as is: the catalog is read only when no one passed one (review 2026-12-16 architecture-w3 F-001).
  return props.desktopProjects === undefined ? <RightsEditorOverCatalog {...props} /> : <RightsEditorBody {...props} desktopProjects={props.desktopProjects} />;
}

function RightsEditorOverCatalog(props: RightsEditorProps) {
  return <RightsEditorBody {...props} desktopProjects={useDesktopProjects()} />;
}

function RightsEditorBody({ api, desktopProjects: desktop, keryxProjects = "loading" }: RightsEditorProps & { desktopProjects: KnownProjects }) {
  const heading = useId();
  const scopeId = useId();
  const errorId = useId();
  const [view, setView] = useState<AssistantRightsView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saved, setSaved] = useState<RightsDraft | null>(null);
  // The saved rights read before the last changed-elsewhere refusal: a row whose saved level moved since says so.
  const [before, setBefore] = useState<RightsDraft | null>(null);
  const [draft, setDraft] = useState<RightsDraft | null>(null);
  const [scope, setScope] = useState(ALL_PROJECTS);
  const [pick, setPick] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<string[]>([]);
  const [notice, setNotice] = useState("");

  /** Shows `next` as saved, and `draftFor(saved)` as the draft. */
  const show = useCallback((next: AssistantRightsView, draftFor: (loaded: RightsDraft) => RightsDraft): void => {
    const loaded = draftOf(next.outcome === "ok" ? next.rights : null);
    const shown = draftFor(loaded);
    setView(next);
    setSaved(loaded);
    setDraft(shown);
    // Every reload (a save, a conflict) keeps the scope valid: a project the draft no longer has goes back to every
    // project, so no edit lands on a project the list does not show (review F-177).
    setScope((current) => (current !== ALL_PROJECTS && !(current in shown.projects) ? ALL_PROJECTS : current));
  }, []);

  const read = useCallback(async (): Promise<void> => {
    show(await api.rightsShow(), (loaded) => loaded);
  }, [api, show]);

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
  const beforeLevels = before === null ? null : scope === ALL_PROJECTS ? before.classes : before.projects[scope] ?? {};
  /** "Saved elsewhere" when the saved value moved since the read before the last conflict, else "Saved". */
  const savedLabel = (movedElsewhere: boolean) => (movedElsewhere ? "Saved elsewhere" : "Saved");
  // An unusable file reads as the defaults on both sides, yet the banner offers to replace it: Save stays on (review r1 F-074).
  const dirty = view.outcome !== "ok" || !draftsEqual(draft, saved);
  const known = [...new Set([...listed(desktop), ...listed(keryxProjects)])].sort();
  const addable = known.filter((project) => !(project in draft.projects));
  // A project is called unknown only when both lists were read and neither has it (review 2026-12-16 UX-101).
  const checked = typeof desktop !== "string" && typeof keryxProjects !== "string";
  const unknown = (project: string) => checked && !known.includes(project);
  const listsLoading = desktop === "loading" || keryxProjects === "loading";
  const unchecked = [desktop === "failed" ? "Desktop's" : null, keryxProjects === "failed" ? "keryx's" : null].filter((name) => name !== null);
  const scopeUnknown = scope !== ALL_PROJECTS && unknown(scope);
  const scopeUnchecked = scope !== ALL_PROJECTS && !known.includes(scope) && unchecked.length > 0;
  const inherited = (cls: string) => scope === ALL_PROJECTS ? `Default (${draft.default})` : `All projects (${draft.classes[cls] ?? draft.default})`;

  /**
   * keryx refused the save as stale: another editor saved since this tab read `view`. The file is read again and the
   * operator's edits are kept on top of it, so a second Save replaces the other editor's levels only where the
   * operator chose to.
   */
  const conflict = async () => {
    const had = view;
    const mine = draft;
    const read0 = saved;
    let current: AssistantRightsView;
    try {
      current = await api.rightsShow();
    } catch (cause) {
      setError(`The rights changed since this tab loaded (it had ${revisionOf(had)}), and they could not be re-read: ${errMessage(cause)}. Your edits are kept: retry the save. Nothing was overwritten.`);
      return;
    }
    show(current, (loaded) => rebaseDraft(mine, read0, loaded));
    setBefore(read0);
    setError(`The rights changed since this tab loaded (it had ${revisionOf(had)}, keryx now has ${revisionOf(current)}). The saved levels are reloaded and shown beside your edits, which are kept: check them and save again. Nothing was overwritten.`);
  };

  const save = async () => {
    setSaving(true);
    setError("");
    setRefused([]);
    setNotice("");
    // `rights set` replaces the whole file, so it is written only over the revision this tab read: keryx checks that
    // inside its write lock (review r1 F-011). The breaker and deadline keys are carried over from that same read.
    try {
      await api.rightsSet(rightsDocument(draft, view.outcome === "ok" ? view.rights : null), expectedRevisionOf(view));
    } catch (cause) {
      if (isStaleRefusal(cause)) {
        await conflict();
        setSaving(false);
        return;
      }
      const message = errMessage(cause);
      setError(message);
      setRefused(classesNamedIn(message, rows));
      setSaving(false);
      return;
    }
    setBefore(null);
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
    if (!pick || !known.includes(pick)) return;
    if (!(pick in draft.projects)) setDraft({ ...draft, projects: { ...draft.projects, [pick]: {} } });
    setScope(pick);
    setPick("");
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
          <label className="settings-row-title" htmlFor={scopeId}>Rights scope</label>
          {scopeUnknown ? <div className="settings-row-help">Neither Desktop nor keryx knows this project. Its overrides stay until you remove them.</div> : null}
          {scopeUnchecked ? <div className="settings-row-help">Whether this project is known could not be checked: {unchecked.join(" and ")} project {unchecked.length > 1 ? "lists" : "list"} could not be read.</div> : null}
        </div>
        <select id={scopeId} className="select-compact" value={scope} disabled={saving} onChange={(event) => setScope(event.currentTarget.value)}>
          <option value={ALL_PROJECTS}>All projects</option>
          {Object.keys(draft.projects).sort().map((project) => <option key={project} value={project}>{unknown(project) ? `${project} (unknown project)` : project}</option>)}
        </select>
      </div>
      <div className="field-row">
        <SettingsField label="Project path" hint="Pick a project Desktop or keryx knows; open a project in Desktop to see it here.">
          {(control) => (
            <select className="select-compact mono" value={pick} disabled={saving || addable.length === 0} onChange={(event) => setPick(event.currentTarget.value)} {...control}>
              <option value="">{addable.length > 0 ? "Choose a project" : listsLoading ? "Loading projects…" : "No project left to add"}</option>
              {addable.map((project) => <option key={project} value={project}>{project}</option>)}
            </select>
          )}
        </SettingsField>
        <Button type="button" disabled={saving || pick === ""} onClick={addProject}>Add project</Button>
        {scope !== ALL_PROJECTS ? <Button variant="ghost" type="button" disabled={saving} onClick={removeProject}>Remove project overrides</Button> : null}
      </div>
      {scope === ALL_PROJECTS ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">Default</div>
            {draft.default !== saved.default ? (
              <div className="settings-row-help">{savedLabel(before !== null && before.default !== saved.default)}: {saved.default}</div>
            ) : null}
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
                <div className="settings-row-help">
                  {savedLabel(beforeLevels !== null && (beforeLevels[cls] ?? "") !== (savedLevel ?? ""))}: {savedLevel ?? (scope === ALL_PROJECTS ? "default" : "inherited")}
                </div>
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
