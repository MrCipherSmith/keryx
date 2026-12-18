import type { AssistantStatusView, PendingView } from "../platform/assistant";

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
