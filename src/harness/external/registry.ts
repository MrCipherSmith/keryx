// External agent registry (flow 176, T6).
//
// Metadata only. Which CLIs exist, how to detect them, what they can do — the
// facts that are genuinely DATA and belong in one reviewable table, by the same
// argument `keryx-provider-auth` D-03 makes for authentication methods. Argv,
// parsing and failure classification live in `./codec/<agent>.ts`, because the
// two CLIs differ structurally rather than parametrically (package D-06).
//
// Nothing here spawns anything or reads a credential. keryx never opens a vendor
// token store — not even to answer "is the operator logged in?" — so availability
// has three states, and the third (`not-probed`) must be reported as itself: a
// green tick meaning "nobody asked" costs the operator a dispatch that cannot run
// (package security-policy §1).
//
// Pure and deterministic throughout: version text is INJECTED by the caller, this
// module only parses and compares it.
import type { ExternalAgentEntry, ExternalSandbox } from "./types";

/**
 * The shipped agents.
 *
 * `sandboxModes` records what each CLI can do, NOT what keryx has implemented.
 * Both support a writable sandbox natively, so both declare it; the read-only
 * release gate is a separate runtime refusal, which keeps "this agent cannot do
 * that" and "keryx does not do that yet" distinguishable (specification §4).
 */
export const EXTERNAL_AGENTS: readonly ExternalAgentEntry[] = [
  {
    id: "codex-cli",
    label: "Codex",
    binary: "codex",
    detect: ["--version"],
    // Write admission must never mistake a version prefix for a measured release.
    versionPattern:
      "^codex-cli (\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)[ \\t\\r\\n]*$(?![\\s\\S])",
    knownGoodRange: { min: "0.147.0" },
    // `codex [OPTIONS] [PROMPT]` starts the TUI on a prompt; `--` keeps a task that begins with a dash a prompt.
    interactiveArgs: ["--"],
    // codex 0.147 `-c notify=[...]` (ConfigToml.notify): the program gets one JSON argv
    // `{type:"agent-turn-complete","thread-id","turn-id",cwd,"input-messages","last-assistant-message"}`.
    turnHook: "codex-notify",
    sandboxModes: ["read-only", "worktree-write"],
    // No documented mid-run input channel; operator messages go through resume.
    streamingInput: false,
    resumable: true,
    reportsCost: false,
    budgetFlag: false,
    notes:
      "Resume requires NOT passing `--ephemeral`: an ephemeral thread fails resume with " +
      "`no rollout found for thread id … (code -32600)`. `codex exec resume` also takes a " +
      "narrower flag set than `codex exec` — no `-s`, no `-C` — so a read-only resume inherits " +
      "its sandbox, a write run re-asserts its confinement as `-c` overrides, and it must be " +
      "spawned with cwd already set to the worktree. Write mode needs codex 0.159.2 up to, but not including, 0.160.0, or exactly 0.164.0.",
  },
  {
    id: "claude-cli",
    label: "Claude",
    binary: "claude",
    detect: ["--version"],
    versionPattern: "(\\d+\\.\\d+\\.\\d+)",
    knownGoodRange: { min: "2.1.220" },
    // `claude [prompt]` starts an interactive session on a prompt; `--` ends the options.
    interactiveArgs: ["--"],
    // claude 2.1.281 `--settings <json>` with a `Stop` hook: JSON on stdin with `session_id`,
    // `transcript_path`, `hook_event_name`, `stop_hook_active` and (optional) `last_assistant_message`.
    turnHook: "claude-stop",
    sandboxModes: ["read-only", "worktree-write"],
    streamingInput: true,
    resumable: true,
    reportsCost: true,
    budgetFlag: true,
    notes:
      "Accepts a keryx-assigned `--session-id`, a native `--max-budget-usd` ceiling, and " +
      "streaming input. `--tools` is a genuine allow-list over the built-in roster (unlike " +
      "`--allowed-tools`, which is a permission rule and does not restrict it).",
  },
  {
    // Flow 357: Google's Antigravity CLI, driven headlessly through its own
    // documented `-p --output-format stream-json` mode. keryx never touches a
    // Google credential (README, `keryx-antigravity-agent`) — the subscription
    // is reached only by running the operator's own logged-in `agy` binary.
    id: "antigravity-cli",
    label: "Antigravity",
    binary: "agy",
    detect: ["--version"],
    // `agy --version` prints a bare `1.2.12`, no prefix — verified on 1.2.12.
    versionPattern: "(\\d+\\.\\d+\\.\\d+)",
    knownGoodRange: { min: "1.2.12" },
    // `agy -i <prompt>` (`--prompt-interactive`): run an initial prompt interactively and continue the session.
    interactiveArgs: ["-i"],
    // agy 1.4.2 `--help` lists no hook, notify or settings flag: nothing to inject, exit-only status.
    turnHook: "none",
    sandboxModes: ["read-only", "worktree-write"],
    // `agy --help` documents `--input-format stream-json` for print mode, the
    // same shape claude's steerable run uses. Declared true because the CLI
    // itself supports it (this field records CLI capability, not what this
    // release's codec implements — see the module doc above); the codec does
    // not implement `buildStreamingArgv`/`encodeStdinMessage` yet because the
    // NDJSON message shape that mode expects is unverified against a real run.
    streamingInput: true,
    // Resume handle is READ off `init.conversation_id`, never assigned by
    // keryx — same shape as codex's `thread_id`.
    resumable: true,
    reportsCost: false,
    budgetFlag: false,
    notes:
      "Headless print mode, official binary only; keryx never reads a Google credential. " +
      "A tool call the operator cannot approve in a headless run leaves the turn `WAITING`, " +
      "not a crash — classified as blocked-on-approval, not a failure of the CLI.",
  },
  {
    // Lane 1D of keryx-external-child-channel: xAI's Grok Build CLI, driven
    // headlessly through `grok -p --output-format stream-json`, one process
    // per turn. Every flag below was settled on grok 1.0.104 by recorded runs
    // (`fixtures/external/live/grok-build/2026-12-07/`, evidence in
    // docs/requirements/keryx-external-child-channel/evidence/grok-build.md);
    // xAI's documents disagree with each other and were not trusted.
    id: "grok-build",
    label: "Grok Build",
    binary: "grok",
    detect: ["--version"],
    // `grok --version` prints `grok 1.0.104 (c886b8920efa)` — measured on 1.0.104.
    versionPattern: "^grok (\\d+\\.\\d+\\.\\d+)",
    knownGoodRange: { min: "1.0.104" },
    // No `interactiveArgs`: `grok [PROMPT]` starts the TUI on a prompt per
    // `--help`, but no interactive run was recorded, so `/delegate` in a
    // terminal refuses it rather than trusting an unverified shape.
    // grok has Stop and PreToolUse hooks, but keryx has no injector for them
    // yet (`turnHook` knows only claude's and codex's): exit-only status.
    turnHook: "none",
    // read-only: the default mode cannot get an edit approved headless, so an
    // edit ends the turn unapplied (recorded). worktree-write: `--allow Edit`
    // let an edit land (recorded). Both are CLI capabilities; keryx's own
    // release gate still refuses worktree-write for this agent.
    sandboxModes: ["read-only", "worktree-write"],
    // Print mode has no stdin input format (`--help` lists none); messages go through resume.
    streamingInput: false,
    // Recorded: a second `-p … -r <id>` turn answered from the first turn's context.
    resumable: true,
    // No recorded stream-json `result` carries a price (tokens only).
    reportsCost: false,
    // `--help` has no budget flag; the embedded docs say grok has no budget feature.
    budgetFlag: false,
    notes:
      "Headless print mode. keryx may assign the session id with `-s <uuid>` (new sessions only); " +
      "`-r <id>` resumes. A tool call that needs an approval the headless run cannot get ends the turn " +
      "with no result line and EXIT 0; the action is named on stderr and classified as blocked-on-approval. " +
      "A request path exists over ACP (`grok agent stdio`, session/request_permission) but this entry " +
      "drives the line stream only.",
  },
  {
    // Flow 292: keryx as an ACP CLIENT. No codec — the wire is two-way JSON-RPC,
    // driven by `superviseAcpRun`. `worktree-write` here means what it says: the
    // agent's writes that reach keryx over `fs/write_text_file` land in the
    // disposable worktree only, and leave as a never-applied patch artifact.
    id: "gemini-acp",
    label: "Gemini (ACP)",
    binary: "gemini",
    detect: ["--version"],
    versionPattern: "(\\d+\\.\\d+\\.\\d+)",
    knownGoodRange: { min: "0.1.0" },
    sandboxModes: ["read-only", "worktree-write"],
    streamingInput: false,
    resumable: false,
    // ACP carries an optional `usage_update.cost`; whether this agent sends it
    // is unverified, so the registry does not promise it. A reported figure is
    // still recorded when it arrives.
    reportsCost: false,
    budgetFlag: false,
    transport: "acp",
    acpArgs: ["--experimental-acp"],
    notes:
      "Driven over the Agent Client Protocol (keryx is the client). The agent's own internal " +
      "tools never reach ACP and are contained only by the disposable worktree.",
  },
];

/** The wire an entry speaks; absent means the one-way line stream. */
export function transportOf(entry: ExternalAgentEntry): "line-stream" | "acp" {
  return entry.transport ?? "line-stream";
}

/** Look up an entry by dispatch id. Undefined for an unknown agent — callers fail closed. */
export function getExternalAgent(id: string): ExternalAgentEntry | undefined {
  return EXTERNAL_AGENTS.find((entry) => entry.id === id);
}

/**
 * Short names an operator types, mapped to the registry id (flow 373, AC3).
 * Keyed lowercase; `antigravity` is the product name and `agy` its binary; `grok` is Grok Build's binary.
 */
const EXTERNAL_AGENT_ALIASES: Readonly<Record<string, string>> = {
  claude: "claude-cli",
  codex: "codex-cli",
  agy: "antigravity-cli",
  antigravity: "antigravity-cli",
  grok: "grok-build",
};

/**
 * Resolve a short name to its registry id; anything else comes back unchanged.
 *
 * This is deliberately NOT applied inside {@link getExternalAgent}: the per-agent
 * config (`agentConfig`), the recorded consent and the vendor gates all key on the
 * string the caller holds, so an alias that reached them un-resolved would read
 * the default ("enabled") instead of the operator's `agents["claude-cli"].enabled
 * = false`. Every entry point resolves ONCE, before any lookup, and passes the
 * canonical id downstream. Pure; an unknown name is passed through so the
 * caller's own "unknown agent" refusal still names what was typed.
 */
export function canonicalExternalAgentId(input: string): string {
  const key = input.trim().toLowerCase();
  return Object.hasOwn(EXTERNAL_AGENT_ALIASES, key) ? (EXTERNAL_AGENT_ALIASES[key] as string) : input;
}

/**
 * The argv that runs `entry`'s vendor CLI interactively on `task`: `[binary, ...hookArgs, ...interactiveArgs, task]`.
 * The task is one element (never shell-interpolated). Undefined when the agent has no interactive
 * form, which `/delegate` in a terminal answers as a refusal. Pure.
 */
export function interactiveArgvFor(entry: ExternalAgentEntry, task: string, hookArgs: readonly string[] = []): string[] | undefined {
  if (entry.interactiveArgs === undefined) return undefined;
  // The hook flags are options, so they go before `interactiveArgs` (which may end the options with `--`).
  return [entry.binary, ...hookArgs, ...entry.interactiveArgs, task];
}

/** Every registered agent id, in registry order. */
export function externalAgentIds(): string[] {
  return EXTERNAL_AGENTS.map((entry) => entry.id);
}

/** Whether this agent's own CLI supports the requested sandbox level. Pure. */
export function supportsSandbox(entry: ExternalAgentEntry, sandbox: ExternalSandbox): boolean {
  return entry.sandboxModes.includes(sandbox);
}

/**
 * Extract a version from `detect` output using the entry's pattern. Undefined
 * when the output does not match — which is a warning, never a failure: a CLI
 * that renames its version banner must not become unusable.
 */
export function parseAgentVersion(entry: ExternalAgentEntry, detectOutput: string): string | undefined {
  const match = new RegExp(entry.versionPattern).exec(detectOutput);
  return match?.[1];
}

/**
 * Compare two dotted numeric versions. Returns <0, 0 or >0. Missing components
 * count as 0, and any non-numeric component compares as 0 rather than throwing —
 * a pre-release suffix must not crash a version check.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v.split(".").map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** How a detected version relates to the range this agent's fixtures were recorded against. */
export type VersionVerdict =
  | { readonly state: "in-range" }
  | { readonly state: "below-min"; readonly min: string }
  | { readonly state: "above-max"; readonly max: string }
  | { readonly state: "unknown" };

/**
 * Judge a detected version against the entry's known-good range.
 *
 * Deliberately advisory: every out-of-range verdict is a RECORDED WARNING on the
 * run, never a refusal. Neither CLI publishes a stable event schema, so pinning
 * an upper bound and hard-failing above it would break the feature on the
 * vendor's next release — the failure mode the parse-skip counter exists to
 * surface instead.
 */
export function judgeVersion(entry: ExternalAgentEntry, version: string | undefined): VersionVerdict {
  if (version === undefined) return { state: "unknown" };
  if (compareVersions(version, entry.knownGoodRange.min) < 0) {
    return { state: "below-min", min: entry.knownGoodRange.min };
  }
  const max = entry.knownGoodRange.max;
  if (max !== undefined && compareVersions(version, max) > 0) {
    return { state: "above-max", max };
  }
  return { state: "in-range" };
}

/**
 * Availability as keryx is allowed to know it.
 *
 * `not-probed` is a first-class state, not a placeholder. There is no cheap
 * liveness probe for the subscription path: `--version` proves a binary and
 * nothing about a login, and any real probe spends the operator's own quota.
 */
export type AgentAvailability =
  | { readonly state: "available"; readonly version?: string; readonly verdict: VersionVerdict }
  | { readonly state: "binary-missing" }
  | { readonly state: "not-probed" };

/** Detection result the caller supplies; keeps this module free of process spawning. */
export interface DetectionOutcome {
  readonly binaryFound: boolean;
  /** Combined stdout/stderr of the `detect` argv, when it ran. */
  readonly detectOutput?: string;
}

/**
 * Fold a detection outcome into an availability state. Note what this can NEVER
 * report: "logged in". A found binary with a parsed version is `available` in the
 * sense of *runnable*, and whether the operator's subscription answers is only
 * discovered by running (package security-policy §1).
 */
export function resolveAvailability(
  entry: ExternalAgentEntry,
  outcome: DetectionOutcome | undefined,
): AgentAvailability {
  if (outcome === undefined) return { state: "not-probed" };
  if (!outcome.binaryFound) return { state: "binary-missing" };
  const version = outcome.detectOutput === undefined ? undefined : parseAgentVersion(entry, outcome.detectOutput);
  const verdict = judgeVersion(entry, version);
  return version === undefined ? { state: "available", verdict } : { state: "available", version, verdict };
}
