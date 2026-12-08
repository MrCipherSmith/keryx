// The adapter contract of the external child channel (keryx-external-child-channel
// specification §5.6, D-14) and the three adapters of lane 2A: `claude-cli`,
// `antigravity-cli` and `grok-build`, each as a `restricted` child.
//
// An adapter turns "run one turn of this child on this prompt" into one vendor
// process, through `superviseExternalRun`, and reads what came back as one
// `AdapterTurnEnd`: an answer, a turn ended by a denied action, a failure, or a
// timeout. The channel (`child-channel.ts`) knows nothing else about a vendor.
//
// Lane 2A ships no `gated` adapter. The gate (lane 3A) adds the permission path
// (`AdapterPermissionPort` below is its seam) and moves `claude-cli` onto the
// streaming argv; `codex-cli` needs a new adapter over `codex app-server` and is
// refused here with a reason until then.
//
// What each adapter does to stay `restricted` (§2.4, AC19):
//   claude   the write roster (Read, Grep, Glob, Edit, Write) with
//            `--permission-mode acceptEdits --permission-prompts none`: no Bash,
//            and any other question is refused by the CLI itself.
//   agy      `--mode accept-edits` (D-20): edits run, every command is denied
//            and ends the turn with `denied_actions`.
//   grok     `--allow Edit --allow Write` only (D-21): anything else stops the
//            turn with exit 0 and no `result` line.
// None of them passes a flag that skips or auto-approves permissions.

import { randomUUID } from "node:crypto";
import { buildAntigravityArgv, buildAntigravityResumeArgv } from "../harness/external/codec/antigravity-cli";
import { buildClaudeArgv, buildClaudeResumeArgv } from "../harness/external/codec/claude-cli";
import { buildGrokBuildArgv, buildGrokBuildResumeArgv } from "../harness/external/codec/grok-build";
import { getExternalCodec } from "../harness/external/codec/index";
import type { ReportSchemaCli } from "../harness/external/child/report-forms";
import { getExternalAgent } from "../harness/external/registry";
import {
  superviseExternalRun,
  type ExternalRunHandle,
  type ExternalSpawnPort,
  type SupervisedOutcome,
} from "../harness/external/supervise";
import type { ExternalAgentCodec, ExternalEvent, ExternalRunInput } from "../harness/external/types";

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
  readonly model?: string;
  readonly env: Record<string, string>;
}

/** How a turn ended, as the adapter reads it. The channel maps it onto an envelope kind (§6.1). */
export type AdapterTurnEnd =
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "blocked"; readonly detail: string; readonly text?: string }
  | { readonly kind: "failed"; readonly failureClass: string; readonly partialText?: string }
  | { readonly kind: "timeout"; readonly partialText?: string };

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
}

/**
 * The seam of the gate (lane 3A): a `gated` adapter hands each permission
 * request here and waits for the answer. No adapter of lane 2A has one.
 */
export interface AdapterPermissionPort {
  decide(request: { readonly tool: string; readonly input: unknown }): Promise<"allow" | "deny">;
}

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
}

/** Why an agent cannot be a managed child, in words for the refusal `agent-not-resumable`. */
export function managedAdapterRefusal(agentId: string): string | undefined {
  const entry = getExternalAgent(agentId);
  if (entry === undefined) return `unknown external agent "${agentId}"`;
  if (!entry.resumable) return `${agentId} cannot resume a session, so it cannot be a managed child`;
  if (agentId === "codex-cli") {
    return "codex-cli as a managed child needs the gated adapter over `codex app-server`, which is not built yet (lane 3A); start claude-cli, antigravity-cli or grok-build instead";
  }
  if (!(agentId in ADAPTER_FACTORIES)) return `${agentId} has no managed-child adapter`;
  return undefined;
}

/** The adapter of `agentId`, or undefined when it has none (see {@link managedAdapterRefusal}). */
export function childAdapterFor(agentId: string): ChildAdapter | undefined {
  if (managedAdapterRefusal(agentId) !== undefined) return undefined;
  return ADAPTER_FACTORIES[agentId]?.();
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
 * is a failure, named by the codec.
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
  const base = { sessionRef, toolCalls, costUsd: cost };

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
  return {
    ...base,
    permissionRequests: denials,
    permissionDenials: denials,
    end: { kind: "failed", failureClass: outcome.overflow ?? failure ?? "the turn ended without an answer", ...(partial !== undefined ? { partialText: partial } : {}) },
  };
}

// ---------------------------------------------------------------------------
// The three restricted adapters
// ---------------------------------------------------------------------------

const ADAPTER_FACTORIES: Readonly<Record<string, () => ChildAdapter>> = {
  "claude-cli": () =>
    lineStreamAdapter({
      agent: "claude-cli",
      schemaCli: "claude",
      assignsSessionRef: true,
      schemaInCodec: true,
      launch: buildClaudeArgv,
      resume: buildClaudeResumeArgv,
      byHand: (ref) => ["claude", "--resume", ref],
    }),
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

/** Agents that have a managed-child adapter in this lane. */
export const MANAGED_CHILD_AGENTS: readonly string[] = Object.keys(ADAPTER_FACTORIES);
