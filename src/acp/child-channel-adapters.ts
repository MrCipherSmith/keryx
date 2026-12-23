// The adapter contract of the external child channel (keryx-external-child-channel
// specification §5.6, D-14) and its four adapters.
//
// An adapter turns "run one turn of this child on this prompt" into one vendor
// process and reads what came back as one `AdapterTurnEnd`: an answer, a turn
// ended by a denied action, a failure, or a timeout. The channel
// (`child-channel.ts`) knows nothing else about a vendor.
//
// Two tiers (§2.4):
//   gated       the adapter hands every permission request of the CLI to
//               keryx's gate (`AdapterPermissionPort`, decided by
//               `child-channel-gate.ts`) and waits for the answer.
//     claude    the streaming argv with `--permission-prompts host
//               --permission-prompt-tool stdio`, `--safe-mode` kept; keryx
//               answers each `can_use_tool` on stdin (D-19,
//               `child-channel-gate-claude.ts`).
//     codex     `codex app-server`: each approval request is decided by the
//               gate (D-18, `child-channel-gate-codex.ts`); `read-only` sandbox
//               on a version that is neither write-verified nor admitted for a child (AC40, D-28).
//   restricted  the adapter has no request path; the vendor's own flags confine
//               the child to reading and editing its worktree (AC19):
//     agy       `--mode accept-edits` (D-20): edits run, every command is denied
//               and ends the turn with `denied_actions`.
//     grok      `--allow Edit --allow Write` only (D-21): anything else stops the
//               turn with exit 0 and no `result` line.
// No adapter passes a flag that skips or auto-approves permissions.

import { randomUUID } from "node:crypto";
import { createVersionProbe } from "../harness/external-agent-probe";
import { buildAntigravityArgv, buildAntigravityResumeArgv } from "../harness/external/codec/antigravity-cli";
import { encodeClaudeStdinMessage } from "../harness/external/codec/claude-cli";
import { buildGrokBuildArgv, buildGrokBuildResumeArgv } from "../harness/external/codec/grok-build";
import { getExternalCodec } from "../harness/external/codec/index";
import type { ReportSchemaCli } from "../harness/external/child/report-forms";
import { codecWriteVersionRefusal } from "../harness/external/dispatch";
import { getExternalAgent, parseAgentVersion } from "../harness/external/registry";
import {
  superviseExternalRun,
  type ExternalRunHandle,
  type ExternalSpawnPort,
  type SpawnedProcess,
  type SupervisedOutcome,
} from "../harness/external/supervise";
import { externalReceipt } from "../harness/external/runtime";
import type { TurnLimit } from "../harness/external/turn-limit";
import type { NormalizedUsage } from "../harness/provider/types";
import type { ExternalAgentCodec, ExternalEvent, ExternalRunInput } from "../harness/external/types";
import { redactSensitiveText } from "../security/service";
import type { ChildGateVerdict, ChildPermissionRequest } from "./child-channel-gate";
import { buildGatedClaudeArgv, claudeControlError, claudePermissionResponse, claudeRequestOf, parseClaudeControlRequest } from "./child-channel-gate-claude";
import { CODEX_APP_SERVER_ARGV, runCodexAppServerTurn } from "./child-channel-gate-codex";

export type ChildTierName = "gated" | "restricted";

/** What one turn of a child needs from the channel. */
export interface AdapterTurnInput {
  /** The child's worktree (or the session's directory under `isolation: "shared"`). Every turn runs here. */
  readonly cwd: string;
  /** The rendered prompt: the brief and report contract on turn 1, a message after. */
  readonly prompt: string;
  /** The vendor session to resume, or null on the first turn. */
  readonly sessionRef: string | null;
  /** On the first turn: the id keryx assigns, for an adapter whose CLI accepts one. */
  readonly assignedSessionRef?: string;
  /** The report schema in this CLI's form (`deriveReportSchema`), as inline JSON. */
  readonly reportSchema: string;
  /** `defaultTimeoutMs` of `externalAgents`: the limit of one turn. */
  readonly timeoutMs: number;
  /** The same limit, standing still while a question of the turn waits for a person; only a gated adapter asks any. */
  readonly limit?: TurnLimit;
  readonly model?: string;
  readonly env: Record<string, string>;
  /** The turn must ask before every action: a CLI that decides its own edits otherwise sends them to the gate too. */
  readonly asksForEdits?: boolean;
}

/** How a turn ended, as the adapter reads it. The channel maps it onto an envelope kind (§6.1). */
export type AdapterTurnEnd =
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "blocked"; readonly detail: string; readonly text?: string }
  /** `stderrTail`: the end of the process's stderr, redacted and bounded ({@link boundedStderrTail}); absent when it wrote none. */
  | { readonly kind: "failed"; readonly failureClass: string; readonly partialText?: string; readonly stderrTail?: string }
  | { readonly kind: "timeout"; readonly partialText?: string };

/** The most of a failed turn's stderr that is kept, in characters: its end, where a CLI says why it stopped. */
export const CHILD_STDERR_TAIL_MAX = 4096;

/**
 * The end of a failed turn's stderr as it may be recorded and shown: redacted as a whole first (a secret cut in
 * half would no longer match its pattern), then cut to its last {@link CHILD_STDERR_TAIL_MAX} characters at a line
 * start where there is one. Undefined when nothing but whitespace is left. Idempotent.
 */
export function boundedStderrTail(stderr: string): string | undefined {
  const redacted = redactSensitiveText(stderr).trim();
  if (redacted.length === 0) return undefined;
  if (redacted.length <= CHILD_STDERR_TAIL_MAX) return redacted;
  const tail = redacted.slice(redacted.length - CHILD_STDERR_TAIL_MAX);
  const lineStart = tail.indexOf("\n");
  const whole = lineStart >= 0 && lineStart < tail.length - 1 ? tail.slice(lineStart + 1) : tail;
  return whole.trim().length > 0 ? whole.trim() : undefined;
}

/** What a turn produced: its end, the session to resume next, and the counts the envelope measures. */
export interface AdapterTurnResult {
  readonly end: AdapterTurnEnd;
  /** The session the next turn resumes; null when none is known (the child then cannot continue). */
  readonly sessionRef: string | null;
  readonly toolCalls: number;
  readonly permissionRequests: number;
  readonly permissionDenials: number;
  /** USD, or null when the agent reported none. Never 0 for unknown. */
  readonly costUsd: number | null;
  /** The turn's tokens, when the agent reported them. */
  readonly tokens?: NormalizedUsage;
}

/**
 * The gate as one turn of one child sees it (§2.4): a `gated` adapter hands
 * each permission request here, normalized, and waits for the verdict. The
 * channel binds it to the child (name, worktree, mode, timeout, stop signal).
 */
export interface AdapterPermissionPort {
  decide(request: ChildPermissionRequest): Promise<ChildGateVerdict>;
}

/** The verdict an adapter uses when no gate is wired: every request is denied (fail closed). */
export const NO_GATE_VERDICT: ChildGateVerdict = {
  allow: false,
  by: "unanswerable",
  message: "keryx denied this request: no permission gate is wired for this child. Do not retry it.",
};

/** What an adapter needs to run a turn. */
export interface AdapterRunDeps {
  readonly spawn: ExternalSpawnPort;
  /** Every canonical event as it arrives. */
  readonly onEvent?: (event: ExternalEvent) => void;
  /** The live process, so `child_stop` can kill the turn. */
  readonly onSpawned?: (handle: ExternalRunHandle) => void;
  /** Present only for a gated adapter (lane 3A). */
  readonly permissions?: AdapterPermissionPort;
}

/** The adapter contract (§5.6): the tools of the channel never learn which vendor they talk to. */
export interface ChildAdapter {
  /** Registry id. */
  readonly agent: string;
  readonly tier: ChildTierName;
  /** Which derived report form this CLI takes (§5.7, D-23). */
  readonly schemaCli: ReportSchemaCli;
  /** A session id keryx assigns at start, for a CLI that accepts one; undefined when the CLI assigns its own. */
  assignSessionRef(): string | undefined;
  /** The argv of one turn: a launch when `sessionRef` is null, a resume otherwise. Pure. */
  argvFor(input: AdapterTurnInput): readonly string[];
  /** Run one turn: one process, start to end. Never throws for a failed run. */
  runTurn(input: AdapterTurnInput, deps: AdapterRunDeps): Promise<AdapterTurnResult>;
  /** The vendor command that continues the child's session by hand (`_keryx/child_resume_command`). */
  resumeCommand(sessionRef: string): readonly string[];
  /**
   * A line for the start result, read once at a managed start: a limit the
   * child runs under (codex read-only on a version not verified for writing,
   * AC40). Undefined when there is nothing to say.
   */
  startNote?(): Promise<string | undefined>;
}

/** What an adapter factory may be given (tests). */
export interface ChildAdapterOptions {
  /** The installed codex version (`codex --version`), for write admission. Default: the registry's own probe. */
  readonly codexVersion?: () => Promise<string | undefined>;
}

/** Why an agent cannot be a managed child, in words for the refusal `agent-not-resumable`. */
export function managedAdapterRefusal(agentId: string): string | undefined {
  const entry = getExternalAgent(agentId);
  if (entry === undefined) return `unknown external agent "${agentId}"`;
  if (!entry.resumable) return `${agentId} cannot resume a session, so it cannot be a managed child`;
  if (!(agentId in ADAPTER_FACTORIES)) return `${agentId} has no managed-child adapter`;
  return undefined;
}

/** The adapter of `agentId`, or undefined when it has none (see {@link managedAdapterRefusal}). */
export function childAdapterFor(agentId: string, options: ChildAdapterOptions = {}): ChildAdapter | undefined {
  if (managedAdapterRefusal(agentId) !== undefined) return undefined;
  return ADAPTER_FACTORIES[agentId]?.(options);
}

// ---------------------------------------------------------------------------
// The shared turn runner
// ---------------------------------------------------------------------------

interface LineStreamSpec {
  readonly agent: string;
  readonly schemaCli: ReportSchemaCli;
  readonly assignsSessionRef: boolean;
  launch(input: ExternalRunInput): readonly string[];
  resume(sessionRef: string, message: string, input: ExternalRunInput): readonly string[];
  /** Flags the channel adds after the codec's argv (agy's mode and schema, which its codec does not build). */
  extra?(input: AdapterTurnInput): readonly string[];
  /** Whether the codec's run input carries the inline schema itself. */
  readonly schemaInCodec: boolean;
  /** The interactive command that continues the session by hand. */
  byHand(sessionRef: string): readonly string[];
}

/** Seconds of agy's own `--print-timeout`: the turn limit, rounded up. */
function printTimeoutSeconds(timeoutMs: number): number {
  return Math.max(1, Math.ceil(timeoutMs / 1000));
}

function codecInput(spec: LineStreamSpec, input: AdapterTurnInput): ExternalRunInput {
  return {
    prompt: input.prompt,
    cwd: input.cwd,
    sandbox: spec.agent === "antigravity-cli" ? "read-only" : "worktree-write",
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.sessionRef === null && input.assignedSessionRef !== undefined ? { sessionId: input.assignedSessionRef } : {}),
    ...(spec.schemaInCodec ? { resultSchema: input.reportSchema } : {}),
    printTimeoutSeconds: printTimeoutSeconds(input.timeoutMs),
  };
}

function lineStreamAdapter(spec: LineStreamSpec): ChildAdapter {
  const codec = getExternalCodec(spec.agent) as ExternalAgentCodec;
  const argvFor = (input: AdapterTurnInput): readonly string[] => {
    const run = codecInput(spec, input);
    const base = input.sessionRef === null ? spec.launch(run) : spec.resume(input.sessionRef, input.prompt, run);
    return [...base, ...(spec.extra?.(input) ?? [])];
  };
  return {
    agent: spec.agent,
    tier: "restricted",
    schemaCli: spec.schemaCli,
    assignSessionRef: () => (spec.assignsSessionRef ? randomUUID() : undefined),
    argvFor,
    resumeCommand: (sessionRef) => spec.byHand(sessionRef),
    async runTurn(input, deps) {
      const events: ExternalEvent[] = [];
      const outcome = await superviseExternalRun(
        { argv: argvFor(input), cwd: input.cwd, env: input.env, prompt: input.prompt, timeoutMs: input.timeoutMs, stdin: "ignore" },
        {
          spawn: deps.spawn,
          codec,
          onEvent: (event) => {
            events.push(event);
            deps.onEvent?.(event);
          },
          ...(deps.onSpawned !== undefined ? { onSpawned: deps.onSpawned } : {}),
        },
      );
      return readTurn(codec, outcome, input);
    },
  };
}

/** The last result object on stdout: claude and grok print `{type:"result",…}`, agy `{event:"result",result:{…}}`. */
export function lastResultObject(stdout: string): Record<string, unknown> | undefined {
  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
    const obj = parsed as Record<string, unknown>;
    if (obj["type"] === "result") return obj;
    if (obj["event"] === "result" && typeof obj["result"] === "object" && obj["result"] !== null) return obj["result"] as Record<string, unknown>;
  }
  return undefined;
}

const BLOCKED_MARKER = /blocked on approval/i;

/**
 * Read one supervised run as a turn. Order: a timeout; a denial that ended the
 * turn (agy's `denied_actions`, grok's stop without `result`); a finished turn,
 * whose answer is the enforced `structured_output` when the CLI gave one (§5.7:
 * agy's prose can disagree with it) and the final text otherwise; anything else
 * is a failure, named by the codec, with the end of the process's stderr.
 */
export function readTurn(codec: ExternalAgentCodec, outcome: SupervisedOutcome, input: Pick<AdapterTurnInput, "sessionRef" | "assignedSessionRef">): AdapterTurnResult {
  const events = outcome.events;
  const result = lastResultObject(outcome.stdout);
  const structured = result?.["structured_output"];
  const structuredText = structured !== undefined && structured !== null ? JSON.stringify(structured) : undefined;
  const denials = Array.isArray(result?.["permission_denials"]) ? (result["permission_denials"] as unknown[]).length : 0;
  const deniedActions = Array.isArray(result?.["denied_actions"]) ? (result["denied_actions"] as unknown[]).length : 0;

  let sessionRef = input.sessionRef ?? null;
  let toolCalls = 0;
  let cost: number | null = null;
  const texts: string[] = [];
  let finished: string | undefined;
  for (const event of events) {
    if (event.kind === "child_started" && event.sessionRef !== undefined && event.sessionRef.length > 0) sessionRef = event.sessionRef;
    else if (event.kind === "tool_call") toolCalls += 1;
    else if (event.kind === "assistant_text") texts.push(event.text);
    else if (event.kind === "usage" && event.costUnits !== undefined) cost = (cost ?? 0) + event.costUnits;
    else if (event.kind === "child_finished") finished = event.text ?? "";
  }
  if (sessionRef === null && input.assignedSessionRef !== undefined) sessionRef = input.assignedSessionRef;
  const partial = texts.length > 0 ? texts.join("\n") : undefined;
  const { usage: tokens } = externalReceipt(events);
  const base = { sessionRef, toolCalls, costUsd: cost, ...(tokens === undefined ? {} : { tokens }) };

  if (outcome.timedOut) {
    return { ...base, permissionRequests: denials, permissionDenials: denials, end: { kind: "timeout", ...(partial !== undefined ? { partialText: partial } : {}) } };
  }
  const failure = codec.classifyFailure(outcome);
  if (failure !== null && BLOCKED_MARKER.test(failure)) {
    const blockedDenials = Math.max(1, denials, deniedActions);
    const text = structuredText ?? partial;
    return {
      ...base,
      permissionRequests: blockedDenials,
      permissionDenials: blockedDenials,
      end: { kind: "blocked", detail: failure, ...(text !== undefined ? { text } : {}) },
    };
  }
  if (failure === null && finished !== undefined) {
    return { ...base, permissionRequests: denials, permissionDenials: denials, end: { kind: "answer", text: structuredText ?? finished } };
  }
  // The vendor's own words for why it stopped are on stderr, and nowhere in the events (the first real runs: a
  // rejected flag exits 1 in a second with an empty transcript).
  const stderrTail = boundedStderrTail(outcome.stderr);
  return {
    ...base,
    permissionRequests: denials,
    permissionDenials: denials,
    end: {
      kind: "failed",
      failureClass: outcome.overflow ?? failure ?? "the turn ended without an answer",
      ...(partial !== undefined ? { partialText: partial } : {}),
      ...(stderrTail !== undefined ? { stderrTail } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// The gated adapters (lane 3A)
// ---------------------------------------------------------------------------

/** A spawn port whose processes hand every stdout line to `onLine` (with the process, to answer on stdin) before the supervisor reads it. */
function tappedSpawn(spawn: ExternalSpawnPort, onLine: (line: string, proc: SpawnedProcess) => void): ExternalSpawnPort {
  return {
    spawn(argv, opts) {
      const proc = spawn.spawn(argv, opts);
      async function* tap(): AsyncGenerator<string> {
        for await (const line of proc.stdout) {
          onLine(line, proc);
          yield line;
        }
      }
      return { stdout: tap(), stderr: proc.stderr, writeStdin: (text) => proc.writeStdin(text), kill: () => proc.kill(), exited: proc.exited };
    },
  };
}

/** Write to a process that may have gone: a closed pipe is not the turn's failure. */
function writeQuietly(proc: SpawnedProcess, text: string): void {
  try {
    proc.writeStdin(text);
  } catch {
    // the process ended; its answer has nowhere to go
  }
}

/** Ask the gate, and treat a gate that throws as a denial. */
async function decideSafely(permissions: AdapterPermissionPort | undefined, request: ChildPermissionRequest): Promise<ChildGateVerdict> {
  if (permissions === undefined) return NO_GATE_VERDICT;
  try {
    return await permissions.decide(request);
  } catch (cause) {
    return { allow: false, by: "unanswerable", message: `keryx denied this request: the gate failed (${cause instanceof Error ? cause.message : String(cause)}).` };
  }
}

/** `claude-cli`, gated on the streaming argv (D-19). */
function gatedClaudeAdapter(): ChildAdapter {
  const agent = "claude-cli";
  const codec = getExternalCodec(agent) as ExternalAgentCodec;
  const run = (input: AdapterTurnInput): ExternalRunInput => ({
    prompt: input.prompt,
    cwd: input.cwd,
    sandbox: "worktree-write",
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.sessionRef === null && input.assignedSessionRef !== undefined ? { sessionId: input.assignedSessionRef } : {}),
    resultSchema: input.reportSchema,
  });
  const argvFor = (input: AdapterTurnInput): readonly string[] => buildGatedClaudeArgv(run(input), input.sessionRef, input.asksForEdits);
  return {
    agent,
    tier: "gated",
    schemaCli: "claude",
    assignSessionRef: () => randomUUID(),
    argvFor,
    resumeCommand: (ref) => ["claude", "--resume", ref],
    async runTurn(input, deps) {
      let requests = 0;
      let denials = 0;
      const answered: Promise<void>[] = [];
      const spawn = tappedSpawn(deps.spawn, (line, proc) => {
        const request = parseClaudeControlRequest(line);
        if (request === undefined) return;
        if (request.subtype !== "can_use_tool") {
          writeQuietly(proc, claudeControlError(request));
          return;
        }
        requests += 1;
        answered.push(
          decideSafely(deps.permissions, claudeRequestOf(request)).then((verdict) => {
            if (!verdict.allow) denials += 1;
            writeQuietly(proc, claudePermissionResponse(request, verdict));
          }),
        );
      });
      const outcome = await superviseExternalRun(
        {
          argv: argvFor(input),
          cwd: input.cwd,
          env: input.env,
          prompt: input.prompt,
          timeoutMs: input.timeoutMs,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          stdin: "pipe",
          initialStdin: [encodeClaudeStdinMessage(input.prompt)],
        },
        {
          spawn,
          codec,
          ...(deps.onEvent !== undefined ? { onEvent: deps.onEvent } : {}),
          ...(deps.onSpawned !== undefined ? { onSpawned: deps.onSpawned } : {}),
        },
      );
      await Promise.allSettled(answered);
      const turn = readTurn(codec, outcome, input);
      return { ...turn, permissionRequests: requests, permissionDenials: denials };
    },
  };
}

/** The installed codex version, read with the registry's own `--version` probe. */
async function installedCodexVersion(): Promise<string | undefined> {
  const entry = getExternalAgent("codex-cli");
  if (entry === undefined) return undefined;
  const outcome = await createVersionProbe()(entry.binary, entry.detect);
  return outcome.binaryFound && outcome.detectOutput !== undefined ? parseAgentVersion(entry, outcome.detectOutput) : undefined;
}

/** How a codex child may touch its worktree, decided once per adapter (D-18, AC40). */
export interface CodexWriteMode {
  readonly sandbox: "workspace-write" | "read-only";
  readonly version: string | undefined;
  /** Set when the child is held read-only: why, for the start result. */
  readonly note?: string;
}

/**
 * codex versions admitted for a writing child over `codex app-server`, beside those of
 * `CODEC_WRITE_VERIFIED_VERSIONS` (which were measured on the codec's exec argv and also admit a non-child write
 * run; these do not).
 *
 * 0.169.0: admitted by the owner's decision D-28 on the measurement in
 * docs/requirements/keryx-external-child-channel/evidence/codex-oq14.md. Its `workspace-write` sandbox lets the
 * child write its worktree and also `$TMPDIR` and `/tmp`, which is wider than 0.164.0; the gate still decides
 * every command codex asks about.
 */
export const CODEX_CHILD_WRITE_ADMITTED_VERSIONS: readonly string[] = ["0.169.0"];

/**
 * Write admission for a codex child: `workspace-write` only on a version in `CODEC_WRITE_VERIFIED_VERSIONS` or in
 * `CODEX_CHILD_WRITE_ADMITTED_VERSIONS`. Pure.
 */
export function codexWriteMode(version: string | undefined): CodexWriteMode {
  if (version !== undefined && CODEX_CHILD_WRITE_ADMITTED_VERSIONS.includes(version)) return { sandbox: "workspace-write", version };
  const entry = getExternalAgent("codex-cli");
  const refusal = entry === undefined ? "codex-cli is not in the registry" : codecWriteVersionRefusal(entry, version);
  if (refusal === undefined) return { sandbox: "workspace-write", version };
  return {
    sandbox: "read-only",
    version,
    note:
      `read-only: codex ${version ?? "(version unreadable)"} is not among the versions whose sandbox was measured for writing ` +
      "(CODEC_WRITE_VERIFIED_VERSIONS, CODEX_CHILD_WRITE_ADMITTED_VERSIONS); the child can read and answer but cannot change its worktree",
  };
}

/** `codex-cli`, gated over `codex app-server` (D-18). */
function codexAdapter(options: ChildAdapterOptions): ChildAdapter {
  let mode: Promise<CodexWriteMode> | undefined;
  const writeMode = (): Promise<CodexWriteMode> => {
    mode ??= (options.codexVersion ?? installedCodexVersion)()
      .catch(() => undefined)
      .then(codexWriteMode);
    return mode;
  };
  return {
    agent: "codex-cli",
    tier: "gated",
    schemaCli: "codex",
    // codex assigns the thread id; it is read from `thread/start`.
    assignSessionRef: () => undefined,
    argvFor: () => [...CODEX_APP_SERVER_ARGV],
    resumeCommand: (ref) => ["codex", "resume", ref],
    startNote: async () => (await writeMode()).note,
    async runTurn(input, deps) {
      const { sandbox } = await writeMode();
      const result = await runCodexAppServerTurn(
        {
          cwd: input.cwd,
          prompt: input.prompt,
          threadId: input.sessionRef,
          outputSchema: input.reportSchema,
          timeoutMs: input.timeoutMs,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          env: input.env,
          sandbox,
          ...(input.model !== undefined ? { model: input.model } : {}),
        },
        {
          spawn: deps.spawn,
          ...(deps.onEvent !== undefined ? { onEvent: deps.onEvent } : {}),
          ...(deps.onSpawned !== undefined ? { onSpawned: deps.onSpawned } : {}),
          decide: (request) => decideSafely(deps.permissions, request),
        },
      );
      return {
        end: result.end,
        sessionRef: result.threadId,
        toolCalls: result.toolCalls,
        permissionRequests: result.permissionRequests,
        permissionDenials: result.permissionDenials,
        costUsd: null,
        ...(result.tokens === undefined ? {} : { tokens: result.tokens }),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// The adapters
// ---------------------------------------------------------------------------

const ADAPTER_FACTORIES: Readonly<Record<string, (options: ChildAdapterOptions) => ChildAdapter>> = {
  "claude-cli": () => gatedClaudeAdapter(),
  "codex-cli": (options) => codexAdapter(options),
  "antigravity-cli": () =>
    lineStreamAdapter({
      agent: "antigravity-cli",
      schemaCli: "agy",
      assignsSessionRef: false,
      schemaInCodec: false,
      launch: buildAntigravityArgv,
      resume: buildAntigravityResumeArgv,
      byHand: (ref) => ["agy", "--conversation", ref],
      // D-20: without `--mode accept-edits` agy runs commands unasked. Its
      // codec builds neither this flag nor `--json-schema` (§5.6, §5.7).
      extra: (input) => ["--mode", "accept-edits", "--json-schema", input.reportSchema],
    }),
  "grok-build": () =>
    lineStreamAdapter({
      agent: "grok-build",
      schemaCli: "grok",
      assignsSessionRef: true,
      schemaInCodec: true,
      launch: buildGrokBuildArgv,
      resume: buildGrokBuildResumeArgv,
      byHand: (ref) => ["grok", "-r", ref],
    }),
};

/** Agents that have a managed-child adapter. */
export const MANAGED_CHILD_AGENTS: readonly string[] = Object.keys(ADAPTER_FACTORIES);
