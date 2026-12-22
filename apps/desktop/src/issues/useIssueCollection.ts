import { useCallback, useEffect, useRef, useState } from "react";
import { issueViewerKey, type IssueListSource, type IssuePage, type IssueSummary, type IssueViewer } from "../../../../src/integrations/issues-contract";
import { errMessage } from "../lib/format";
import type { requestIssues } from "../platform/issues";
import { mergeRows, type Filters, type ProjectBoard, type ProjectSource, type Row } from "./model";

export interface IssuesSnapshot {
  viewer: IssueViewer;
  rows: Row[];
  project?: ProjectBoard;
  nextCursor: string | null;
  incomplete: boolean;
  readAt: Date;
}

/** What one issue collection reads: the board's account, source, Project and filters, and the request it reads with. */
export interface IssueCollectionParams {
  cwd: string;
  login: string;
  source: IssueListSource | "project";
  target: ProjectSource | null;
  filters: Filters;
  viewer: IssueViewer;
  request: typeof requestIssues;
}

export function isAccessError(reason: string) {
  return /(?:^|\b)(?:access|account_mismatch|source_unavailable):/i.test(reason);
}

// The classification is part of the CLI contract; tests on the producing side pin its texts.
export { repositoryUnavailable } from "../../../../src/integrations/issues-contract";

function exactIssueNumber(source: IssueCollectionParams["source"], text: string): number | undefined {
  const exact = source === "repository" && /^#?\d+$/.test(text.trim()) ? Number(text.trim().replace(/^#/, "")) : 0;
  return exact > 0 && exact <= 2_147_483_647 ? exact : undefined;
}

// A request function has no value to compare, so each one gets a number for the key.
const requestIds = new WeakMap<object, number>();
let nextRequestId = 0;
function requestId(request: object): number {
  let id = requestIds.get(request);
  if (id === undefined) requestIds.set(request, id = ++nextRequestId);
  return id;
}

/** Equal keys read the same issues: the same account, source, Project, filters that reach GitHub, and request. */
export function issueCollectionKey({ cwd, login, source, target, filters, viewer, request }: IssueCollectionParams): string {
  return JSON.stringify([cwd, login, source, target?.owner ?? null, target?.number ?? null, filters.state, filters.since, filters.sort,
    exactIssueNumber(source, filters.text) ?? null, issueViewerKey(viewer), requestId(request)]);
}

/**
 * One issue collection: the first page on a change of what it reads (or on `restart`, as a fresh mount would), further
 * pages on request. `null` reads nothing and holds nothing. Values are returned only for the read they came from, so no
 * render shows another collection's rows, or a restarted one's previous rows.
 */
export function useIssueCollection(params: IssueCollectionParams | null, denied: (reason: string) => void) {
  const [snapshot, setSnapshot] = useState<IssuesSnapshot | null>(null);
  const [busy, setBusy] = useState(params !== null);
  const [error, setError] = useState("");
  const newest = useRef(0);
  const cursor = useRef<string | null>(null);
  const loading = useRef(false);
  const key = params && issueCollectionKey(params);
  const [generation, setGeneration] = useState(0);
  const token = key === null ? null : key + "#" + generation;
  const [shownFor, setShownFor] = useState(token);
  const restart = useCallback(() => setGeneration(n => n + 1), []);
  const cwd = params?.cwd ?? "";
  const login = params?.login ?? "";
  const source = params?.source;
  const request = params?.request;
  const viewer = params ? issueViewerKey(params.viewer) : "";
  const owner = params?.target?.owner;
  const number = params?.target?.number;
  const state = params?.filters.state;
  const since = params?.filters.since;
  const sort = params?.filters.sort;
  const issueNumber = params ? exactIssueNumber(params.source, params.filters.text) : undefined;

  const invalidate = useCallback((message: string) => {
    newest.current++;
    loading.current = false;
    cursor.current = null;
    setSnapshot(null);
    setError(message);
    setBusy(false);
  }, []);

  const load = useCallback(async (append = false) => {
    if (append && (loading.current || !cursor.current)) return;
    const generation = ++newest.current;
    if (!request || !source || !login || (source === "project" && (!owner || !number))) {
      setSnapshot(null); setBusy(false); setError(""); return;
    }
    const next = append ? cursor.current : null;
    loading.current = true;
    setBusy(true);
    setError("");
    try {
      let result: IssuesSnapshot;
      if (source === "project") {
        const page = await request<IssuePage<{ itemId: string; optionId: string | null; issue: IssueSummary }> & { project: ProjectBoard }>(
          cwd, login, "project", { owner, number, cursor: next });
        result = { viewer: page.viewer, rows: page.items, project: page.project, nextCursor: page.nextCursor, incomplete: page.incomplete, readAt: new Date() };
      } else {
        const page = await request<IssuePage<IssueSummary>>(cwd, login, "list", {
          source, state, sort, ...(since ? { updatedSince: since + "T00:00:00Z" } : {}), cursor: next,
          ...(!append && issueNumber !== undefined ? { number: issueNumber } : {}),
        });
        result = { viewer: page.viewer, rows: page.items.map(issue => ({ issue })), nextCursor: page.nextCursor, incomplete: page.incomplete, readAt: new Date() };
      }
      if (generation !== newest.current) return;
      const identity = issueViewerKey(result.viewer);
      if (result.viewer.login.toLowerCase() !== login.toLowerCase() || viewer !== identity) {
        denied("access: GitHub account changed. Refresh to verify this account.");
        return;
      }
      cursor.current = result.nextCursor;
      setSnapshot(old => ({ ...result, incomplete: result.incomplete || (append && !!old?.incomplete),
        rows: mergeRows(append ? old?.rows ?? [] : [], result.rows) }));
    } catch (e) {
      if (newest.current !== generation) return;
      const reason = errMessage(e);
      if (isAccessError(reason)) denied(reason);
      else setError(reason);
    } finally {
      if (newest.current === generation) { loading.current = false; setBusy(false); }
    }
  }, [cwd, login, source, owner, number, state, since, sort, issueNumber, request, viewer, denied]);

  useEffect(() => {
    cursor.current = null;
    setShownFor(token);
    setSnapshot(null);
    setBusy(token !== null);
    setError("");
    if (token === null) {
      newest.current++;
      loading.current = false;
      return;
    }
    const pending = issueNumber === undefined ? undefined : window.setTimeout(() => void load(), 250);
    if (pending === undefined) void load();
    return () => { window.clearTimeout(pending); newest.current++; };
  }, [load, issueNumber, token]);

  const current = shownFor === token;
  return {
    key, load, restart, invalidate, setSnapshot,
    snapshot: current ? snapshot : null,
    busy: current ? busy : token !== null,
    error: current ? error : "",
  };
}
