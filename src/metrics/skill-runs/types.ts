// What a transcript reader hands on: numbers and names from checked-in lists.
// No prompt, file content, command argument or path from a transcript is stored
// in any of these shapes, apart from the file paths a reader is asked to open.

export interface TokenUsage {
  readonly input: number;
  /** All cache-write tokens. */
  readonly cacheWrite: number;
  /** The part of `cacheWrite` recorded with the 1-hour lifetime; 0 when the lifetime is not recorded. */
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
}

export interface TraceCall {
  /** Step name produced by the caller's {@link ReadOptions.stepName}. */
  readonly step: string;
  /** The known skills this call loads. */
  readonly skillLoads: readonly string[];
  /** Estimated size of the result: text length / 4, a fixed figure per image. */
  readonly resultTokens: number;
}

export interface TraceTurn {
  /** `undefined` when no line of the message carried usage. */
  readonly usage: TokenUsage | undefined;
  /** Milliseconds since the epoch, when the line says. */
  readonly at: number | undefined;
  readonly calls: readonly TraceCall[];
}

export interface Trace {
  readonly turns: readonly TraceTurn[];
  readonly damagedLines: number;
  /** Time of the first stamped line. */
  readonly startedAt: number | undefined;
  /** When the file last changed, in milliseconds since the epoch. */
  readonly modifiedAt: number;
  /** Subagent role, from the known names only; resolved for a subagent read. */
  readonly role: string;
}

export type ReadResult =
  | { readonly ok: true; readonly trace: Trace }
  | { readonly ok: false; readonly kind: "unreadable" | "before-run" };

export interface ReadOptions {
  /**
   * Must return a name from a checked-in list, never text from the input. It
   * knows Claude Code tool names and input shapes: an adapter for another host
   * translates its own into these before calling.
   */
  readonly stepName: (tool: string, input: Readonly<Record<string, unknown>>) => string;
  /** Skill and role names that may appear in a result. */
  readonly knownSkills: ReadonlySet<string>;
  /**
   * Set when the file is a subagent's: its role is resolved. `notBefore` lets a
   * reader stop early on a file whose first stamped line is earlier and answer
   * `before-run`. It is only a saving: the report drops such a trace itself, by
   * {@link Trace.startedAt}.
   */
  readonly subagent?: { readonly notBefore?: number | undefined };
}

export interface SessionFiles {
  readonly main: string;
  readonly subagents: readonly string[];
  /** When the newest of these files last changed, in milliseconds since the epoch; 0 when none could be asked. */
  readonly modifiedAt: number;
}

export interface SessionListing {
  readonly sessions: readonly SessionFiles[];
  readonly unreadableFolders: number;
}

/** One transcript host. Another host is added by implementing this; it returns facts, not prices. */
export interface TranscriptAdapter {
  /**
   * Sessions of the project (and its worktrees) with any file changed at or
   * after `sinceMs`, each with all of its files.
   */
  listSessions(projectRoot: string, sinceMs: number): Promise<SessionListing>;
  read(file: string, options: ReadOptions): Promise<ReadResult>;
}
