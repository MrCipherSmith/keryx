// Storage of a session's managed children (keryx-external-child-channel
// specification §3):
//
//   <session dir>/children/
//     registry.json            every child: name, agent, runId, sessionRef, tier, worktree, branch, base, state, turns
//     <runId>/events.jsonl     every canonical event of every turn, redacted, one JSON line each,
//                              plus the messages, envelopes and notes of the child
//
// `registry.json` is rewritten atomically on each state change; `events.jsonl`
// is append-only and is the full record of a child (`_keryx/child_log` pages
// it). Both live in the session's own directory, so they go with the session.

import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AcceptanceCriterion, ChildEnvelope, ChildMessage, ChildTask } from "../harness/external/child/contract";
import type { ExternalEvent } from "../harness/external/types";
import type { WorkOrigin } from "../harness/tool/builtin/work-origin";
import { writeFileAtomic } from "../lib/fs";

export type ChildState = "starting" | "working" | "approval" | "idle" | "failed" | "stopped";

/** One child as `registry.json` holds it. */
export interface StoredChild {
  readonly name: string;
  readonly runId: string;
  readonly agent: string;
  readonly tier: "gated" | "restricted";
  readonly parent: "session";
  readonly isolation: "worktree" | "shared";
  sessionRef: string | null;
  /** The directory every turn runs in: the child's worktree, or the session's directory when shared. */
  readonly worktree: string;
  /** The worktree's name for `removeWorktree`; null when shared. */
  readonly worktreeName: string | null;
  readonly branch: string | null;
  readonly base: string | null;
  state: ChildState;
  turns: number;
  /** USD over all turns; null while no turn reported a cost. */
  cost: number | null;
  /** The brief as sent, with keryx's `base_commit`. */
  readonly brief: ChildTask;
  /** The criteria after every `extend`. */
  criteria: AcceptanceCriterion[];
  /** Set when the child ended: whether its worktree was kept, and why. */
  worktreeKept?: boolean;
  worktreeNote?: string;
  /** The model the CLI was asked for, when one was configured. */
  readonly model?: string;
  /**
   * What the worktree's `prepare` steps left uncommitted in it, path to content hash, taken right after creation
   * (D-26). Never committed for the child, and not counted as the child's uncommitted change. Absent in a
   * registry written before D-26: then every change counts as the child's.
   */
  readonly prepared?: Readonly<Record<string, string>>;
  /**
   * Where the turn that started the child began. A child not started from the session's own app asks for its whole
   * life. Absent in a registry written before it was kept: `unknown`, which asks.
   */
  readonly startedFrom?: WorkOrigin;
  /**
   * Set while the child holds work that must ask and has not answered it: the turn runs, or it was interrupted, failed or
   * restarted, or a message still queued changed the criteria. Whatever continues that work asks too.
   */
  unfinishedFrom?: WorkOrigin;
}

/** One line of `events.jsonl`. */
export type ChildRecordLine =
  | { readonly t: "event"; readonly turn: number; readonly at: string; readonly event: ExternalEvent }
  | { readonly t: "message"; readonly turn: number; readonly at: string; readonly message: ChildMessage | { readonly brief: string } }
  /** `next`: what followed the turn, as the feed says it (absent in records written before it was kept). */
  | { readonly t: "envelope"; readonly turn: number; readonly at: string; readonly envelope: ChildEnvelope; readonly next?: string }
  | { readonly t: "note"; readonly turn: number; readonly at: string; readonly kind: "system" | "result"; readonly text: string };

const REGISTRY_VERSION = 1;

/** The store of one session's children. Every write goes through one queue, in call order. */
export class ChildStore {
  private queue: Promise<unknown> = Promise.resolve();
  private lastDir: string | undefined;
  /** Lines in each `events.jsonl` this store has written to or counted, by file path: the next line's `seq`. */
  private readonly lineCounts = new Map<string, number>();

  /**
   * @param baseDir the session's own directory, read on every write (a session's handle can move)
   * @param onError where a write that failed is reported; a write never rejects, so a background append cannot crash
   */
  constructor(
    private readonly baseDir: () => string | undefined,
    private readonly onError: (message: string) => void = () => undefined,
  ) {}

  /** The children directory, or undefined for a session that has no directory yet. */
  dir(): string | undefined {
    const dir = this.baseDir();
    if (dir !== undefined) this.lastDir = dir;
    // After a release the registry still goes to the directory the session had.
    const base = dir ?? this.lastDir;
    return base === undefined ? undefined : path.join(base, "children");
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work, work).catch((cause: unknown) => {
      this.onError(`child record write failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    });
    this.queue = next;
    return next;
  }

  /** Settles when every write so far has been made. */
  flush(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  writeRegistry(children: readonly StoredChild[]): Promise<void> {
    const snapshot = JSON.stringify({ version: REGISTRY_VERSION, children }, null, 2);
    return this.enqueue(async () => {
      const dir = this.dir();
      if (dir === undefined) return;
      await writeFileAtomic(path.join(dir, "registry.json"), `${snapshot}\n`);
    });
  }

  /**
   * Appends one line to the child's record. Resolves with the line's `seq` (its 0-based line number, the one
   * {@link readRecord} gives it), or undefined when nothing was written (no session directory, a failed write).
   */
  append(runId: string, line: ChildRecordLine): Promise<number | undefined> {
    const text = `${JSON.stringify(line)}\n`;
    let seq: number | undefined;
    return this.enqueue(async () => {
      const dir = this.dir();
      if (dir === undefined) return;
      const childDir = path.join(dir, safeSegment(runId));
      const file = path.join(childDir, "events.jsonl");
      await mkdir(childDir, { recursive: true });
      let count = this.lineCounts.get(file);
      if (count === undefined) count = existsSync(file) ? countLines(await readFile(file, "utf8")) : 0;
      // Forgotten until it is written, so a failed append is counted again from the file next time.
      this.lineCounts.delete(file);
      await appendFile(file, text, "utf8");
      this.lineCounts.set(file, count + 1);
      seq = count;
    }).then(() => seq);
  }

  async readRegistry(): Promise<StoredChild[]> {
    const dir = this.dir();
    if (dir === undefined) return [];
    const file = path.join(dir, "registry.json");
    if (!existsSync(file)) return [];
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as { version?: unknown; children?: unknown };
      return parsed.version === REGISTRY_VERSION && Array.isArray(parsed.children) ? (parsed.children as StoredChild[]) : [];
    } catch {
      return [];
    }
  }

  /** Every line of a child's record, with its 0-based line number. A line that does not parse is skipped. */
  async readRecord(runId: string): Promise<{ readonly seq: number; readonly line: ChildRecordLine }[]> {
    await this.flush();
    const dir = this.dir();
    if (dir === undefined) return [];
    const file = path.join(dir, safeSegment(runId), "events.jsonl");
    if (!existsSync(file)) return [];
    const out: { seq: number; line: ChildRecordLine }[] = [];
    const lines = (await readFile(file, "utf8")).split("\n");
    for (let seq = 0; seq < lines.length; seq += 1) {
      const raw = lines[seq]!;
      if (raw.trim().length === 0) continue;
      try {
        out.push({ seq, line: JSON.parse(raw) as ChildRecordLine });
      } catch {
        // A torn last line after a crash: skipped, the rest is still the record.
      }
    }
    return out;
  }
}

/**
 * The `seq` the next appended line gets, as {@link ChildStore.readRecord} numbers lines: the count of `\n`. After a
 * torn tail (a crash mid-write) the next text continues that line, which does not parse and is skipped.
 */
function countLines(text: string): number {
  let n = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n += 1;
  return n;
}

function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}
