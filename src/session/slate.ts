// Lock-protected storage skeleton for a session-local Slate (SLATE-1).
//
// Phase 1 builds and tests the storage primitive only — wiring it into the
// harness's open/close lifecycle (a real session dir, a real attemptId,
// populating anchors/course/seeds with real content) is Phase 2 (SLATE-5)
// and later. See docs/requirements/slate/specification.md's "Data contracts"
// section for the full shape this mirrors.
//
// `slate.json` lives as a sibling file inside the session dir produced by
// `sessionDir()` (src/session/paths.ts) — this module itself takes an
// already-resolved `dir: string` and never re-derives a session path. A
// prior unclosed `slate.json` is archived (never silently overwritten) to
// `slate-archive/<attemptId>.json` before a fresh attempt's first write.
//
// Pure storage over `withFileLock`/`writeFileAtomic` (src/lib/fs.ts) —
// deliberately no dependency on src/sac/* or src/harness/*.

import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { unlinkSync } from "node:fs";
import { isNotFound, withFileLock, writeFileAtomic } from "../lib/fs";
import { assembleContext, type ContextCandidate } from "../ctx/assembly";
import { estimateTokens } from "../gdgraph/repomap";
import { redactSensitiveText } from "../security/redact";
import { queuePreservedWrapUp, writePreservationFile } from "./preservation";

/**
 * Mirrors `ProposalKind` from `src/sac/proposal-lifecycle.ts`. Duplicated
 * here rather than imported: this module intentionally has no dependency on
 * `src/sac/*`.
 */
export type SlateSeedKind = "decision" | "wiki-update" | "memory-entry" | "follow-up" | "contract-change" | "risk";

/**
 * Canonical, exported literal list of {@link SlateSeedKind}'s own values —
 * promoted here (flow 182 T7, F-001 fix) from what used to be TWO separate,
 * un-exported, hand-maintained copies: `src/harness/tool/builtin/slate-tool.ts`
 * (the keryx-native `slate_write_seed` tool) and, until this fix, NOTHING at
 * all guarding `src/mcp/tools.ts`'s external-hand `slate.writeSeed` MCP tool
 * (a bare `as SlateSeedKind` cast, zero runtime validation — a caller-supplied
 * `kind` flowed straight into `resolveMachineWrapUp`'s evidence filename
 * construction, `src/sac/machine-wrap-up.ts`, an arbitrary-file-write vector
 * identical in shape to the `externalSessionId` path-traversal T6 already
 * fixed). This module — the canonical owner of `SlateSeedKind` itself — is
 * the single source of truth both call sites now import from, rather than
 * duplicating (or, worse, omitting) the same literal list.
 */
export const SLATE_SEED_KINDS: readonly SlateSeedKind[] = [
  "decision",
  "wiki-update",
  "memory-entry",
  "follow-up",
  "contract-change",
  "risk",
];

/** Runtime type guard for {@link SlateSeedKind} — see {@link SLATE_SEED_KINDS}'s own doc comment for why this is exported from here now. */
export function isSlateSeedKind(value: unknown): value is SlateSeedKind {
  return typeof value === "string" && (SLATE_SEED_KINDS as readonly string[]).includes(value);
}

/**
 * Upper bound on a Seed's `text`, promoted here for the same reason as
 * {@link SLATE_SEED_KINDS} (flow 182 T7, F-001/F-003 fix): `slate-tool.ts`'s
 * keryx-native `slate_write_seed` already enforced this via its own local
 * copy (relying on `executeCall`'s pre-invoke JSON-schema `maxLength` check,
 * which never runs for an MCP tool call — `src/mcp/dispatch.ts` does not
 * enforce any tool's `inputSchema` server-side); the external-hand
 * `slate.writeSeed` MCP tool had no cap at all before this fix. 4000 chars is
 * a generous bound for a single draft-hypothesis note while still capping how
 * much an unbounded caller could balloon `slate.json`/an `ExternalSlate` by
 * per Seed.
 */
export const SEED_TEXT_MAX_LENGTH = 4000;

export type SlateAnchors = {
  root: string;
  tree?: string;
  runtime?: { provider: string; model: string };
  touched: string[];
  fence?: string[];
};

export type SlateCourse = {
  flowRef?: string;
};

export type SlateSeed = {
  id: string;
  text: string;
  ts: string;
  kind?: SlateSeedKind;
  /**
   * SLATE-24 (v3): who actually wrote this Seed. `slate.writeSeed`
   * (`src/mcp/tools.ts`, external-hand MCP path) always sets this
   * server-side — a caller-supplied `origin` in that tool's params is never
   * read. Absent for keryx-native Seeds written via `slate_write_seed`
   * (SLATE-3a, `src/harness/tool/builtin/slate-tool.ts`) — that path's
   * on-disk Seed shape is pinned exactly by `slate-tool.test.ts` and stays
   * unchanged by this flow (flow 182 T3): specification.md's SLATE-24 row
   * describes auto-filling `origin: { harness: "keryx" }` there too, but the
   * frozen AC-37 requirement only governs the external `slate.writeSeed`
   * path, so `slate_write_seed`'s own construction is deliberately left as
   * SLATE-3a shipped it.
   */
  origin?: { harness: string; sessionRef?: string };
  /**
   * SLATE-24 (v3): present (always `"external-unverified"`) only for a Seed
   * written via the external-hand `slate.writeSeed` MCP tool — never for a
   * keryx-native Seed, and never a caller-chosen value (server-set,
   * unconditionally overriding anything the caller supplied).
   */
  trust?: "external-unverified";
};

export type SlateChildDispatch = {
  anchors: SlateAnchors;
  course: SlateCourse;
  seeds: SlateSeed[];
  status: "completed" | "incomplete";
};

/**
 * Informal, non-normative Slate data contract — see
 * docs/requirements/slate/specification.md's "Data contracts" section.
 * Full shape is present even though only storage is exercised this phase.
 */
export type Slate = {
  workspaceId?: string;
  anchors: SlateAnchors;
  course: SlateCourse;
  seeds: SlateSeed[];
  childDispatches?: Record<string, SlateChildDispatch>;
  /**
   * Flow 393: harness-owned record of what the agent DID, one entry per tool
   * call. Absent on a slate written before this flow (every reader treats a
   * missing field as empty). The model has no tool that writes it.
   */
  trail?: TrailEntry[];
  /**
   * Flow 393: model-owned working notes, keyed by a short name. Absent on a
   * legacy slate. Never a Seed, never part of a workspace proposal.
   */
  notes?: Record<string, SlateNote>;
  /**
   * The operator's answers to `ask_user` questions, keyed by `answer.<hash>` of the question and its options.
   * Harness-only: no model tool reads or writes this field, it is never shown in the request, and it does not
   * count against the Notes budget. Capped at {@link MAX_STORED_ANSWERS}; the oldest answer is evicted first.
   */
  answers?: Record<string, SlateAnswer>;
};

/** One recorded operator answer. `source` is always the operator: answers chosen by anything else are not stored. */
export type SlateAnswer = {
  text: string;
  ts: string;
  source: "operator";
};

/** One tool call, as the harness saw it (flow 393). */
export type TrailEntry = {
  /** 1-based, strictly increasing within a session; survives eviction of old entries. */
  step: number;
  tool: string;
  /** Short, redacted digest of the call's arguments (same shape the prune collapse uses). */
  digest: string;
  outcome: "ok" | "error";
  ts: string;
  /** Absolute path of the saved full output, when one was written. */
  outputPath?: string;
  /** Paths the call touched (bounded), for `slate_trail`'s file filter. */
  files?: string[];
};

/** One model-written note (flow 393). */
export type SlateNote = {
  text: string;
  ts: string;
};

const TRAIL_DIGEST_MAX = 160;
const TRAIL_FILES_MAX = 6;
const TRAIL_FILE_MAX = 200;
/** A note's `text` is cut to this many characters (flow 393 AC2). */
export const NOTE_MAX_CHARS = 2000;
/** The whole Notes shelf may hold at most this many estimated tokens (flow 393 AC2). */
export const NOTES_MAX_TOKENS = 8000;
export const NOTE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/**
 * Prefix of the keys of recorded operator answers ({@link Slate.answers}). Notes may not use it: an older build kept
 * the answers among the Notes under this prefix, so a note with such a key is a legacy answer (or a forgery of
 * one) and is dropped wherever the Notes are written or carried.
 */
export const ASK_ANSWER_NOTE_PREFIX = "answer.";
/** At most this many operator answers are kept; recording one more evicts the oldest. */
export const MAX_STORED_ANSWERS = 32;

/** Whether a note key is in the reserved answer namespace (any letter case). */
export function isReservedNoteKey(key: string): boolean {
  return key.toLowerCase().startsWith(ASK_ANSWER_NOTE_PREFIX);
}

/** `notes` without any reserved-namespace key, or undefined when nothing is left of an absent shelf. */
export function modelNotesOf(notes: Record<string, SlateNote> | undefined): Record<string, SlateNote> | undefined {
  if (notes === undefined) return undefined;
  return Object.fromEntries(Object.entries(notes).filter(([key]) => !isReservedNoteKey(key)));
}

/** A `slate_note` write that was refused; `message` is shown to the model verbatim. */
export class SlateNoteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlateNoteRefusedError";
  }
}

/** Estimated tokens of one note, as counted against {@link NOTES_MAX_TOKENS}. */
export function estimateNoteTokens(key: string, text: string): number {
  return estimateTokens(`${key}: ${text}`);
}

/** Estimated tokens the whole Notes shelf costs. */
export function estimateNotesTokens(notes: Record<string, SlateNote> | undefined): number {
  let total = 0;
  for (const [key, note] of Object.entries(notes ?? {})) {
    total += estimateNoteTokens(key, note.text);
  }
  return total;
}

function slatePath(dir: string): string {
  return path.join(dir, "slate.json");
}

/**
 * Exported (fix round, code review of PR #306, Finding 2): the exact lock
 * path `writeSlate`/`appendSeed` already take for every read-modify-write
 * against a slate dir. `spawn-subagent-tool.ts`'s `foldChildSlateAndCleanup`
 * reuses this SAME path (via `withFileLock`, also exported from
 * `src/lib/fs.ts`) to serialize its own final read-back + `rm` of the
 * child's ephemeral dir against any write that is already holding, or about
 * to request, this lock — rather than inventing a second, parallel
 * synchronization mechanism for the same directory.
 */
export function slateLockPath(dir: string): string {
  return `${slatePath(dir)}.lock`;
}

/** Plain read of `slate.json`; `undefined` when it does not exist yet. */
export async function readSlate(dir: string): Promise<Slate | undefined> {
  try {
    const raw = await readFile(slatePath(dir), "utf8");
    return JSON.parse(raw) as Slate;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** The part of a slate that is the conversation's working memory and must outlive a re-open of the same session. */
export type WorkingMemoryCarry = {
  trail?: TrailEntry[];
  notes?: Record<string, SlateNote>;
  answers?: Record<string, SlateAnswer>;
};

/** `trail`, `notes` and `answers` of `slate`, only the ones it has. Legacy answer notes are not carried. */
export function workingMemoryOf(slate: Slate | undefined): WorkingMemoryCarry {
  const notes = modelNotesOf(slate?.notes);
  return {
    ...(slate?.trail !== undefined ? { trail: slate.trail } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(slate?.answers !== undefined ? { answers: slate.answers } : {}),
  };
}

/**
 * Flow 393: the Trail and Notes of the newest archived slate of this session dir, or `{}`.
 *
 * A session is resumed (`--continue`) or its slate is re-opened after a close, while the conversation
 * keeps referring to earlier Trail steps ("recall_step 12") and the model keeps relying on its Notes.
 * A fresh slate that started both empty would restart the step numbers at 1 (so a new step 3 shadows the
 * old output of step 3) and silently lose every Note. Never throws: an unreadable archive is no carry.
 */
export async function readArchivedWorkingMemory(dir: string): Promise<WorkingMemoryCarry> {
  const archiveDir = path.join(dir, "slate-archive");
  try {
    const names = (await readdir(archiveDir)).filter((n) => n.endsWith(".json"));
    const dated = await Promise.all(names.map(async (n) => ({ n, at: (await stat(path.join(archiveDir, n))).mtimeMs })));
    dated.sort((a, b) => b.at - a.at || (a.n < b.n ? 1 : -1));
    for (const { n } of dated) {
      try {
        const slate = JSON.parse(await readFile(path.join(archiveDir, n), "utf8")) as Slate;
        const carry = workingMemoryOf(slate);
        if (carry.trail !== undefined || carry.notes !== undefined || carry.answers !== undefined) return carry;
      } catch {
        // An unreadable archive entry is skipped; the next newest one may hold the memory.
      }
    }
  } catch {
    // No archive directory: nothing to carry.
  }
  return {};
}

/**
 * Read-modify-write under a single `withFileLock` hold: the read of the
 * current value and the write of `update`'s result happen inside the same
 * lock hold, so a second same-turn writer's `update` always runs against the
 * first writer's already-committed value, never a stale pre-lock read. This
 * is what makes two overlapping `writeSlate` calls against the same session
 * dir never lose data to a read-modify-write race — a plain `write(dir,
 * value)` API without an in-lock read cannot satisfy that.
 */
export async function writeSlate(dir: string, update: (prev: Slate | undefined) => Slate, signal?: AbortSignal): Promise<Slate> {
  await mkdir(dir, { recursive: true });
  return withFileLock(slateLockPath(dir), async () => {
    const prev = await readSlate(dir);
    signal?.throwIfAborted();
    const next = update(prev);
    await writeFileAtomic(slatePath(dir), `${JSON.stringify(next, null, 2)}\n`, signal ? { signal } : {});
    return next;
  }, signal ? { signal } : {});
}

/**
 * Archive-on-close primitive: under the same lock, if `slate.json` exists,
 * move its content to `slate-archive/<attemptId>.json` (mkdir the archive
 * dir first, `writeFileAtomic` the archive copy, then `rm` the live file so
 * a mid-crash never leaves both files claiming to be current) — never a
 * silent overwrite. No-op (not an error) when no `slate.json` exists yet.
 *
 * `attemptId` must be a safe filename token (`[A-Za-z0-9._-]+`) — an invalid
 * value is a caller bug (programmer error), not a runtime condition to
 * swallow, so it throws rather than silently no-oping or continuing.
 */
export async function archiveSlate(dir: string, attemptId: string, signal?: AbortSignal): Promise<void> {
  if (!/^[A-Za-z0-9._-]+$/.test(attemptId)) throw new Error(`invalid attemptId: ${JSON.stringify(attemptId)}`);
  await mkdir(dir, { recursive: true });
  return withFileLock(slateLockPath(dir), () => archiveIfExistsLocked(dir, attemptId, signal), signal ? { signal } : {});
}

/**
 * Same "archive whatever is live, if anything" behavior as `archiveSlate`,
 * but assumes the caller already holds `slateLockPath(dir)`'s lock (used by
 * `openSlateAtomic` below to fold archive-then-write into one lock hold).
 * Not exported: re-entering `withFileLock` on the same lock path from inside
 * itself would deadlock (the lock is a non-reentrant `mkdir`-based mutex),
 * so this must only ever run already-inside a hold, never acquire its own.
 */
async function archiveIfExistsLocked(dir: string, attemptId: string, signal?: AbortSignal): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(slatePath(dir), "utf8");
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
  const archiveDir = path.join(dir, "slate-archive");
  await mkdir(archiveDir, { recursive: true });
  signal?.throwIfAborted();
  // No asynchronous gap between the ownership fence and archive/clear.
  // Failure preserves the live Slate; queued is not delivered.
  queuePreservedWrapUp(dir, raw);
  writePreservationFile(path.join(archiveDir, `${attemptId}.json`), raw);
  unlinkSync(slatePath(dir));
}

/**
 * Atomic "archive an unclosed prior slate, then write a fresh one" primitive
 * for `openSlate` (`slate-lifecycle.ts`), fixing a concurrency bug (F-001):
 * `openSlate` used to be three SEPARATE lock holds — an unlocked `readSlate`,
 * then a separately-locked `archiveSlate`, then a separately-locked
 * `writeSlate` whose update callback ignored `prev` entirely. Between the
 * archive lock's release and the write lock's re-acquire there was a real
 * window where two concurrent `openSlate` calls against the same session dir
 * could interleave: the second caller's own freshly-archived-and-written
 * slate could be silently clobbered by the first caller's later write, with
 * no archive step ever having seen the discarded state.
 *
 * Folding the "is there an unclosed prior slate?" check, the conditional
 * archive, and the fresh write into ONE `withFileLock` hold closes that
 * window — a second concurrent caller blocks on lock acquisition until the
 * first caller's archive+write has fully committed, then sees the first
 * caller's just-written slate as the "existing" slate it must itself archive
 * (never silently overwrite).
 *
 * `mintAttemptId` is still invoked only when an existing slate is actually
 * found on disk (never speculatively), matching
 * `OpenSlateOptions.mintAttemptId`'s existing contract — `build` is called
 * unconditionally to produce the fresh slate to persist.
 *
 * Also clears any `terminal-state.json` sibling (flow 165 review fix, F-002):
 * a fresh slate open is exactly the signal that whatever `terminal-state.json`
 * may be sitting on disk (written by `writeTerminalState` when a PRIOR
 * unattended attempt hit `ask_user`/budget-exhaustion) is superseded by a new
 * attempt — the session is being (re)opened, not still stalled. Done inside
 * this same lock hold (not a separate unlocked `rm`) so it can never race a
 * concurrent `openSlateAtomic`/read of the same dir. `{ force: true }` makes
 * the removal a no-op when no `terminal-state.json` exists, which is the
 * common case (most opens follow a clean close, never a blocked stop).
 */
export async function openSlateAtomic(dir: string, mintAttemptId: () => string, build: (existing?: Slate) => Slate, signal?: AbortSignal): Promise<Slate> {
  await mkdir(dir, { recursive: true });
  return withFileLock(slateLockPath(dir), async () => {
    const existing = await readSlate(dir);
    if (existing !== undefined) {
      await archiveIfExistsLocked(dir, mintAttemptId(), signal);
    }
    signal?.throwIfAborted();
    const next = build(existing);
    signal?.throwIfAborted();
    writePreservationFile(slatePath(dir), `${JSON.stringify(next, null, 2)}\n`);
    try { unlinkSync(path.join(dir, "terminal-state.json")); }
    catch (error) { if (!isNotFound(error)) throw error; }
    return next;
  }, signal ? { signal } : {});
}

/**
 * Append-only Seed write (SLATE-4) on top of `writeSlate`'s already-locked
 * read-modify-write. `seed` is a fully-formed `SlateSeed` — this module has
 * no clock/RNG dependency of its own (see the module doc comment), so id/ts
 * minting is the caller's responsibility, not this helper's.
 *
 * Requires an already-open slate: appending a Seed to a session dir with no
 * live `slate.json` is a caller bug (the lifecycle layer must open a slate
 * before any Seed can be written), so this throws rather than silently
 * fabricating a slate with placeholder Anchors.
 */
export async function appendSeed(dir: string, seed: SlateSeed): Promise<Slate> {
  return writeSlate(dir, (prev) => {
    if (!prev) throw new Error(`appendSeed: no open slate in ${dir}`);
    return { ...prev, seeds: [...prev.seeds, seed] };
  });
}

/**
 * Flow 393: append one Trail entry under the same lock every slate write uses.
 * The step number is assigned HERE (last step + 1), never by the caller, so two
 * writers cannot hand out the same number. A missing slate is a quiet no-op
 * (`undefined`): a Trail entry for a session with no open slate has nowhere to
 * go and must never fabricate one. Redaction of `digest`/`files` is this
 * function's job, so no caller can persist a secret by forgetting to.
 */
export async function appendTrailEntry(
  dir: string,
  entry: Omit<TrailEntry, "step">,
  signal?: AbortSignal,
): Promise<TrailEntry | undefined> {
  let written: TrailEntry | undefined;
  try {
    await withFileLock(slateLockPath(dir), async () => {
      const prev = await readSlate(dir);
      if (prev === undefined) {
        return;
      }
      signal?.throwIfAborted();
      const trail = prev.trail ?? [];
      const step = (trail[trail.length - 1]?.step ?? 0) + 1;
      const files = (entry.files ?? [])
        .slice(0, TRAIL_FILES_MAX)
        .map((f) => redactSensitiveText(f).slice(0, TRAIL_FILE_MAX));
      written = {
        step,
        tool: entry.tool.slice(0, 80),
        digest: redactSensitiveText(entry.digest).slice(0, TRAIL_DIGEST_MAX),
        outcome: entry.outcome,
        ts: entry.ts,
        ...(entry.outputPath !== undefined ? { outputPath: entry.outputPath } : {}),
        ...(files.length > 0 ? { files } : {}),
      };
      // No cap on stored entries (decided by the operator, flow 393 review finding 7): what is SENT is
      // bounded by the frame's token budget, not by how many entries slate.json holds.
      await writeFileAtomic(slatePath(dir), `${JSON.stringify({ ...prev, trail: [...trail, written] }, null, 2)}\n`, signal ? { signal } : {});
    }, signal ? { signal } : {});
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
  return written;
}

/**
 * Flow 393 AC2: set (create or replace) or delete a note. `text === undefined`
 * deletes. The text is redacted and cut to {@link NOTE_MAX_CHARS}; a write that
 * would push the shelf past {@link NOTES_MAX_TOKENS} is REFUSED with a message
 * saying how far over it is and what to delete — nothing is stored then.
 * Replacing a note counts the new text, not old + new.
 */
export async function writeNote(
  dir: string,
  key: string,
  text: string | undefined,
  ts: string,
): Promise<{ slate: Slate; stored?: SlateNote; truncated: boolean; deleted: boolean }> {
  if (!NOTE_KEY_PATTERN.test(key)) {
    throw new SlateNoteRefusedError(
      `invalid note key ${JSON.stringify(key.slice(0, 40))}: use 1-64 characters from A-Z a-z 0-9 . _ -`,
    );
  }
  if (isReservedNoteKey(key)) {
    throw new SlateNoteRefusedError(
      `note keys starting with "${ASK_ANSWER_NOTE_PREFIX}" are reserved for the operator's recorded answers; choose another key`,
    );
  }
  let stored: SlateNote | undefined;
  let truncated = false;
  let deleted = false;
  const slate = await writeSlate(dir, (prev) => {
    if (prev === undefined) {
      throw new SlateNoteRefusedError("no open slate in this session, so there is nowhere to keep a note");
    }
    // A legacy answer note (an older build kept answers here) is dropped on any write: it is never replayed,
    // the model cannot delete it, and it must not hold the shelf's budget.
    const notes = { ...(modelNotesOf(prev.notes) ?? {}) };
    if (text === undefined) {
      deleted = key in notes;
      delete notes[key];
      return { ...prev, notes };
    }
    let clean = redactSensitiveText(text);
    if (clean.length > NOTE_MAX_CHARS) {
      clean = clean.slice(0, NOTE_MAX_CHARS);
      truncated = true;
    }
    const others = { ...notes };
    delete others[key];
    const total = estimateNotesTokens(others) + estimateNoteTokens(key, clean);
    if (total > NOTES_MAX_TOKENS) {
      throw new SlateNoteRefusedError(
        `note refused: the notes shelf would hold about ${total} tokens, over the ${NOTES_MAX_TOKENS} limit. ` +
          `Delete or shorten an existing note (slate_note with no text deletes), then write again. ` +
          `Existing notes: ${Object.keys(others).join(", ") || "(none)"}.`,
      );
    }
    stored = { text: clean, ts };
    notes[key] = stored;
    return { ...prev, notes };
  });
  return { slate, ...(stored !== undefined ? { stored } : {}), truncated, deleted };
}

/**
 * Record an operator answer in {@link Slate.answers} (harness-only). The text is redacted and cut to
 * {@link NOTE_MAX_CHARS}; past {@link MAX_STORED_ANSWERS} the oldest answers are evicted. Returns the stored
 * answer, or undefined when no slate is open.
 */
export async function writeAnswer(dir: string, key: string, text: string, ts: string): Promise<SlateAnswer | undefined> {
  if (!isReservedNoteKey(key) || !NOTE_KEY_PATTERN.test(key)) throw new Error(`invalid answer key ${JSON.stringify(key.slice(0, 40))}`);
  let stored: SlateAnswer | undefined;
  try {
    await writeSlate(dir, (prev) => {
      if (prev === undefined) throw new SlateNoteRefusedError("no open slate");
      stored = { text: redactSensitiveText(text).slice(0, NOTE_MAX_CHARS), ts, source: "operator" };
      const others = Object.entries(prev.answers ?? {}).filter(([k]) => k !== key);
      others.sort(([, a], [, b]) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      const kept = others.slice(Math.max(0, others.length - (MAX_STORED_ANSWERS - 1)));
      return { ...prev, answers: { ...Object.fromEntries(kept), [key]: stored } };
    });
  } catch (error) {
    if (error instanceof SlateNoteRefusedError) return undefined;
    throw error;
  }
  return stored;
}

/**
 * Pure Seed dedup for the wrap-up composer (SLATE-4, spec AC-23): two Seeds
 * are duplicates only when their `text` fields are identical after
 * `.trim()` — no similarity/embedding model in v1. Keeps the first
 * occurrence of each distinct trimmed text; does not mutate `seeds`.
 */
export function dedupeSeeds(seeds: SlateSeed[]): SlateSeed[] {
  const seen = new Set<string>();
  const result: SlateSeed[] = [];
  for (const seed of seeds) {
    const key = seed.text.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(seed);
  }
  return result;
}

/**
 * Default token budget for {@link renderAnchorsBlock} when the caller passes no
 * `opts.maxTokens` — generous enough that a normal session's Anchors (root +
 * tree + runtime + a modest `touched` list) always renders in full, while
 * still bounding a pathologically long-running session's `touched` array
 * (spec requirement: on-disk storage stays unbounded/append-only, but the
 * RENDERED view injected into `history` must never grow without limit).
 */
const DEFAULT_RENDER_MAX_TOKENS = 2000;

/**
 * Shared touched-array redaction + token-bounding core (review finding 1 /
 * finding 7). `renderAnchorsBlock` (below) and `slate-terminal-state.ts`'s
 * `boundedRedactedAnchorsSnapshot` both need to turn a raw, append-only
 * `SlateAnchors.touched` array into a redacted, budget-bounded, readable-order
 * subset — this is the ONE shared implementation of that logic, extracted so
 * the two never again drift the way they did before this fix: review finding
 * 1 found that `renderAnchorsBlock` never redacted `touched` at all, while a
 * near-identical inline copy of this same algorithm in
 * `slate-terminal-state.ts` DID redact — because the two were separately
 * hand-maintained copies with no shared source of truth.
 *
 * Every `touched` entry is redacted via `redactSensitiveText`
 * (`src/security/redact.ts`) BEFORE token estimation or selection — so a raw
 * secret's true length never buys it a bigger token cost than what actually
 * survives into the render, and a dropped-for-budget entry was never
 * un-redacted in the first place. Selection is most-recent-first (index 0 of
 * the reversed array is `touched`'s LAST/newest entry) via `assembleContext`,
 * so a tight `budget` drops the OLDEST entries, never the newest; survivors
 * are then restored to chronological (oldest-survivor-first) order for
 * readability. `budget` is entirely the caller's own concern — each of the
 * two call sites computes its own touched-only token budget differently (see
 * each one's own doc comment), this helper only owns what happens to
 * `touched` once a budget is known.
 */
export function redactAndBoundTouched(
  touched: readonly string[],
  budget: number,
  ctx: { traceRef: string; configurationRevision: string; policyRef: string; policyRevision: string },
): string[] {
  // Most-recent-first: index 0 here is `touched`'s LAST (newest) entry.
  const recentFirstRedacted = [...touched].reverse().map((entry) => redactSensitiveText(entry));
  const candidates: ContextCandidate[] = recentFirstRedacted.map((text, i) => ({
    id: `touched:${i}`,
    required: false,
    tokens: estimateTokens(text),
  }));

  const assembly = assembleContext({
    candidates,
    maxItems: candidates.length,
    maxTokens: Math.max(0, budget),
    ...ctx,
  });
  // No candidate above is `required`, so `assembleContext` never returns the
  // `context_overflow` shape for this call — it only ever omits optionally.
  const selectedIds = new Set("code" in assembly ? [] : assembly.selected);

  return recentFirstRedacted
    .map((text, i) => ({ id: `touched:${i}`, text }))
    .filter((entry) => selectedIds.has(entry.id))
    .reverse() // restore oldest-survivor-first order among the survivors
    .map((entry) => entry.text);
}

/**
 * How the block names `anchors.tree`, the git branch. Not `tree: `, which it was called before: small models read
 * `tree: lab/demo` as a folder and looked for the project's files in `lab/demo/`.
 */
export const BRANCH_LABEL = "git branch";

/**
 * SLATE-2a (Anchors auto-inject, AC4/AC5): render `anchors.root`/`tree`/
 * `runtime`/`touched` as a plain-text block suitable for a harness-written
 * `{role:"user", provenance:"project"}` history message. Bounded via the
 * existing `assembleContext` (`src/ctx/assembly.ts`) — the PURE bounding
 * function, never `assembleAndRecordContext` (that wrapper also writes a
 * `.metaproject/context-operations/traces/*.json` record per call; the spec
 * cites `assembleContext` specifically, and this function runs once per
 * qualifying tool call — a trace file per call would spam the workspace).
 *
 * `root` is always a REQUIRED `ContextCandidate` (`assembleContext` never
 * drops a required candidate for a non-required one; when even `root`'s own
 * token cost cannot fit `opts.maxTokens`, `assembleContext` returns a
 * `context_overflow` shape instead of a normal assembly — that case is
 * handled by forcing `root` into the render directly, since "root always
 * survives" is this function's own contract, not something a caller should
 * have to special-case).
 *
 * `root`/`tree`/`runtime` are assembled FIRST, in their own `assembleContext`
 * call (root required, tree/runtime optional) — exactly the same greedy,
 * in-order selection `assembleContext` would perform if they were mixed into
 * one call with `touched` (each candidate's fit check only ever depends on
 * cumulative tokens consumed by candidates BEFORE it in the list, so
 * splitting "head" candidates from `touched` into two sequential calls is
 * behaviorally identical to one combined call, provided `touched` is always
 * considered after root/tree/runtime — which it always was). What remains of
 * `maxTokens` after the head is selected becomes `touched`'s own budget,
 * handed to the shared {@link redactAndBoundTouched} helper (review finding
 * 1 / finding 7), which redacts every `touched` entry via
 * `redactSensitiveText` (`src/security/redact.ts`) BEFORE any selection
 * happens — this function previously never redacted `touched` at all before
 * pushing it into shared, provider-bound `history`.
 *
 * Defensive structural guard for AC5 ("Course/Seeds content is reachable
 * only through slate_read/slate_write_seed, never silently injected"): this
 * function's concerns are strictly `anchors.*` — it must NEVER read
 * `Slate.course`/`Slate.seeds`, and its rendered output must never contain
 * the literal words "course"/"seeds" (case-insensitive), so a reviewer or a
 * cheap grep-based test can confirm the two concerns stayed genuinely
 * separate code paths, not just conventionally separate.
 */
export function renderAnchorsBlock(anchors: SlateAnchors, opts?: { maxTokens?: number }): string {
  const maxTokens = opts?.maxTokens ?? DEFAULT_RENDER_MAX_TOKENS;

  const rootLine = `root: ${anchors.root}`;
  const treeLine = anchors.tree !== undefined ? `${BRANCH_LABEL}: ${anchors.tree}` : undefined;
  const runtimeLine =
    anchors.runtime !== undefined ? `runtime: ${anchors.runtime.provider}/${anchors.runtime.model}` : undefined;

  type Entry = { id: string; text: string; required: boolean };
  const headEntries: Entry[] = [{ id: "root", text: rootLine, required: true }];
  if (treeLine !== undefined) headEntries.push({ id: "tree", text: treeLine, required: false });
  if (runtimeLine !== undefined) headEntries.push({ id: "runtime", text: runtimeLine, required: false });

  const headCandidates: ContextCandidate[] = headEntries.map((entry) => ({
    id: entry.id,
    required: entry.required,
    tokens: estimateTokens(entry.text),
  }));

  const headAssembly = assembleContext({
    candidates: headCandidates,
    maxItems: headCandidates.length,
    maxTokens,
    traceRef: "slate-anchors",
    configurationRevision: "slate-anchors-v1",
    policyRef: "slate-anchors",
    policyRevision: "v1",
  });

  // `assembleContext` returning a `context_overflow` shape (via `"code" in
  // assembly`) means even `root` alone did not fit `maxTokens` — force it in
  // anyway (required candidates always survive per this function's own
  // contract), drop tree/runtime, and leave no budget for `touched`.
  const headSelectedIds = "code" in headAssembly ? new Set<string>(["root"]) : new Set(headAssembly.selected);
  const headTokensUsed =
    "code" in headAssembly
      ? 0
      : headCandidates.filter((c) => headSelectedIds.has(c.id)).reduce((sum, c) => sum + c.tokens, 0);
  const touchedBudget = "code" in headAssembly ? 0 : Math.max(0, maxTokens - headTokensUsed);

  const touchedLines = redactAndBoundTouched(anchors.touched, touchedBudget, {
    traceRef: "slate-anchors-touched",
    configurationRevision: "slate-anchors-v1",
    policyRef: "slate-anchors",
    policyRevision: "v1",
  }).map((text) => `- ${text}`);

  const lines: string[] = ["Anchors:", rootLine];
  if (treeLine !== undefined && headSelectedIds.has("tree")) lines.push(treeLine);
  if (runtimeLine !== undefined && headSelectedIds.has("runtime")) lines.push(runtimeLine);
  if (touchedLines.length > 0) {
    lines.push("touched:", ...touchedLines);
  }

  return lines.join("\n");
}
