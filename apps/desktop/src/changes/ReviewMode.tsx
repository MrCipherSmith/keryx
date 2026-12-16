import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { DiffLines } from "../components/diff/DiffLines";
import { languageForPath } from "../components/highlight";
import { numberedDiffLines } from "../components/unifiedDiff";
import { errMessage } from "../lib/format";
import { gitCompareBases, gitCompareChanges, gitCompareFileDiff, type FileDiff } from "../platform/commands";
import { useWorktreeRefresh } from "../panels/useWorktreeRefresh";
import {
  baseUnavailableReason,
  initialReviewState,
  reviewReducer,
  shortRev,
  type ReviewState,
} from "./reviewState";
import type { BaseKind, BaseRef, CompareFile } from "./types";

/** The host reads the view makes; a test passes its own. */
export interface ReviewApi {
  bases: typeof gitCompareBases;
  changes: typeof gitCompareChanges;
  fileDiff: typeof gitCompareFileDiff;
}
const HOST: ReviewApi = { bases: gitCompareBases, changes: gitCompareChanges, fileDiff: gitCompareFileDiff };

/** What the layout slots receive, so the lanes that fill them (file tree, "Affected", blame) need no state of their own. */
export interface ReviewSlotContext {
  cwd: string;
  base: BaseRef | null;
  files: readonly CompareFile[];
  truncated: boolean;
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
  /** The open file's diff, while one is shown. */
  diff: FileDiff | null;
  /** 1-based position of the current change in the open file. */
  cursor: number;
  onCursor: (cursor: number) => void;
}

export interface ReviewModeProps {
  cwd: string;
  /** The file to select first (the one chosen in the Changes panel). */
  initialPath?: string | null;
  onClose: () => void;
  api?: ReviewApi;
  /** Left slot: the changed-file tree. A plain list is drawn when absent. */
  renderTree?: (ctx: ReviewSlotContext) => ReactNode;
  /** Right slot: the "Affected" panel. No column is drawn when absent. */
  renderAffected?: (ctx: ReviewSlotContext) => ReactNode;
  /** Content drawn above the diff lines of the open file (blame toggle, hunk navigation, PR notices). */
  renderDiffHead?: (ctx: ReviewSlotContext) => ReactNode;
}

const BASES: { kind: BaseKind; label: string }[] = [
  { kind: "local", label: "Local" },
  { kind: "branch", label: "Branch" },
  { kind: "pr", label: "PR" },
];
const LINE_CAP = 3000;

/** The full-width review view: it replaces the transcript while open (spec §5.1). */
export function ReviewMode({ cwd, initialPath = null, onClose, api = HOST, renderTree, renderAffected, renderDiffHead }: ReviewModeProps) {
  const [state, dispatch] = useReducer(reviewReducer, initialPath, (path): ReviewState => reviewReducer(initialReviewState(), { type: "open", path }));
  const live = useRef(true);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  // Every read is tied to its request id; the reducer drops an answer whose id is no longer current.
  useEffect(() => {
    const req = state.basesReq;
    if (!req) return;
    api.bases(cwd).then(
      (value) => live.current && dispatch({ type: "basesLoaded", req, value }),
      (e) => live.current && dispatch({ type: "basesFailed", req, message: errMessage(e) }),
    );
  }, [state.basesReq, cwd, api]);
  useEffect(() => {
    const req = state.listReq;
    const base = latest.current.base;
    if (!req || !base) return;
    api.changes(cwd, base).then(
      (value) => live.current && dispatch({ type: "listLoaded", req, value }),
      (e) => live.current && dispatch({ type: "listFailed", req, message: errMessage(e) }),
    );
  }, [state.listReq, cwd, api]);
  useEffect(() => {
    const req = state.diffReq;
    const base = latest.current.base;
    const path = latest.current.diff.path;
    if (!req || !base || !path) return;
    api.fileDiff(cwd, base, path).then(
      (value) => live.current && dispatch({ type: "diffLoaded", req, path, value }),
      (e) => live.current && dispatch({ type: "diffFailed", req, path, message: errMessage(e) }),
    );
  }, [state.diffReq, cwd, api]);

  // A turn that ended (or a return to the window) re-reads the list; the diff on screen stays until the new one arrives.
  const [revision] = useWorktreeRefresh(cwd, true);
  const seen = useRef(revision);
  useEffect(() => {
    if (revision === seen.current) return;
    seen.current = revision;
    dispatch({ type: "turnEnded" });
  }, [revision]);

  const files = state.list.value?.files ?? NO_FILES;
  const ctx: ReviewSlotContext = {
    cwd,
    base: state.base,
    files,
    truncated: state.list.value?.truncated ?? false,
    selectedFile: state.selectedFile,
    onSelectFile: (path) => dispatch({ type: "selectFile", path }),
    diff: state.diff.value ?? null,
    cursor: state.cursor,
    onCursor: (cursor) => dispatch({ type: "setCursor", cursor }),
  };
  const refresh = () => dispatch({ type: "refresh" });
  const busy = state.bases.status === "loading" || state.list.status === "loading";

  return (
    <section className="review-mode" aria-label="Review changes" data-testid="review-mode">
      <header className="review-head">
        <span className="review-title">Review changes</span>
        <BaseSwitcher state={state} onSelect={(kind) => dispatch({ type: "selectBase", kind })} />
        {state.base ? (
          <span className="review-revs" title={`${state.base.fromRev} → ${state.base.toRev}`}>
            <code>{shortRev(state.base.fromRev)}</code> → <code>{shortRev(state.base.toRev)}</code>
          </span>
        ) : null}
        <span className="grow" />
        {busy ? <Spinner size={13} /> : null}
        <IconButton type="button" size="sm" label="Refresh review" title="Refresh" onClick={refresh}>
          <Icon name="refresh" size={13} />
        </IconButton>
        <IconButton type="button" size="sm" label="Close review" title="Close (Esc)" onClick={onClose}>
          <Icon name="x" size={13} />
        </IconButton>
      </header>
      <Errors state={state} onRetry={refresh} />
      <div className="review-body">
        <aside className="review-tree" aria-label="Changed files">
          {renderTree ? renderTree(ctx) : <PlainFileList ctx={ctx} />}
        </aside>
        <div className="review-diff">
          <DiffPane state={state} ctx={ctx} renderHead={renderDiffHead} onRetry={refresh} />
        </div>
        {renderAffected ? <aside className="review-affected" aria-label="Affected">{renderAffected(ctx)}</aside> : null}
      </div>
    </section>
  );
}

const NO_FILES: readonly CompareFile[] = [];

function BaseSwitcher({ state, onSelect }: { state: ReviewState; onSelect: (kind: BaseKind) => void }) {
  const bases = state.bases.value;
  return (
    <div className="review-bases" role="group" aria-label="Compare against">
      {BASES.map(({ kind, label }) => {
        const reason = bases ? baseUnavailableReason(bases, kind) : null;
        const disabled = !!bases && reason !== null;
        const active = (state.pendingKind ?? state.baseKind) === kind;
        const text = kind === "pr" && bases?.pr.number ? `PR #${bases.pr.number}` : label;
        return (
          <button
            key={kind}
            type="button"
            className={`review-base${active ? " is-active" : ""}`}
            aria-pressed={active}
            disabled={disabled}
            title={disabled ? `${label} is unavailable: ${reason}` : label}
            onClick={() => onSelect(kind)}
          >
            {text}
            {disabled ? <span className="sr-only"> (unavailable: {reason})</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function Errors({ state, onRetry }: { state: ReviewState; onRetry: () => void }) {
  const messages = [state.bases.error, state.list.error].filter((m): m is string => m !== undefined);
  if (messages.length === 0) return null;
  return (
    <div className="changes-note changes-error review-error" role="alert">
      <span>{messages.join(" · ")}</span>
      <Button type="button" size="sm" onClick={onRetry}>Refresh</Button>
    </div>
  );
}

function PlainFileList({ ctx }: { ctx: ReviewSlotContext }) {
  if (ctx.files.length === 0) return null;
  return (
    <ul className="changes-files" aria-label="Changed files list">
      {ctx.files.map((f) => (
        <li key={f.path}>
          <button
            type="button"
            className={`changes-file${f.path === ctx.selectedFile ? " is-active" : ""}`}
            aria-current={f.path === ctx.selectedFile ? "true" : undefined}
            onClick={() => ctx.onSelectFile(f.path)}
          >
            <span className={`changes-status changes-status-${f.status === "?" ? "U" : f.status}`}>{f.status}</span>
            <span className="changes-path truncate" title={f.path}>{f.path}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function DiffPane({ state, ctx, renderHead, onRetry }: { state: ReviewState; ctx: ReviewSlotContext; renderHead: ReviewModeProps["renderDiffHead"]; onRetry: () => void }) {
  const { list, diff, bases } = state;
  if (bases.status === "loading" && !bases.value) return <div className="changes-note" role="status"><Spinner size={14} /> Reading bases…</div>;
  if (bases.value && !state.base) return <div className="changes-note" role="status">Nothing to compare: no base is available.</div>;
  if (list.status === "loading" && !list.value) return <div className="changes-note" role="status"><Spinner size={14} /> Reading changes…</div>;
  if (list.value && list.value.files.length === 0) return <div className="changes-note" role="status">No changes</div>;
  if (!diff.path) return list.value ? <div className="changes-note">Select a file to see its diff.</div> : null;
  return (
    <div className="review-file">
      <div className="changes-diff-head truncate" title={diff.path}>{diff.path}</div>
      {renderHead?.(ctx) ?? null}
      {diff.error !== undefined ? (
        <div className="changes-note changes-error" role="alert">
          <span>{diff.error}</span>
          <Button type="button" size="sm" onClick={onRetry}>Refresh</Button>
        </div>
      ) : null}
      {diff.status === "loading" && !diff.value ? <div className="changes-note" role="status"><Spinner size={14} /> Reading diff…</div> : null}
      {diff.value ? <DiffBody diff={diff.value} /> : null}
    </div>
  );
}

function DiffBody({ diff }: { diff: FileDiff }) {
  const [shown, setShown] = useState(LINE_CAP);
  const lines = useMemo(() => (diff.text ? numberedDiffLines(diff.text) : []), [diff.text]);
  const visible = useMemo(() => lines.slice(0, shown), [lines, shown]);
  if (diff.binary) return <div className="changes-note">Binary file; no diff to show.</div>;
  if (diff.tooLarge) return <div className="changes-note">This diff is too large to show.</div>;
  if (lines.length === 0) return <div className="changes-note">No textual changes.</div>;
  return (
    <>
      <DiffLines lines={visible} language={languageForPath(diff.path)} ariaLabel={`Diff of ${diff.path}`} />
      {lines.length > shown ? (
        <Button type="button" size="sm" className="changes-more" onClick={() => setShown((n) => n + LINE_CAP)}>
          Show {Math.min(LINE_CAP, lines.length - shown)} more lines
        </Button>
      ) : null}
    </>
  );
}
