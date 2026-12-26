import { Button, IconButton } from "../components/Button";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { highlightToHtml, languageForPath } from "../components/highlight";
import { projectFileRead, projectFiles, type ProjectFileContent, type ProjectFiles } from "../platform/commands";
import { useWorktreeRefresh } from "./useWorktreeRefresh";
import { buildTree, limitLines, visibleRows } from "./fileTree";
import { onOpenFileRequest } from "./openFileBus";

const MAX_LINES = 2000;
const SEARCH_DELAY_MS = 150;

/** The host calls the panel makes; injectable so the panel is tested without the Tauri bridge. */
export interface FilesApi {
  list: (cwd: string, query?: string) => Promise<ProjectFiles>;
  read: (cwd: string, path: string) => Promise<ProjectFileContent>;
}
const REAL_API: FilesApi = { list: projectFiles, read: projectFileRead };

/** An open file: one tab beside the tree's. */
type Viewer =
  | { state: "loading"; path: string }
  | { state: "error"; path: string; message: string }
  | { state: "ready"; path: string; file: ProjectFileContent };

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A request to show one line (from 1) of a file. */
interface LineTarget {
  line: number;
}

interface FilesPanelProps {
  cwd: string;
  visible: boolean;
  api?: FilesApi;
}

/**
 * The Files tab of the side panel. Its own tab strip, like the terminal's: the first tab is the project's tree with a
 * search box, and every file opened from it gets a read-only tab of its own.
 */
export function FilesPanel(props: FilesPanelProps) {
  return <ProjectFilesPanel key={props.cwd} {...props} />;
}

function ProjectFilesPanel({ cwd, visible, api = REAL_API }: FilesPanelProps) {
  const [all, setAll] = useState<ProjectFiles | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ProjectFiles | null>(null);
  const [tabs, setTabs] = useState<Viewer[]>([]);
  /** The shown file tab's path; null shows the tree. */
  const [active, setActive] = useState<string | null>(null);
  /** The line each file was last opened at; a new object per request, so asking for the same line again scrolls again. */
  const [targets, setTargets] = useState<Readonly<Record<string, LineTarget | undefined>>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [revision, refresh] = useWorktreeRefresh(cwd, visible);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const showTree = visible && active === null;
  useEffect(() => {
    if (!showTree) return;
    let current = true;
    setListError(null);
    api.list(cwd).then(
      (r) => { if (current) setAll(r); },
      (e) => { if (current) setListError(message(e)); },
    );
    return () => { current = false; };
  }, [api, cwd, showTree, revision]);

  const q = query.trim();
  useEffect(() => {
    if (!showTree || !q) return;
    let current = true;
    setSearchError(null);
    const timer = setTimeout(() => {
      api.list(cwd, q).then(
        (r) => { if (current) setFound(r); },
        (e) => { if (current) setSearchError(message(e)); },
      );
    }, SEARCH_DELAY_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [api, cwd, q, showTree, revision]);

  useEffect(() => {
    if (!visible || !active) return;
    let current = true;
    const settle = (next: Viewer) => {
      if (current) setTabs((list) => list.map((tab) => tab.path === active ? next : tab));
    };
    api.read(cwd, active).then(
      (file) => settle({ state: "ready", path: active, file }),
      (e) => settle({ state: "error", path: active, message: message(e) }),
    );
    return () => { current = false; };
  }, [api, cwd, active, visible, revision]);

  const tree = useMemo(() => buildTree(all?.files ?? []), [all]);
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);

  const toggle = (path: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  /** Shows `path` in its tab, opening one when it has none, and reads the file again: the agent may have changed it. */
  const open = (path: string, line?: number) => {
    setCopied(null);
    setTargets((all) => ({ ...all, [path]: line === undefined ? undefined : { line } }));
    // An open tab keeps what it shows until the new read lands.
    setTabs((list) => (list.some((tab) => tab.path === path) ? list : [...list, { state: "loading", path }]));
    setActive(path);
  };

  // A file asked for from elsewhere (the review view's "Affected" block, a link in a message) opens in its own tab.
  useEffect(() => onOpenFileRequest((path, line) => { if (alive.current) open(path, line); }), []);

  const close = (path: string) => {
    const at = tabs.findIndex((tab) => tab.path === path);
    const rest = tabs.filter((tab) => tab.path !== path);
    setTabs(rest);
    // The neighbour takes its place; the tree when it was the last file.
    if (active === path) setActive(rest[Math.min(at, rest.length - 1)]?.path ?? null);
  };

  const copyPath = (path: string) => {
    void navigator.clipboard?.writeText(`@${path}`).then(
      () => alive.current && setCopied(path),
      () => {},
    );
  };

  const rowKey = (e: React.KeyboardEvent, activate: () => void) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate();
    }
  };

  const searching = q !== "";
  const error = searching ? searchError : listError;
  const viewer = tabs.find((tab) => tab.path === active) ?? null;
  const shown = viewer?.path ?? null;

  return (
    <div className="files-panel" data-testid="files-panel">
      <div className="files-tabs-head">
        <div className="panel-tabs" role="tablist" aria-label="File tabs">
          <div className={`panel-tab${viewer === null ? " is-active" : ""}`}>
            <button role="tab" aria-selected={viewer === null} className="panel-tab-btn" onClick={() => setActive(null)} title="Project files">
              <Icon name="folder" size={12} />
              <span className="truncate">Files</span>
            </button>
          </div>
          {tabs.map((tab) => (
            <div key={tab.path} className={`panel-tab${tab.path === shown ? " is-active" : ""}`}>
              <button role="tab" aria-selected={tab.path === shown} className="panel-tab-btn" onClick={() => setActive(tab.path)} title={tab.path}>
                <Icon name="file" size={12} />
                <span className="truncate">{baseName(tab.path)}</span>
              </button>
              <IconButton size="sm" onClick={() => close(tab.path)} label={`Close ${tab.path}`} title="Close tab">
                <Icon name="x" size={11} />
              </IconButton>
            </div>
          ))}
        </div>
        <IconButton type="button" size="sm" onClick={refresh} label="Refresh files" title="Refresh files">
          <Icon name="refresh" size={13} />
        </IconButton>
      </div>
      {/* The tree stays mounted behind a file tab, so its scroll position, search and open folders are kept. */}
      <div className="files-tree" hidden={viewer !== null}>
        <div className="files-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={query}
            placeholder="Search files"
            aria-label="Search files"
            onChange={(e) => {
              const next = e.target.value;
              if (next.trim() !== q) setFound(null);
              setQuery(next);
            }}
          />
        </div>
        <div className="files-list" role={searching ? "list" : "tree"} aria-label="Project files">
          {error ? (
            <div className="files-error" role="alert">
              <span>{error}</span>
              <Button size="sm" onClick={refresh}>
                Retry
              </Button>
            </div>
          ) : null}
          {searching ? (
            found === null ? (
              error ? null : <div className="files-note">Searching…</div>
            ) : found.files.length === 0 ? (
              <div className="files-note">No files match.</div>
            ) : (
              found.files.map((p) => (
                <button
                  key={p}
                  className={`files-row${tabs.some((tab) => tab.path === p) ? " is-open" : ""}`}
                  style={{ paddingLeft: 8 }}
                  title={p}
                  onClick={() => open(p)}
                >
                  <Icon name="file" size={13} />
                  <span className="files-row-name">{p}</span>
                </button>
              ))
            )
          ) : all === null ? (
            error ? null : <div className="files-note">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="files-note">No files.</div>
          ) : (
            <>
              {rows.map(({ node, depth }) => (
                <button
                  key={node.path}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-expanded={node.dir ? expanded.has(node.path) : undefined}
                  className={`files-row${node.dir ? " is-dir" : ""}${!node.dir && tabs.some((tab) => tab.path === node.path) ? " is-open" : ""}`}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  title={node.path}
                  onClick={() => (node.dir ? toggle(node.path) : open(node.path))}
                  onKeyDown={(e) => rowKey(e, () => (node.dir ? toggle(node.path) : open(node.path)))}
                >
                  <Icon name={node.dir ? (expanded.has(node.path) ? "folderOpen" : "folder") : "file"} size={13} />
                  <span className="files-row-name">{node.name}</span>
                </button>
              ))}
              {all.truncated ? <div className="files-note">The list is truncated. Search to find other files.</div> : null}
            </>
          )}
        </div>
      </div>
      {viewer ? (
        <div className="files-viewer" data-testid="files-viewer" role="tabpanel" aria-label={viewer.path}>
          <div className="files-viewer-head">
            <span className="files-viewer-path" title={viewer.path}>{viewer.path}</span>
            <Button size="sm" onClick={() => copyPath(viewer.path)}>{copied === viewer.path ? "Copied" : "Copy @path"}</Button>
          </div>
          {viewer.state === "loading" ? (
            <div className="files-note">Loading…</div>
          ) : viewer.state === "error" ? (
            <div className="files-error" role="alert">{viewer.message}</div>
          ) : viewer.file.binary || viewer.file.text === null ? (
            <div className="files-note">Binary file, {viewer.file.size} bytes</div>
          ) : (
            <FileText key={viewer.path} path={viewer.path} text={viewer.file.text} target={targets[viewer.path]} visible={visible} />
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A file's text as an editor shows it: a line-number gutter beside syntax-highlighted code, scrolling together.
 * `target`: the line to mark in the gutter and scroll to, once per request.
 */
function FileText({ path, text, target, visible }: { path: string; text: string; target?: LineTarget; visible: boolean }) {
  const { text: shown, cut } = useMemo(() => limitLines(text, MAX_LINES), [text]);
  // highlight.js escapes the source and adds only its own `<span class="hljs-…">`.
  const html = useMemo(() => highlightToHtml(shown, languageForPath(path)), [shown, path]);
  const count = useMemo(() => shown.split("\n").length, [shown]);
  const line = target && target.line <= count ? target.line : null;
  const numbers = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).join("\n");
  const scroller = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLElement>(null);
  const scrolledTo = useRef<LineTarget | null>(null);
  useLayoutEffect(() => {
    // A re-read of the file keeps the reader's place; a hidden panel has no height to centre the line in.
    if (!visible || !target || scrolledTo.current === target || !scroller.current || !mark.current) return;
    scrolledTo.current = target;
    scroller.current.scrollTop = mark.current.offsetTop - scroller.current.clientHeight / 2;
  }, [target, line, visible]);
  return (
    <>
      {cut ? <div className="files-note">Showing first {MAX_LINES} lines{target && line === null ? `; line ${target.line} is not among them` : ""}</div> : null}
      <div className="files-code" ref={scroller}>
        <pre className="files-code-gutter" aria-hidden>
          {line === null ? numbers(1, count) : <>{numbers(1, line - 1)}{line > 1 ? "\n" : ""}<mark ref={mark}>{line}</mark>{line < count ? "\n" : ""}{numbers(line + 1, count)}</>}
        </pre>
        {html === null ? (
          <pre className="files-viewer-body">{shown}</pre>
        ) : (
          <pre className="files-viewer-body" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    </>
  );
}
