// Agreeing a scheduled task in a chat: what the chat is asked, and what comes back for the task editor.
import type { ScheduleDraftInput } from "../platform/schedules";

/** What "Discuss in chat" puts in a new chat; the user adds the idea and sends it. */
export const DISCUSS_COMMAND = "/schedule ";

// After the idea, so that the chat is named after the idea.
const HOW =
  "Discuss this as a scheduled task with me: use the scheduled-tasks skill if this project has it, suggest the wording and every setting as text first, and open the task editor only after I agree.";

/**
 * The prompt for `/schedule <idea in plain words>`. Undefined for any other line, also for the forms keryx itself
 * answers: `/schedule` alone, with flags or a `--` before the task, `/schedule edit <name>` and `/schedule confirmed ...`.
 */
export function discussionOf(line: string): string | undefined {
  const idea = /^\/schedule\s+(\S[\s\S]*)$/i.exec(line.trim())?.[1];
  if (idea === undefined || /(^|\s)--/.test(idea) || /^confirmed(\s|$)/.test(idea) || /^edit(\s+\S+)?$/.test(idea)) return undefined;
  return `${idea}\n\n${HOW}`;
}

/** A task agreed in a chat, on its way to the editor. */
export interface ChatTask {
  /** A new one for every proposal, so the same task proposed again opens again. */
  readonly nonce: string;
  readonly draft: ScheduleDraftInput;
  /** Shows the chat it was agreed in. */
  readonly onReturn: () => void;
}
