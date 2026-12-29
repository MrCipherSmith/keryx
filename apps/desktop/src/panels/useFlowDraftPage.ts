import { useEffect, useRef } from "react";
import type { Item } from "../session/reducer";
import { FOLIO_FOLDER, flowDraftOf, folioChanged } from "./folioBus";

/** The page a finished `flow_draft` call wrote, or undefined: another tool, a failed or replayed call, or one that only read. */
function writtenPage(item: Item): string | undefined {
  // A replayed call has no end time: opening an old session does not open its page.
  if (item.kind !== "tool" || item.title !== "flow_draft" || item.status !== "completed" || item.endedAt === null) return undefined;
  const input = item.rawInput as { draft?: unknown; changes?: unknown } | null | undefined;
  if (typeof input?.draft !== "string" || !Array.isArray(input.changes) || input.changes.length === 0) return undefined;
  const path = `${FOLIO_FOLDER}/flow-${input.draft}.html`;
  return flowDraftOf(path) === undefined ? undefined : path;
}

/** Shows a flow's draft beside the chat when the agent starts it, and keeps the shown page up to date after each change. */
export function useFlowDraftPage(sessionId: string | null, items: readonly Item[]): void {
  let last: Item | undefined;
  for (let at = items.length - 1; at >= 0 && last === undefined; at--) if (writtenPage(items[at]!) !== undefined) last = items[at];
  const path = last === undefined ? undefined : writtenPage(last);
  const opened = useRef(new Set<string>());
  useEffect(() => {
    if (path === undefined || sessionId === null) return;
    const key = `${sessionId}\n${path}`;
    const first = !opened.current.has(key);
    opened.current.add(key);
    folioChanged(path, first);
  }, [sessionId, path, last?.id]);
}
