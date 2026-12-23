// A permission request of work the owner asked the assistant for in Telegram, which the assistant may answer itself, goes to
// the assistant first: its Telegram card is held back while the assistant chat decides (owner decision, 2026-12-23).
//
// The owner is never left waiting on a chat that does not answer. The chat's process lets the request go as soon as the
// turn about it is over with no answer given, and the hold runs out by itself, so a chat that died, hangs or is busy
// costs the owner the hold at most. Only the assistant process reads the hold, on each poll.

import { unlinkSync } from "node:fs";
import path from "node:path";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantInboxDir, ensureAssistantDir, INBOX_DIRNAME } from "./paths";
import { assistantMayAnswer } from "./request-answer";
import type { LoadRightsResult } from "./rights";
import type { AssistantRequest } from "./types";

/** The longest a card is held back, counted from when the session asked. */
export const ASSISTANT_HOLD_MS = 60_000;
/** The part of the session's own wait a hold may take, so the owner still has most of it to answer in. */
const HOLD_SHARE = 3;

const releaseFile = (dir: string | undefined, requestId: string): string => path.join(assistantInboxDir(dir), `${requestId}.to-owner`);

/** Whether the assistant answers `request` by itself, with the owner seeing no card unless it does not. */
export function assistantAnswersFirst(request: AssistantRequest, dir?: string, rights?: LoadRightsResult): boolean {
  if (request.ownerAsked !== true || request.kind === "ask") return false;
  const may = assistantMayAnswer(request, rights, dir);
  return may.ok && may.denyOnly === undefined;
}

/** The assistant chat did not answer `requestId`: the owner is asked on the next poll. */
export function releaseToOwner(dir: string | undefined, requestId: string): void {
  ensureAssistantDir(dir, INBOX_DIRNAME);
  writeOwnerOnlyFileAtomic(releaseFile(dir, requestId), "");
}

/** Whether `request` was let go; asked once, right before its card is posted, so the mark is taken away with the answer. */
function takeRelease(dir: string | undefined, requestId: string): boolean {
  try {
    unlinkSync(releaseFile(dir, requestId));
    return true;
  } catch {
    return false;
  }
}

/** Whether `request`'s card waits for the assistant now; false lets it be posted. `deadlineMs`: how long its session waits. */
export function heldForAssistant(request: AssistantRequest, options: { readonly dir?: string; readonly deadlineMs: number; readonly now: number }): boolean {
  const released = takeRelease(options.dir, request.id);
  const age = options.now - Date.parse(request.raisedAt);
  if (released || !(age < Math.min(ASSISTANT_HOLD_MS, options.deadlineMs / HOLD_SHARE))) return false;
  return assistantAnswersFirst(request, options.dir);
}
