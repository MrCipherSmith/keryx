// The review view's right column: the "Affected" block fed by the Metaproject graph (spec §6 "Затронуто", AC11).
// The catalog is read once per view open; the file's affected set reloads when the open file or its diff changes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { numberedDiffLines, type NumberedDiffLine } from "../components/unifiedDiff";
import { errMessage } from "../lib/format";
import {
  loadAffected, loadAffectedCatalog, loadCallers, loadImporters,
  type AffectedCatalog, type AffectedClient, type AffectedResult, type LineRange,
} from "./affected";
import { createAffectedClient } from "./affectedClient";
import { AffectedPanel } from "./AffectedPanel";
import type { ReviewSlotContext } from "./ReviewMode";

/** The new-side line ranges of each hunk of a diff (a hunk that has no line on the new side has none). */
export function changedRangesOf(lines: readonly NumberedDiffLine[]): LineRange[] {
  const ranges: LineRange[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.kind !== "hunk") continue;
    let start: number | undefined;
    let end = 0;
    for (let j = i + 1; j < lines.length && lines[j]!.kind !== "hunk"; j++) {
      const n = lines[j]!.newNo;
      if (n === undefined) continue;
      if (start === undefined) start = n;
      end = n;
    }
    if (start !== undefined) ranges.push({ start, end });
  }
  return ranges;
}

export const REBUILD_COMMAND = "keryx gdgraph build";

export interface AffectedColumnProps {
  ctx: ReviewSlotContext;
  /** The Metaproject calls; bound to the checkout through the host when absent (tests pass their own). */
  client?: AffectedClient;
  /** Open a file in the side panel's Files tab. */
  onOpenFile: (path: string) => void;
  /** Runs the graph build (on the user's click only) and says whether it succeeded. Absent: the command is shown instead. */
  onRebuildGraph?: () => Promise<boolean>;
}

export function AffectedColumn({ ctx, client: given, onOpenFile, onRebuildGraph }: AffectedColumnProps) {
  const client = useMemo(() => given ?? createAffectedClient(ctx.cwd), [given, ctx.cwd]);
  /** The answer with the file it belongs to: another file's answer is never shown. */
  const [answer, setAnswer] = useState<{ path: string; value: AffectedResult } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCommand, setShowCommand] = useState(false);
  const [catalogEpoch, setCatalogEpoch] = useState(0);
  const catalog = useRef<{ client: AffectedClient; epoch: number; value: Promise<AffectedCatalog> } | null>(null);
  const seq = useRef(0);
  const path = ctx.selectedFile;
  const pathRef = useRef(path);
  pathRef.current = path;
  const result = answer && answer.path === path ? answer.value : null;

  const diff = ctx.diff && ctx.diff.path === path ? ctx.diff : null;
  const diffText = diff?.text;
  const ranges = useMemo(() => (diffText ? changedRangesOf(numberedDiffLines(diffText)) : []), [diffText]);
  const hasDiff = diff !== null;

  useEffect(() => {
    if (!path) { seq.current += 1; setAnswer(null); setError(null); setLoading(false); return; }
    // Only a file whose diff is on screen is loaded, so the changed ranges are those of this file.
    if (!hasDiff) { seq.current += 1; setError(null); setLoading(false); return; }
    const mine = ++seq.current;
    if (!catalog.current || catalog.current.client !== client || catalog.current.epoch !== catalogEpoch) {
      const entry = { client, epoch: catalogEpoch, value: loadAffectedCatalog(client) };
      catalog.current = entry;
      // A failed read is not kept: the next file (or Refresh) reads the catalog again.
      entry.value.catch(() => { if (catalog.current === entry) catalog.current = null; });
    }
    setLoading(true);
    setError(null);
    catalog.current.value
      .then((c) => loadAffected(client, c, { path, changedRanges: ranges, isStale: () => seq.current !== mine }))
      .then(
        (r) => { if (seq.current === mine) { setAnswer({ path, value: r }); setLoading(false); } },
        (e) => { if (seq.current === mine) { setError(errMessage(e)); setLoading(false); } },
      );
  }, [client, path, hasDiff, ranges, catalogEpoch]);
  useEffect(() => () => { seq.current += 1; }, []);

  const rebuild = useCallback(() => {
    if (!onRebuildGraph) { setShowCommand(true); return; }
    void onRebuildGraph().then(
      (ok) => { if (ok) setCatalogEpoch((n) => n + 1); else setError("Building the code graph failed."); },
      (e) => setError(errMessage(e)),
    );
  }, [onRebuildGraph]);

  const loadSymbolCallers = (id: string) => {
    const forPath = path;
    const patch = (f: (v: AffectedResult) => AffectedResult) => setAnswer((a) => (a && a.path === forPath ? { path: a.path, value: f(a.value) } : a));
    void loadCallers(client, id).then(
      ({ callers }) => patch((r) => ({ ...r, symbols: r.symbols.map((s) => (s.id === id ? { ...s, callers } : s)) })),
      () => patch((r) => ({ ...r, symbols: r.symbols.map((s) => (s.id === id ? { ...s, callersFailed: true } : s)) })),
    );
  };
  const loadMoreImporters = () => {
    if (!path) return;
    const forPath = path;
    void loadImporters(client, path, 2).then(
      ({ importers }) => setAnswer((a) => (a && a.path === forPath ? { path: a.path, value: { ...a.value, importers, importersDepth: 2 } } : a)),
      () => { if (pathRef.current === forPath) setError("Importers of importers could not be loaded."); },
    );
  };

  return (
    <>
      <AffectedPanel
        result={result}
        loading={loading}
        error={error}
        onOpenFile={onOpenFile}
        onRebuildGraph={rebuild}
        onLoadCallers={loadSymbolCallers}
        onLoadMoreImporters={loadMoreImporters}
      />
      {showCommand ? <p className="affected-command" role="note">Run in a terminal to rebuild the graph: <code>{REBUILD_COMMAND}</code></p> : null}
    </>
  );
}
