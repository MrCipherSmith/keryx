import { runFlowDraft, FLOW_DRAFT_HELP } from "./flow-draft";
import { createFlowFromDraft } from "../flow/draft/service";
import { acceptedGateArgs, confirmCompletionExceptions, confirmOperatorAction } from "./flow-completion-confirm";
import { randomInt } from "node:crypto";
import path from "node:path";
import { optionValue } from "../lib/args";
import { writeFileAtomic } from "../lib/fs";
import { assertGitRevision } from "../lib/git-revision";
import { askInTerminal, printError } from "../lib/terminal-print";
import {
  CONFIRMATION_CAVEAT,
  acCriterionKnown,
  appendJournal,
  closeDetails,
  closedFlowNextText,
  completionFixHint,
  confirmPreconditionError,
  createFlowService,
  describeAcKind,
  effectiveOutcomeAuthor,
  freezePrecondition,
  intentNoteForNewFlow,
  isTerminalFlowStatus,
  originDetailLines,
  readDelivery,
  readOrigin,
  readPackageStorage,
  renderAcCheckAdvisoryNotice,
  renderAcCheckReport,
  renderAcKindDistribution,
  renderAcSensitivityLine,
  resolveFlowDir,
  uncommittedFlowStateNote,
  validateCriterionName,
} from "../flow/service";
import { durableExternalCommentsGate } from "../flow/review-gate";
import { flowStateSchema } from "../flow/schema";
import {
  completionInProgressLine,
  duplicateFlowIds,
  interruptedCompletionLine,
  isCompletionInterrupted,
} from "../flow/store";
import { githubAdapter } from "../flow/tracker/github";
import { repairMovedFlowReviewRecords } from "../review/flow-move";
import { runCheckAc, tryAdvisoryCheckAc } from "./flow-check-ac";
import { FLOW_DELIVERY_HELP, deliveryFlag, deliveryLines, runBranch, runDelivery } from "./flow-delivery";
import { FLOW_TASK_LANE_HELP, runTaskLane } from "./flow-task-lane";
import { FLOW_READY_HELP, runReady } from "./flow-ready";
import { FLOW_TASK_PLAN_HELP, runTaskPlan, taskModelsHere, taskPlanLines } from "./flow-task-plan";
import { createCodeHealthService } from "../health/service";
import { securityFlowGate } from "../security/guard";
import {
  banner,
  heading,
  helpTitle,
  helpUsage,
  note,
  statusLine,
  style,
  symbols,
  nextSteps,
} from "../lib/ui";
import { taskAttemptCount, taskResumeState, type TaskResumeState } from "../flow/machine";
import { ATTEMPT_CLI_OUTCOMES } from "../flow/types";
import type {
  AttemptCliOutcome,
  FlowService,
  FlowServiceDeps,
  FlowClosure,
  FlowSignature,
  FlowCompletionCheck,
  FlowStatus,
  GateOutcome,
  TaskDisposition,
  TaskKind,
} from "../flow/types";

const VALID_TASK_KINDS: readonly TaskKind[] = ["context", "implement", "test", "verify", "review", "docs"];

/**
 * Marker for "the record cannot answer this", kept distinct from `symbols.ok`
 * and `symbols.cross`. An unresolved attempt is neither a pass nor a failure,
 * and borrowing either symbol would put it in the wrong bucket at a glance.
 */
const WARN = "!";

function parseTaskKind(raw: string | undefined): TaskKind | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!(VALID_TASK_KINDS as readonly string[]).includes(raw)) {
    throw new Error(`Invalid --kind "${raw}". Expected one of: ${VALID_TASK_KINDS.join(", ")}`);
  }
  return raw as TaskKind;
}

/**
 * Positional args only. Without this, `flow task attempt --outcome started`
 * reads "--outcome" as the flow id and fails with "Flow not found: --outcome"
 * instead of showing the usage line.
 */
function positional(args: string[], index: number): string | undefined {
  const value = args[index];
  return value === undefined || value.startsWith("--") ? undefined : value;
}

/**
 * Tokenize, validate, and extract flag values for one `flow ac` subcommand,
 * in a single pass — replacing `rejectUnusedAcArgs` + separate `optionValue`
 * calls (flow 293 T9, review finding #4).
 *
 * The two-pass version had a `flow ac confirm <id> AC1 --note "--dry-run
 * mode was used"` bug: `optionValue`'s generic rule — "the next token is a
 * value only if it does not itself start with `--`" — exists to stop
 * `--runtime --json` from reading `--json` as `--runtime`'s value, but it
 * also means a value that legitimately STARTS WITH `--` (quoted text, here)
 * is never consumed as one. The strict-argument check then saw that same
 * unconsumed string as its own token, and because it too starts with `--`,
 * reported it as an unrecognised flag — refusing a legitimate confirm with a
 * misleading `unknown option --dry-run mode was used…`. Every flag `flow ac`
 * accepts is a value flag (there are no booleans here), so this function
 * knows that once and applies it once: a recognised flag ALWAYS consumes the
 * very next token as its value, whatever that token looks like — UNLESS the
 * next token is itself one of this subcommand's known flag names, which is
 * refused by name (`missing value for --note`) rather than silently eating
 * the next flag as if it were text.
 *
 * This is still the `rejectUnknownFlags` precedent from `keryx review`
 * (`src/commands/review.ts:363-374`) — "refused rather than ignored" —
 * extended to the positional count (an extra positional, e.g. the AC3
 * regression's stray `AC1`, is the same failure as an unrecognised flag) and
 * now also to value extraction, so the check and the value a caller reads
 * can never disagree about what a flag's value was.
 */
function parseAcArgs(
  args: readonly string[],
  usage: string,
  allowedFlags: readonly string[],
  maxPositionals: number,
): { positionals: string[]; values: Map<string, string> } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const problems: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    if (equals > 0) {
      const name = token.slice(0, equals);
      if (allowedFlags.includes(name)) {
        values.set(name, token.slice(equals + 1));
      } else {
        problems.push(`unknown option ${name}`);
      }
      continue;
    }
    if (!allowedFlags.includes(token)) {
      problems.push(`unknown option ${token}`);
      continue;
    }
    const next = args[index + 1];
    if (next === undefined || allowedFlags.includes(next)) {
      problems.push(`missing value for ${token}`);
      continue;
    }
    values.set(token, next);
    index += 1;
  }
  const problemsWithPositionals = [
    ...positionals.slice(maxPositionals).map((value) => `unexpected argument "${value}"`),
    ...problems,
  ];
  if (problemsWithPositionals.length > 0) {
    const positionalNote =
      maxPositionals > 0 ? `, and ${maxPositionals} positional argument${maxPositionals > 1 ? "s" : ""}` : "";
    throw new Error(
      `Refused for \`keryx flow ac ${usage}\`: ${problemsWithPositionals.join(", ")}. ` +
        `Accepted: ${allowedFlags.length > 0 ? allowedFlags.join(", ") : "(no flags)"}${positionalNote}. ` +
        "Refused rather than ignored — an argument that is silently dropped changes nothing and reports success.",
    );
  }
  return { positionals, values };
}

const AC_CONFIRM_FLAGS = ["--note", "--signed-by"] as const;
const AC_UPDATE_FLAGS = ["--reason", "--criterion", "--text"] as const;
const AC_RESEAL_FLAGS = ["--reason"] as const;

const VALID_DISPOSITIONS = ["completed", "blocked", "failed", "skipped"] as const;

/**
 * Validate `--disposition` instead of casting it.
 *
 * The first version of this cast the raw string straight to `TaskDisposition`.
 * A typo therefore reached disk verbatim, and because the gate asked
 * `=== "failed"` and `=== "skipped"` and nothing else, an unrecognised value
 * matched neither check and passed — `--disposition skiped` closed a task with
 * no warning from either the CLI guard or the gate. `flow check` caught it
 * afterwards through the schema enum, which is too late: the flow was already
 * `done`.
 */
/**
 * A comma-separated option as a trimmed, de-duplicated list.
 *
 * Returns `undefined` when the flag is absent, so an omitted flag leaves an
 * existing value alone, while `--ac ""` clears it — the two are different
 * intentions and collapsing them would make a field impossible to unset.
 */
function listOption(args: string[], flag: string): string[] | undefined {
  const raw = optionValue(args, flag);
  if (raw === undefined) {
    return undefined;
  }
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const value = part.trim();
    if (value.length > 0) {
      seen.add(value);
    }
  }
  return [...seen];
}

function parseDisposition(raw: string | undefined): TaskDisposition | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!(VALID_DISPOSITIONS as readonly string[]).includes(raw)) {
    throw new Error(
      `Invalid --disposition "${raw}". Expected one of: ${VALID_DISPOSITIONS.join(", ")}`,
    );
  }
  return raw as TaskDisposition;
}

function parseAttemptOutcome(raw: string | undefined): AttemptCliOutcome {
  if (raw === undefined || !(ATTEMPT_CLI_OUTCOMES as readonly string[]).includes(raw)) {
    throw new Error(
      `Invalid --outcome "${raw ?? ""}". Expected one of: ${ATTEMPT_CLI_OUTCOMES.join(", ")}`,
    );
  }
  return raw as AttemptCliOutcome;
}

// Colorize a flow status: terminal states green/red, active states cyan,
// pre-work states yellow.
function flowStatusLabel(status: FlowStatus): string {
  if (status === "done") {
    return style.green(status);
  }
  if (status === "blocked") {
    return style.red(status);
  }
  // Flow 565: terminal like `done`, but never complete — dim, not green.
  if (status === "closed") {
    return style.dim(status);
  }
  if (status === "in-progress" || status === "implemented" || status === "completing") {
    return style.cyan(status);
  }
  return style.yellow(status);
}

let service: FlowService | null = null;

/**
 * The composition root: every dependency `flow complete` runs its gates with.
 *
 * Exported so a test can assert what the CLI is actually built from. That is
 * not ceremony — `externalCommentsGate` was declared on `FlowServiceDeps`, read
 * by `service.ts`, and supplied by two test cases and by nothing else, so the
 * seam existed everywhere except on the path an operator runs. A dependency
 * that only tests provide is a dependency that is not wired.
 */
export function flowServiceDeps(): FlowServiceDeps {
  return {
    tracker: githubAdapter,
    healthGate: async (cwd) => {
      const result = await createCodeHealthService().gate({ cwd, wholeProject: true });
      return { status: result.status, reasons: result.reasons };
    },
    securityGate: (cwd) => securityFlowGate(cwd),
    // The review gate's condition 4 (AC5), bound to the record
    // `keryx review comments collect|reply` writes. The seam was declared, read
    // by `service.ts`, and provided only by two test cases — so on the path an
    // operator actually runs it was never supplied, and the condition fell back
    // to a coverage name that any `--reviewers` value could produce.
    // `runReviewGate` also defaults to this collector, so forgetting the wiring
    // here cannot weaken the gate again; it is passed explicitly because the
    // dependency being visible at the composition root is the point of having it.
    externalCommentsGate: durableExternalCommentsGate,
    taskModels: (cwd) => taskModelsHere(cwd),
    now: () => new Date(),
  };
}

function getService(): FlowService {
  service ??= createFlowService(flowServiceDeps());
  return service;
}

/**
 * The local git identity, or undefined (flow 289, AC3).
 *
 * Mirrors `gitUserEmail` in `src/commands/sync.ts` exactly, colocated here
 * rather than imported: read at the command layer (never inside
 * `FlowService`, which stays free of process spawning and stays testable
 * without mocking git), and passed in as `gitIdentity` — the weakest, always
 * `derived`, never-promoted-to-`stated` input to `resolveSignerIdentity`.
 * Undefined is a real answer here and is passed through as such: it becomes
 * an `unknown` signer, never a blank or a fabricated one.
 */
async function readGitUserEmail(cwd: string): Promise<string | undefined> {
  try {
    const proc = Bun.spawn(["git", "config", "user.email"], { cwd, stdout: "pipe", stderr: "ignore" });
    if ((await proc.exited) !== 0) {
      return undefined;
    }
    const value = (await new Response(proc.stdout).text()).trim();
    return value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Signer identity inputs shared by `flow ac confirm` and `flow complete`
 * (AC3, AC4). Takes the already-resolved `--signed-by` value rather than
 * re-parsing `args` itself: `flow complete` still resolves it via the
 * generic `optionValue`, while `flow ac confirm` resolves it via
 * {@link parseAcArgs} (flow 293 T9, review finding #4) — one function, two
 * value sources, so the two commands' different flag-parsing rules never
 * have to agree with each other, only each with its own caller.
 */
export async function signerIdentityArgs(
  cwd: string,
  signedBy: string | undefined,
): Promise<{ signedBy: string | undefined; signedByEnv: string | undefined; gitIdentity: string | undefined }> {
  return {
    signedBy,
    signedByEnv: process.env["KERYX_ACTOR"],
    gitIdentity: await readGitUserEmail(cwd),
  };
}

export async function flowCommand(args: string[]): Promise<void> {
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  try {
    switch (command) {
      case "init":
        return await runInit(args.slice(1));
      case "draft":
        return await runFlowDraft(args.slice(1));
      case "list":
        return await runList(args.slice(1));
      case "status":
        return await runStatus(args.slice(1));
      case "freeze":
        return await runSimple(args.slice(1), "freeze");
      case "start":
        return await runSimple(args.slice(1), "start");
      case "next":
        return await runNext(args.slice(1));
      case "task":
        return await runTask(args.slice(1));
      case "ac":
        return await runAc(args.slice(1));
      case "check-ac":
        return await runCheckAcCommand(args.slice(1));
      case "owner":
        return await runOwner(args.slice(1));
      case "base":
        return await runBase(args.slice(1));
      case "delivery":
        return await runDelivery(getService(), args.slice(1));
      case "branch":
        return await runBranch(getService(), args.slice(1));
      case "outcome":
        return await runOutcome(args.slice(1));
      case "origin":
        return await runOrigin(args.slice(1));
      case "implemented":
        return await runImplemented(args.slice(1));
      case "complete":
        return await runComplete(args.slice(1));
      case "check-complete":
        return await runCheckComplete(args.slice(1));
      case "confirm":
        return await runConfirm(args.slice(1));
      case "recover":
        return await runRecover(args.slice(1));
      case "block":
        return await runBlock(args.slice(1));
      case "unblock":
        return await runSimple(args.slice(1), "unblock");
      case "close":
        return await runClose(args.slice(1));
      case "reopen":
        return await runReopen(args.slice(1));
      case "check":
        return await runCheck();
      case "renumber":
        return await runRenumber(args.slice(1));
      case "repair-reviews":
        return await runRepairReviews();
      case "plan":
        return await runPlan(args.slice(1));
      case "schema":
        return await runSchema(args.slice(1));
      default:
        console.error(`Unknown flow command: ${command}`);
        printHelp();
        process.exitCode = 1;
    }
  } catch (error) {
    printError(error, { before: [[style.red, symbols.cross], " "] });
    process.exitCode = 1;
  }
}

function baseBranchOption(value: string | undefined): string | undefined {
  return value === undefined ? undefined : assertGitRevision(value);
}

async function runInit(args: string[]): Promise<void> {
  if (args.some((arg) => arg === "--draft" || arg.startsWith("--draft="))) return runInitFromDraft(args);
  const result = await getService().init({
    cwd: process.cwd(),
    title: optionValue(args, "--title"),
    issue: optionValue(args, "--issue"),
    slug: optionValue(args, "--slug"),
    // The branch this work is told to land on. Recorded now because the
    // completion gate has no other way to learn the INTENT: reading the pull
    // request's base when the gate runs asks where it points today, which a
    // retargeted PR answers in its own favour.
    baseBranch: baseBranchOption(optionValue(args, "--base")),
    delivery: deliveryFlag(args),
    // Never inferred (AC1): only an explicit --owner populates it.
    owner: optionValue(args, "--owner"),
    // Flow 299 (AC2): opt this flow into the confirmation gate. The project
    // default (`completion.require_confirmation`) is read by the service.
    separateIssueFlow: args.includes("--new"),
    requireConfirmation: args.includes("--require-confirmation"),
    // Never inferred: `agent` unless the flag is given, `human` only when it says so.
    outcomeAuthor: outcomeAuthorFlag(args),
    // Evidence, not assertion: the service records the origin only with the
    // evidence its kind needs and otherwise says why not. Never refuses.
    origin: optionValue(args, "--origin"),
    originQuote: textFlag(args, "--quote"),
    originSource: textFlag(args, "--source"),
  });
  banner("flow init", `${result.existingCwd ? "Existing" : "Created"} flow ${result.flow.id}`);
  console.log(`  ${style.green(symbols.ok)} ${style.bold(result.flow.title)}`);
  note(result.dir);
  console.log(`  status: ${flowStatusLabel(result.flow.status)}`);
  if (result.flow.baseBranch !== undefined) {
    console.log(`  base:   ${result.flow.baseBranch}`);
  }
  if (result.flow.delivery !== undefined) {
    console.log(`  delivery: ${result.flow.delivery}`);
  }
  console.log(`  owner:  ${result.flow.owner?.value ?? style.dim("not set")}`);
  console.log(`  outcome author: ${outcomeAuthorLine(result.flow)}`);
  for (const line of originDetailLines(readOrigin(result.flow.origin), "  ")) console.log(line);
  if (result.originNote !== undefined) {
    console.log(`  ${style.yellow(WARN)} ${result.originNote}`);
  }
  if (result.flow.gates?.confirmation) {
    console.log(`  confirmation: required ${style.dim("(a terminal-minted token: `keryx flow confirm <id>`)")}`);
  }
  if (result.contextNotes.length > 0) {
    heading("Context collected");
    for (const contextNote of result.contextNotes) {
      console.log(`  ${style.cyan(symbols.bullet)} ${contextNote}`);
    }
  }
  const intentNote = await intentNoteForNewFlow(process.cwd(), result.dir);
  if (intentNote !== null) console.log(`  ${intentNote}`);
  nextSteps([
    "Enrich context.md, formalize description.md, and write plan.md.",
    `Write hard, verifiable criteria in ${style.cyan("acceptance-criteria.md")}.`,
    `Freeze and start: ${style.cyan(`keryx flow freeze ${result.flow.id}`)} then ${style.cyan(`flow start ${result.flow.id}`)}.`,
  ]);
}

/** `flow init --draft <name>`: everything the draft holds comes from the draft, so a flag that repeats it is refused. */
async function runInitFromDraft(args: string[]): Promise<void> {
  const slug = optionValue(args, "--draft");
  if (slug === undefined) throw new Error("Usage: keryx flow init --draft <name>   (keryx flow draft list names them)");
  const repeated = ["--title", "--issue", "--slug", "--origin", "--quote", "--source", "--new"].filter((flag) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`)));
  if (repeated.length > 0) throw new Error(`--draft does not go with ${repeated.join(", ")}: the draft holds that`);
  const result = await createFlowFromDraft(getService(), slug, {
    cwd: process.cwd(),
    baseBranch: baseBranchOption(optionValue(args, "--base")),
    delivery: deliveryFlag(args),
    owner: optionValue(args, "--owner"),
    requireConfirmation: args.includes("--require-confirmation"),
    outcomeAuthor: outcomeAuthorFlag(args),
  });
  if (args.includes("--json")) {
    console.log(JSON.stringify({ id: result.flow.id, dir: path.basename(result.dir), status: result.flow.status, notes: result.contextNotes }));
    return;
  }
  banner("flow init", `Created flow ${result.flow.id} from draft ${slug}`);
  console.log(`  ${style.green(symbols.ok)} ${style.bold(result.flow.title)}`);
  note(result.dir);
  console.log(`  status: ${flowStatusLabel(result.flow.status)}`);
  for (const contextNote of result.contextNotes) console.log(`  ${style.cyan(symbols.bullet)} ${contextNote}`);
  nextSteps([`Start it: ${style.cyan(`keryx flow start ${result.flow.id}`)}.`]);
}

/**
 * The value of a free-text flag such as `--quote`: the next token as it is,
 * unless it is itself a flag (`--word`), so a quote that starts with dashes or
 * a dash and a space is kept byte for byte. `--name=value` works too.
 */
function textFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index >= 0) {
    const next = args[index + 1];
    return next !== undefined && !/^--[A-Za-z][\w-]*(=|$)/.test(next) ? next : undefined;
  }
  return args.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** The outcome author a flow shows: an explicit value, else derived from the origin, else `unknown`. */
function outcomeAuthorLine(flow: { outcomeAuthor?: unknown; origin?: unknown }): string {
  const reading = effectiveOutcomeAuthor(flow);
  return flow.outcomeAuthor === undefined && reading !== "unknown" ? `${reading} (derived from origin)` : reading;
}

/**
 * The raw `--outcome-author` value, or `undefined` when the flag is absent. A flag
 * given with no value (`--outcome-author` last, or followed by another flag) is
 * passed on as an empty string so the service refuses it, rather than reading as
 * an omitted flag and quietly taking the default.
 */
function outcomeAuthorFlag(args: string[]): string | undefined {
  const given = args.filter((arg) => arg === "--outcome-author" || arg.startsWith("--outcome-author=")).length;
  // `human` decides which row of the G1a table a flow lands in, so a repeated flag is
  // refused outright: `optionValue` would answer with one of the spellings and the
  // choice would depend on which one it happens to look at first.
  if (given > 1) {
    throw new Error("--outcome-author was given more than once; pass it once, as agent or human.");
  }
  return given === 1 ? (optionValue(args, "--outcome-author") ?? "") : undefined;
}

async function runPlan(args: string[]): Promise<void> {
  const id = requireId(args);
  const cwd = process.cwd();
  const flow = await getService().get({ cwd, id });

  const { readFile } = await import("node:fs/promises");
  const dir = await resolveFlowDir(cwd, id);
  const read = async (name: string): Promise<string> => {
    try {
      return await readFile(path.join(cwd, ".metaproject", "flows", dir, name), "utf8");
    } catch {
      return "(none)";
    }
  };
  const [description, ac] = await Promise.all([
    read("description.md"),
    read("acceptance-criteria.md"),
  ]);

  const { narrate } = await import("../lib/narrate");
  await narrate({
    args,
    requestId: `flow-plan:${flow.id}`,
    maxOutputTokens: 1200,
    system:
      "You are a tech lead decomposing a work item into atomic, verifiable implementation " +
      "tasks. Output a numbered task list; each task is small, independently testable, and " +
      "phrased as an action. Note ordering/dependencies where they matter. This is a " +
      "suggestion only — it does not modify flow state.",
    user: [
      `Flow ${flow.id}: ${flow.title}`,
      "",
      "Description:",
      description,
      "",
      "Acceptance criteria:",
      ac,
    ].join("\n"),
  });
}

async function runList(args: string[] = []): Promise<void> {
  const flows = await getService().list({ cwd: process.cwd() });
  if (args.includes("--json")) {
    console.log(
      JSON.stringify(
        flows.map((flow) => ({
          id: flow.id,
          status: flow.status,
          title: flow.title,
          tasksDone: flow.tasksDone,
          tasksTotal: flow.tasksTotal,
          dir: flow.dir,
          ...(flow.cleanCompletion === undefined ? {} : { cleanCompletion: flow.cleanCompletion }),
          ...(flow.exceptions === undefined ? {} : { exceptions: flow.exceptions }),
          ...(flow.closure === undefined ? {} : { closure: flow.closure }),
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (flows.length === 0) {
    console.log(`  ${style.dim("No flows yet.")} Start one: ${style.cyan('keryx flow init --title "..."')}`);
    return;
  }
  // A number shared by two packages makes every bare-id command ambiguous —
  // say so here, where the listing is what usually reveals it.
  const shared = duplicateFlowIds(flows.map((flow) => flow.id));
  // Flow 384: the two folder-hygiene problems `flow check` reports, as a tag
  // beside the row. One check pass for the whole list; informational, so a
  // failure to compute it is silence.
  const remoteClash = new Set<string>();
  const notCommitted = new Set<string>();
  try {
    const checked = await getService().check({ cwd: process.cwd() });
    for (const issue of checked.issues) {
      if (issue.kind === "duplicate-id") remoteClash.add(issue.flow);
    }
    for (const warning of checked.warnings ?? []) {
      if (warning.kind === "untracked") notCommitted.add(warning.flow);
    }
  } catch {
    // `flow check` owns this report.
  }
  heading(`Flows (${flows.length})`);
  for (const flow of flows) {
    // `flow.dir` is the project-relative path; the check keys by folder name.
    const folder = flow.dir.slice(flow.dir.lastIndexOf("/") + 1);
    const tags = [
      ...(flow.cleanCompletion === false ? ["completed with exceptions"] : []),
      ...(remoteClash.has(folder) && !shared.has(flow.id) ? ["dup id"] : []),
      ...(notCommitted.has(folder) ? ["not committed"] : []),
    ];
    const hygieneMarker = tags.length > 0 ? ` ${style.yellow(tags.map((tag) => `[${tag}]`).join(" "))}` : "";
    const marker = (shared.has(flow.id) ? ` ${style.red(`${symbols.cross} duplicate id`)}` : "") + hygieneMarker;
    // Flow 565: a closed flow shows its kind in place of the status, and why, so it never reads as `done`.
    const statusTag = flow.status === "closed" && flow.closure
      ? `${style.dim("[")}${flowStatusLabel(flow.status)}${style.dim(`:${flow.closure.kind}]`)}`
      : `${style.dim("[")}${flowStatusLabel(flow.status)}${style.dim("]")}`;
    const closedWhy = flow.status === "closed" && flow.closure ? ` ${style.dim(`— ${closureReasonShort(flow.closure.reason)}`)}` : "";
    console.log(
      `  ${style.bold(flow.id)}${marker} ${statusTag} ${flow.title} ${style.dim(`(tasks ${flow.tasksDone}/${flow.tasksTotal})`)}${closedWhy}`,
    );
    console.log(`     ${style.dim(flow.dir)}`);
  }
  if (shared.size > 0) {
    note(
      `${shared.size} duplicated id(s). Repair with: keryx flow renumber <dir> --to <free id> --reason "<why>"`,
    );
  }
}

/**
 * The uncommitted-closing-state note for a flow, or null. Only a `done` or `closed` flow has
 * a final state to be left uncommitted; anything else gets nothing. Informational
 * — it never changes an exit code, and a failure to work it out is silence.
 */
export async function closedFlowStateNote(
  cwd: string,
  flow: { id: string; status: FlowStatus },
): Promise<string | null> {
  if (!isTerminalFlowStatus(flow.status)) return null;
  try {
    return await uncommittedFlowStateNote(cwd, flow.id, await resolveFlowDir(cwd, flow.id));
  } catch {
    return null;
  }
}

/** The note `flow complete` prints: only after a PASSED completion, where the state is final. */
export async function completionStateNote(
  cwd: string,
  result: { passed: boolean; flow: { id: string; status: FlowStatus } },
): Promise<string | null> {
  return result.passed ? closedFlowStateNote(cwd, result.flow) : null;
}

async function printClosedFlowStateNote(cwd: string, flow: { id: string; status: FlowStatus }): Promise<void> {
  const text = await closedFlowStateNote(cwd, flow);
  if (text !== null) note(text);
}

/** Flow 565: the reason `flow list` shows for a closed flow, cut to 60 characters. */
const CLOSURE_REASON_WIDTH = 60;

function closureReasonShort(reason: string): string {
  return reason.length <= CLOSURE_REASON_WIDTH ? reason : `${reason.slice(0, CLOSURE_REASON_WIDTH - 1)}…`;
}

/** Flow 565: the `flow status` block of a closed flow — everything the operator was shown when they said yes. */
function printClosure(closure: FlowClosure): void {
  console.log(`  closed:  ${closure.kind} ${style.dim(`(from ${closure.fromStatus}${closure.fromPreviousStatus ? `, before that ${closure.fromPreviousStatus}` : ""})`)}`);
  console.log(`    reason:     ${closure.reason}`);
  console.log(`    by:         ${closure.closedBy.value ?? "unknown"} ${style.dim(`[${closure.closedBy.basis}]`)} at ${closure.closedAt}`);
  const host = closure.hostQuestion ? ` ${style.dim(`(${closure.hostQuestion.source}:${closure.hostQuestion.ref})`)}` : "";
  console.log(`    confirmed:  ${closure.confirmedVia}${host}; operator: ${closure.operatorWords.trim()}`);
  if (closure.supersededBy !== undefined) console.log(`    superseded by: ${closure.supersededBy}`);
  if (closure.pr !== undefined) console.log(`    PR:         ${closure.pr.url} ${style.dim(`(${closure.pr.state})`)}`);
  console.log(`    head:       ${closure.head ?? style.dim("unknown")}`);
  console.log(`    transition: ${closure.transition.allowed ? "allowed" : "not allowed"} ${style.dim(`(${closure.transition.detail})`)}`);
  const failing = closure.gates.filter((gate) => gate.status === "fail");
  console.log(`    failing gates: ${failing.length === 0 ? style.dim("none") : ""}`);
  for (const gate of failing) console.log(`      ${gate.name}: ${gate.detail}`);
  console.log(`    ${style.dim(`Undo with: keryx flow reopen <id> --reason "<why>"`)}`);
}

async function runStatus(args: string[]): Promise<void> {
  const id = requireId(args);
  const flow = await getService().get({ cwd: process.cwd(), id });
  // Flow 565: the flow state as stored, `closure` and `closureHistory` included.
  if (args.includes("--json")) {
    // Flow 571: an absent mode is reported as what it reads as, so no consumer has to know the default.
    console.log(JSON.stringify({ ...flow, delivery: readDelivery(flow) }, null, 2));
    return;
  }
  banner(`flow ${flow.id}`, flow.title);
  console.log(`  status:  ${flowStatusLabel(flow.status)}`);
  if (flow.status === "closed" && flow.closure) {
    printClosure(flow.closure);
  }
  if ((await readPackageStorage(process.cwd())) === "local") {
    console.log("  storage: local");
  }
  const completion = flow.signatures?.slice().reverse().find((signature) => signature.kind === "complete");
  if (flow.status === "done" && completion?.cleanCompletion !== undefined) {
    console.log(`  closure: ${completion.cleanCompletion ? "clean" : "completed with exceptions"}`);
    for (const exception of completion.exceptions ?? []) {
      console.log(`    ${exception.gate}: ${exception.detail}`);
      console.log(`      reason: ${exception.reason}; operator: ${exception.operatorWords} [${exception.confirmedVia}]`);
    }
  }
  // Flow 299 (AC6): a `completing` flow whose lock nobody holds is not being
  // completed by anyone. It was interrupted, and only `flow recover` moves it.
  if (await isCompletionInterrupted(process.cwd(), flow)) {
    console.log(`  ${style.yellow(WARN)} ${style.yellow(interruptedCompletionLine(flow.id))}`);
  } else if (flow.status === "completing") {
    console.log(`  ${style.dim(completionInProgressLine(flow.id))}`);
  }
  console.log(
    `  source:  ${flow.source.type}${flow.source.ref ? style.dim(` (${flow.source.ref})`) : ""}`,
  );
  const acLabel = flow.acChecksum ? style.green("frozen") : style.yellow("not frozen");
  console.log(`  AC:      ${acLabel}, ${Object.keys(flow.acConfirmed).length} confirmed`);
  console.log(`  PR:      ${flow.pr.url ? style.cyan(flow.pr.url) : style.dim("none")}`);
  for (const line of deliveryLines(flow)) console.log(line);
  // Flow 289, AC7: owner and the latest signature, in the same line style as
  // the rows above — no reader should have to open flow.json by hand to
  // learn who owns or last signed this flow.
  // The author of the outcome criterion. A flow without the field reads `unknown`,
  // and reading it writes nothing.
  console.log(`  outcome author: ${outcomeAuthorLine(flow)}`);
  // Where the flow came from. A flow without one, or with a kind this build does
  // not know, reads `unknown`; reading writes nothing and gates nothing.
  for (const line of originDetailLines(readOrigin(flow.origin), "  ")) console.log(line);
  console.log(
    `  owner:   ${flow.owner?.value ? `${flow.owner.value} ${style.dim(`[${flow.owner.basis}]`)}` : style.dim("not set")}`,
  );
  const latestSignature = flow.signatures?.at(-1);
  console.log(
    `  signed:  ${
      latestSignature
        ? `${latestSignature.identity.value ?? "unknown"} ${style.dim(`[${latestSignature.identity.basis}]`)} ${style.dim(`(${latestSignature.kind}, ${latestSignature.at})`)}${
            latestSignature.confirmation
              ? ` ${style.dim(`+ terminal token ${latestSignature.confirmation.tokenRef}`)}`
              : ""
          }`
        : style.dim("no signatures yet")
    }`,
  );
  if (flow.gates?.confirmation) {
    console.log(`  confirm: ${style.dim("required — `keryx flow confirm " + flow.id + "` from a terminal, then `flow complete --confirm-token`")}`);
  }

  const doneCount = flow.tasks.filter((task) => task.status === "done").length;
  const unresolvedTasks: string[] = [];
  heading(`Tasks (${doneCount}/${flow.tasks.length})`);
  for (const task of flow.tasks) {
    // Flow 209 AC6: the two v2 fields, on the screen an operator already reads.
    // Both were written, migrated and typed while nothing ever displayed them,
    // so an operator had to open flow.json to discover either — which is how a
    // field goes a release without anyone noticing it stayed at zero.
    const attempts = taskAttemptCount(task);
    const declared = task.dependsOn ?? [];
    // A bare count says "1 attempt(s)" for an attempt that failed and closed and
    // for an attempt that opened and never came back. Those call for different
    // acts on resume, so the openness — not just the number — is on the line.
    const resume = taskResumeState(task);
    const annotations = [
      ...(declared.length === 0 ? [] : [`depends on ${declared.join(", ")}`]),
      ...(attempts === 0 ? [] : [`${attempts} attempt(s)`]),
      ...(resume.kind === "unresolved" ? [`${resume.reason}: outcome UNKNOWN`] : []),
    ];
    statusLine(
      `${task.id} ${task.title}${annotations.length === 0 ? "" : ` ${style.dim(`[${annotations.join("; ")}]`)}`}`,
      task.status === "done",
      task.kind,
    );
    for (const line of taskPlanLines(task)) console.log(style.dim(line));
    if (resume.kind === "unresolved") {
      unresolvedTasks.push(task.id);
    }
  }
  if (unresolvedTasks.length > 0) {
    note(
      `${unresolvedTasks.join(", ")}: an attempt was opened and no end was recorded. Whether that work landed cannot be told from this record — resolve it before redoing or closing the task.`,
    );
  }

  heading("Recent history");
  for (const event of flow.history.slice(-5)) {
    console.log(
      `  ${style.dim(event.at)} ${event.event}${event.detail ? style.dim(`: ${event.detail}`) : ""}`,
    );
  }
  await printClosedFlowStateNote(process.cwd(), flow);
}

/**
 * The one sentence a resuming or handed-off agent needs, in words that differ
 * between the three answers it must not confuse.
 *
 * `unresolved` is deliberately phrased as ignorance rather than as a diagnosis.
 * "The previous agent crashed" would be a guess: an open attempt is equally
 * consistent with another agent still working, because the flow lock covers one
 * mutation and not one task. What is certain is only that no end was recorded,
 * and that this build cannot tell from the record whether the work landed.
 */
function resumeSummary(taskId: string, resume: TaskResumeState): string | null {
  switch (resume.kind) {
    case "done":
      return `${taskId} is already done.`;
    case "never-started":
      return `${taskId} has no recorded attempt: nothing has been tried yet.`;
    case "ended":
      return `${taskId} has ${resume.attempts} recorded attempt(s); the last one ended ${resume.outcome} at ${resume.at}. This would be attempt ${resume.attempts + 1}.`;
    case "unresolved":
      return resume.reason === "attempt-not-closed"
        ? `${taskId} has an attempt opened at ${resume.openedAt} that never recorded an end. Whether its work partially landed is UNKNOWN — this is not the same as "not started". Inspect the tree before redoing it, then close the attempt with \`keryx flow task attempt <flow> ${taskId} --outcome failed|blocked\` or \`keryx flow task done\`.${resume.detail ? ` Last detail: ${resume.detail}` : ""}`
        : `${taskId} has an attempt record this build cannot read as complete (${resume.reason}, ${resume.attempts} claimed). What was already tried is UNKNOWN — do not treat it as "not started".`;
  }
}

/** Print the resume state of the task the caller is about to pick up. */
function reportResume(taskId: string, resume: TaskResumeState): void {
  const summary = resumeSummary(taskId, resume);
  if (!summary) {
    return;
  }
  if (resume.kind === "unresolved") {
    console.log(`  ${style.yellow(WARN)} ${summary}`);
    return;
  }
  note(summary);
}

/**
 * Unresolved tasks OTHER than the one being handed back.
 *
 * A flow can have several tasks dispatched at once; reporting only the next one
 * would hide every other interrupted attempt behind it until it closed, which is
 * the same silence one task over.
 */
function reportOtherUnresolved(
  unresolved: ReadonlyArray<{ task: { id: string }; resume: TaskResumeState }>,
  exclude: string | null,
): void {
  const others = unresolved.filter((entry) => entry.task.id !== exclude);
  if (others.length === 0) {
    return;
  }
  heading(
    `${style.yellow(WARN)} ${others.length} other task(s) carry an attempt with no recorded end`,
  );
  for (const entry of others) {
    const summary = resumeSummary(entry.task.id, entry.resume);
    if (summary) {
      console.log(`  ${style.yellow(WARN)} ${summary}`);
    }
  }
}

/**
 * `keryx flow next` — the resume decision, computed from `dependsOn` (flow 209,
 * AC6).
 *
 * `flow-orchestrator` has documented "resume at the first task not done,
 * respecting `dependsOn` order" since the field was added, and until now nothing
 * computed it: `dependsOn` was written by `flow task add --depends`, migrated by
 * the store, typed in `types.ts`, and read by nothing. An agent resuming a flow
 * re-derived the order from prose, which is the same as not having the field.
 *
 * Exits non-zero when work remains and nothing is startable. That state is a
 * declared cycle or a typo, and reporting it as "nothing to do" would let a flow
 * close over open work.
 */
async function runNext(args: string[]): Promise<void> {
  const id = requireId(args);
  if (args.includes("--ready")) return runReady(getService(), id, args.includes("--json"));
  const decision = await getService().next({ cwd: process.cwd(), id });

  if (args.includes("--json")) {
    console.log(JSON.stringify(decision, null, 2));
    if (decision.kind === "blocked") {
      process.exitCode = 1;
    }
    return;
  }

  if (decision.kind === "ready") {
    console.log(
      `  ${style.cyan(symbols.arrow)} ${style.bold(decision.task.id)} ${decision.task.title} ${style.dim(`(${decision.task.kind})`)}`,
    );
    const declared = decision.task.dependsOn ?? [];
    note(
      declared.length === 0
        ? "no declared dependencies; this is the first task that is not done"
        : `all declared dependencies are done: ${declared.join(", ")}`,
    );
    // The line that used to be missing. Without it the two sentences above were
    // the WHOLE answer, and they read identically for a task nobody has touched
    // and a task an agent started and never closed.
    reportResume(decision.task.id, decision.resume);
    reportOtherUnresolved(decision.unresolved, decision.task.id);
    return;
  }

  if (decision.kind === "closed") {
    const text = closedFlowNextText(id);
    console.log(`  ${style.yellow(WARN)} ${text.charAt(0).toUpperCase()}${text.slice(1)}`);
    return;
  }

  if (decision.kind === "none") {
    console.log(`  ${style.green(symbols.ok)} Every task is done.`);
    reportOtherUnresolved(decision.unresolved, null);
    return;
  }

  heading(`${style.red(symbols.cross)} ${decision.blocked.length} task(s) remain and none can start`);
  for (const entry of decision.blocked) {
    console.log(
      `  ${style.red(symbols.cross)} ${style.bold(entry.task.id)} ${entry.task.title} ${style.dim(`waiting on ${entry.waitingOn.join(", ")}`)}`,
    );
  }
  note(
    "A dependency that is not done, does not exist, or forms a cycle. `keryx flow check` names which.",
  );
  reportOtherUnresolved(decision.unresolved, null);
  process.exitCode = 1;
}

async function runSimple(args: string[], action: "freeze" | "start" | "unblock"): Promise<void> {
  const skipPrompt = action === "freeze" && (args.includes("--yes") || process.env["KERYX_NONINTERACTIVE"] === "1");
  const id = requireId(args.filter((arg) => arg !== "--yes"));
  let unmarked: string[] = [];
  let interactive = false;
  // Only warn or ask when the freeze can actually happen; otherwise the service's own error surfaces.
  if (action === "freeze" && (await freezeCanProceed(process.cwd(), id))) {
    unmarked = await unmarkedCriteria(process.cwd(), id);
    if (unmarked.length > 0) {
      const names = unmarked.join(", ");
      console.log(
        `  ${style.yellow(WARN)} warning: no verification kind on ${names} — add [verify: …] or accept them unclassified`,
      );
      interactive = !skipPrompt && freezePromptIo.interactive();
      if (interactive && !(await freezePromptIo.ask(`freeze without a verification kind on ${names}? [Y/n] `))) {
        // The operator's own answer, not a gate: nothing was written, the flow stays as it was.
        console.log(`  ${style.dim("Freeze cancelled: the flow is unchanged.")}`);
        return;
      }
    }
  }
  const flow = await getService()[action]({ cwd: process.cwd(), id });
  console.log(`  ${style.green(symbols.ok)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)}`);
  if (action === "freeze") {
    if (unmarked.length > 0) {
      await journalUnmarkedWarning(process.cwd(), flow.id, unmarked, interactive);
    }
    await printAcKindDistribution(process.cwd(), flow.id);
  }
}

/**
 * Read-only: would `service.freeze` get past its own status and criteria checks?
 * Any doubt answers false, so the service call runs unwarned and its error surfaces.
 */
async function freezeCanProceed(cwd: string, id: string): Promise<boolean> {
  return (await freezePrecondition({ cwd, id })).ok;
}

/**
 * Test seam for the freeze confirmation: whether a human is at the terminal and
 * what they answer. Lives in the command layer; the service-layer freeze never
 * prompts and never refuses. The prompt defaults to proceeding ([Y/n]): an empty
 * answer, "y" or "yes" freezes; only an explicit "n" or "no" stops it.
 */
export const freezePromptIo: {
  interactive: () => boolean;
  ask: (question: string) => Promise<boolean>;
} = {
  // A test run or CI inherits a terminal without a human at it: never prompt there.
  interactive: () =>
    Boolean(process.stdin.isTTY && process.stdout.isTTY) && process.env["NODE_ENV"] !== "test" && !process.env["CI"],
  ask: async (question) => freezeAnswerProceeds(await askInTerminal(question)),
};

/** The freeze prompt defaults to proceeding: an empty answer, y or yes freezes; only an explicit n or no cancels. */
export function freezeAnswerProceeds(raw: string): boolean {
  const answer = raw.trim().toLowerCase();
  return !(answer === "n" || answer === "no");
}

/** Ids of the criteria with no verification kind. Reporting only: a read failure yields none. */
async function unmarkedCriteria(cwd: string, id: string): Promise<string[]> {
  try {
    const { report } = await getService().acKinds({ cwd, id });
    return Object.entries(report.criteria)
      .filter(([, record]) => record.kind === "unclassified")
      .map(([criterionId]) => criterionId);
  } catch {
    return [];
  }
}

/**
 * Leave the warning where the next reader of the flow will find it; after an
 * interactive "yes" it records the operator's decision instead.
 */
async function journalUnmarkedWarning(cwd: string, id: string, unmarked: string[], accepted: boolean): Promise<void> {
  const names = unmarked.join(", ");
  try {
    const dir = await resolveFlowDir(cwd, id);
    await appendJournal(
      cwd,
      dir,
      new Date().toISOString(),
      accepted
        ? `operator froze without a verification kind on ${names}`
        : `warning: no verification kind on ${names} — add [verify: …] or accept them unclassified`,
    );
  } catch {
    // Reporting only; the freeze already happened.
  }
}

/**
 * Acceptance layer W0: the kind distribution `flow freeze` prints after the
 * freeze. REPORTS, NEVER REFUSES — it runs after the freeze has been written and
 * swallows its own failures, so nothing about a kind (or a malformed marker) can
 * change the outcome of the freeze that already happened.
 */
async function printAcKindDistribution(cwd: string, id: string): Promise<void> {
  try {
    const { report, errors } = await getService().acKinds({ cwd, id });
    for (const line of renderAcKindDistribution(report)) {
      console.log(`  ${style.dim(line)}`);
    }
    for (const error of errors) {
      console.log(`  ${style.yellow(WARN)} ${error.id}: ${error.message} ${style.dim("(read as unclassified)")}`);
    }
    if (errors.length > 0) {
      note(`\`keryx flow ac kinds ${id}\` names each malformed marker. The freeze went through: a kind never refuses one.`);
    }
  } catch {
    // Reporting only. A failure to read the distribution must not turn a successful freeze into an error.
  }
}

/**
 * Acceptance layer W0: `keryx flow ac kinds <id> [--json]` — the distribution and
 * the per-criterion kind, read from the flow's current criteria file. Read-only.
 * Exits non-zero on a malformed marker (naming the criterion), zero otherwise;
 * an `unclassified` criterion is not an error.
 */
async function runAcKinds(args: string[]): Promise<void> {
  const asJson = args.includes("--json");
  const { positionals } = parseAcArgs(
    args.filter((arg) => arg !== "--json"),
    "kinds",
    [],
    1,
  );
  const id = requireId(positionals);
  const { report, errors } = await getService().acKinds({ cwd: process.cwd(), id });
  if (errors.length > 0) {
    process.exitCode = 1;
  }
  if (asJson) {
    console.log(JSON.stringify({ ...report, errors }, null, 2));
    return;
  }
  heading(`Flow ${report.flowId}: acceptance kinds`);
  for (const [criterionId, record] of Object.entries(report.criteria)) {
    console.log(`  ${style.bold(criterionId.padEnd(5))} ${describeAcKind(record)}`);
  }
  console.log("");
  for (const line of renderAcKindDistribution(report)) {
    console.log(`  ${line}`);
  }
  console.log(`  ${renderAcSensitivityLine(report)}`);
  for (const error of errors) {
    console.error(`${style.red(symbols.cross)} ${error.id}: ${error.message}`);
  }
}

const TASK_CHECK_USAGE = 'keryx flow task check <id> <taskId> --command "<command>" | --clear';

async function runTask(args: string[]): Promise<void> {
  const sub = args[0];
  if (sub === "add") {
    const id = requireId(args.slice(1));
    const title = optionValue(args, "--title");
    if (!title) {
      throw new Error('Usage: keryx flow task add <id> --title "<t>" [--kind context|implement|test|verify|review|docs] [--depends T1,T2] [--check "<command>"]');
    }
    const dependsRaw = optionValue(args, "--depends");
    const dependsOn = dependsRaw
      ? dependsRaw.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean)
      : undefined;
    const flow = await getService().taskAdd({
      cwd: process.cwd(),
      id,
      title,
      kind: parseTaskKind(optionValue(args, "--kind")),
      dependsOn,
      check: optionValue(args, "--check"),
    });
    console.log(`  ${style.green(symbols.ok)} Added ${style.bold(flow.tasks[flow.tasks.length - 1]?.id ?? "task")} to flow ${flow.id}`);
    return;
  }
  if (sub === "check") {
    const id = positional(args, 1);
    const taskId = positional(args, 2);
    const command = optionValue(args, "--command");
    const clear = args.includes("--clear");
    if (!id || !taskId || (command === undefined) !== clear) throw new Error(`Usage: ${TASK_CHECK_USAGE}`);
    const flow = await getService().taskCheck({ cwd: process.cwd(), id, taskId, command: command ?? null });
    const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
    console.log(`  ${style.green(symbols.ok)} ${style.bold(task?.id ?? taskId)} check: ${task?.check ?? "none"}`);
    return;
  }
  if (sub === "depends") {
    const id = positional(args, 1);
    const taskId = positional(args, 2);
    const on = optionValue(args, "--on");
    const reason = optionValue(args, "--reason");
    if (!id || !taskId || on === undefined || !reason) {
      throw new Error(
        'Usage: keryx flow task depends <id> <taskId> --on T1,T2|none --reason "<why>"',
      );
    }
    // `--on none` and `--on ""` both mean "no dependencies". Spelling the empty
    // case explicitly keeps clearing the field from looking like a forgotten flag.
    const dependsOn =
      on.trim().toLowerCase() === "none" || on.trim() === ""
        ? []
        : on.split(",").map((value) => value.trim()).filter(Boolean);
    const flow = await getService().taskDepends({ cwd: process.cwd(), id, taskId, dependsOn, reason });
    const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
    const now = task?.dependsOn ?? [];
    console.log(
      `  ${style.green(symbols.ok)} ${style.bold(task?.id ?? taskId)} depends on ` +
        `${now.length > 0 ? style.cyan(now.join(", ")) : style.dim("nothing")}`,
    );
    return;
  }
  if (sub === "plan") {
    return runTaskPlan(getService(), args.slice(1));
  }
  if (sub === "done") {
    const id = positional(args, 1);
    const taskId = positional(args, 2);
    if (!id || !taskId) {
      throw new Error(
        'Usage: keryx flow task done <id> <taskId> [--disposition completed|blocked|failed|skipped] [--reason "<why>"] [--ac AC1,AC2] [--evidence <path|ref>,...] [--result <result.json> --resolved <resolved.json>]',
      );
    }
    const disposition = parseDisposition(optionValue(args, "--disposition"));
    const reason = optionValue(args, "--reason");
    // `acRefs` and `evidenceRefs` have been in the task schema since v2 with no
    // way to set them from the command line, so every task in every flow of
    // this programme carries two empty arrays where the trace from work to
    // criterion was supposed to be. The fields were not missing; the writer
    // was.
    const acRefs = listOption(args, "--ac");
    const evidenceRefs = listOption(args, "--evidence");
    const resultFile = optionValue(args, "--result");
    const resolvedFile = optionValue(args, "--resolved");
    const flow = await getService().taskDone({
      cwd: process.cwd(),
      id,
      taskId,
      disposition,
      reason,
      acRefs,
      evidenceRefs,
      projectContext: { resultFile, resolvedFile },
    });
    const done = flow.tasks.filter((task) => task.status === "done").length;
    console.log(`  ${style.green(symbols.ok)} Task ${style.bold(taskId.toUpperCase())} done ${style.dim(`(${done}/${flow.tasks.length})`)}`);
    // Say it here rather than at `flow complete`, where the flow is already
    // being closed and the fix is a round trip away.
    if (disposition === "skipped" && !reason?.trim()) {
      note(
        'A skipped task without --reason "<why>" fails the task gate at `keryx flow complete`. ' +
          "Re-run with a reason to record why the work was not needed.",
      );
    }
    if (disposition === "blocked") {
      note(
        "A blocked task fails the task gate at `keryx flow complete` — it is recorded as terminal, " +
          "but the work did not happen. Resolve it, or close it as skipped with a reason.",
      );
    }
    return;
  }
  if (sub === "lane") return await runTaskLane(getService(), args.slice(1));
  if (sub === "attempt") {
    const id = positional(args, 1);
    const taskId = positional(args, 2);
    if (!id || !taskId) {
      throw new Error(
        `Usage: keryx flow task attempt <id> <taskId> --outcome ${ATTEMPT_CLI_OUTCOMES.join("|")} [--detail "<what happened>"]`,
      );
    }
    const flow = await getService().taskAttempt({
      cwd: process.cwd(),
      id,
      taskId,
      outcome: parseAttemptOutcome(optionValue(args, "--outcome")),
      detail: optionValue(args, "--detail"),
    });
    const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
    console.log(
      `  ${style.green(symbols.ok)} Attempt recorded on ${style.bold(taskId.toUpperCase())} ${style.dim(`(count ${task ? taskAttemptCount(task) : 0})`)}`,
    );
    return;
  }
  throw new Error("Usage: keryx flow task <add|plan|check|depends|done|lane|attempt> ...");
}

async function runOwner(args: string[]): Promise<void> {
  const sub = args[0];
  if (sub === "set") {
    const id = requireId(args.slice(1));
    const owner = optionValue(args, "--owner");
    const reason = optionValue(args, "--reason");
    if (!owner || !reason) {
      throw new Error('Usage: keryx flow owner set <id> --owner "<name>" --reason "<why>"');
    }
    const flow = await getService().ownerSet({ cwd: process.cwd(), id, owner, reason });
    console.log(
      `  ${style.green(symbols.ok)} Owner ${style.cyan(symbols.arrow)} ${style.bold(flow.owner?.value ?? owner)}`,
    );
    return;
  }
  throw new Error('Usage: keryx flow owner set <id> --owner "<name>" --reason "<why>"');
}

const OUTCOME_AUTHOR_USAGE = 'Usage: keryx flow outcome author <id> agent|human --reason "<why>"';

async function runOutcome(args: string[]): Promise<void> {
  if (args[0] !== "author") {
    throw new Error(OUTCOME_AUTHOR_USAGE);
  }
  // `<id> <agent|human>` are the two positionals; `--reason`'s value is not one of them.
  const rest = args.slice(1);
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (arg === "--reason") {
      i += 1;
    } else if (!arg.startsWith("--")) {
      positionals.push(arg);
    }
  }
  const id = positionals[0];
  const author = positionals[1];
  if (!id || author === undefined || positionals.length > 2) {
    throw new Error(OUTCOME_AUTHOR_USAGE);
  }
  // The previous value and whether anything was written come back from inside the
  // service's lock, so the message describes this call and not a racing read.
  const result = await getService().outcomeAuthorSet({
    cwd: process.cwd(),
    id,
    author,
    reason: optionValue(rest, "--reason") ?? "",
  });
  const after = effectiveOutcomeAuthor(result.flow);
  console.log(
    result.changed
      ? `  ${style.green(symbols.ok)} Outcome author ${result.previous} ${style.cyan(symbols.arrow)} ${style.bold(after)}`
      : `  ${style.dim(symbols.bullet)} Outcome author already ${style.bold(after)}; nothing written`,
  );
}

const ORIGIN_USAGE =
  'Usage: keryx flow origin set <id> human-request|agent-finding|agent-proposal|unknown --reason "<why>" [--quote "<verbatim>"] [--source "<ref>"]';

/** `flow origin set`: change where a flow came from. Journaled; works on any flow; never gates. */
async function runOrigin(args: string[]): Promise<void> {
  if (args[0] !== "set") {
    throw new Error(ORIGIN_USAGE);
  }
  // `<id> <kind>` are the two positionals; the values of --reason, --quote and --source are not.
  const rest = args.slice(1);
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (arg === "--reason" || arg === "--quote" || arg === "--source") {
      i += 1;
    } else if (!arg.startsWith("--")) {
      positionals.push(arg);
    }
  }
  const id = positionals[0];
  const kind = positionals[1];
  if (!id || kind === undefined || positionals.length > 2) {
    throw new Error(ORIGIN_USAGE);
  }
  const result = await getService().originSet({
    cwd: process.cwd(),
    id,
    kind,
    reason: optionValue(rest, "--reason") ?? "",
    quote: textFlag(rest, "--quote"),
    source: textFlag(rest, "--source"),
  });
  if (result.note !== undefined) {
    console.log(`  ${style.yellow(WARN)} ${result.note}`);
    console.log(`  ${style.dim(symbols.bullet)} Origin stays ${style.bold(result.previous)}; nothing written`);
    return;
  }
  console.log(
    result.changed
      ? `  ${style.green(symbols.ok)} Origin ${result.previous} ${style.cyan(symbols.arrow)} ${style.bold(result.next)}`
      : `  ${style.dim(symbols.bullet)} Origin already ${style.bold(result.next)}; nothing written`,
  );
}

const EVIDENCE_PLACEHOLDERS = new Set(["n/a", "na", "none", "-", "tbd", "todo", "ref"]);

/**
 * A note names evidence when it carries an `evidence:` label (case-insensitive) followed by a non-empty reference:
 * the text up to the end of the note or the next `;`, trimmed, that is not a placeholder (`n/a`, `na`, `none`, `-`,
 * `tbd`, `todo`, `ref`) after surrounding punctuation is stripped. The label needs a word boundary before it that is not a hyphen, so `no-evidence: x` does not count.
 * Nothing else is inferred from the note.
 */
export function noteNamesEvidence(note?: string): boolean {
  if (note === undefined) return false;
  for (const match of note.matchAll(/(?<![\w-])evidence:([^;]*)/gi)) {
    // Surrounding punctuation, symbols and whitespace never make a reference: `n/a.`, `(none)`, `<ref>` and a bare dash all strip to a placeholder or nothing.
    const ref = (match[1] ?? "").replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "");
    if (ref !== "" && !EVIDENCE_PLACEHOLDERS.has(ref.toLowerCase())) return true;
  }
  return false;
}

/**
 * Flow 423: a criterion that claims `sensitive: <how>` is confirmed with a note carrying `evidence: <ref>` for that
 * run. Warns, never refuses — the confirmation already happened and this reads kinds in the command layer only.
 */
async function warnUnevidencedSensitivity(cwd: string, id: string, criterion: string, noteText: string | undefined): Promise<void> {
  try {
    const { report } = await getService().acKinds({ cwd, id });
    const record = report.criteria[criterion.toUpperCase()];
    if ((record?.kind !== "exec" && record?.kind !== "invariant") || record.sensitivity === undefined) return;
    if (noteNamesEvidence(noteText)) return;
    console.log(`  ${style.yellow(WARN)} warning: ${criterion.toUpperCase()} claims sensitive: ${record.sensitivity}, but --note has no "evidence: <ref>" (e.g. evidence: abc1234 revert run)`);
  } catch {
    // Reporting only.
  }
}

async function runAc(args: string[]): Promise<void> {
  const sub = args[0];
  if (sub === "confirm") {
    const { positionals, values } = parseAcArgs(args.slice(1), "confirm", AC_CONFIRM_FLAGS, 2);
    const id = positionals[0];
    const criterion = positionals[1];
    if (!id || !criterion) {
      throw new Error('Usage: keryx flow ac confirm <id> <ACn> [--note "<evidence>"] [--signed-by "<name>"]');
    }
    const cwd = process.cwd();
    const flow = await getService().acConfirm({
      cwd,
      id,
      criterion,
      note: values.get("--note"),
      ...(await signerIdentityArgs(cwd, values.get("--signed-by"))),
    });
    console.log(`  ${style.green(symbols.ok)} Confirmed ${style.bold(criterion.toUpperCase())} ${style.dim(`(${Object.keys(flow.acConfirmed).length} total)`)}`);
    await warnUnevidencedSensitivity(cwd, id, criterion, values.get("--note"));
    const signature = flow.signatures?.at(-1);
    if (signature) {
      note(`Signed: ${signature.identity.value ?? "unknown"} [${signature.identity.basis}] — ${signature.identity.source}`);
    }
    return;
  }
  if (sub === "update") {
    const { positionals, values } = parseAcArgs(args.slice(1), "update", AC_UPDATE_FLAGS, 1);
    const id = requireId(positionals);
    const reason = values.get("--reason");
    const criterion = values.get("--criterion");
    const text = values.get("--text");
    if ((criterion === undefined) !== (text === undefined)) {
      throw new Error(
        'Usage: keryx flow ac update <id> --criterion ACn --text "<criterion>" --reason "<why>" ' +
          '(both --criterion and --text together), or keryx flow ac update <id> --reason "<why>" (neither).',
      );
    }
    if (!reason) {
      throw new Error(
        'Usage: keryx flow ac update <id> --reason "<why>" [--criterion ACn --text "<criterion>"]',
      );
    }
    // Was `criterion` already one of the known ACs, or is this call about to
    // APPEND the next unused one? Read before the mutation — `acUpdate`
    // itself makes exactly this same check internally (service.ts) to decide
    // whether to replace a line or append one, but its return value is a
    // plain `FlowState` with nowhere to report which one happened, so the
    // caller re-asks the same read-only question via `acCriterionKnown`
    // (service.ts) rather than the service widening its return shape for one
    // CLI print line, and rather than this file reaching past the facade into
    // `../flow/store` itself (that direct import is exactly the
    // `client-imports-core-internal` bypass `import-policy.live.test.ts`
    // ratchets down — `flow` already has a facade in `service.ts`).
    const cwd = process.cwd();
    const wasKnownCriterion = criterion === undefined ? false : await acCriterionKnown({ cwd, id, criterion });
    await getService().acUpdate({ cwd, id, reason, criterion, text });
    if (criterion && text) {
      // `validateCriterionName` again here — cheap and guaranteed not to
      // throw a second time (the `acCriterionKnown` call above already ran
      // it once and would have thrown by now if `criterion` were malformed)
      // — so the printed label is the same trimmed-and-uppercased name that
      // landed in the file, not the raw flag value.
      console.log(
        `  ${style.green(symbols.ok)} ${style.bold(validateCriterionName(criterion))} ${wasKnownCriterion ? "rewritten" : "appended"}; ` +
          `${style.dim("acceptance criteria re-frozen, prior confirmations cleared")}.`,
      );
    } else {
      console.log(`  ${style.green(symbols.ok)} Acceptance criteria re-frozen; ${style.dim("prior confirmations cleared")}.`);
    }
    return;
  }
  if (sub === "kinds") {
    return await runAcKinds(args.slice(1));
  }
  if (sub === "reseal") {
    const { positionals, values } = parseAcArgs(args.slice(1), "reseal", AC_RESEAL_FLAGS, 1);
    const id = requireId(positionals);
    const reason = values.get("--reason");
    if (!reason) {
      throw new Error('Usage: keryx flow ac reseal <id> --reason "<why the checksum is stale>"');
    }
    const flow = await getService().acReseal({ cwd: process.cwd(), id, reason });
    console.log(
      `  ${style.green(symbols.ok)} Checksum re-sealed over the unchanged file; ` +
        `${style.dim(`${Object.keys(flow.acConfirmed).length} confirmation(s) kept`)}.`,
    );
    return;
  }
  throw new Error(
    'Usage: keryx flow ac <confirm <id> <ACn> | update <id> --reason "<why>" [--criterion ACn --text "<criterion>"] | reseal <id> --reason "<why>" | kinds <id> [--json]> ...',
  );
}

/**
 * Flow 328, AC1: `keryx flow check-ac <id> [--diff <ref>|--pr <n>] [--json] [--refresh]`.
 * ADVISORY ONLY — reads the flow's FROZEN acceptance criteria and the change,
 * reports per criterion, and NEVER changes flow state or confirms an AC (this
 * command never touches `getService()` at all).
 *
 * `--refresh` (review finding, item 5): `CheckAcOptions.noCache` existed from
 * the start but nothing ever set it — this is the CLI flag it was written
 * for, matching the `--refresh` this repository already uses for the same
 * "the cache exists, ask anyway" shape (`providers status --refresh`, `learn
 * accept --refresh`).
 */
async function runCheckAcCommand(args: string[]): Promise<void> {
  const id = requireId(args);
  const diffRef = optionValue(args, "--diff");
  const prRaw = optionValue(args, "--pr");
  if (diffRef !== undefined && prRaw !== undefined) {
    throw new Error("Usage: keryx flow check-ac <id> [--diff <ref>|--pr <n>] [--json] [--refresh] — --diff and --pr are mutually exclusive.");
  }
  let pr: number | undefined;
  if (prRaw !== undefined) {
    pr = Number.parseInt(prRaw, 10);
    if (!Number.isFinite(pr) || pr <= 0) {
      throw new Error(`Invalid --pr "${prRaw}": expected a positive PR number.`);
    }
  }
  const asJson = args.includes("--json");
  const refresh = args.includes("--refresh");
  const result = await runCheckAc(process.cwd(), id, {
    ...(diffRef !== undefined ? { diffRef } : {}),
    ...(pr !== undefined ? { pr } : {}),
    ...(refresh ? { noCache: true } : {}),
  });

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      renderAcCheckReport({
        flowId: result.flowId,
        verdicts: result.verdicts,
        jevAsked: result.jevAsked,
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
        at: result.at,
        criteriaChecksum: result.criteriaChecksum,
        diffHash: result.diffHash,
      }),
    );
    if (result.cached) {
      note("(cached result — the diff and criteria checksum matched a prior check; nothing was re-asked. `--refresh` bypasses the cache.)");
    }
    if (result.jevError !== undefined) {
      note(`Jev could not be reached: ${result.jevError}`);
    }
    if (!result.acCheckEnabled) {
      note('`review.jev.ac_check` is not enabled for this project (.metaproject/tasks.config.json: `{"review":{"jev":{"ac_check":true}}}`) — deterministic evidence only, Jev was not asked.');
    }
  }
}

/** Flow 328, AC5: the one-line advisory notice — never blocking, and silent when the opt-in is off. */
async function printAcCheckAdvisory(cwd: string, id: string): Promise<void> {
  const outcome = await tryAdvisoryCheckAc(cwd, id);
  if (outcome === undefined) return;
  if ("error" in outcome) {
    note(`acceptance-criteria check (advisory) could not run: ${outcome.error}`);
    return;
  }
  note(renderAcCheckAdvisoryNotice(outcome.verdicts));
}

async function runBase(args: string[]): Promise<void> {
  const base = baseBranchOption(optionValue(args, "--base"));
  const reason = textFlag(args, "--reason");
  if (args[0] !== "set" || !base || !reason?.trim()) {
    throw new Error('Usage: keryx flow base set <id> --base <branch> --reason "<why>"');
  }
  const flow = await getService().baseSet({
    cwd: process.cwd(), id: requireId(args.slice(1)), base, reason,
  });
  console.log(`  ${style.green(symbols.ok)} Flow ${flow.id} base: ${flow.baseBranch}`);
}

async function runImplemented(args: string[]): Promise<void> {
  const id = requireId(args);
  const prUrl = optionValue(args, "--pr");
  if (!prUrl) {
    throw new Error("Usage: keryx flow implemented <id> --pr <draft PR url>");
  }
  const fixOf = textFlag(args, "--fix-of");
  const flow = await getService().implemented({ cwd: process.cwd(), id, prUrl, fixOf });
  console.log(
    `  ${style.green(symbols.ok)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)} ${style.dim(`(PR: ${prUrl})`)}`,
  );
  await printAcCheckAdvisory(process.cwd(), flow.id);
}

/**
 * The notes `flow complete` prints under a passing completion (flow 289 AC8,
 * flow 299 AC3/AC8). They never present a stated or derived identity, or a
 * spent confirmation token, as proof that a human signed.
 */
export function completionSignatureNotes(signature: FlowSignature): string[] {
  const caveat =
    signature.identity.basis === "unknown"
      ? "no identity was available; this completion is signed as unknown."
      : `this is a ${signature.identity.basis} claim (${signature.identity.source}), not proof a human signed.`;
  const notes = [`Signed by: ${signature.identity.value ?? "unknown"} [${signature.identity.basis}] — ${caveat}`];
  if (signature.confirmation) {
    notes.push(
      `Confirmed with terminal token ${signature.confirmation.tokenRef} (minted ${signature.confirmation.mintedAt}) — ` +
        CONFIRMATION_CAVEAT,
    );
  }
  return notes;
}

function printGateOutcomes(gates: readonly GateOutcome[], hint?: (gate: GateOutcome) => string | undefined): void {
  for (const gate of gates) {
    const mark =
      gate.status === "pass"
        ? style.green(symbols.ok)
        : gate.status === "skipped"
          ? style.gray(symbols.off)
          : style.red(symbols.cross);
    // A failing gate has to say WHICH condition failed and for which findings —
    // one line per condition rather than one line per gate, because the review
    // gate reports five and a single wrapped line hides four of them.
    const [first = "", ...rest] = gate.detail.split(" | ");
    console.log(`  ${mark} ${gate.name} ${style.dim(`(${first}${rest.length === 0 ? ")" : ""}`)}`);
    for (const [index, line] of rest.entries()) {
      console.log(`      ${style.dim(`${line}${index === rest.length - 1 ? ")" : ""}`)}`);
    }
    const fix = gate.status === "fail" ? hint?.(gate) : undefined;
    if (fix !== undefined) console.log(`      ${style.cyan(symbols.arrow)} ${fix}`);
  }
}

/**
 * `keryx flow check-complete <id> [--merged <commit>] [--json]` (flow 364,
 * AC4): every gate `flow complete` would evaluate, plus the PR's merge state,
 * with nothing written. Exit 0 when `complete` would pass, 1 when it would not,
 * 2 (with `--json`: an `{error}` object) when the check could not run.
 */
async function runCheckComplete(args: string[]): Promise<void> {
  const asJson = args.includes("--json");
  let result: FlowCompletionCheck;
  try {
    result = await getService().checkComplete({
      cwd: process.cwd(),
      id: requireId(args),
      mergedCommit: optionValue(args, "--merged"),
      confirmToken: optionValue(args, "--confirm-token"),
    });
  } catch (error) {
    // Review A-003: under --json a check that could not run is still JSON, and
    // exits 2 — never the 1 that means "ran, and complete would not pass".
    if (!asJson) throw error;
    console.log(JSON.stringify({ error: { message: error instanceof Error ? error.message : String(error) } }, null, 2));
    process.exitCode = 2;
    return;
  }
  process.exitCode = result.passed ? 0 : 1;
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  heading(
    result.passed
      ? `${style.green(symbols.ok)} flow check-complete ${result.id}: would pass`
      : `${style.yellow(symbols.cross)} flow check-complete ${result.id}: would not pass`,
  );
  const transitionMark = result.transition.allowed ? style.green(symbols.ok) : style.red(symbols.cross);
  console.log(`  ${transitionMark} status ${style.dim(`(${result.transition.detail})`)}`);
  const mergeMark = result.merge.state === "merged" ? style.green(symbols.ok) : style.yellow(symbols.off);
  console.log(`  ${mergeMark} merge ${style.dim(`(${result.merge.state}: ${result.merge.detail})`)}`);
  printGateOutcomes(result.gates, (gate) => completionFixHint(gate, result.id));
  note('Known exceptions: flow complete --accept-gate <gate|review:condition> --reason "<why>"; requires a fresh operator confirmation. Mandatory gates cannot be accepted.');
  note("Nothing was written: no status change, no completion attempt, no signature, no spent token.");
}

async function runComplete(args: string[]): Promise<void> {
  const id = requireId(args);
  const cwd = process.cwd();
  const result = await getService().complete({
    cwd,
    id,
    comment: args.includes("--comment"),
    mergedCommit: optionValue(args, "--merged"),
    ...(await signerIdentityArgs(cwd, optionValue(args, "--signed-by"))),
    confirmToken: optionValue(args, "--confirm-token"),
    acceptGates: acceptedGateArgs(args),
    reason: optionValue(args, "--reason"),
    confirmExceptions: async (selected, context) => {
      const flow = await getService().get({ cwd, id });
      return confirmCompletionExceptions(args, selected, flow.id, cwd, {}, context);
    },
  });

  heading(
    result.passed
      ? `${style.green(symbols.ok)} flow complete: DONE`
      : `${style.yellow(symbols.cross)} flow complete: returned to in-progress`,
  );
  printGateOutcomes(result.gates);
  const completion = result.flow.signatures?.slice().reverse().find((signature) => signature.kind === "complete");
  if (result.passed && completion?.cleanCompletion === false) note("Completed with exceptions — failing gate outcomes are preserved, not reported as passed.");
  if (result.passed) {
    const signature = result.flow.signatures?.at(-1);
    if (signature) {
      for (const line of completionSignatureNotes(signature)) note(line);
    }
  }
  if (result.passed && result.issueComment) {
    if (result.flow.source.type === "github-issue") {
      console.log("");
      console.log(
        result.commented
          ? `  ${style.green(symbols.ok)} Issue comment posted.`
          : `  ${style.cyan(symbols.arrow)} Suggested issue comment:`,
      );
      if (!result.commented) {
        console.log("");
        console.log(result.issueComment);
      }
    } else {
      note("No source issue. Ask the user whether to create a ticket for the record.");
    }
  }
  await printAcCheckAdvisory(cwd, id);
  const closing = await completionStateNote(cwd, result);
  if (closing !== null) note(closing);
  process.exitCode = result.passed ? 0 : 1;
}

async function runBlock(args: string[]): Promise<void> {
  const id = requireId(args);
  const reason = optionValue(args, "--reason");
  if (!reason) {
    throw new Error('Usage: keryx flow block <id> --reason "<why>"');
  }
  const flow = await getService().block({ cwd: process.cwd(), id, reason });
  console.log(`  ${style.yellow(symbols.cross)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)}`);
}

async function runSchema(args: string[]): Promise<void> {
  const json = `${JSON.stringify(flowStateSchema(), null, 2)}\n`;
  const out = optionValue(args, "--out");
  if (out) {
    const target = path.isAbsolute(out) ? out : path.join(process.cwd(), out);
    await writeFileAtomic(target, json);
    console.log(`  ${style.green(symbols.ok)} Wrote flow-state schema ${style.cyan(symbols.arrow)} ${out}`);
    return;
  }
  process.stdout.write(json);
}

async function runCheck(): Promise<void> {
  const result = await getService().check({ cwd: process.cwd() });
  if (result.ok) {
    console.log(`  ${style.green(symbols.ok)} All flows are consistent.`);
  } else {
    heading(`${style.red(symbols.cross)} flow check: ${result.issues.length} issue(s)`);
    for (const issue of result.issues) {
      console.log(`  ${style.red(symbols.cross)} ${style.dim(`[${issue.kind}]`)} ${style.bold(issue.flow)}: ${issue.message}`);
    }
    process.exitCode = 1;
  }
  // Flow 384: warnings never change the exit code — an uncommitted folder is
  // the normal state between `flow init` and the first commit.
  for (const warning of result.warnings) {
    console.log(`  ${style.yellow(WARN)} ${warning.message}`);
  }
}

/**
 * Flow 565: `keryx flow close <id> --kind <landed|abandoned|superseded> --reason "<why>" [--pr <url>]
 * [--superseded-by <flow-id|url>] [--signed-by "<name>"] [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]`.
 * The service refuses bad arguments, a terminal status and a flow that passes its gates before anyone is
 * asked; the operator then answers the question on the terminal or through the host. Where neither can ask, the
 * refusal prints the exact question, so an agent runs this once to learn what to ask.
 */
async function runClose(args: string[]): Promise<void> {
  const id = requireId(args);
  const cwd = process.cwd();
  const flow = await getService().close({
    cwd,
    id,
    kind: optionValue(args, "--kind"),
    reason: optionValue(args, "--reason"),
    pr: optionValue(args, "--pr"),
    supersededBy: optionValue(args, "--superseded-by"),
    ...(await signerIdentityArgs(cwd, optionValue(args, "--signed-by"))),
    confirm: (question, snapshot) => confirmOperatorAction({ question, details: closeDetails(snapshot.check, snapshot), args, cwd, label: "flow close" }),
  });
  const closure = flow.closure;
  console.log(
    `  ${style.green(symbols.ok)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)}${closure ? ` ${style.dim(`(${closure.kind})`)}` : ""}`,
  );
  if (closure) {
    note(`failing gates at closing: ${closure.gates.filter((gate) => gate.status === "fail").map((gate) => gate.name).join(", ") || "none"}`);
  }
  note(`Undo with: keryx flow reopen ${flow.id} --reason "<why>"`);
  await printClosedFlowStateNote(cwd, flow);
}

/** Flow 565: `keryx flow reopen <id> --reason "<why>" [--signed-by "<name>"] [--answered-by … --question-text … --answer-text …]`. */
async function runReopen(args: string[]): Promise<void> {
  const id = requireId(args);
  const cwd = process.cwd();
  const flow = await getService().reopen({
    cwd,
    id,
    reason: optionValue(args, "--reason"),
    ...(await signerIdentityArgs(cwd, optionValue(args, "--signed-by"))),
    confirm: (question) => confirmOperatorAction({ question, args, cwd, label: "flow reopen" }),
  });
  console.log(`  ${style.green(symbols.ok)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)}`);
}

async function runRenumber(args: string[]): Promise<void> {
  const ref = requireId(args);
  const to = optionValue(args, "--to");
  const reason = optionValue(args, "--reason");
  if (!to || !reason) {
    throw new Error('Usage: keryx flow renumber <dir> --to <id> --reason "<why>"');
  }
  const result = await getService().renumber({ cwd: process.cwd(), ref, to, reason });
  console.log(
    `  ${style.green(symbols.ok)} Flow ${style.bold(result.from)} ${style.cyan(symbols.arrow)} ${style.bold(result.to)}`,
  );
  note(`${result.fromDir} ${symbols.arrow} ${result.toDir}`);
  const { rewritten, unreadable } = result.reviewRecords;
  if (rewritten.length > 0) {
    note(`${rewritten.length} review record(s) re-pointed at flow ${result.to}`);
  }
  for (const file of unreadable) {
    note(`left unchanged, could not be parsed: ${file}`);
  }
  // Review notes live outside the flow directory, so they are named here or
  // they get left out of the commit.
  const outside = rewritten.filter((file) => !file.startsWith(`.metaproject/flows/${result.toDir}/`));
  nextSteps([
    `Commit the move together with ${[".metaproject/flows/id-map.json", ...outside].map((file) => style.cyan(file)).join(", ")}.`,
    `id-map.json records ${result.from} ${symbols.arrow} ${result.to} for references outside the repository (PR titles, commit messages); \`keryx flow\` commands take the new id only.`,
  ]);
}

// Flows renumbered before `renumber` rewrote review records still name their
// old id. One pass over id-map.json re-points them; a second pass finds nothing.
async function runRepairReviews(): Promise<void> {
  const { rewritten, unreadable } = await repairMovedFlowReviewRecords(process.cwd());
  if (rewritten.length === 0) {
    console.log(`  ${style.green(symbols.ok)} Every renumbered flow's review records already name its current id.`);
  } else {
    console.log(`  ${style.green(symbols.ok)} ${rewritten.length} review record(s) re-pointed at their flow's current id`);
    for (const file of rewritten) {
      note(file);
    }
  }
  for (const file of unreadable) {
    note(`left unchanged, could not be parsed: ${file}`);
  }
  if (rewritten.length > 0) {
    nextSteps(["Review the diff, then commit the rewritten records listed above."]);
  }
}

function requireId(args: string[]): string {
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) {
    throw new Error("Missing flow id. Run: keryx flow list");
  }
  return id;
}

/**
 * What `flow confirm` needs from the process it runs in. Every field defaults
 * to the real terminal. Tests replace them; nothing in production does.
 */
export type FlowConfirmSeams = {
  /** Both stdin and stdout are terminals. Defaults to `process.stdin.isTTY && process.stdout.isTTY`. */
  isTerminal?: boolean | undefined;
  /** Show `prompt` on the controlling terminal and read one line back. Defaults to `/dev/tty`. */
  readChallenge?: ((prompt: string) => Promise<string>) | undefined;
  /** The code the operator must type. Defaults to six random characters. */
  challenge?: (() => string) | undefined;
};

const CHALLENGE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function randomChallenge(): string {
  return Array.from({ length: 6 }, () => CHALLENGE_ALPHABET[randomInt(CHALLENGE_ALPHABET.length)]).join("");
}

/**
 * Read one line from the controlling terminal, not from stdin (flow 299, AC1).
 * A pipe on stdin (`echo code | keryx flow confirm`) therefore cannot answer
 * the challenge. A process that owns a pseudo-terminal (`script`) still can:
 * see TM-03.
 */
async function readChallengeFromTty(prompt: string): Promise<string> {
  // Plain synchronous reads on the terminal device. In canonical mode the
  // kernel hands back one line when Enter is pressed. Node streams over a
  // borrowed fd were tried first and double-closed it under Bun.
  const { openSync, closeSync, readSync, writeSync } = await import("node:fs");
  const fd = openSync("/dev/tty", "r+");
  try {
    writeSync(fd, prompt);
    const chunk = Buffer.alloc(256);
    let line = "";
    while (!line.includes("\n")) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      line += chunk.subarray(0, read).toString("utf8");
      if (line.length > 4096) break;
    }
    return line.split(/\r?\n/)[0] ?? "";
  } finally {
    closeSync(fd);
  }
}

/**
 * `keryx flow confirm <id> [--merged]` (flow 299, AC1).
 *
 * Mints a completion confirmation token. The refusals, in the order they run:
 * - not a terminal;
 * - the flow's own state (status, opt-in, frozen criteria), before anything is
 *   shown or typed;
 * - the typed challenge;
 * - the criteria file itself, checked under the lock by `confirmMint`.
 *
 * It is never an MCP or agent-native tool. The approval floor
 * (`touchesFlowConfirm`) and the unattended floor both name it.
 */
export async function runConfirm(args: string[], seams: FlowConfirmSeams = {}): Promise<void> {
  const id = requireId(args);
  const merged = args.includes("--merged");
  const cwd = process.cwd();
  const terminal = seams.isTerminal ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  if (!terminal) {
    throw new Error(
      "flow confirm: needs an interactive terminal on both stdin and stdout, and refuses to run from a pipe, " +
        "an MCP or ACP client, or an unattended run. Inside keryx shell, call the flow_confirm tool: the operator answers it as a card. Outside keryx shell, run this command in a terminal.",
    );
  }
  const flow = await getService().get({ cwd, id });
  const refusal = confirmPreconditionError(flow, merged);
  if (refusal !== undefined) {
    throw new Error(refusal);
  }

  banner("flow confirm", `Confirm completion of flow ${flow.id}`);
  console.log(`  flow:      ${flow.id} — ${flow.title}`);
  console.log(`  criteria:  ${flow.acChecksum}`);
  console.log(`  confirmed: ${Object.keys(flow.acConfirmed).length} criteria`);
  console.log(
    `  target:    ${merged ? "direct merge (--merged); the commit is named at `flow complete`" : (flow.pr.url ?? "no PR recorded")}`,
  );
  note(CONFIRMATION_CAVEAT);

  const code = (seams.challenge ?? randomChallenge)();
  const answer = await (seams.readChallenge ?? readChallengeFromTty)(`  Type ${code} to confirm this completion: `);
  if (answer.trim() !== code) {
    throw new Error("flow confirm: the challenge was not typed back correctly; no token was minted.");
  }

  const result = await getService().confirmMint({ cwd, id, merged });
  console.log("");
  console.log(`  ${style.green(symbols.ok)} token: ${style.bold(result.token)}`);
  console.log(
    `     ${style.dim(`expires ${result.expiresAt}; single use; bound to criteria ${result.acChecksum} (${result.confirmedCriteria}/${result.totalCriteria} confirmed)`)}`,
  );
  nextSteps([
    style.cyan(`keryx flow complete ${flow.id} --confirm-token ${result.token}${merged ? " --merged <commit>" : ""}`),
    "Handing this token to an agent delegates the completion to it. That is the intended use, and it is what the token records.",
  ]);
}

/** `keryx flow recover <id> --reason "<why>"` (flow 299, AC6). */
async function runRecover(args: string[]): Promise<void> {
  const id = requireId(args);
  const reason = optionValue(args, "--reason");
  if (!reason?.trim()) {
    throw new Error('Usage: keryx flow recover <id> --reason "<why the completion was interrupted>"');
  }
  const flow = await getService().recover({ cwd: process.cwd(), id, reason });
  console.log(
    `  ${style.green(symbols.ok)} Flow ${flow.id} ${style.cyan(symbols.arrow)} ${flowStatusLabel(flow.status)} ${style.dim("(completion-recovered)")}`,
  );
  note(flow.history.at(-1)?.detail ?? "");
  nextSteps([
    "Fix whatever interrupted the completion (a changed criteria file needs `keryx flow ac update` or `ac reseal`).",
    `Then ${style.cyan(`keryx flow implemented ${flow.id} --pr <url>`)} and ${style.cyan(`flow complete ${flow.id}`)} again.`,
  ]);
}

/**
 * The single source of truth for `keryx flow`'s own help — also called
 * directly by `src/cli.ts` for the top-level `keryx flow --help` (AC5, flow
 * 294): the static `USAGE_BODY` slice `groupUsage` used to intercept with
 * listed only `init`/`list`/`status`/`complete`, silently omitting
 * `freeze`/`start`/`next`/`task`/`owner`/`ac`/`implemented`/`block`/`unblock`/
 * `check`/`renumber`/`repair-reviews`/`plan`/`schema` — a second copy of this
 * same list that had already drifted from it.
 */
export function printFlowHelp(): void {
  printHelp();
}

function printHelp(): void {
  helpTitle("keryx flow", "agent-first managed work (flows)");
  helpUsage([
    'keryx flow init (--issue <url> | --title "<t>") [--slug <s>] [--base <branch>] [--owner "<name>"] [--require-confirmation]',
    "keryx flow init --draft <name> [--base <branch>] [--owner \"<name>\"] [--json]   (from a discussion draft; freezes its criteria)",
    ...FLOW_DRAFT_HELP,
    "keryx flow list [--json]   (a closed flow shows [closed:<kind>] and its reason)",
    "keryx flow status <id> [--json]",
    "keryx flow freeze <id>",
    "keryx flow freeze <id> --yes   (or KERYX_NONINTERACTIVE=1: skip the no-verification-kind prompt; the warning is journaled)",
    "keryx flow start <id>",
    "keryx flow next <id> [--json]   (first task not done whose dependsOn are all done; a closed flow answers `closed`)",
    FLOW_READY_HELP,
  'keryx flow task add <id> --title "<t>" [--kind context|implement|test|verify|review|docs] [--depends T1,T2] [--check "<command>"]',
    FLOW_TASK_PLAN_HELP,
    'keryx flow task done <id> <taskId> [--disposition completed|blocked|failed|skipped] [--reason "<why>"]',
    'keryx flow task done <id> <taskId> --result <result.json> --resolved <resolved.json> [--ac AC1,AC2] [--evidence <path|ref>,...]   (pin the task result against the resolved project context)',
    ...FLOW_TASK_LANE_HELP,
    'keryx flow task attempt <id> <taskId> --outcome started|failed|blocked [--detail "<what happened>"]',
    `${TASK_CHECK_USAGE}   (the command that proves the task is done; /goal --flow runs it)`,
    'keryx flow task depends <id> <taskId> --on T1,T2|none --reason "<why>"   (repair an unsatisfiable dependsOn)',
    'keryx flow owner set <id> --owner "<name>" --reason "<why>"   (the human accountable; never inferred)',
    'keryx flow outcome author <id> agent|human --reason "<why>"   (who wrote the outcome criterion; journaled, gates nothing)',
    'keryx flow origin set <id> human-request|agent-finding|agent-proposal|unknown --reason "<why>" [--quote "<verbatim>"] [--source "<ref>"]   (where the flow came from; journaled, gates nothing)',
    'keryx flow ac confirm <id> <ACn> [--note "<evidence>"] [--signed-by "<name>"]',
    'keryx flow ac update <id> --reason "<why>"   (re-freeze the file as already edited; VOIDS prior confirmations)',
    'keryx flow ac update <id> --criterion ACn --text "<criterion>" --reason "<why>"   (rewrite/append that one criterion, then re-freeze; VOIDS prior confirmations)',
    'keryx flow ac reseal <id> --reason "<why>"   (checksum stale, file unchanged; KEEPS confirmations)',
    "keryx flow ac kinds <id> [--json]   (verification kind per criterion; read-only, never gates)",
    "  every `flow ac` subcommand refuses an argument it does not use — an extra positional, an unknown flag, or --criterion/--text given alone",
    "keryx flow check-ac <id> [--diff <ref>|--pr <n>] [--json] [--refresh]   (ADVISORY: Jev vs. the frozen criteria; never changes flow state)",
    'keryx flow base set <id> --base <branch> --reason "<why>"',
    ...FLOW_DELIVERY_HELP,
    "keryx flow implemented <id> --pr <url> [--fix-of <round-ref>]",
    'keryx flow complete <id> [--comment] [--merged <commit>] [--signed-by "<name>"] [--confirm-token <token>]',
    '  [--accept-gate <gate|review:condition>]... --reason "<why>" [--answered-by <host:ref>] (fresh operator approval; no blanket --force)',
    "keryx flow check-complete <id> [--merged <commit>] [--confirm-token <token>] [--json]   (every completion gate plus the PR's merge state; writes nothing)",
    "keryx flow confirm <id> [--merged]   (mint a completion confirmation token; needs a terminal and a typed challenge)",
    'keryx flow recover <id> --reason "<why>"   (move a flow left in `completing` back to `in-progress`)',
    'keryx flow block <id> --reason "<why>"   /   flow unblock <id>',
    'keryx flow close <id> --kind landed|abandoned|superseded --reason "<why>" [--pr <url>] [--superseded-by <flow-id|url>] [--signed-by "<name>"]',
    '  [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]   (end a flow without completing it; the operator confirms; refused when it could complete normally)',
    'keryx flow reopen <id> --reason "<why>" [--signed-by "<name>"] [--answered-by <host:ref> --question-text "<q>" --answer-text "<a>"]   (undo a close: the flow returns to the status it was closed from)',
    "keryx flow check",
    'keryx flow renumber <dir> --to <id> --reason "<why>"   (repair a duplicate id)',
    "keryx flow repair-reviews   (re-point review records of flows renumbered before renumber rewrote them)",
    "keryx flow plan <id> [--provider <p>] [--json]   (model-suggested task breakdown)",
    "keryx flow schema [--out <path>]",
  ]);
  note(
    "`--signed-by` names the signer explicitly (stated). Falls back to KERYX_ACTOR (also " +
      "stated), then to `git config user.email` in this checkout (derived — the person who " +
      "RAN the command, not necessarily who signed), then to `unknown`. None of these is proof " +
      "a human signed: a flag, an environment variable, and a local git identity can all be set " +
      "by an agent. `--owner` is never inferred at all — see docs/decisions/keryx-harness/.",
  );
  note(
    "`flow init --outcome-author agent|human` records who wrote the outcome criterion: `agent` (the default when the flag " +
      "is absent) or `human`, and `human` only when the flag says so — never inferred from a git " +
      "identity, an owner or the environment. A flow without the field reads `unknown`. The flag " +
      "labels a sample and gates nothing.",
  );
  note(
    "`flow init --origin human-request|agent-finding|agent-proposal --quote \"<verbatim>\" --source \"<ref>\"` records where the flow came from. Evidence, not assertion: `human-request` is recorded only with a verbatim `--quote` of the human's first message with the idea AND a `--source` (channel, message id or time); `agent-finding` and `agent-proposal` need a `--source`. Without the evidence, or with an invalid kind, the origin stays `unknown`, the command still succeeds and says why. The Outcome criteria template then holds the request (or the source), the agent's formalization and how to observe it. `flow origin set` changes it later, with a reason. The origin labels a sample and gates nothing.",
  );
  note(
    "`flow confirm` mints a short-lived, single-use token only for a flow created with " +
      "`--require-confirmation` (or `completion.require_confirmation: true`). " +
      CONFIRMATION_CAVEAT +
      " See docs/decisions/keryx-harness/TM-03-terminal-confirmation-token.md.",
  );
}
