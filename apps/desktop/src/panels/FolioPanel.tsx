import { useEffect, useRef, useState } from "react";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { EmptyState, overlayOpen } from "../components/ui";
import { folioHub, folioList, folioOpen, folioSave, type Folio, type FolioFormat, type OpenFolio } from "../platform/folios";
import { FlowDraftActions } from "./FlowDraftActions";
import { FOLIO_FOLDER, flowDraftOf, onOpenFolioRequest, setShownFolio } from "./folioBus";
import { FolioShareDialog } from "./FolioShareDialog";
import { useWorktreeRefresh } from "./useWorktreeRefresh";
import "./FolioPanel.css";

/** The host calls the panel makes; injectable so the panel is tested without the Tauri bridge. */
export interface FolioApi {
  list: (cwd: string) => Promise<Folio[]>;
  open: (cwd: string, path: string) => Promise<OpenFolio>;
  save: (cwd: string, path: string, format: FolioFormat) => Promise<string | null>;
  hub: typeof folioHub;
}
const REAL_API: FolioApi = { list: folioList, open: folioOpen, save: folioSave, hub: folioHub };

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const changed = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface FolioPanelProps {
  cwd: string;
  visible: boolean;
  api?: FolioApi;
  /** Shows a flow on the Flows board. */
  onOpenFlow?: (dir: string) => void;
}

/** The Folios group of the side panel: the project's folios, and one of them shown in an isolated frame. */
export function FolioPanel(props: FolioPanelProps) {
  return <ProjectFolios key={props.cwd} {...props} />;
}

function ProjectFolios({ cwd, visible, api = REAL_API, onOpenFlow }: FolioPanelProps) {
  const [folios, setFolios] = useState<Folio[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  /** The shown folio's path; null shows the list. */
  const [active, setActive] = useState<string | null>(null);
  const [revision, refresh] = useWorktreeRefresh(cwd, visible);

  // Asking again for the folio on screen reads it again: the agent has changed it.
  useEffect(() => onOpenFolioRequest((path) => { setActive(path); refresh(); }), [refresh]);

  useEffect(() => {
    setShownFolio(active);
    return () => setShownFolio(null);
  }, [active]);

  const showList = visible && active === null;
  useEffect(() => {
    if (!showList) return;
    let current = true;
    api.list(cwd).then(
      (found) => { if (current) { setFolios(found); setListError(null); } },
      (e) => { if (current) setListError(message(e)); },
    );
    return () => { current = false; };
  }, [api, cwd, showList, revision]);

  if (active !== null) {
    return <FolioView key={active} cwd={cwd} path={active} visible={visible} revision={revision} api={api} onOpenFlow={onOpenFlow} onBack={() => setActive(null)} />;
  }
  return (
    <div className="folio-panel" data-testid="folio-panel">
      {listError ? (
        <div className="files-error" role="alert">
          <span>{listError}</span>
          <Button size="sm" onClick={refresh}>Retry</Button>
        </div>
      ) : null}
      {folios === null ? (
        listError ? null : <div className="files-note">Loading…</div>
      ) : folios.length === 0 ? (
        <EmptyState icon="folio" title="No folios yet">
          Ask the agent for a report, a plan or a diagram as a folio. It is saved in {FOLIO_FOLDER} and opens here.
        </EmptyState>
      ) : (
        <ul className="folio-list" aria-label="Folios">
          {folios.map((folio) => (
            <li key={folio.path}>
              <button type="button" className="folio-row" title={folio.path} onClick={() => setActive(folio.path)}>
                <Icon name="folio" size={14} />
                <span className="folio-row-title">{folio.title}</span>
                {folio.modified === null ? null : <time className="folio-row-time" dateTime={new Date(folio.modified).toISOString()}>{changed.format(folio.modified)}</time>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface FolioViewProps {
  cwd: string;
  path: string;
  visible: boolean;
  revision: number;
  api: FolioApi;
  onOpenFlow?: ((dir: string) => void) | undefined;
  onBack: () => void;
}

function FolioView({ cwd, path, visible, revision, api, onOpenFlow, onBack }: FolioViewProps) {
  const [shown, setShown] = useState<OpenFolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [saving, setSaving] = useState<FolioFormat | null>(null);
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // The host keeps the address while the content is the same, so a refresh reloads the frame only after a change.
  useEffect(() => {
    if (!visible) return;
    let current = true;
    api.open(cwd, path).then(
      (folio) => { if (current) { setShown(folio); setError(null); } },
      (e) => { if (current) setError(message(e)); },
    );
    return () => { current = false; };
  }, [api, cwd, path, visible, revision]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || overlayOpen()) return;
      e.preventDefault();
      setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const save = async (format: FolioFormat) => {
    setSaving(format);
    setSaved(null);
    let result: { ok: boolean; text: string } | null = null;
    try {
      const dest = await api.save(cwd, path, format);
      if (dest !== null) result = { ok: true, text: `Saved to ${dest}` };
    } catch (e) {
      result = { ok: false, text: message(e) };
    }
    if (!alive.current) return;
    setSaving(null);
    setSaved(result);
  };

  const draft = flowDraftOf(path);
  const title = shown?.title ?? path.slice(path.lastIndexOf("/") + 1);
  return (
    <div className="folio-panel folio-view" data-expanded={expanded} data-testid="folio-view">
      <div className="folio-head">
        <IconButton size="sm" onClick={onBack} label="All folios" title="All folios">
          <Icon name="arrowLeft" size={13} />
        </IconButton>
        <strong className="folio-title" title={path}>{title}</strong>
        {draft === undefined ? null : <FlowDraftActions cwd={cwd} draft={draft} version={shown?.url ?? null} onOpenFlow={onOpenFlow} />}
        <Button size="sm" onClick={() => setSharing(true)}>Share</Button>
        <Button size="sm" disabled={saving !== null} onClick={() => void save("html")}>Save HTML</Button>
        <Button size="sm" disabled={saving !== null} onClick={() => void save("pdf")}>{saving === "pdf" ? "Saving PDF…" : "Save PDF"}</Button>
        <IconButton size="sm" aria-pressed={expanded} onClick={() => setExpanded((on) => !on)} label="Fill the window" title={expanded ? "Back to the side panel" : "Fill the window"}>
          <Icon name={expanded ? "x" : "expand"} size={13} />
        </IconButton>
      </div>
      {sharing ? <FolioShareDialog cwd={cwd} path={path} title={title} hub={api.hub} onClose={() => setSharing(false)} /> : null}
      {saved ? (
        <div className={saved.ok ? "files-note" : "files-error"} role={saved.ok ? "status" : "alert"}>{saved.text}</div>
      ) : null}
      {error ? <div className="files-error" role="alert">{error}</div> : null}
      {shown ? (
        // Scripts run in an opaque origin: no storage, no popups, no way to reach or navigate the app.
        <iframe className="folio-frame" src={shown.url} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      ) : error ? null : (
        <div className="files-note">Loading…</div>
      )}
    </div>
  );
}
