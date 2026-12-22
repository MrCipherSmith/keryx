// The external child runtime (flow 176, T14).
// Package: docs/requirements/keryx-external-agent-runtime §7.1.
//
// This is the one module that puts the whole subsystem together: gate, validate,
// resolve, isolate, assemble, supervise, classify, clean up. Everything it
// composes is pure except the two injected ports (process spawn, git worktree),
// so a complete run is exercisable offline with no CLI and no real subprocess.
//
// What it deliberately does NOT do:
//
//   - It does not authorise. Admission, the budget ledger and the depth/child
//     caps belong to `spawnChild`, which runs BEFORE this and is unchanged.
//     There is no second spawn path, second ledger or second event stream —
//     that is the substance of the package's AC17.
//   - It does not decide policy. Whether an external child may be spawned at all
//     is the policy engine's ruling, taken by the caller.
//   - It does not fall back. Every failure returns a named status and stops
//     (decisions.md D-07). A runtime that silently substitutes another agent or
//     the parent's own model corrupts the parent's account of what happened, and
//     in keryx the parent owns completion.
//
// The worktree is removed on EVERY terminal path, including thrown errors. A
// leaked worktree is a leaked escape hatch: containment (D-08) rests on that
// directory being disposable, not on the tool roster being complete.
import type { NormalizedUsage } from "../provider/types";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadSchema, normalizeContractName, validateJson } from "../../gdskills/contracts";
import type { WorktreePort } from "../child/worktree";
import { worktreeAgentBlock } from "../../worktree/agent-lines";
import { codecWriteVersionRefusal, validateRuntimeBlock, type RuntimeBlock } from "./dispatch";
import { dropOptionalNulls, toStrictOutputSchema } from "./strict-schema";
import { buildExternalChildEnv, canNestExternalChild } from "./env";
import { buildExternalPrompt } from "./prompt";
import { resolveAvailability, transportOf, type DetectionOutcome } from "./registry";
import { persistAcpRun, runAcpInWorktree, type AcpChildOptions, type AcpRunRecord } from "./acp-run";
import {
  CODEX_TERMINAL_SETTLE_MS,
  superviseExternalRun,
  type ExternalRunHandle,
  type ExternalSpawnPort,
} from "./supervise";
import type { SupervisionConfig, SupervisionTrigger } from "./supervision";
import { getExternalCodec } from "./codec";
import type { ExternalAgentEntry, ExternalEvent } from "./types";

/**
 * Fraction of `maxCostUnits`/`timeoutMs` that counts as a §7.6 `budget_threshold`
 * crossing. Hardcoded rather than caller-configurable (AC12's scope is the
 * trigger mechanism itself, not a tuning surface for it — see the note on
 * {@link RunExternalChildDeps.onSupervisionTrigger}).
 */
const DEFAULT_BUDGET_THRESHOLD_FRACTION = 0.8;

/**
 * Milliseconds of silence that counts as a §7.6 `no_progress` trigger.
 * Hardcoded, same reasoning as {@link DEFAULT_BUDGET_THRESHOLD_FRACTION}. Thirty
 * seconds reads as a reasonable "the child has gone quiet" window for a single
 * CLI agent turn — long enough that normal thinking/tool-call gaps do not fire
 * it, short enough that a genuinely stuck child is flagged well before the
 * run's overall `timeoutMs` ceiling.
 */
const DEFAULT_NO_PROGRESS_INTERVAL_MS = 30_000;

/**
 * The completion vocabulary, restated locally.
 *
 * Deliberately NOT imported from `spawn-subagent-tool.ts`: that module pulls in
 * the whole interactive agent loop, and this runtime must stay importable by
 * anything that only wants to run an external child. The values are identical,
 * so the tool adapts one to the other with no mapping table.
 */
export type ExternalCompletionStatus =
  | "Completed"
  | "BudgetExhausted"
  | "Timeout"
  | "Denied"
  | "Error"
  | "NoProgress";

/** What one external child run produced. Structurally a `StructuredSubagentResult`. */
export interface ExternalChildOutcome {
  readonly usage?: NormalizedUsage;
  readonly status: ExternalCompletionStatus;
  readonly output: string;
  readonly isError: boolean;
  /** Best-effort partial output, present only when `status !== "Completed"`. */
  readonly partial?: string;
  /** The agent's own resume handle, once it announced one. Absent means no resume is possible. */
  readonly sessionRef?: string;
  /** The exact argv, so the modal can show it and the operator can reproduce the run by hand (§8.2). */
  readonly argv?: readonly string[];
  /**
   * The disposable worktree the run happened in.
   *
   * Reported because the operator surface shows it (§8.2 Meta) and because a
   * detach — continuing the session by hand — needs the directory the agent
   * actually saw, not the parent's cwd. It is already deleted by the time this
   * is read: the value is for the record, not for opening.
   */
  readonly worktreePath?: string;
  /** Lines the codec did not recognise — the version-drift signal (§6.2). */
  readonly skippedLines?: number;
  /** Reported cost, where the CLI reports one. Absent means missing, never zero. */
  readonly costUnits?: number;
  /**
   * An ACP run's durable record (flow 292): decisions, fs requests, usage/cost,
   * the context offer, the mode clamp, the patch artifact and the keryx session
   * it was persisted as. Present only for a `transport: "acp"` agent.
   */
  readonly acp?: AcpRunRecord;
}

/** One external child run. */
export interface RunExternalChildInput {
  /** The dispatch's `runtime` block. Validated here, fail-closed. */
  readonly runtime: RuntimeBlock;
  /** The dispatch's `allowed_actions`, checked for consistency with the sandbox. */
  readonly allowedActions: readonly string[];
  readonly taskTitle: string;
  readonly taskDescription: string;
  readonly acceptanceCriteria: readonly string[];
  /** The operator's uncommitted diff; a detached worktree checks out HEAD without it. */
  readonly workingDiff?: string;
  /** Stable id for this run's disposable worktree. */
  readonly worktreeId: string;
  /** Assigned by keryx where the CLI accepts one. codex ignores it and reports its own. */
  readonly sessionId?: string;
  readonly maxPromptBytes: number;
  readonly timeoutMs: number;
  /** The parent process environment, stripped before it reaches the child (§7.4). */
  readonly parentEnv: Readonly<Record<string, string | undefined>>;
  /** This child's nesting depth, written to the marker keryx honours on entry. */
  readonly depth: number;
  /**
   * The operator's project root (flow 292). An ACP run offers keryx's MCP server
   * for it and persists its record as a session of it. Line-stream runs ignore it.
   */
  readonly projectRoot?: string;
  /**
   * Launch a STEERABLE run, so operator messages can reach the child mid-flight.
   *
   * Honoured only when the resolved codec has a streaming shape — codex has no
   * mid-run input channel and its messages travel by resume regardless. Asking
   * for it there is not an error; it simply yields the one-shot shape.
   *
   * This is a SPAWN-TIME decision and cannot be revisited: the flag that accepts
   * a later message also forbids the positional prompt that starts a one-shot
   * run, so there is no conversion afterwards (§5.2).
   */
  readonly steerable?: boolean;
}

/** The impure seams and gates. */
export interface RunExternalChildDeps {
  readonly spawn: ExternalSpawnPort;
  readonly worktree: WorktreePort;
  /**
   * The opt-in capability gate plus the transport/CI hard disable, resolved by
   * the caller. Refusal is always a NAMED reason: a silent no-op would leave the
   * operator believing an external agent ran (security-policy §5).
   */
  readonly capability: () => { readonly enabled: boolean; readonly reason?: string };
  /** Version probe. Omitted means "not probed", which is a first-class state, never an assumption. */
  readonly detect?: (binary: string, argv: readonly string[]) => Promise<DetectionOutcome>;
  /** Ceiling on external nesting, checked against the inherited depth marker. */
  readonly maxExternalDepth: number;
  readonly onEvent?: (event: ExternalEvent) => void;
  readonly onSpawned?: (handle: ExternalRunHandle) => void;
  /**
   * Set only by `runExternalWriteChild`, which captures the worktree diff before removing it.
   * Without it a line-stream agent's `worktree-write` is refused: the model-initiated path
   * would run a write child whose edits nobody keeps.
   */
  readonly ownsWriteCapture?: boolean;
  /** Recorded, not thrown: an out-of-range CLI version is a warning (registry `judgeVersion`). */
  readonly onWarning?: (warning: string) => void;
  /**
   * §7.6 supervision triggers (AC12), forwarded from `superviseExternalRun`
   * unchanged. This is the wire-out ONLY: nothing in this module reacts to a
   * fired trigger by injecting a message, killing the child, or escalating —
   * per §7.6 that reaction is the PARENT's decision, and there is no existing
   * consumer plumbing for it. A caller that wants a reaction implements it in
   * this callback; this runtime just delivers the trigger.
   */
  readonly onSupervisionTrigger?: (trigger: SupervisionTrigger) => void;
  /** ACP-only wiring (flow 292): approver, unattended, requested mode, test seams. Ignored for a line-stream agent. */
  readonly acp?: AcpChildOptions;
}

/**
 * Causes that mean "the run was refused before or by the vendor", not "the run
 * went wrong".
 *
 * A known weakness, stated rather than hidden: the codec port returns a free
 * STRING cause, so mapping it onto §7.7's status vocabulary means matching text.
 * The right fix is for `classifyFailure` to return `{code, message}`, which is a
 * port change and therefore a later task. Until then the markers below are
 * matched only when the run already failed, so a false positive costs a
 * mislabelled status and never a wrong verdict on a healthy run.
 */
const DENIED_CAUSE_MARKERS: readonly RegExp[] = [
  /credential/i,
  /authenticat/i,
  /\bauth\b/i,
  /not logged/i,
  /usage or rate limit/i,
  /usage limit/i,
  /rate limit/i,
  /quota/i,
  // Flow 357: antigravity-cli's `WAITING` status and its auto-denied tools — a
  // permission decision the headless run cannot supply. That is "refused
  // pending approval", the same class this list already names, not a crash.
  // Matched on the exact parenthesised tag the antigravity codec writes, not
  // on loose wording, so a codex or claude error that merely mentions waiting
  // for approval stays `Error`.
  /\(blocked on approval\)/,
];

/** A refusal that happened before any process existed. */
function refuse(status: ExternalCompletionStatus, output: string): ExternalChildOutcome {
  return { status, output, isError: true };
}

/** The `subagent-result` schema, loaded once and staged to a temp file for the codec's `--output-schema`/`--json-schema` flag. */
interface ResultSchemaPrep {
  readonly schema: Awaited<ReturnType<typeof loadSchema>>;
  readonly schemaText: string;
  readonly schemaPath: string;
  readonly schemaDir: string;
}

/** The staged file name of the strict copy handed to codex. */
const STRICT_SCHEMA_FILE = "subagent-result.strict.schema.json";

/**
 * Load `subagent-result` and stage it to a fresh temp dir (mirrors
 * `tls-ca.ts`'s `createRunCa` idiom: `mkdtemp` then `writeFile`, caller disposes
 * later).
 *
 * Fail-closed: a load or write failure here is a SETUP failure, not something to
 * silently skip — skipping it would let the run proceed unguarded, which is
 * exactly the silent downgrade AC13 names, just moved one step earlier.
 */
async function prepareResultSchema(): Promise<
  ({ readonly ok: true } & ResultSchemaPrep) | { readonly ok: false; readonly reason: string }
> {
  let schemaDir: string | undefined;
  try {
    const schema = await loadSchema("subagent-result");
    const schemaText = JSON.stringify(schema, null, 2);
    schemaDir = await mkdtemp(path.join(tmpdir(), "keryx-external-result-schema-"));
    const schemaPath = path.join(schemaDir, "subagent-result.schema.json");
    await writeFile(schemaPath, schemaText, "utf8");
    return { ok: true, schema, schemaText, schemaPath, schemaDir };
  } catch (error) {
    if (schemaDir !== undefined) {
      await rm(schemaDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `failed to prepare the required result schema for validation: ${message}` };
  }
}

/**
 * The inline, self-contained form of the result schema — for a CLI whose flag
 * takes the document as a VALUE. Bundling and dialect-stripping belong HERE
 * rather than in a codec, because they read sibling files and a codec is pure.
 *
 * Measured on `claude` 2.1.278, in three layers: a PATH is refused
 * (`--json-schema is not valid JSON`), the root `$schema` declaration fails
 * because that validator has no dialect registry ("no schema with key or ref
 * …draft/2020-12/schema"), and once both are fixed a sibling `$ref` still fails
 * ("can't resolve reference review-finding.schema.json") because an inline
 * document has no directory to resolve against.
 */
async function prepareInlineSchema(schema: Awaited<ReturnType<typeof loadSchema>>): Promise<string> {
  /**
   * Keys naming a dialect or a document identity. Dropped at EVERY level, not
   * just the root: an inlined sibling brings its own `$id`, which re-bases
   * fragment refs for the validator, and after bundling nothing outside this
   * document is referenced.
   */
  const DROPPED_KEYS = new Set(["$schema", "$id"]);
  const inlined = new Set<string>();

  async function bundle(node: unknown): Promise<unknown> {
    if (Array.isArray(node)) {
      const items: unknown[] = [];
      for (const item of node) items.push(await bundle(item));
      return items;
    }
    if (typeof node !== "object" || node === null) return node;
    const source = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
      if (key === "$ref" || DROPPED_KEYS.has(key)) continue;
      out[key] = await bundle(value);
    }
    const ref = source.$ref;
    if (typeof ref !== "string") return out;
    const sibling =
      !ref.startsWith("#") && !ref.includes("/") && !ref.includes("..") && !inlined.has(ref)
        ? normalizeContractName(ref.replace(/\.schema\.json$/, ""))
        : undefined;
    if (sibling === undefined) {
      out.$ref = ref;
      return out;
    }
    inlined.add(ref);
    try {
      const target = (await bundle(await loadSchema(sibling))) as Record<string, unknown>;
      return { ...target, ...out };
    } catch {
      // Unknown sibling: hand the ref over unchanged so the CLI names it, rather
      // than shipping a document with a hole where a definition used to be.
      inlined.delete(ref);
      out.$ref = ref;
      return out;
    }
  }

  return JSON.stringify(await bundle(schema));
}

/**
 * Override a `"Completed"` outcome with a named `"Error"` when its output fails
 * `subagent-result` validation (AC13): structural fields survive, the original
 * text moves to `partial` rather than being lost, and the status can never read
 * as a silent success.
 */
function structuredResultError(reason: string, built: ExternalChildOutcome): ExternalChildOutcome {
  // Spread whatever `buildOutcome` already attached (argv, worktreePath,
  // skippedLines, sessionRef, costUnits, ...) instead of re-listing each
  // optional field by hand — a field `ExternalChildOutcome` gains later must
  // not have to be remembered here too, or it silently drops on exactly the
  // AC13 error path this function exists to make un-silent.
  const { status: _status, isError: _isError, output, ...rest } = built;
  return {
    ...rest,
    status: "Error",
    output: reason,
    isError: true,
    ...(output.length > 0 ? { partial: output } : {}),
  };
}

/**
 * Run one external child end to end.
 *
 * Order is fixed and each step is fail-closed, cheapest first so an impossible
 * run costs nothing: capability, nesting depth, contract validation, codec
 * resolution, detection, prompt assembly, worktree, spawn, classify, cleanup.
 *
 * The worktree is created LAST among the setup steps and removed in a `finally`,
 * so no path can leave one behind — including a `spawn` port that throws.
 */
export async function runExternalChild(
  input: RunExternalChildInput,
  deps: RunExternalChildDeps,
): Promise<ExternalChildOutcome> {
  const gate = deps.capability();
  if (!gate.enabled) {
    return refuse("Denied", gate.reason ?? "the external agent runtime capability is disabled");
  }

  const nesting = canNestExternalChild(input.parentEnv, deps.maxExternalDepth);
  if (!nesting.ok) return refuse("Denied", nesting.reason);

  const validated = validateRuntimeBlock(input.runtime, input.allowedActions, {
    ...(deps.ownsWriteCapture === true ? { ownsWriteCapture: true } : {}),
  });
  if (!validated.ok) return refuse("Denied", validated.reason);
  if (validated.runtime !== "external") {
    // The caller asked the external runtime to run a native dispatch. Refusing is
    // the only honest answer: silently running it in-process would report an
    // external agent's status for work keryx did itself.
    return refuse("Error", "runtime.kind is not \"external\"; this dispatch does not belong to the external runtime");
  }

  const { entry, sandbox } = validated;
  // An ACP agent has no codec by construction — the wire is two-way JSON-RPC,
  // driven by `superviseAcpRun`. Every other step below is shared.
  const isAcp = transportOf(entry) === "acp";
  const codec = isAcp ? undefined : getExternalCodec(entry.id);
  if (!isAcp && codec === undefined) {
    return refuse("Error", `no codec is registered for external agent "${entry.id}"`);
  }

  let detectedVersion: string | undefined;
  if (deps.detect !== undefined) {
    const availability = resolveAvailability(entry, await deps.detect(entry.binary, entry.detect));
    if (availability.state === "binary-missing") {
      return refuse("Denied", `${entry.label} is not installed (\`${entry.binary}\` not on PATH)`);
    }
    if (availability.state === "available") detectedVersion = availability.version;
    if (availability.state === "available" && availability.verdict.state !== "in-range") {
      // Advisory by design: neither CLI publishes a stable event schema, so
      // hard-failing outside the recorded range would break the feature on the
      // vendor's next release. The parse-skip counter is the real drift signal.
      deps.onWarning?.(
        `${entry.label} version ${availability.version ?? "unknown"} is outside the range this build's fixtures were recorded against`,
      );
    }
  }

  // Unlike the advisory range check above, this is a hard refusal: a write run's confinement is
  // the CLI's own sandbox, measured only on the versions in the range, and an unreadable version proves nothing.
  const versionRefusal = sandbox === "worktree-write" ? codecWriteVersionRefusal(entry, detectedVersion) : undefined;
  if (versionRefusal !== undefined) return refuse("Denied", versionRefusal);

  // R22/AC13: request a structured, schema-validated final message. Loaded and
  // staged BEFORE prompt assembly so the prompt can embed it, and fail-closed —
  // a load/write failure here is a setup failure, not something to skip past,
  // since skipping it would let the run proceed unguarded (the very silent
  // downgrade AC13 forbids, just relocated one step earlier).
  const schemaPrep = await prepareResultSchema();
  if (!schemaPrep.ok) return refuse("Error", schemaPrep.reason);
  const { schema: resultSchema, schemaText: resultSchemaText, schemaPath: resultSchemaPath, schemaDir } = schemaPrep;

  // Bundled and dialect-free, because `claude -p` takes the document inline and
  // its validator resolves refs only inside what it was handed — see
  // `prepareInlineSchema` above. `codex exec --output-schema` still gets the
  // staged FILE, where a relative ref resolves against that file's directory.
  const resultSchemaInline = await prepareInlineSchema(resultSchema);
  const bundledResultSchema: unknown = JSON.parse(resultSchemaInline);

  // `codex exec --output-schema` forwards the document to the OpenAI structured-output validator,
  // which refuses the contract as written. Codex gets a strict copy (its own staged file, refs
  // bundled); results are still validated against the full contract, after the nulls the strict
  // copy forces on optional properties are dropped.
  const codexStrict = entry.id === "codex-cli";
  let resultSchemaPathForCodec = resultSchemaPath;
  if (codexStrict) {
    resultSchemaPathForCodec = path.join(schemaDir, STRICT_SCHEMA_FILE);
    try {
      await writeFile(resultSchemaPathForCodec, JSON.stringify(toStrictOutputSchema(bundledResultSchema)), "utf8");
    } catch (error) {
      await rm(schemaDir, { recursive: true, force: true }).catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      return refuse("Error", `failed to prepare the required result schema for validation: ${message}`);
    }
  }
  const normalize = codexStrict ? (value: unknown): unknown => dropOptionalNulls(value, bundledResultSchema) : undefined;

  try {
    const assembled = buildExternalPrompt({
      taskTitle: input.taskTitle,
      taskDescription: input.taskDescription,
      acceptanceCriteria: input.acceptanceCriteria,
      ...(input.workingDiff === undefined ? {} : { workingDiff: input.workingDiff }),
      resultSchemaText,
      maxPromptBytes: input.maxPromptBytes,
      writable: sandbox === "worktree-write",
    });
    if (!assembled.ok) {
      // The prompt module refuses rather than cutting the directive or the task.
      // Spawning a child handed half a task is worse than not spawning one.
      return refuse("Error", assembled.reason);
    }
    if (assembled.truncated) {
      deps.onWarning?.(
        `working diff truncated: ${assembled.droppedBytes} bytes dropped to fit the ${input.maxPromptBytes}-byte prompt ceiling`,
      );
    }

    const created = await deps.worktree.create(input.worktreeId);
    // Spec 5.3: tell the child its absolute worktree root and index path. Empty for a
    // directory that is not a linked worktree (a fake port in tests, a clone port).
    const worktreeBlock = await worktreeAgentBlock(created.path);
    const childPrompt = worktreeBlock.length === 0 ? assembled.prompt : `${assembled.prompt}\n\n${worktreeBlock}`;
    try {
      if (codec === undefined) {
        return await runAcpBranch({
          input,
          deps,
          entry,
          write: sandbox === "worktree-write",
          worktreePath: created.path,
          prompt: childPrompt,
          validate: (built) => validateStructuredResult(built, resultSchema, normalize),
        });
      }
      const runInput = {
        prompt: childPrompt,
        cwd: created.path,
        sandbox,
        ...(input.runtime.model === undefined || input.runtime.model === null ? {} : { model: input.runtime.model }),
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        ...(input.runtime.maxCostUnits === undefined || input.runtime.maxCostUnits === null
          ? {}
          : { maxCostUnits: input.runtime.maxCostUnits }),
        resultSchemaPath: resultSchemaPathForCodec,
        // The inline form for claude, the staged file for codex — see
        // `resultSchemaInline` above.
        resultSchema: resultSchemaInline,
        // Read only by antigravity-cli's own `--print-timeout` flag (flow
        // 357); every other codec ignores it. Rounded UP so the CLI's own
        // internal ceiling is never tighter than the wall-clock kill this
        // runtime already enforces via `supervisionConfig.timeoutMs` below.
        printTimeoutSeconds: Math.ceil(input.timeoutMs / 1000),
      };

      // Steerable when the caller asked AND this agent has a streaming shape.
      // The two argv forms are mutually exclusive: a steerable run takes NO
      // positional prompt, because `claude -p` given both `--input-format
      // stream-json` and a positional prompt ignores the prompt and exits 0 with
      // zero output — a silent no-op wearing a success code. So the decision is
      // made HERE, once, before the process exists, and cannot be revisited: a
      // one-shot run can never be sent a later message (§5.2, §7.5).
      const streaming =
        input.steerable === true && codec.buildStreamingArgv !== undefined && codec.encodeStdinMessage !== undefined;
      const argv = streaming
        ? (codec.buildStreamingArgv as NonNullable<typeof codec.buildStreamingArgv>)(runInput)
        : codec.buildArgv(runInput);

      // §7.6/AC12: thresholds are hardcoded defaults here, not threaded through
      // `RunExternalChildInput`, `RuntimeBlock` or the `subagent-dispatch`
      // schema — making them caller-tunable is a separate feature nobody asked
      // for and is explicitly out of this task's scope. `declaredScopePath` is
      // the disposable worktree: containment in this package is already
      // worktree-based (§7.2), so a tool call outside it is exactly what
      // `scope_drift` exists to catch.
      const supervisionConfig: SupervisionConfig = {
        budgetThresholdFraction: DEFAULT_BUDGET_THRESHOLD_FRACTION,
        noProgressIntervalMs: DEFAULT_NO_PROGRESS_INTERVAL_MS,
        declaredScopePath: created.path,
        timeoutMs: input.timeoutMs,
        ...(input.runtime.maxCostUnits === undefined || input.runtime.maxCostUnits === null
          ? {}
          : { maxCostUnits: input.runtime.maxCostUnits }),
      };

      const outcome = await superviseExternalRun(
        {
          argv,
          cwd: created.path,
          env: buildExternalChildEnv({ parent: input.parentEnv, depth: input.depth, runtimeId: entry.id }),
          prompt: childPrompt,
          timeoutMs: input.timeoutMs,
          // Per-agent override of the shared line-stream default (flow 298
          // T14); absent for both shipped codec agents today.
          ...(entry.maxStderrBytes === undefined ? {} : { maxStderrBytes: entry.maxStderrBytes }),
          // `"ignore"` otherwise, never inherited: a CLI that inherits an open
          // stdin announces it is reading from it and waits forever.
          stdin: streaming ? "pipe" : "ignore",
          ...(entry.id === "codex-cli" ? { terminalSettleMs: CODEX_TERMINAL_SETTLE_MS } : {}),
          ...(streaming
            ? {
                initialStdin: [
                  (codec.encodeStdinMessage as NonNullable<typeof codec.encodeStdinMessage>)(childPrompt),
                ],
              }
            : {}),
          supervisionConfig,
        },
        {
          spawn: deps.spawn,
          codec,
          // Without this the skip counter conflates "never seen this line" with
          // "deliberately unmapped", and only the first is version drift. The
          // T19 smoke scored one phantom skip on every healthy run for want of
          // it — a drift signal that is noise at rest is not a signal.
          ...(codec.isRecognisedLine === undefined
            ? {}
            : { isRecognisedLine: codec.isRecognisedLine.bind(codec) }),
          ...(deps.onEvent === undefined ? {} : { onEvent: deps.onEvent }),
          ...(deps.onSpawned === undefined ? {} : { onSpawned: deps.onSpawned }),
          ...(deps.onSupervisionTrigger === undefined ? {} : { onSupervisionTrigger: deps.onSupervisionTrigger }),
        },
      );

      // A run stopped for size carries its own named reason; the codec would
      // only see a killed child (flow 292 T14).
      const cause = outcome.overflow ?? codec.classifyFailure(outcome);
      const built = buildOutcome({
        cause,
        outcome,
        argv,
        worktreePath: created.path,
        finalMessageOnly: entry.id === "codex-cli",
      });
      return await validateStructuredResult(built, resultSchema, normalize);
    } finally {
      // Unconditional. Containment rests on this directory being disposable, so a
      // leaked worktree is a leaked escape hatch — and the `remove` itself must not
      // mask the run's real result, hence the swallowed rejection.
      await deps.worktree.remove(input.worktreeId).catch(() => undefined);
    }
  } finally {
    // Same swallowed-rejection discipline as the worktree removal above: the
    // schema temp file is disposable and its cleanup must never mask the run's
    // real result, on any exit path — including a refusal before the worktree
    // was ever created.
    await rm(schemaDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * AC13: a "Completed" run's final message must itself be a valid
 * `subagent-result` document. A parse failure or a schema violation is an
 * Error, never a silent downgrade to free text — the original text is
 * preserved on `partial` rather than lost. Shared by every transport.
 */
async function validateStructuredResult(
  built: ExternalChildOutcome,
  resultSchema: Awaited<ReturnType<typeof loadSchema>>,
  normalize?: (value: unknown) => unknown,
): Promise<ExternalChildOutcome> {
  if (built.status !== "Completed") return built;
  let parsed: unknown;
  try {
    parsed = JSON.parse(built.output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return structuredResultError(`structured result is not valid JSON: ${message}`, built);
  }
  const normalized = normalize === undefined ? parsed : normalize(parsed);
  const validationErrors = await validateJson(normalized, resultSchema);
  if (validationErrors.length > 0) {
    const detail = validationErrors
      .slice(0, 3)
      .map((e) => `${e.path}: ${e.message}`)
      .join("; ");
    return structuredResultError(`structured result failed subagent-result schema validation: ${detail}`, built);
  }
  return normalized === parsed ? built : { ...built, output: JSON.stringify(normalized) };
}

/**
 * The ACP transport inside the worktree (flow 292). Runs `superviseAcpRun`
 * through `runAcpInWorktree`, folds its outcome onto the shared status
 * vocabulary, validates the structured result like every other transport, and
 * persists the run as a keryx session — all BEFORE the caller's `finally`
 * removes the worktree, so the patch artifact is captured from a live tree.
 *
 * A throwing spawn port is caught here and reported as a named `Error`, never
 * propagated: the worktree removal in the caller's `finally` runs either way.
 */
async function runAcpBranch(args: {
  readonly input: RunExternalChildInput;
  readonly deps: RunExternalChildDeps;
  readonly entry: ExternalAgentEntry;
  readonly write: boolean;
  readonly worktreePath: string;
  readonly prompt: string;
  readonly validate: (built: ExternalChildOutcome) => Promise<ExternalChildOutcome>;
}): Promise<ExternalChildOutcome> {
  const { input, deps, entry, worktreePath } = args;
  const options = deps.acp ?? {};
  let ran: Awaited<ReturnType<typeof runAcpInWorktree>>;
  try {
    ran = await runAcpInWorktree({
      entry,
      worktreePath,
      ...(input.projectRoot === undefined ? {} : { projectRoot: input.projectRoot }),
      prompt: args.prompt,
      env: buildExternalChildEnv({ parent: input.parentEnv, depth: input.depth, runtimeId: entry.id }),
      timeoutMs: input.timeoutMs,
      write: args.write,
      spawn: deps.spawn,
      ...(deps.onEvent === undefined ? {} : { onEvent: deps.onEvent }),
      options,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "Error", output: `the ACP agent could not be started: ${message}`, isError: true, worktreePath };
  }

  const { supervised } = ran;
  const { usage, costUnits } = externalReceipt(supervised.events, ran.record.cost === "missing" ? undefined : ran.record.cost);
  const base = {
    argv: ran.record.argv,
    worktreePath,
    skippedLines: 0,
    ...(supervised.sessionId === undefined ? {} : { sessionRef: supervised.sessionId }),
    ...(costUnits === undefined ? {} : { costUnits }),
    ...(usage ? { usage } : {}),
  };
  const text = supervised.assistantText.trim();
  const built: ExternalChildOutcome =
    supervised.status === "completed"
      ? { status: "Completed", output: text, isError: false, ...base }
      : {
          status: supervised.status === "timeout" ? "Timeout" : "Error",
          output: supervised.failure ?? "the ACP run failed",
          isError: true,
          ...base,
          ...(text.length > 0 ? { partial: text } : {}),
        };
  const final = await args.validate(built);

  let record: AcpRunRecord = ran.record;
  if (input.projectRoot !== undefined) {
    try {
      record = persistAcpRun({
        projectRoot: input.projectRoot,
        ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
        record,
        prompt: args.prompt,
        assistantText: supervised.assistantText,
        status: final.status,
        ...(ran.patch === undefined ? {} : { patch: ran.patch }),
      });
    } catch (error) {
      // A record that could not be written is reported, never allowed to mask
      // the run's own result.
      deps.onWarning?.(`the ACP run record could not be persisted: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { ...final, acp: record };
}

/** Fold a finished run into the status vocabulary of §7.7. */
function buildOutcome(args: {
  cause: string | null;
  outcome: Awaited<ReturnType<typeof superviseExternalRun>>;
  argv: readonly string[];
  worktreePath: string;
  finalMessageOnly: boolean;
}): ExternalChildOutcome {
  const { cause, outcome, argv, worktreePath, finalMessageOnly } = args;
  const sessionRef = findSessionRef(outcome.events);
  const { usage, costUnits } = externalReceipt(outcome.events);
  const text = collectAssistantText(outcome.events, finalMessageOnly);

  const base = {
    argv,
    worktreePath,
    skippedLines: outcome.skippedLines,
    ...(sessionRef === undefined ? {} : { sessionRef }),
    ...(costUnits === undefined ? {} : { costUnits }),
    ...(usage ? { usage } : {}),
  };

  if (cause === null) {
    return { status: "Completed", output: text, isError: false, ...base };
  }

  // Structural first, text only where the port leaves no alternative. `timedOut`
  // is a fact supervision knows; the rest is inference over a free-text cause,
  // which is why the weakness is documented on DENIED_CAUSE_MARKERS.
  const status: ExternalCompletionStatus = outcome.timedOut
    ? "Timeout"
    : DENIED_CAUSE_MARKERS.some((marker) => marker.test(cause))
      ? "Denied"
      : "Error";

  return {
    status,
    output: cause,
    isError: true,
    ...base,
    ...(text.length > 0 ? { partial: text } : {}),
  };
}

/** The agent's resume handle, if it announced one. */
function findSessionRef(events: readonly ExternalEvent[]): string | undefined {
  for (const event of events) {
    if (event.kind === "child_started" && event.sessionRef !== undefined) return event.sessionRef;
  }
  return undefined;
}

/** The CLI result's terminal usage is a dispatch aggregate, including any prior updates. */
export function externalReceipt(events: readonly ExternalEvent[], accountCost?: NormalizedUsage["cost"]) {
  let receipt: NormalizedUsage | undefined;
  let costUnits: number | undefined;
  for (const e of events) {
    if (e.kind === "usage") {
      costUnits = e.costUnits ?? costUnits;
      receipt = {
        ...receipt,
        ...(e.inputTokens !== undefined ? { inputTokens: e.inputTokens } : {}),
        ...(e.outputTokens !== undefined ? { outputTokens: e.outputTokens } : {}),
        ...(e.cacheReadTokens !== undefined ? { cacheReadTokens: e.cacheReadTokens } : {}),
        ...(e.cacheWriteTokens !== undefined ? { cacheWriteTokens: e.cacheWriteTokens } : {}),
      };
    }
  }
  const cost = accountCost ?? (costUnits === undefined ? undefined : { amount: costUnits, currency: "USD" });
  return { costUnits, usage: cost ? { ...receipt, cost } : receipt };
}

/**
 * Everything the agent said, in order.
 *
 * NOTE for the caller: this text is `derived` trust level and must pass
 * `quarantineChildSummary` and `keryx security check-output` before it reaches
 * the parent's context (agent-protocol.md §3). This function deliberately does
 * not quarantine it itself — doing so here would let a caller believe the value
 * is already safe wherever it is read.
 */
function collectAssistantText(events: readonly ExternalEvent[], finalMessageOnly: boolean): string {
  // A terminal event's text WINS OUTRIGHT rather than being appended.
  //
  // Measured in the live smoke (flow 176 T19): claude's `result.result` is the
  // same final answer its `assistant` blocks already carried, so appending both
  // returned "ok\nok" for a one-word reply — and would have duplicated an entire
  // report for a real one. codex has the opposite shape: its `turn.completed`
  // carries no text, so the assistant messages are all there is. Preferring the
  // terminal text when present, and falling back to the stream when it is not,
  // is correct for both without branching on the agent.
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.kind === "child_finished" && event.text !== undefined && event.text.trim().length > 0) {
      return event.text.trim();
    }
  }
  // codex narrates before it answers ("I'll edit a.txt"), each narration its own
  // agent_message, and the answer is the LAST one. Joining them would put prose in
  // front of the JSON document and fail the structured-result validation.
  if (finalMessageOnly) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event?.kind === "assistant_text" && event.text.trim().length > 0) return event.text.trim();
    }
    return "";
  }
  const parts: string[] = [];
  for (const event of events) {
    if (event.kind === "assistant_text") parts.push(event.text);
  }
  return parts.join("\n").trim();
}
