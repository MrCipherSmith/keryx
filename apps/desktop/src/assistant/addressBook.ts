// The assistant chat's `@` popup data (ADR-0005 slice 3): keryx's address book (`_keryx/assistant/address_book`), the
// requests waiting for the operator and the live sessions, as the popup's three sections.

import type { PendingView } from "../platform/assistant";

/** Client → keryx request, assistant profile, behind keryx's `KERYX_ASSISTANT_ADDRESS_BOOK=1`. */
export const ADDRESS_BOOK_METHOD = "_keryx/assistant/address_book";

export interface BookProject {
  handle: string;
  name: string;
  path: string;
  worktree?: true;
  stale?: true;
}

export interface BookSession {
  sessionId: string;
  /** The project folder keryx sees the session in. */
  project: string;
  source: string;
}

export interface AddressBookView {
  enabled: boolean;
  projects: BookProject[];
  sessions: BookSession[];
}

/** What the popup lists from: the book, and the requests that wait for an answer. */
export interface MentionData {
  book: AddressBookView;
  pending: readonly PendingView[];
}

const str = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** keryx's answer, read defensively. Null when it is not an address book (an older keryx answers -32601 and never gets here). */
export function parseAddressBook(result: unknown): AddressBookView | null {
  if (typeof result !== "object" || result === null) return null;
  const { enabled, projects, sessions } = result as Record<string, unknown>;
  if (enabled !== true) return { enabled: false, projects: [], sessions: [] };
  const book: AddressBookView = { enabled: true, projects: [], sessions: [] };
  for (const raw of Array.isArray(projects) ? projects : []) {
    if (typeof raw !== "object" || raw === null) continue;
    const p = raw as Record<string, unknown>;
    if (!str(p["handle"]) || !str(p["path"])) continue;
    book.projects.push({
      handle: p["handle"],
      name: str(p["name"]) ? p["name"] : p["handle"],
      path: p["path"],
      ...(p["worktree"] === true ? { worktree: true as const } : {}),
      ...(p["stale"] === true ? { stale: true as const } : {}),
    });
  }
  for (const raw of Array.isArray(sessions) ? sessions : []) {
    if (typeof raw !== "object" || raw === null) continue;
    const s = raw as Record<string, unknown>;
    if (!str(s["sessionId"]) || !str(s["project"])) continue;
    book.sessions.push({ sessionId: s["sessionId"], project: s["project"], source: str(s["source"]) ? s["source"] : "" });
  }
  return book;
}

export type MentionItem =
  | { mentionKind: "project"; key: string; handle: string; label: string; detail: string }
  | { mentionKind: "request"; key: string; requestId: string; label: string; detail: string }
  | { mentionKind: "session"; key: string; handle: string; label: string; detail: string };

export interface MentionGroup {
  title: "Projects" | "Waiting on you" | "Running";
  items: MentionItem[];
}

/** The most rows a section shows. */
export const MENTION_SECTION_MAX = 8;

const folderOf = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");
const has = (query: string, ...fields: (string | undefined)[]) => {
  const q = query.toLowerCase();
  return q === "" || fields.some((f) => f !== undefined && f.toLowerCase().includes(q));
};

/**
 * The popup's sections for the text after `@`, in order: Projects (handle or name match), Waiting on you (open requests)
 * and Running (live sessions, each shown with its project's handle). A request or session matches by what is shown. A
 * session whose project has no handle in the book is left out: there is nothing to insert for it. Empty sections are
 * left out, so an empty result is an empty list.
 */
export function buildMentionGroups(data: MentionData, query: string): MentionGroup[] {
  const { book, pending } = data;
  if (!book.enabled) return [];
  const handleOf = (project: string): string | undefined => book.projects.find((p) => samePath(p.path, project))?.handle;
  const groups: MentionGroup[] = [];
  const nameCount = new Map<string, number>();
  for (const p of book.projects) nameCount.set(p.name.toLowerCase(), (nameCount.get(p.name.toLowerCase()) ?? 0) + 1);
  // Projects of the same name are told apart by their path; any other shows its folder, once.
  const projectDetail = (p: BookProject): string => {
    const folder = folderOf(p.path);
    const place = (nameCount.get(p.name.toLowerCase()) ?? 0) > 1 ? [...(p.worktree ? ["worktree"] : []), p.path] : [p.worktree ? "worktree" : folder];
    const name = p.name !== p.handle && !place.includes(p.name) && nameCount.get(p.name.toLowerCase()) === 1 ? [p.name] : [];
    return [...name, ...place, ...(p.stale ? ["not answering"] : [])].join(" · ");
  };
  const projects: MentionItem[] = book.projects
    .filter((p) => has(query, p.handle, p.name))
    .slice(0, MENTION_SECTION_MAX)
    .map((p) => ({
      mentionKind: "project" as const,
      key: `project:${p.handle}`,
      handle: p.handle,
      label: `@${p.handle}`,
      detail: projectDetail(p),
    }));
  if (projects.length > 0) groups.push({ title: "Projects", items: projects });
  const requests: MentionItem[] = pending
    .filter((r) => has(query, r.sessionName, r.summary, folderOf(r.project), handleOf(r.project)))
    .slice(0, MENTION_SECTION_MAX)
    .map((r) => ({
      mentionKind: "request" as const,
      key: `request:${r.id}`,
      requestId: r.id,
      label: r.summary || `${r.class} · ${r.kind} · ${r.tool}`,
      detail: [r.requestKind === "question" ? "Question" : r.requestKind === "permission" ? "Permission" : r.kind, handleOf(r.project) ? `@${handleOf(r.project)}` : folderOf(r.project)].join(" · "),
    }));
  if (requests.length > 0) groups.push({ title: "Waiting on you", items: requests });
  const running: MentionItem[] = [];
  for (const s of book.sessions) {
    const handle = handleOf(s.project);
    if (handle === undefined || !has(query, handle, s.sessionId)) continue;
    running.push({ mentionKind: "session", key: `session:${s.sessionId}`, handle, label: `@${handle}`, detail: `${s.source ? `${s.source} · ` : ""}${s.sessionId.slice(0, 8)}` });
    if (running.length >= MENTION_SECTION_MAX) break;
  }
  if (running.length > 0) groups.push({ title: "Running", items: running });
  return groups;
}
