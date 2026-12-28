import { Button, IconButton } from "../components/Button";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { DiffLines, highlightDiffLines, type DiffSide } from "../components/diff/DiffLines";
import { languageForPath } from "../components/highlight";
import { numberedDiffLines, type NumberedDiffLine } from "../components/unifiedDiff";
import { errMessage } from "../lib/format";
import { gitChanges, gitFileDiff, gitInfo, type ChangedFile, type FileDiff } from "../platform/commands";
import { useWorktreeRefresh } from "./useWorktreeRefresh";
import type { LineComment } from "../session/lineComments";

/** More files than this wait behind a "Show more" button; so do diff lines past `LINE_CAP`. */
export const FILE_CAP = 200;
export const LINE_CAP = 2000;
const POLL_MS = 10_000;

/** The host reads the panel makes; a test passes its own. */
export interface ChangesApi {
  changes: typeof gitChanges;
  fileDiff: typeof gitFileDiff;
  info: typeof gitInfo;
}
const HOST: ChangesApi = { changes: gitChanges, fileDiff: gitFileDiff, info: gitInfo };

type Side = DiffSide;
interface Selection { side: Side; anchor: number; start: number; end: number }
type Loaded<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; value: T };

/** A click on a line number: a plain click selects that line, a shift-click extends the range on the same side. */
export function extendSelection(current: Selection | null, side: Side, line: number, shift: boolean): Selection {
  if (shift && current && current.side === side) {
    return { side, anchor: current.anchor, start: Math.min(current.anchor, line), end: Math.max(current.anchor, line) };
  }
  return { side, anchor: line, start: line, end: line };
}

/** keryx's own records in the project: real changes, but rarely the ones the user came to see. */
const isServiceFile = (f: ChangedFile) => f.path.startsWith(".metaproject/");

const STATUS_TITLE: Record<ChangedFile["status"], string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", "?": "Untracked" };

/** The changed files of the project and the diff of one of them; a line can be commented on for the next message. */
export function ChangesPanel({ cwd, visible = true, canComment, onComment, onReview, api = HOST }: {
  cwd: string;
  visible?: boolean;
  canComment: boolean;
  /** Add the comment to the next message; false when it could not be added. */
  onComment: (comment: LineComment) => boolean;
  /** Open the full-width review view on the selected file (or on none). */
  onReview?: (path: string | null) => void;
  api?: ChangesApi;
}) {
  const [list, setList] = useState<Loaded<{ files: ChangedFile[]; truncated: boolean }>>({ state: "loading" });
  const [selected, setSelected] = useState<string | null>(null);
  const [showService, setShowService] = useState(false);
  const seq = useRef(0);
  const [revision] = useWorktreeRefresh(cwd, visible);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const value = await api.changes(cwd);
      if (mine === seq.current) setList({ state: "ready", value });
    } catch (e) {
      if (mine === seq.current) setList({ state: "error", message: errMessage(e) });
    }
  }, [cwd, api]);

  // Read when opened, when the folder changes and when a turn ends.
  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => void ++seq.current;
  }, [refresh, revision, visible]);

  // Read again when the session's changed-files count moves (the footer reads the same number).
  useEffect(() => {
    if (!visible) return;
    let live = true;
    let last: number | undefined;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const info = await api.info(cwd).catch(() => null);
      if (!live || !info) return;
      const before = last;
      last = info.changed;
      if (before !== undefined && before !== info.changed) void refresh();
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [cwd, refresh, api, visible]);

  const files = list.state === "ready" ? list.value.files : null;
  const { own, service } = useMemo(() => ({
    own: files?.filter((f) => !isServiceFile(f)) ?? [],
    service: files?.filter(isServiceFile) ?? [],
  }), [files]);
  useEffect(() => {
    if (files && selected && !files.some((f) => f.path === selected)) setSelected(null);
  }, [files, selected]);

  return (
    <div className="changes-panel">
      <div className="changes-head">
        <span className="grow">{files ? (files.length === 0 ? "No changes" : `${files.length} changed file${files.length === 1 ? "" : "s"}`) : "Changes"}</span>
        {onReview ? (
          <IconButton type="button" size="sm" onClick={() => onReview(selected)} label="Review changes" title="Review changes (full width)">
            <Icon name="fileDiff" size={13} />
          </IconButton>
        ) : null}
        <IconButton type="button" size="sm" onClick={() => void refresh()} label="Refresh changes" title="Refresh">
          <Icon name="refresh" size={13} />
        </IconButton>
      </div>
      {list.state === "loading" ? <div className="changes-note" role="status"><Spinner size={14} /> Reading changes…</div> : null}
      {list.state === "error" ? <div className="changes-note changes-error" role="alert">{list.message}</div> : null}
      {files && files.length > 0 ? (
        <>
          {own.length > 0 ? <FileList label="Changed files" files={own} selected={selected} onSelect={setSelected} /> : null}
          {service.length > 0 ? (
            <>
              <button type="button" className="changes-group" aria-expanded={showService} onClick={() => setShowService((x) => !x)}>
                <Icon name={showService ? "chevronDown" : "chevronRight"} size={12} />
                Keryx service files · {service.length}
              </button>
              {showService ? <FileList label="Keryx service files" files={service} selected={selected} onSelect={setSelected} /> : null}
            </>
          ) : null}
          {list.state === "ready" && list.value.truncated ? (
            <div className="changes-note" role="status">Only the first {files.length} changed files are listed.</div>
          ) : null}
        </>
      ) : null}
      {selected && files?.some((f) => f.path === selected) ? (
        <DiffView key={selected} cwd={cwd} api={api} path={selected} version={list} canComment={canComment} onComment={onComment} />
      ) : files && files.length > 0 ? (
        <div className="changes-note">Select a file to see its diff.</div>
      ) : null}
    </div>
  );
}

/** One group of the list, `FILE_CAP` rows at a time. */
function FileList({ label, files, selected, onSelect }: { label: string; files: ChangedFile[]; selected: string | null; onSelect: (path: string) => void }) {
  const [shown, setShown] = useState(FILE_CAP);
  return (
    <>
      <ul className="changes-files" aria-label={label}>
        {files.slice(0, shown).map((f) => (
          <FileRow key={f.path} file={f} selected={f.path === selected} onSelect={onSelect} />
        ))}
      </ul>
      {files.length > shown ? (
        <Button type="button" size="sm" className="changes-more" onClick={() => setShown((n) => n + FILE_CAP)}>
          Show {Math.min(FILE_CAP, files.length - shown)} more
        </Button>
      ) : null}
    </>
  );
}

const FileRow = memo(function FileRow({ file, selected, onSelect }: { file: ChangedFile; selected: boolean; onSelect: (path: string) => void }) {
  return (
    <li>
      <button type="button" className={`changes-file${selected ? " is-active" : ""}`} aria-current={selected ? "true" : undefined} onClick={() => onSelect(file.path)}>
        <span className={`changes-status changes-status-${file.status === "?" ? "U" : file.status}`} title={STATUS_TITLE[file.status]} aria-label={STATUS_TITLE[file.status]}>
          {file.status}
        </span>
        <span className="changes-path truncate" title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}>
          {file.path}
          {file.origPath ? <span className="changes-orig"> ← {file.origPath}</span> : null}
        </span>
        {file.staged ? <span className="changes-staged" title="Staged">staged</span> : null}
      </button>
    </li>
  );
});

function DiffView({ cwd, api, path, version, canComment, onComment }: {
  cwd: string;
  api: ChangesApi;
  path: string;
  /** Changes whenever the list is read again, so the diff is too. */
  version: unknown;
  canComment: boolean;
  onComment: (comment: LineComment) => boolean;
}) {
  const [diff, setDiff] = useState<Loaded<FileDiff>>({ state: "loading" });
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    // A re-read keeps the diff on screen until the new one arrives.
    api.fileDiff(cwd, path).then(
      (value) => mine === seq.current && setDiff({ state: "ready", value }),
      (e) => mine === seq.current && setDiff({ state: "error", message: errMessage(e) }),
    );
    return () => void ++seq.current;
  }, [cwd, api, path, version]);

  return (
    <div className="changes-diff">
      <div className="changes-diff-head truncate" title={path}>{path}</div>
      {diff.state === "loading" ? <div className="changes-note" role="status"><Spinner size={14} /> Reading diff…</div> : null}
      {diff.state === "error" ? <div className="changes-note changes-error" role="alert">{diff.message}</div> : null}
      {diff.state === "ready" ? <DiffBody diff={diff.value} canComment={canComment} onComment={onComment} /> : null}
    </div>
  );
}

function DiffBody({ diff, canComment, onComment }: { diff: FileDiff; canComment: boolean; onComment: (comment: LineComment) => boolean }) {
  const [shown, setShown] = useState(LINE_CAP);
  const [sel, setSel] = useState<Selection | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const lines = useMemo(() => (diff.text ? numberedDiffLines(diff.text) : []), [diff.text]);
  const lang = languageForPath(diff.path);
  const visible = useMemo(() => lines.slice(0, shown), [lines, shown]);
  const html = useMemo(() => highlightDiffLines(visible, lang), [visible, lang]);
  // The diff changed under an open selection (a re-read): the line numbers may no longer mean the same lines.
  useEffect(() => setSel(null), [diff.text]);

  if (diff.binary) return <div className="changes-note">Binary file; no diff to show.</div>;
  if (diff.tooLarge) return <div className="changes-note">This diff is too large to show.</div>;
  if (!diff.text || lines.length === 0) return <div className="changes-note">No textual changes.</div>;

  const numberOf = (l: NumberedDiffLine, side: Side) => (side === "new" ? l.newNo : l.oldNo);
  const inSel = (l: NumberedDiffLine) => {
    if (!sel) return false;
    const n = numberOf(l, sel.side);
    return n !== undefined && n >= sel.start && n <= sel.end;
  };
  let formAfter = -1;
  if (sel) visible.forEach((l, i) => { if (numberOf(l, sel.side) === sel.end) formAfter = i; });
  const pick = (side: Side, line: number, shift: boolean) => {
    setNotice(null);
    setSel((cur) => extendSelection(cur, side, line, shift));
  };
  const submit = () => {
    if (!sel || !text.trim()) return;
    const ok = onComment({ path: diff.path, startLine: sel.start, endLine: sel.end, side: sel.side, text: text.trim() });
    if (ok) {
      setSel(null);
      setText("");
      setNotice({ ok: true, text: "Comment added to your next message." });
    } else setNotice({ ok: false, text: "The comment could not be added." });
  };

  return (
    <>
      {notice ? <div className={`changes-note${notice.ok ? "" : " changes-error"}`} role={notice.ok ? "status" : "alert"}>{notice.text}</div> : null}
      <DiffLines
        lines={visible}
        html={html}
        ariaLabel={`Diff of ${diff.path}`}
        isSelected={inSel}
        canPick={canComment}
        onPickLine={pick}
        renderAfter={(i) => (sel && i === formAfter ? (
          <form className="changes-comment" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <label className="changes-comment-label">
              Comment on {sel.side === "old" ? "old " : ""}line{sel.end > sel.start ? `s ${sel.start}-${sel.end}` : ` ${sel.start}`}
              <textarea
                rows={2}
                value={text}
                autoFocus
                placeholder="What should change here?"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setSel(null); }
                  else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
                }}
              />
            </label>
            <div className="changes-comment-actions">
              <Button type="button" size="sm" onClick={() => setSel(null)}>Cancel</Button>
              <Button type="submit" size="sm" variant="primary" disabled={!text.trim()}>Add comment</Button>
            </div>
          </form>
        ) : null)}
      />
      {lines.length > shown ? (
        <Button type="button" size="sm" className="changes-more" onClick={() => setShown((n) => n + LINE_CAP)}>
          Show {Math.min(LINE_CAP, lines.length - shown)} more lines
        </Button>
      ) : null}
    </>
  );
}
