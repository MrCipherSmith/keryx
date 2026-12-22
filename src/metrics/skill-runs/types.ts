// What a transcript reader hands on: numbers and names from checked-in lists.
// No prompt, file content, command argument or path from a transcript is stored
// in any of these shapes, apart from the file paths a reader is asked to open.

export interface TokenUsage {
  readonly input: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly output: number;
}

export interface TraceCall {
  /** Step name produced by the caller's {@link ReadOptions.stepName}. */
  readonly step: string;
  /** Set when this call loads a known skill. */
  readonly skillLoad: string | undefined;
  /** Estimated size of the result: text length / 4, a fixed figure per image. */
  readonly resultTokens: number;
  /** What carrying the result cost, in input-token equivalents, until the session end or a compaction. */
  readonly resultCarryCost: number;
}

export interface TraceTurn {
  /** `undefined` when no line of the message carried usage. */
  readonly usage: TokenUsage | undefined;
  /** The context dropped sharply before this turn: earlier results are no longer carried. */
  readonly compacted: boolean;
  /** Milliseconds since the epoch, when the line says. */
  readonly at: number | undefined;
  readonly calls: readonly TraceCall[];
}

export interface Trace {
  readonly turns: readonly TraceTurn[];
  readonly damagedLines: number;
  /** Time of the first stamped line. */
  readonly startedAt: number | undefined;
  /** Subagent role, from the known names only. */
  readonly role: string;
}

export type ReadResult = { readonly ok: true; readonly trace: Trace } | { readonly ok: false; readonly kind: "unreadable" };

export interface ReadOptions {
  /** Must return a name from a checked-in list, never text from the input. */
  readonly stepName: (tool: string, input: Readonly<Record<string, unknown>>) => string;
  /** Skill and role names that may appear in a result. */
  readonly knownSkills: ReadonlySet<string>;
}

export interface SessionFiles {
  readonly main: string;
  readonly subagents: readonly string[];
}

export interface SessionListing {
  readonly sessions: readonly SessionFiles[];
  readonly unreadableFolders: number;
}

/** One transcript host. Another host is added by implementing this. */
export interface TranscriptAdapter {
  /** Sessions of the project (and its worktrees) with a file changed at or after `sinceMs`. */
  listSessions(projectRoot: string, sinceMs: number): Promise<SessionListing>;
  read(file: string, options: ReadOptions): Promise<ReadResult>;
}
