// The operator-side writer of `limits.json` (assistant v2, AV-6.3; ADR-0006 §3), like rights-write.ts for the rights.
//
// This is not a tool of the assistant. Two modules import it, and limits.test.ts holds that: `keryx assistant limits
// set|clear`, the operator's own command, and limit-guard.ts, which calls `raiseToday` only for a card the owner answered
// with "Raise today's limit". The file never has a write bit, and a document the reader would refuse is not written.

import { rmSync } from "node:fs";
import { writeReadOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { type AssistantLimits, DEFAULT_WARN_AT, dailyLimitOn, loadLimits, parseLimits } from "./limits";
import { assistantLimitsPath, ensureAssistantDir } from "./paths";

const LOCK_OPTIONS = { timeoutMs: 5_000, breakDeadHolder: true } as const;

export type WriteLimitsResult =
  | { readonly ok: true; readonly path: string; /** Absent: the file is gone, nothing is limited. */ readonly limits?: AssistantLimits }
  | { readonly ok: false; readonly detail: string };

/** Read, change and write under one lock. `change` gets undefined for no file, and for one the reader refuses. */
function update(dir: string | undefined, change: (now: AssistantLimits | undefined) => AssistantLimits | undefined): WriteLimitsResult {
  const file = assistantLimitsPath(dir);
  const write = (): WriteLimitsResult => {
    const loaded = loadLimits(dir);
    const next = change(loaded.kind === "ok" ? loaded.limits : undefined);
    if (next === undefined) {
      rmSync(file, { force: true });
      return { ok: true, path: file };
    }
    const checked = parseLimits(next);
    if (!checked.ok) return { ok: false, detail: checked.why };
    writeReadOnlyFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
    const back = loadLimits(dir);
    return back.kind === "ok" ? { ok: true, path: file, limits: back.limits } : { ok: false, detail: `${file} was written but cannot be used: ${back.kind === "refused" ? back.why : "it is gone"}` };
  };
  try {
    ensureAssistantDir(dir);
    return withFileLock(`${file}.lock`, write, LOCK_OPTIONS) ?? { ok: false, detail: `another write of ${file} holds its lock; try again` };
  } catch (error) {
    return { ok: false, detail: `${file} could not be written (${(error as NodeJS.ErrnoException).code ?? "unknown error"})` };
  }
}

/** Set the daily limit. A raise of today only is dropped: the new limit is what the operator asked for now. */
export function setDailyLimit(dailyUsd: number, dir?: string): WriteLimitsResult {
  return update(dir, (now) => ({
    version: 1,
    dailyUsd,
    ...(now?.perErrandUsd === undefined ? {} : { perErrandUsd: now.perErrandUsd }),
    warnAt: now?.warnAt ?? DEFAULT_WARN_AT,
  }));
}

/** Set the limit an errand starts with; undefined removes it. The daily limit, and a raise of it for today, stay. */
export function setErrandLimit(perErrandUsd: number | undefined, dir?: string): WriteLimitsResult {
  return update(dir, (now) => {
    const { perErrandUsd: _old, ...rest } = now ?? { version: 1 as const, warnAt: DEFAULT_WARN_AT };
    if (perErrandUsd !== undefined) return { ...rest, perErrandUsd };
    return rest.dailyUsd === undefined ? undefined : rest;
  });
}

/** Remove the daily limit; the file goes with it unless it holds another one. */
export function clearDailyLimit(dir?: string): WriteLimitsResult {
  return update(dir, (now) => (now?.perErrandUsd === undefined ? undefined : { version: 1, perErrandUsd: now.perErrandUsd, warnAt: now.warnAt }));
}

/** The limit of `day` alone becomes `usd`, when that is more than it is. Doing it twice changes nothing. */
export function raiseToday(day: string, usd: number, dir?: string): WriteLimitsResult {
  const loaded = loadLimits(dir);
  // The operator cleared the limit, or changed it, since the card was raised: theirs stands.
  if (loaded.kind === "none") return { ok: true, path: assistantLimitsPath(dir) };
  if (loaded.kind === "refused") return { ok: false, detail: loaded.why };
  return update(dir, (now) => (now === undefined || (dailyLimitOn(now, day) ?? Infinity) >= usd ? (now ?? loaded.limits) : { ...now, today: { day, usd } }));
}
