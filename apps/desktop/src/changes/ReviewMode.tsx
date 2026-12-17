import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { numberedDiffLines } from "../components/unifiedDiff";
import { errMessage } from "../lib/format";
import {
  gitCompareBases,
  gitCompareChanges,
  gitCompareFileDiff,
  gitFetchPrHead,
  type FileDiff,
} from "../platform/commands";
import { watchWorktreeChanges } from "../panels/useWorktreeRefresh";
import type { LineComment } from "../session/lineComments";
import { BlameNotice, useBlame, type BlameApi } from "./BlameGutter";
import { ChangedTree } from "./ChangedTree";
import { countHunks, type HunkStep } from "./hunkNav";
import { effectiveLayout } from "./layout";
import { ReviewDiff, type ReviewAsk } from "./ReviewDiff";
import type { ReviewPlace } from "./reviewDetach";
import { hasUnknown, locateCursor, positionText, stepTarget, treeOrder, type KnownCounts } from "./reviewHunks";
import {
  baseUnavailableReason,
  initialReviewState,
  reviewReducer,
  shortRev,
  type ReviewState,
} from "./reviewState";
import { WORKTREE, type BaseKind, type BaseRef, type CompareBases, type CompareFile, type FetchPrHead } from "./types";
import { useChangesReviewSettings, type ChangesReviewSettingsDeps } from "./useChangesReviewSettings";
import { useHunkKeys } from "./useHunkKeys";

/** The host reads the view makes; a test passes its own. */
export interface ReviewApi {
  bases: typeof gitCompareBases;
  changes: typeof gitCompareChanges;
  fileDiff: typeof gitCompareFileDiff;
  /** Fetch a pull request's head ref (on the user's request only). The host's command when absent. */
  fetchPrHead?: (cwd: string, prNumber: number) => Promise<FetchPrHead>;
  /** Blame for one file at one revision. The host's command when absent. */
  blame?: BlameApi;
  /** Where the layout, wrap and authors options are read and saved. The host's settings when absent. */
  settings?: ChangesReviewSettingsDeps;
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
  /** Changes with every request to open the view: a new request for a file selects it while the view is open. */
  openKey?: number;
  /** False while the session view is hidden: the hunk keys are then not taken. */
  visible?: boolean;
  onClose: () => void;
  api?: ReviewApi;
  /** Left slot: the changed-file tree. A plain list is drawn when absent. */
  renderTree?: (ctx: ReviewSlotContext) => ReactNode;
  /** Right slot: the "Affected" panel. No column is drawn when absent. */
  renderAffected?: (ctx: ReviewSlotContext) => ReactNode;
  /** Extra content drawn under the view's own diff toolbar (layout, wrap, authors, hunk navigation). */
  renderDiffHead?: (ctx: ReviewSlotContext) => ReactNode;
  /** Whether a line number can be picked to comment on (the session accepts comments). */
  canComment?: boolean;
  /** Add a line comment to the next message; false when it could not be added. */
  onComment?: (comment: LineComment) => boolean | Promise<boolean>;
  /** Ask about a selected change: the session's side question / prompt senders. No Ask action when absent. */
  ask?: ReviewAsk;
  /** The width the layout choice is made against; measured from the diff area when absent (tests pass it). */
  diffWidth?: number;
  /** The base to compare first (a detached or reattached view, R9); the suggested one when absent. */
  initialBase?: BaseKind | null;
  /** The change of `initialPath` to show first (a detached or reattached view, R9). */
  initialCursor?: number | null;
  /** Move the view to the other window at its current place (R9): "Detach" from the project window, "Reattach" from a
   *  detached review window. No button when absent. */
  onDetach?: (place: ReviewPlace) => void;
  /** The view is drawn in a detached review window: the button reads "Reattach". */
  detached?: boolean;
}

const BASES: { kind: BaseKind; label: string }[] = [
  { kind: "local", label: "Local" },
  { kind: "branch", label: "Branch" },
  { kind: "pr", label: "PR" },
];
const NO_COUNTS: KnownCounts = {};

/** The full-width review view: it replaces the transcript while open (spec §5.1). */
export function ReviewMode({
  cwd,
  initialPath = null,
  openKey = 0,
  visible = true,
  onClose,
  api = HOST,
  renderTree,
  renderAffected,
  renderDiffHead,
  canComment = false,
  onComment,
  ask,
  diffWidth,
  initialBase = null,
  initialCursor = null,
  onDetach,
  detached = false,
}: ReviewModeProps) {
  const [state, dispatch] = useReducer(reviewReducer, initialPath, (path): ReviewState =>
    reviewReducer(initialReviewState(), { type: "open", path, kind: initialBase, cursor: initialCursor }),
  );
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

  // A turn that ended re-reads the bases (it can move HEAD or the upstream) and the list; a return to the window only
  // re-reads the list (no bases, so no `gh` call on every focus). The diff on screen stays until the new one arrives.
  useEffect(() => {
    const stop = watchWorktreeChanges(cwd, () => dispatch({ type: "turnEnded" }));
    const onFocus = () => dispatch({ type: "refresh" });
    window.addEventListener("focus", onFocus);
    return () => {
      stop();
      window.removeEventListener("focus", onFocus);
    };
  }, [cwd]);

  // ---- hunk navigation (R3) ----
  // Counts are loaded lazily: the count of a file is taken from its diff when that diff is on screen. Files not read
  // yet count as one hunk for "k of n" (shown as "n+") and for the first step into them; an empty one is stepped over.
  const files = state.list.value?.files ?? NO_FILES;
  const paths = useMemo(() => treeOrder(files), [files]);
  const diffValue = state.diff.value;
  const diffPath = state.diff.path;
  const listValue = state.list.value;
  const lines = useMemo(() => (diffValue?.text ? numberedDiffLines(diffValue.text) : []), [diffValue]);
  const [counted, setCounted] = useState<{ src: unknown; map: Record<string, number> }>({ src: null, map: {} });
  const known: KnownCounts = counted.src === listValue ? counted.map : NO_COUNTS;
  useEffect(() => {
    if (!diffValue || !diffPath || diffValue.path !== diffPath) return;
    const n = countHunks(lines);
    setCounted((c) => {
      const map = c.src === listValue ? c.map : {};
      return c.src === listValue && map[diffPath] === n ? c : { src: listValue, map: { ...map, [diffPath]: n } };
    });
  }, [lines, diffValue, diffPath, listValue]);

  const pending = useRef<{ path: string; dir: HunkStep } | null>(null);
  const step = (dir: HunkStep) => {
    const t = stepTarget(paths, known, state.selectedFile, state.cursor, dir);
    if (!t) return;
    if (t.path === state.selectedFile) {
      pending.current = null;
      dispatch({ type: "setCursor", cursor: t.cursor ?? 1 });
      return;
    }
    pending.current = t.cursor === null ? { path: t.path, dir } : null;
    dispatch({ type: "selectFile", path: t.path });
    if (t.cursor !== null) dispatch({ type: "setCursor", cursor: t.cursor });
  };
  // A step into a file whose count was unknown lands once its diff is read: first hunk going forward, last going back.
  useEffect(() => {
    const p = pending.current;
    if (!p || state.diff.path !== p.path) return;
    if (state.diff.status === "error") {
      pending.current = null;
      return;
    }
    if (state.diff.status !== "ready" || !state.diff.value) return;
    const n = known[p.path];
    if (n === undefined) return;
    pending.current = null;
    if (n > 0) dispatch({ type: "setCursor", cursor: p.dir === "next" ? 1 : n });
    else step(p.dir);
  }, [state.diff, known]);
  useHunkKeys(visible, step);
  // The Changes panel asks for a file while the view is open: select it (queued until the list is there).
  const firstRequest = useRef(true);
  useEffect(() => {
    if (firstRequest.current) { firstRequest.current = false; return; }
    if (!initialPath) return;
    pending.current = null;
    dispatch({ type: "open", path: initialPath });
    if (latest.current.list.value) dispatch({ type: "selectFile", path: initialPath });
  }, [initialPath, openKey]);
  const cur = locateCursor(paths, known, state.selectedFile, state.cursor);
  const hunkCursor = cur ? cur.hunkIndex + 1 : 1;

  // ---- layout, wrap and authors (AC8) ----
  const { settings, update } = useChangesReviewSettings(api.settings);
  const area = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(0);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const read = () => setMeasured(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layout = effectiveLayout(settings.layout, diffWidth ?? measured);

  // ---- blame (R5): old-side lines at `fromRev`, new-side lines at `toRev` (a revision, or WORKTREE) ----
  const file = files.find((f) => f.path === state.selectedFile) ?? null;
  const shown = !!file && diffPath === file.path && !!diffValue;
  const blameOn = settings.blame && shown && !!state.base;
  const oldBlame = useBlame({
    cwd,
    rev: state.base?.fromRev ?? "",
    path: file?.origPath ?? file?.path ?? "",
    enabled: blameOn && file?.status !== "A" && file?.status !== "?",
    api: api.blame,
    // The Local base names its old side `HEAD`, which moves when a commit lands under the open view: read again with each new diff.
    stamp: state.base?.fromRev === "HEAD" ? diffValue?.text : null,
  });
  const newBlame = useBlame({
    cwd,
    rev: state.base?.toRev ?? "",
    path: file?.path ?? "",
    enabled: blameOn && file?.status !== "D",
    api: api.blame,
    // The working copy changes under an open view: its blame is read again with each new diff.
    stamp: state.base?.toRev === WORKTREE ? diffValue?.text : null,
  });

  // ---- a pull request head that is not in the repository (AC3, AC4) ----
  const [fetchState, setFetchState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const fetchHead = (prNumber: number) => {
    setFetchState({ busy: true });
    (api.fetchPrHead ?? gitFetchPrHead)(cwd, prNumber).then(
      (res) => {
        if (!live.current) return;
        if (res.ok) {
          setFetchState({ busy: false });
          // Read the bases again and move to the PR base once its head is there.
          dispatch({ type: "rereadBases" });
          dispatch({ type: "selectBase", kind: "pr" });
        } else setFetchState({ busy: false, error: res.message ?? "Fetching the pull request head failed." });
      },
      (e) => live.current && setFetchState({ busy: false, error: errMessage(e) }),
    );
  };

  const ctx: ReviewSlotContext = {
    cwd,
    base: state.base,
    files,
    truncated: state.list.value?.truncated ?? false,
    selectedFile: state.selectedFile,
    onSelectFile: (path) => {
      pending.current = null;
      dispatch({ type: "selectFile", path });
    },
    diff: state.diff.value ?? null,
    cursor: state.cursor,
    onCursor: (cursor) => dispatch({ type: "setCursor", cursor }),
  };
  const refresh = () => dispatch({ type: "refresh" });
  const busy = state.bases.status === "loading" || state.list.status === "loading";
  const bases = state.bases.value;

  const toolbar = (c: ReviewSlotContext): ReactNode => (
    <>
      <div className="review-toolbar" role="toolbar" aria-label="Diff options">
        <div className="review-bases" role="group" aria-label="Layout">
          <button type="button" className={`review-base${settings.layout === "unified" ? " is-active" : ""}`} aria-pressed={settings.layout === "unified"} onClick={() => update({ layout: "unified" })}>
            Unified
          </button>
          <button type="button" className={`review-base${settings.layout === "split" ? " is-active" : ""}`} aria-pressed={settings.layout === "split"} onClick={() => update({ layout: "split" })}>
            Split
          </button>
        </div>
        {layout.temporarilyUnified ? (
          <span className="review-note" data-testid="temporarily-unified" title="The diff area is narrower than 960 px">
            Temporarily unified: the area is too narrow for split
          </span>
        ) : null}
        <button type="button" className={`review-base${settings.wrap ? " is-active" : ""}`} aria-pressed={settings.wrap} onClick={() => update({ wrap: !settings.wrap })}>
          Wrap
        </button>
        <button type="button" className={`review-base${settings.blame ? " is-active" : ""}`} aria-pressed={settings.blame} onClick={() => update({ blame: !settings.blame })}>
          Authors
        </button>
        <span className="grow" />
        <Button type="button" size="sm" aria-label="Previous change" title="Previous change (Shift+F7)" onClick={() => step("previous")}>↑</Button>
        <Button type="button" size="sm" aria-label="Next change" title="Next change (F7)" onClick={() => step("next")}>↓</Button>
        <span className="review-position" data-testid="hunk-position" role="status" aria-label="Current change">
          {positionText(cur, hasUnknown(paths, known))}
        </span>
      </div>
      <BlameNotice state={newBlame.state} message={newBlame.message} />
      <BlameNotice state={oldBlame.state} message={oldBlame.message} />
      {renderDiffHead?.(c) ?? null}
    </>
  );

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
        {state.base?.kind === "pr" && bases?.pr.differsFromLocalHead ? (
          <span className="review-diverges" data-testid="pr-diverges" title="The pull request head differs from the commit checked out here">
            differs from local HEAD
          </span>
        ) : null}
        {state.base?.kind === "pr" && bases?.pr.baseStale ? (
          <span
            className="review-diverges"
            data-testid="pr-base-stale"
            title={`The pull request's base branch is newer than the local origin/${bases.pr.baseRef ?? "base"}: the file list may include base-branch changes. Run git fetch origin ${bases.pr.baseRef ?? ""} and refresh.`}
          >
            base may be outdated
          </span>
        ) : null}
        <span className="grow" />
        {busy ? <Spinner size={13} /> : null}
        {onDetach ? (
          <Button
            type="button"
            size="sm"
            title={detached ? "Reopen the review in the project window at this place" : "Open the review in a window of its own"}
            onClick={() => onDetach({ cwd, baseKind: state.pendingKind ?? state.baseKind, path: state.selectedFile, hunkPosition: cur ? hunkCursor : (state.restoreCursor ?? state.cursor) })}
          >
            {detached ? "Reattach" : "Detach"}
          </Button>
        ) : null}
        <IconButton type="button" size="sm" label="Refresh review" title="Refresh" onClick={refresh}>
          <Icon name="refresh" size={13} />
        </IconButton>
        <IconButton type="button" size="sm" label="Close review" title="Close (Esc)" onClick={onClose}>
          <Icon name="x" size={13} />
        </IconButton>
      </header>
      <Errors state={state} onRetry={refresh} />
      <PrHeadNotice bases={bases} fetch={fetchState} onFetch={fetchHead} />
      <div className="review-body">
        <aside className="review-tree" aria-label="Changed files">
          {renderTree ? renderTree(ctx) : <ChangedTree files={files} selectedPath={state.selectedFile} onSelect={ctx.onSelectFile} />}
        </aside>
        <div className="review-diff" ref={area}>
          <DiffPane
            state={state}
            ctx={ctx}
            renderHead={toolbar}
            onRetry={refresh}
            renderBody={(diff) => (
              <ReviewDiff
                diff={diff}
                lines={lines}
                base={state.base}
                layout={layout.layout}
                wrap={settings.wrap}
                blame={{ on: settings.blame, old: oldBlame.lines, new: newBlame.lines }}
                canComment={canComment}
                onComment={onComment}
                cursor={hunkCursor}
                ask={ask}
                prNumber={bases?.pr.number}
              />
            )}
          />
        </div>
        {renderAffected ? <aside className="review-affected" aria-label="Affected">{renderAffected(ctx)}</aside> : null}
      </div>
    </section>
  );
}

const NO_FILES: readonly CompareFile[] = [];

/** The pull request's head is not in the local repository: say so and offer the fetch; a failure stays inline. */
function PrHeadNotice({ bases, fetch, onFetch }: { bases: CompareBases | undefined; fetch: { busy: boolean; error?: string }; onFetch: (prNumber: number) => void }) {
  const pr = bases?.pr;
  if (!pr || !pr.available || !pr.headMissingLocally) return null;
  const number = pr.number;
  return (
    <div className="changes-note review-pr-notice" role="status" data-testid="pr-head-missing">
      <span>
        {number !== undefined ? `The head of pull request #${number}` : "The pull request head"} is not in the local repository, so its diff cannot be shown.
      </span>
      <Button type="button" size="sm" disabled={fetch.busy || number === undefined} onClick={() => number !== undefined && onFetch(number)}>
        {fetch.busy ? "Fetching…" : "Fetch PR head"}
      </Button>
      {fetch.error !== undefined ? <span className="changes-error" role="alert">{fetch.error}</span> : null}
    </div>
  );
}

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

function DiffPane({ state, ctx, renderHead, renderBody, onRetry }: {
  state: ReviewState;
  ctx: ReviewSlotContext;
  renderHead: (ctx: ReviewSlotContext) => ReactNode;
  renderBody: (diff: FileDiff) => ReactNode;
  onRetry: () => void;
}) {
  const { list, diff, bases } = state;
  if (bases.status === "loading" && !bases.value) return <div className="changes-note" role="status"><Spinner size={14} /> Reading bases…</div>;
  if (bases.value && !state.base) return <div className="changes-note" role="status">Nothing to compare: no base is available.</div>;
  if (list.status === "loading" && !list.value) return <div className="changes-note" role="status"><Spinner size={14} /> Reading changes…</div>;
  if (list.value && list.value.files.length === 0) return <div className="changes-note" role="status">No changes</div>;
  if (!diff.path) return list.value ? <div className="changes-note">Select a file to see its diff.</div> : null;
  return (
    <div className="review-file">
      <div className="changes-diff-head truncate" title={diff.path}>{diff.path}</div>
      {renderHead(ctx)}
      {diff.error !== undefined ? (
        <div className="changes-note changes-error" role="alert">
          <span>{diff.error}</span>
          <Button type="button" size="sm" onClick={onRetry}>Refresh</Button>
        </div>
      ) : null}
      {diff.status === "loading" && !diff.value ? <div className="changes-note" role="status"><Spinner size={14} /> Reading diff…</div> : null}
      {diff.value ? renderBody(diff.value) : null}
    </div>
  );
}
