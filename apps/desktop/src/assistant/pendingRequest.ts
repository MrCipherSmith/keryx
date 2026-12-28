import type { AssistantStatusView, PendingView } from "../platform/assistant";
import type { Item } from "../session/reducer";

export type PendingDecision = "allow" | "deny" | "answer";

/** The last path segment of a project path (either separator), or the whole text when it has none. */
export function projectFolder(project: string): string {
  const trimmed = project.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || project;
}

export function kindLabel(p: PendingView): string {
  if (p.requestKind === "question") return "Question";
  if (p.requestKind === "permission") return "Permission";
  return p.kind;
}

/** The one-line excerpt: keryx's `summary`, or what an older keryx sends (class, kind and tool). */
export function excerpt(p: PendingView): string {
  return p.summary || `${p.class} · ${p.kind} · ${p.tool}`;
}

/** What Desktop may send for this row; an older keryx (no `verbs`) leaves the card display-only. */
export const verbsOf = (p: PendingView) => p.verbs ?? [];

export function sessionLabelOf(p: PendingView, status: AssistantStatusView | null): string {
  return p.sessionName || status?.sessions.find((s) => s.sessionId === p.sessionId)?.name || p.sessionId;
}

/**
 * The project sessions' requests the chat was told of that the operator is to answer there, by request id. One the
 * assistant may answer itself is left out while its turn runs: the assistant is deciding it.
 */
export function chatRequestIds(items: readonly Item[], busy: boolean): ReadonlySet<string> {
  const messages = items.filter((item) => item.kind === "user");
  const running = busy ? messages.at(-1) : undefined;
  return new Set(messages.flatMap((item) => (item.projectRequest && (item !== running || item.projectRequest.operatorOnly) ? [item.projectRequest.requestId] : [])));
}
