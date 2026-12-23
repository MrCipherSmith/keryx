// `@project` mentions in the assistant chat (ADR-0005 slice 2, behind `KERYX_ASSISTANT_ADDRESS_BOOK=1`).
//
// The chat server finds the `@handles` in the operator's message, resolves each against the address book in code (the
// model never guesses which project a handle names) and puts one note in keryx's own words before the operator's line:
// which project each handle names, whether it has a live session, and what the chat may do (ADR-0005 decision 4). An
// unknown handle is left as typed (it may be a person or a bot in Telegram); the note only says the book does not hold it.

import { sanitizeForDisplay } from "../lib/project-registry";
import type { AddressBookEntry } from "./address-book";

/** The most mentions one message is resolved for; the rest stay plain text. */
export const MENTIONS_MAX = 10;

// `@` at the start or after a character that cannot be part of a word, a path or an e-mail address, then a handle:
// segments of letters, digits, `.`, `_` and `-`, joined by `/`.
const MENTION = /(^|[^\w@/.-])@([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*)/gu;

/** The handles mentioned in `text`, lowercased, without trailing punctuation, each once, in order, at most {@link MENTIONS_MAX}. */
export function findMentions(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(MENTION)) {
    const handle = (match[2] ?? "").toLowerCase().replace(/[._-]+$/u, "");
    if (handle.length === 0 || found.includes(handle)) continue;
    found.push(handle);
    if (found.length >= MENTIONS_MAX) break;
  }
  return found;
}

export type MentionResolution =
  | { readonly handle: string; readonly kind: "project"; readonly entry: AddressBookEntry }
  | { readonly handle: string; readonly kind: "ambiguous"; readonly candidates: readonly AddressBookEntry[] }
  | { readonly handle: string; readonly kind: "unknown" };

/**
 * What `handle` names in the book: the entry whose handle it is; else the entries whose qualified handle ends in it
 * (`@keryx` for `goodea/keryx` and `keryx-wt/keryx`): one is that project, several are ambiguous; else unknown.
 */
export function resolveMention(handle: string, projects: readonly AddressBookEntry[]): MentionResolution {
  const wanted = handle.toLowerCase();
  const exact = projects.find((entry) => entry.handle === wanted);
  if (exact !== undefined) return { handle: wanted, kind: "project", entry: exact };
  const qualified = projects.filter((entry) => entry.handle.endsWith(`/${wanted}`));
  const [only] = qualified;
  if (only !== undefined && qualified.length === 1) return { handle: wanted, kind: "project", entry: only };
  if (qualified.length > 1) return { handle: wanted, kind: "ambiguous", candidates: qualified };
  return { handle: wanted, kind: "unknown" };
}

/** A live session of a mentioned project, as the session feed saw it. Only keryx's own fields: no session name. */
export interface MentionSession {
  readonly sessionId: string;
  readonly source: string;
}

export interface MentionNoteInput {
  readonly resolutions: readonly MentionResolution[];
  /** The live sessions of a project in the book. */
  readonly liveSessions: (entry: AddressBookEntry) => readonly MentionSession[];
  /** This chat's client can send to project sessions (Keryx Desktop, not the service without an attached Desktop). */
  readonly canSend: boolean;
  /** A new session opens without a card: the owner's own message, in a chat in Trust or Auto. */
  readonly opensUnasked?: boolean;
}

function quoted(text: string): string {
  return JSON.stringify(sanitizeForDisplay(text));
}

function projectLine(resolution: Extract<MentionResolution, { kind: "project" }>, sessions: readonly MentionSession[], canSend: boolean, opensUnasked: boolean): string {
  const { entry } = resolution;
  const head = `- @${resolution.handle} is the project ${quoted(entry.name)} at ${sanitizeForDisplay(entry.path)} (handle @${entry.handle}).`;
  if (sessions.length > 0) {
    const ids = sessions.map((session) => `${sanitizeForDisplay(session.sessionId)} via ${session.source}`).join(", ");
    const live = `It has ${sessions.length} live session${sessions.length === 1 ? "" : "s"} (${ids}).`;
    return canSend
      ? `${head} ${live} To pass the operator's request on, send it to that project with project_session_send (project: "@${entry.handle}").`
      : `${head} ${live}`;
  }
  const none = `${head} It has no live session. Answer a read-only question about it with keryx_query in that project.`;
  if (canSend && opensUnasked) {
    return `${none} For anything else the operator asked for call project_session_send with project "@${entry.handle}" and newSession: true; it opens the session without asking.`;
  }
  return canSend
    ? `${none} For anything else call project_session_send with project "@${entry.handle}" and newSession: true; keryx then asks ` +
        `the operator on a card "Open a new session in @${entry.handle} and send this?". Never open a session in it any other way.`
    : none;
}

/** How every note starts. Stored history is matched by it, so a changed text must still start this way. */
const NOTE_PREFIX = "[project mentions] ";

/** A stored harness note that {@link mentionNote} wrote: for the model only, never shown as the operator's words. */
export function isMentionNote(content: string): boolean {
  return content.startsWith(NOTE_PREFIX);
}

/** keryx's note on the mentions, or undefined when the message mentions nothing. */
export function mentionNote(input: MentionNoteInput): string | undefined {
  if (input.resolutions.length === 0) return undefined;
  const lines = [
    `${NOTE_PREFIX}keryx looked up the @handles in the operator's next message in the project address book. ` +
      "This note is keryx's, not the operator's words.",
  ];
  for (const resolution of input.resolutions) {
    if (resolution.kind === "project") lines.push(projectLine(resolution, input.liveSessions(resolution.entry), input.canSend, input.opensUnasked === true));
    else if (resolution.kind === "ambiguous") {
      const choices = resolution.candidates.map((entry) => `@${entry.handle} (${sanitizeForDisplay(entry.path)})`).join(", ");
      lines.push(`- @${resolution.handle} names more than one project: ${choices}. Ask the operator which one they mean before acting.`);
    } else {
      lines.push(`- @${resolution.handle} is not in the address book. If the operator meant a project, say there is none by that name; it may be a person or a bot.`);
    }
  }
  if (!input.canSend && input.resolutions.some((resolution) => resolution.kind === "project")) {
    lines.push(
      "This chat cannot send to project sessions now (Keryx Desktop is not attached to it), so do not offer to send or to open a session; " +
        "answer what keryx_query can, and tell the operator the rest needs Keryx Desktop open.",
    );
  }
  return lines.join("\n");
}
