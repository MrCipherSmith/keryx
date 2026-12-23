// Recordings of the assistant scenarios (assistant v2, P1, AV-1.3): reading them back, checking a replay still fits the
// prompts it is answering, and writing a new one from a live provider.
//
// A recording is `recordings/<scenario>.jsonl`, one model round per line. Next to it `recordings/<scenario>.meta.json`
// holds a fingerprint of the first request the chat made when it was recorded: the system prompt and the tool set. A
// replay whose first request has another fingerprint, asks the model more often than the recording has rounds, or finds a
// recorded tool call the request does not offer, has drifted: it fails naming the scenario and the command that
// refreshes it, instead of replaying answers to questions nobody asks any more.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AcpFixtureEvent } from "../../../src/acp/fixture-provider";
import type { NormalizedEvent, NormalizedRequest, ProviderPort, StreamOptions } from "../../../src/harness/provider/types";

export type Round = readonly AcpFixtureEvent[];

export const RECORDINGS_DIR = path.join(import.meta.dir, "recordings");
/** The environment variable naming the scenario to re-record; `run.ts` sets it for `--record <scenario>`. */
export const RECORD_ENV = "KERYX_SCENARIO_RECORD";
/** When set, a replay writes the fingerprint it saw into the scenario's meta file (how the files were first made). */
export const FINGERPRINT_ENV = "KERYX_SCENARIO_FINGERPRINT";

export function recordCommand(scenario: string): string {
  return `bun run scenarios:assistant --record ${scenario}`;
}

export function recordingFile(scenario: string, dir: string = RECORDINGS_DIR): string {
  return path.join(dir, `${scenario}.jsonl`);
}

export function metaFile(scenario: string, dir: string = RECORDINGS_DIR): string {
  return path.join(dir, `${scenario}.meta.json`);
}

/** What the replay compares: a hash of the prompt and tools, and the tool names for a readable message. */
export interface Fingerprint {
  readonly sha: string;
  readonly tools: readonly string[];
}

/** `scrub`: strings that differ per run (the temp folder of the world) and are replaced before hashing. */
export function fingerprintOf(request: Pick<NormalizedRequest, "systemInstruction" | "tools">, scrub: readonly string[] = []): Fingerprint {
  let system = request.systemInstruction;
  for (const text of scrub) if (text.length > 0) system = system.split(text).join("<scenario-dir>");
  // Per-session random marker the chat puts in its prompt.
  system = system.replace(/(control nudge · )[A-Za-z0-9_-]+/g, "$1<nonce>");
  const tools = [...(request.tools ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const sha = createHash("sha256")
    .update(system)
    .update("\0")
    .update(JSON.stringify(tools.map((tool) => [tool.name, tool.inputSchema])))
    .digest("hex");
  return { sha, tools: tools.map((tool) => tool.name) };
}

export function readRounds(file: string): Round[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      const round: unknown = JSON.parse(line);
      if (!Array.isArray(round)) throw new Error(`${file} line ${index + 1}: a round is an array of events`);
      return round as Round;
    });
}

export function readFingerprint(scenario: string, dir: string = RECORDINGS_DIR): Fingerprint | undefined {
  const file = metaFile(scenario, dir);
  if (!existsSync(file)) return undefined;
  const meta = JSON.parse(readFileSync(file, "utf8")) as Partial<Fingerprint>;
  return typeof meta.sha === "string" && Array.isArray(meta.tools) ? { sha: meta.sha, tools: meta.tools as string[] } : undefined;
}

/** The kinds a recording keeps: what a replay needs to answer, not what a provider streamed on the way. */
const KEPT_KINDS: ReadonlySet<string> = new Set(["text_delta", "tool_call_start", "tool_call_end", "usage_update", "provider_error", "model_end"]);

/** One model round as a recording line: the replayable events, without attempt identity, sequence or provider extras. */
export function roundOf(events: readonly NormalizedEvent[]): Round {
  return events
    .filter((event) => KEPT_KINDS.has(event.kind))
    .map((event) => {
      const { sequence: _sequence, attemptId: _attemptId, unknownExtensions: _extensions, ...kept } = event;
      return kept;
    });
}

export function serializeRounds(rounds: readonly Round[]): string {
  return rounds.map((round) => JSON.stringify(round)).join("\n") + "\n";
}

// ---- replay -------------------------------------------------------------------------------------------------------

export interface ReplayOptions {
  readonly scenario: string;
  readonly rounds: readonly Round[];
  /** The recorded fingerprint; absent for a recording made by hand. */
  readonly expected?: Fingerprint | undefined;
  readonly scrub?: readonly string[];
  /** Fills what a recording cannot know (an id made in this run) into a tool call's input, just before it is replayed. */
  readonly fill?: (input: string) => string;
  /** Where the replay reports what it saw of the first request (for the fingerprint writer). */
  readonly onFirstRequest?: (fingerprint: Fingerprint) => void;
}

export interface Replay {
  readonly provider: ProviderPort;
  /** Every request the replayed model was sent. */
  readonly requests: NormalizedRequest[];
  /** Why the replay no longer fits, in the words a failing scenario shows; empty while it fits. */
  readonly drifts: string[];
}

function drifted(scenario: string, what: string): string {
  return `scenario "${scenario}": its recording no longer matches the prompts: ${what}. Refresh it with: ${recordCommand(scenario)}`;
}

/** A provider that answers the Nth model call with the Nth recorded round, and says so when the recording no longer fits. */
export function replayProvider(options: ReplayOptions): Replay {
  const { scenario, rounds } = options;
  const requests: NormalizedRequest[] = [];
  const drifts: string[] = [];
  let call = 0;
  const provider: ProviderPort = {
    describe: () => ({
      capabilities: {
        streaming: true,
        toolCalls: true,
        parallelToolCalls: false,
        structuredOutput: false,
        reasoningMetadata: true,
        promptCaching: false,
        vision: false,
        tokenCounting: false,
        modelListing: false,
      },
      descriptor: { providerId: "scenario-recording" },
    }),
    stream(request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
      requests.push({ ...request, messages: request.messages.map((message) => ({ ...message })) });
      const index = call;
      call += 1;
      const problem = (): string | undefined => {
        if (index === 0) {
          const seen = fingerprintOf(request, options.scrub);
          options.onFirstRequest?.(seen);
          if (options.expected !== undefined && options.expected.sha !== seen.sha) {
            const added = seen.tools.filter((name) => !options.expected?.tools.includes(name));
            const removed = options.expected.tools.filter((name) => !seen.tools.includes(name));
            const toolNote = added.length + removed.length > 0 ? ` (tools added: ${added.join(", ") || "none"}; removed: ${removed.join(", ") || "none"})` : "";
            return drifted(scenario, `the system prompt or the tools changed since it was recorded${toolNote}`);
          }
        }
        const round = rounds[index];
        if (round === undefined) return drifted(scenario, `the model was asked ${index + 1} times but the recording has ${rounds.length} rounds`);
        const offered = new Set((request.tools ?? []).map((tool) => tool.name));
        const unknown = round.find((event) => event.kind === "tool_call_start" && typeof event.toolName === "string" && !offered.has(event.toolName));
        if (unknown !== undefined) return drifted(scenario, `round ${index + 1} calls ${unknown.toolName}, which the chat no longer offers`);
        return undefined;
      };
      const failure = problem();
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        if (failure !== undefined) {
          drifts.push(failure);
          yield { sequence: 0, attemptId: opts.attemptId, kind: "provider_error", error: { kind: "invalid_request", retryable: false, message: failure } } as NormalizedEvent;
          return;
        }
        let sequence = 0;
        for (const partial of rounds[index] ?? []) {
          const filled = options.fill !== undefined && "input" in partial && typeof partial.input === "string" ? { input: options.fill(partial.input) } : {};
          yield { sequence: sequence++, attemptId: opts.attemptId, ...partial, ...filled } as NormalizedEvent;
        }
      })();
    },
  };
  return { provider, requests, drifts };
}

// ---- record -------------------------------------------------------------------------------------------------------

export interface Recorder {
  readonly provider: ProviderPort;
  /** The rounds captured so far. */
  readonly rounds: Round[];
  /** Writes `<scenario>.jsonl` and `<scenario>.meta.json`. A recording of no rounds is refused. */
  save(): void;
}

/** Wraps `live`: each model call is passed through and its events kept, as one round of the recording. */
export function recordingWriter(options: { scenario: string; live: ProviderPort; scrub?: readonly string[]; dir?: string }): Recorder {
  const { scenario, live } = options;
  const dir = options.dir ?? RECORDINGS_DIR;
  const rounds: Round[] = [];
  let fingerprint: Fingerprint | undefined;
  const provider: ProviderPort = {
    describe: () => live.describe(),
    stream(request, opts) {
      fingerprint ??= fingerprintOf(request, options.scrub);
      const source = live.stream(request, opts);
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        const seen: NormalizedEvent[] = [];
        try {
          for await (const event of source) {
            seen.push(event);
            yield event;
          }
        } finally {
          rounds.push(roundOf(seen));
        }
      })();
    },
  };
  return {
    provider,
    rounds,
    save() {
      if (rounds.length === 0 || fingerprint === undefined) throw new Error(`scenario "${scenario}": the live model was never called, so there is nothing to record`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(recordingFile(scenario, dir), serializeRounds(rounds), "utf8");
      writeFileSync(metaFile(scenario, dir), JSON.stringify(fingerprint, null, 2) + "\n", "utf8");
    },
  };
}

/** Writes the fingerprint of a replay (used once per recording made by hand, `FINGERPRINT_ENV`). */
export function writeFingerprint(scenario: string, fingerprint: Fingerprint, dir: string = RECORDINGS_DIR): void {
  writeFileSync(metaFile(scenario, dir), JSON.stringify(fingerprint, null, 2) + "\n", "utf8");
}
