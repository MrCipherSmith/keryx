// Flow 295 (AC6-AC9): the one service behind every way a schedule is created
// or changed: `keryx schedule …`, `/schedule`, the `schedule_create` agent tool,
// and the TUI modal's actions.
//
// Creating a schedule has two halves, and nothing is written between them:
//
//   1. DRAFT. Turn the operator's (or the model's) request into a complete
//      `agent-task` entry. That means translating the cadence, resolving each granted
//      program to an absolute path, looking up the account it acts as, and planning
//      the timer install. The draft renders the CONFIRMATION CARD, which lists
//      everything the schedule will be allowed to do and exactly what will be
//      installed. Drafting writes nothing.
//   2. CONFIRM. Only after the operator says yes to that card: store the entry
//      with its content hash (`./store.ts`) and install the timer
//      (`./install.ts`). If the install fails, the stored entry is removed again,
//      so a schedule is either fully present or absent.
//
// The model can propose a draft, but it cannot confirm one. Every caller that confirms
// is an operator surface: a TTY prompt, `--yes` typed by the operator, or a TUI card.

import { execFile } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_AGENT_TASK_MAX_SECONDS,
  DEFAULT_GATE_FALLBACK_MINUTES,
  DEFAULT_GATE_TIMEOUT_SECONDS,
  GATE_MAX_STDOUT_BYTES,
  gateScriptProblems,
  loadTriggersConfig,
  triggerEntryProblems,
  type AgentTaskAction,
  type AgentTaskGate,
  type ConfirmedRunner,
  type GateScriptInterpreter,
  type TriggerEntry,
} from "./config";
import { parseCadence } from "./cron";
import { DIGEST_DEFAULT_TOPIC, DIGEST_DEFAULT_MEMORY_MB } from "./digest-config";
import { DIGEST_TOOL_IDS, grantedToolSpec } from "./granted-tools";
import {
  currentRunner,
  installSchedule,
  isScheduleInstalled,
  lingerStatus,
  pauseSchedule,
  planInstall,
  resumeSchedule,
  uninstallSchedule,
  type InstallPlan,
  type ScheduleHost,
} from "./install";
import { describeOnce, localTime, nextFireRuns, onceIsDue, onceState, ONCE_HINT, ONCE_LATE_LIMIT_DAYS, parseOnce, parseOnceValue, type OnceState } from "./once";
import { latestRunByTrigger, readTriggerRuns, type TriggerRunRecord } from "./record";
import { anchorDigest, markDigestResumed } from "./digest-state";
import { REVIEW_STALL_MINUTES_DEFAULT } from "./review-config";
import { addConfirmedSchedule, putBackSchedule, removeStoredSchedule, replaceConfirmedSchedule, setScheduleEnabled, triggerReportsDir } from "./store";
import { configDirInsideProjectReason, scheduleKeyPath } from "./schedule-key";
import { pinGrantedBinary, resolvesInsideProject, type BinaryPin } from "./granted-binary";
import { gateArgumentPaths, GATE_MAX_STDERR_BYTES, gateScriptProjectProblem, pinGate } from "./gate";
import { GATE_ITEM_MAX_ATTEMPTS } from "./gate-seen";
import { GATE_MAX_ITEMS } from "./gate-guard";
import { readFailureEpisode, writeFailureEpisode, type FailureEpisode } from "./schedule-failures";
import { readScheduleState, writeScheduleState } from "./schedule-state";
import { confirmedContentProblem, verifyStoredSchedule } from "./schedule-verify";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import type { ReasoningEffortLevel } from "../lib/reasoning-effort";
import { cardSafe } from "../lib/card-safe";
import {
  normalizeWorkConfig, workCardLines, workPermissionLines, WORK_DEFAULT_MAX_SECONDS, WORK_TOOL_IDS, type WorkConfig, type WorkPermission, type WorkSource,
} from "./work-config";
import { normalizeSessionConfig, SESSION_DEFAULT_MAX_SECONDS, sessionCardLines, sessionPermissionLines, type SessionConfig, type SessionPermission } from "./session-config";
import { reviewRepositories } from "../review/board-github";
import { projectGithubEnvironment } from "../review/project-github-env";

/** Shown on the card whenever the shell gets the host network. Kept in step with trigger-dispatch's NETWORK_ON_WARNING. */
export const FULL_NETWORK_CARD_WARNING =
  "NETWORK ON — the agent's shell commands get the host's FULL network: the internet, every service on the host's loopback, and the host's abstract unix sockets.";

/**
 * Flow 295 (M3a): a keryx started from an agent's `shell_exec` inherits KERYX_TOOL_CALL=1.
 * An agent can drive such a nested TUI through a pseudo-terminal, so every surface that
 * creates or changes a schedule (the `/schedule` card, `schedule_create`, the modal's
 * pause/resume, run-now and delete) refuses there, whatever answers its prompts.
 */
export function nestedAgentScheduleRefusal(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  if (env["KERYX_TOOL_CALL"] !== "1") return undefined;
  return (
    "refused: this keryx was started from an agent's shell (KERYX_TOOL_CALL=1), and an agent can type into it. " +
    "Schedules are created, run and changed only from your own terminal's keryx."
  );
}

/**
 * What a caller asks for. Rates and ceiling are optional (owner decision 2026-11-18: cost is reported,
 * never a gate): rates only price the report, and a ceiling is informational ("over the ceiling" in
 * the report, never a stop). The rest has safe defaults.
 */
export interface ScheduleRequest {
  readonly name: string;
  /**
   * A cron expression, a phrase `parseCadence` understands ("every 4 hours"), or one time
   * `parseOnce` understands ("tomorrow at 10:00", "2027-01-05T10:00").
   */
  readonly cadence: string;
  readonly prompt: string;
  readonly provider: string;
  readonly model: string;
  /** How much the model reasons. Absent: the model's own default. Not for a digest or a review. */
  readonly effort?: ReasoningEffortLevel;
  /** Does the run when `provider`/`model` did not answer or its key was not accepted. Not for a digest or a review. */
  readonly fallback?: { readonly provider: string; readonly model: string };
  readonly rates?: { readonly inputUsdPerMTok: number; readonly outputUsdPerMTok: number };
  readonly ceilingUsd?: number;
  readonly maxSeconds?: number;
  /**
   * `ask` (default): every command that needs approval is DENIED, since nobody answers an unattended run.
   * `trust`: non-destructive commands run in the sandbox. `auto`: every command runs in the sandbox except
   * those that touch credentials or hit another hard floor.
   */
  readonly permissionMode?: "ask" | "trust" | "auto";
  readonly network?: "off" | "full" | "allowlist";
  /** Required, non-empty when `network === "allowlist"` (flow 301). */
  readonly domains?: readonly string[];
  /** Flow 301 (F2): restricts every domain to these ports. Absent: 443 (CONNECT) / 80 (plain HTTP) default. */
  readonly ports?: readonly number[];
  readonly tools?: readonly string[];
  readonly repos?: readonly string[];
  /**
   * Flow 389: make this schedule a GitHub and board digest. The entry then carries
   * `action.digest`, grants only the read-only digest tools, and is fired by `keryx serve`
   * (no OS timer). `prompt` is unused by a digest and may be empty.
   */
  readonly digest?: { readonly topic?: string; readonly memoryLimitMb?: number };
  /**
   * Flow 424: make this schedule an autonomous review of one pull request. The entry carries
   * `action.review`, grants no tools, and the OS timer runs `keryx trigger run`, which starts
   * `keryx review run --autonomous` for the pull request. `prompt` is unused and may be empty.
   */
  readonly review?: { readonly ref: string; readonly budgetMinutes?: number; readonly budgetTokens?: number; readonly stallMinutes?: number };
  /**
   * Make this schedule work on code: find the operator's pull requests, issues and review requests in one
   * repository (`repos`, default the project's own), and prepare fixes and reviews. `allow` is what it may
   * send to GitHub without asking; empty or absent means nothing. `prompt` is optional standing notes.
   */
  readonly work?: { readonly sources: readonly WorkSource[]; readonly issueLabel?: string; readonly maxItems?: number; readonly allow?: readonly WorkPermission[] };
  /**
   * Run in a new session of the project, in auto mode, with everything the project's own sessions have. `allow` is what
   * it may send to GitHub without asking; empty or absent means nothing. Absent: the read-only sandbox, where
   * `permissionMode`, `network`, `domains`, `ports`, `tools` and `repos` say what the run may do. They do not apply here.
   */
  readonly session?: { readonly allow?: readonly SessionPermission[] };
  /**
   * Flow 562: a command run before each model turn to find work (`../trigger/gate.ts`).
   * `command[0]` is a program on PATH or an absolute path; the rest are its arguments,
   * passed verbatim (no shell). Pinned and signed with the schedule. Not for a digest or a review.
   * Instead of `command`, `script` is the text of a script, stored and signed inside the schedule.
   */
  readonly gate?: {
    readonly command?: readonly string[];
    readonly script?: { readonly text: string; readonly interpreter?: GateScriptInterpreter };
    /** Start a turn only for items no earlier run finished with. */
    readonly onlyNew?: boolean;
    readonly timeoutSeconds?: number;
    readonly fallbackIntervalMinutes?: number;
    readonly failOn?: readonly string[];
  };
}

export interface DraftContext {
  readonly projectRoot: string;
  readonly host?: ScheduleHost;
  readonly now?: () => Date;
  /** Resolve a program to an absolute path. Default: search `PATH`. */
  readonly resolveProgram?: (program: string) => string | undefined;
  /** The account a granted program acts as. Default: `gh api user --jq .login`, run from the project root. */
  readonly accountOf?: (program: string, bin: string) => Promise<string | undefined>;
  /**
   * The caller reads only whether the draft has problems, and shows no card. The accounts are then not asked: that is a
   * call to GitHub of up to ten seconds, and no answer to it is a problem. An edit keeps the ones its schedule was stored with.
   */
  readonly checkOnly?: boolean;
  /**
   * Resolve whether `provider`/`model` has a usable credential in this environment —
   * the SAME resolution `defaultMakeProvider` performs at run time
   * (`providerHasUsableCredential`, `src/commands/trigger-dispatch.ts`), injected
   * because core may not import the client-zone
   * provider construction that resolution needs. Every operator surface injects it, so
   * a draft never stores an entry whose every fire will refuse at run time for want of
   * a credential. Absent here, no credential check runs — a direct/library caller of
   * `draftSchedule` is not one of those three confirmation-card-issuing surfaces.
   */
  readonly checkCredential?: (
    provider: string,
    model: string,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  /** Why this model cannot run at `effort`, or undefined when it can. Injected for the same reason as `checkCredential`. */
  readonly checkEffort?: (provider: string, model: string, effort: ReasoningEffortLevel) => string | undefined;
}

export interface ScheduleDraft {
  /** The exact entry that will be stored if confirmed. */
  readonly entry: Record<string, unknown>;
  readonly cron: string;
  readonly nextRuns: readonly Date[];
  readonly plan: InstallPlan;
  readonly linger: "yes" | "no" | "unknown" | "n/a";
  /** The confirmation card, one line per element. The same text on every surface. */
  readonly card: readonly string[];
  /** Present on an edit ({@link draftScheduleEdit}): the version it replaces, and the settings that change. */
  readonly edit?: { readonly previousHash: string; readonly changed: readonly string[] };
}

export type DraftResult = { readonly ok: true; readonly draft: ScheduleDraft } | { readonly ok: false; readonly problems: readonly string[] };

/** Search PATH for an executable. */
export function resolveOnPath(program: string, pathEnv: string | undefined = process.env["PATH"]): string | undefined {
  for (const dir of (pathEnv ?? "").split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, program);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // next
    }
  }
  return undefined;
}

/**
 * Who `gh` acts as, for the card. It runs ONLY while the card is drafted (never at run
 * time), and (flow 295 N2) from a fresh empty directory, never from the project, so no
 * committed `.tool-versions`/`.mise.toml`/`.envrc` can steer it.
 */
function defaultAccountOf(env: () => Promise<NodeJS.ProcessEnv>): (program: string, bin: string) => Promise<string | undefined> {
  return async (program, bin) => {
    if (program !== "gh") return undefined;
    const asked = await env();
    const cwd = mkdtempSync(path.join(tmpdir(), "keryx-account-"));
    try {
      return await new Promise<string | undefined>((resolve) => {
        execFile(bin, ["api", "user", "--jq", ".login"], { cwd, env: asked, timeout: 10_000 }, (error, stdout) => {
          resolve(error === null && stdout.trim().length > 0 ? stdout.trim() : undefined);
        });
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}

/** The card's one-line gloss of each permission mode. In an unattended run `ask` means deny: nobody answers. */
const SCHEDULE_MODE_CARD_NOTE: Readonly<Record<"ask" | "trust" | "auto", string>> = {
  ask: " (read-only: every command that would need approval is DENIED, because nobody answers an unattended run)",
  trust: " (the agent can run non-destructive shell commands in the sandbox)",
  auto: " (the agent can run any shell command in the sandbox, except those that touch credentials or hit another hard floor)",
};

/** A review runs in the review-autonomous profile (trust, inside the OS sandbox), and work has to edit; other schedules default to read-only. */
export function scheduleMode(request: Pick<ScheduleRequest, "permissionMode" | "review" | "work" | "session">): "ask" | "trust" | "auto" {
  if (request.session !== undefined) return "auto";
  return request.permissionMode ?? (request.review !== undefined || request.work !== undefined ? "trust" : "ask");
}

/** Build a draft. Writes nothing and installs nothing. */
export async function draftSchedule(request: ScheduleRequest, ctx: DraftContext): Promise<DraftResult> {
  return buildDraft(request, ctx, undefined);
}

/** What a schedule that needs no prompt stores as one when none is given. */
function promptOf(request: ScheduleRequest): string {
  if (request.prompt.trim().length > 0) return request.prompt.replace(/\r\n/g, "\n");
  if (request.digest !== undefined) return "Scheduled GitHub and board digest";
  if (request.review !== undefined) return `Scheduled autonomous review of ${request.review.ref}`;
  return request.work !== undefined ? "No extra notes." : request.prompt;
}

/** An edit keeps the runner the operator confirmed while its files are still there: which keryx the timer starts is not what is being edited. */
function runnerForEdit(install: ConfirmedRunner | undefined, now: ConfirmedRunner): ConfirmedRunner {
  return install !== undefined && install.argv.filter((token) => !SAFE_BUN_SPAWN_ARGS.includes(token)).every((file) => existsSync(file)) ? install : now;
}

/** The settings of the sandbox a request names although it runs in a project session. */
function sandboxSettingsOf(request: ScheduleRequest): string[] {
  const list = (["domains", "ports", "tools", "repos"] as const).filter((field) => (request[field]?.length ?? 0) > 0);
  return [
    ...(request.permissionMode !== undefined && request.permissionMode !== "auto" ? ["permissionMode"] : []),
    ...(request.network !== undefined && request.network !== "full" ? ["network"] : []),
    ...list,
  ];
}

/**
 * The PATH a project session is given. A timer starts with a bare one, where the programs the operator's own sessions
 * use (`gh`, `node`) are not found. A folder inside the project is left out: an agent could put a program there.
 */
function sessionPath(projectRoot: string): string | undefined {
  const dirs = (process.env["PATH"] ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir) && !/[\p{Cc}]/u.test(dir) && !resolvesInsideProject(projectRoot, dir));
  return dirs.length > 0 ? [...new Set(dirs)].join(path.delimiter) : undefined;
}

async function buildDraft(asked: ScheduleRequest, ctx: DraftContext, editing: StoredSchedule | undefined): Promise<DraftResult> {
  const ownSeconds = asked.work !== undefined ? WORK_DEFAULT_MAX_SECONDS : asked.session !== undefined ? SESSION_DEFAULT_MAX_SECONDS : undefined;
  const request: ScheduleRequest = ownSeconds === undefined ? asked : { ...asked, maxSeconds: asked.maxSeconds ?? ownSeconds, ...(asked.session !== undefined ? { network: asked.network ?? "full" } : {}) };
  const now = (ctx.now ?? (() => new Date()))();
  const oneTime = parseOnce(request.cadence, now);
  const cadence = oneTime ?? parseCadence(request.cadence);
  if (!cadence.ok) {
    const spent = editing?.fire.once !== undefined && oneTime !== undefined ? "; give this one-time schedule a new time" : "";
    return { ok: false, problems: [`cadence: ${cadence.reason}${spent}${oneTime === undefined ? `; for a single run, ${ONCE_HINT}` : ""}`] };
  }
  const once = oneTime?.ok === true ? oneTime.once : undefined;
  const fire = { kind: "schedule", cron: cadence.cron, ...(once !== undefined ? { once } : {}) } as const;
  const isDigest = request.digest !== undefined;
  const tools = isDigest && (request.tools ?? []).length === 0 ? [...DIGEST_TOOL_IDS] : [...new Set([...(request.tools ?? []), ...(request.work !== undefined ? WORK_TOOL_IDS : [])])];
  const problems: string[] = [];
  const repos = [...(request.repos ?? [])];
  const session: SessionConfig | undefined = request.session === undefined ? undefined : normalizeSessionConfig(request.session);
  if (session !== undefined) {
    const sandboxed = sandboxSettingsOf(request);
    if (sandboxed.length > 0) problems.push(`session: ${sandboxed.join(", ")} belong${sandboxed.length === 1 ? "s" : ""} to a sandboxed task. A task in a project session has the project's own tools, network and GitHub account; leave ${sandboxed.length === 1 ? "it" : "them"} out, or choose the sandbox`);
  }
  if ((isDigest || request.work !== undefined) && repos.length === 0) {
    // The project's own repository (`origin` first), shown on the card. Never a fixed one: it would be somebody else's.
    const own = (await reviewRepositories(ctx.projectRoot).catch(() => []))[0];
    if (own !== undefined) repos.push(own);
    else problems.push("repos: this project has no GitHub.com remote, so name the repository to watch with --repo owner/name");
  }
  let work: WorkConfig | undefined;
  if (request.work !== undefined) {
    if (repos.length > 1) problems.push("work: one schedule works on one repository — the one this project is a checkout of");
    // As given: `triggerEntryProblems` below judges it before anything is stored.
    work = normalizeWorkConfig({ ...request.work, repo: repos[0] ?? "" } as WorkConfig);
  }
  const programs = [...new Set(tools.map((id) => grantedToolSpec(id)?.program).filter((p): p is string => p !== undefined))];
  const resolve = ctx.resolveProgram ?? ((p: string) => resolveOnPath(p));
  const bins: Record<string, string> = {};
  const binDigests: Record<string, BinaryPin> = {};
  // Flow 302: refuse before anything else runs — a provider with no usable credential must never reach
  // a stored entry or an installed timer. (A provider that reports no token usage is NOT refused: its
  // runs report "cost unknown". Owner decision 2026-11-18: cost is reported, never a gate.)
  if (ctx.checkCredential !== undefined) {
    const credential = await ctx.checkCredential(request.provider, request.model);
    if (!credential.ok) problems.push(`provider: ${credential.reason}`);
    if (request.fallback !== undefined) {
      const second = await ctx.checkCredential(request.fallback.provider, request.fallback.model);
      if (!second.ok) problems.push(`fallback: ${second.reason}`);
    }
  }
  const effortProblem = request.effort !== undefined ? ctx.checkEffort?.(request.provider, request.model, request.effort) : undefined;
  if (effortProblem !== undefined) problems.push(`effort: ${effortProblem}`);
  const wrappers: Record<string, string> = {};
  for (const program of programs) {
    const bin = resolve(program);
    if (bin === undefined) {
      problems.push(`grants: "${program}" is not on PATH, so the granted tools that run it cannot be confirmed`);
      continue;
    }
    // F1d/F6/N2: named what it claims, outside the project, not a shim; realpath,
    // sha256, inode and mtime pinned, and a `#!` wrapper's interpreter pinned as well.
    const pinned = pinGrantedBinary(program, bin, ctx.projectRoot);
    if (!pinned.ok) {
      problems.push(`grants: ${pinned.reason}`);
      continue;
    }
    bins[program] = bin;
    binDigests[program] = pinned.pin;
    if (pinned.pin.interpreter !== undefined) wrappers[program] = pinned.pin.interpreter.realpath;
  }
  const configInside = configDirInsideProjectReason(ctx.projectRoot);
  if (configInside !== undefined) problems.push(`schedule: ${configInside}`);
  // M1: the keryx the timer will run is recorded now, signed with the entry, and reused by
  // every later install and resume. Like a granted binary, it may not come from the
  // project: an agent can edit the project's source, and the timer would then run its edit.
  const runner = editing !== undefined ? runnerForEdit(editing.install, currentRunner(ctx.host ?? {})) : currentRunner(ctx.host ?? {});
  const pinnedPath = session === undefined ? undefined : (runner.env["PATH"] ?? sessionPath(ctx.projectRoot));
  const { PATH: _path, ...runnerEnv } = runner.env;
  const runnerNow: ConfirmedRunner = { argv: runner.argv, env: { ...runnerEnv, ...(pinnedPath !== undefined ? { PATH: pinnedPath } : {}) } };
  // The flags keryx passes to bun are not files: resolved against the cwd (the project), they would always look inside it.
  const insideRunner = runnerNow.argv.filter((token) => !SAFE_BUN_SPAWN_ARGS.includes(token)).find((file) => resolvesInsideProject(ctx.projectRoot, file));
  if (insideRunner !== undefined) {
    problems.push(
      `runner: keryx is running from ${insideRunner}, inside this project — a timer would run project files an agent can edit. ` +
        "Install keryx globally (for example `npm install -g` or a release binary) and create the schedule from that keryx.",
    );
  }
  // Flow 562: the gate's program and every file argument are pinned now and signed with the entry.
  let gate: AgentTaskGate | undefined;
  if (request.gate !== undefined) {
    if (isDigest || request.review !== undefined) {
      problems.push("gate: a gate belongs to a free-form agent task — not to a digest or a review");
    } else {
      const script = request.gate.script;
      const pinned = script === undefined ? pinGate(request.gate.command ?? [], ctx.projectRoot) : pinScript(script, ctx.projectRoot);
      if (script !== undefined && request.gate.command !== undefined) problems.push("gate: give either a command or a script, not both");
      if (!pinned.ok) problems.push(...pinned.problems);
      else {
        gate = {
          ...pinned.gate,
          ...(request.gate.timeoutSeconds !== undefined ? { timeoutSeconds: request.gate.timeoutSeconds } : {}),
          ...(request.gate.fallbackIntervalMinutes !== undefined ? { fallbackIntervalMinutes: request.gate.fallbackIntervalMinutes } : {}),
          ...(request.gate.failOn !== undefined && request.gate.failOn.length > 0 ? { failOn: [...request.gate.failOn] } : {}),
          ...(request.gate.onlyNew === true ? { onlyNew: true } : {}),
        };
      }
    }
  }
  const accountOf = ctx.accountOf ??
    // A run acts as the account selected for this project, not as the one `gh` happens to have active.
    defaultAccountOf(() => projectGithubEnvironment(ctx.projectRoot));
  const accounts: string[] = [];
  const storedAccount = editing?.action.grants.account;
  if (ctx.checkOnly === true) {
    if (storedAccount !== undefined) accounts.push(storedAccount);
  } else if (session !== undefined) {
    // Shown before the yes: whose GitHub access the session has. A project without GitHub, or a computer without gh, has none to show.
    const gh = resolve("gh");
    if (gh !== undefined) accounts.push(`gh: ${(await accountOf("gh", gh).catch(() => undefined)) ?? "unknown (could not ask it)"}`);
  }
  for (const [program, bin] of ctx.checkOnly === true ? [] : Object.entries(bins)) {
    const account = await accountOf(program, bin).catch(() => undefined);
    accounts.push(`${program}: ${account ?? "unknown (could not ask it)"}`);
  }
  const action: Record<string, unknown> = {
    kind: "agent-task",
    prompt: promptOf(request),
    dispatch: {
      provider: request.provider,
      model: request.model,
      ...(request.effort !== undefined ? { effort: request.effort } : {}),
      permissionMode: scheduleMode(request),
      ...(request.rates !== undefined ? { rates: { inputUsdPerMTok: request.rates.inputUsdPerMTok, outputUsdPerMTok: request.rates.outputUsdPerMTok } } : {}),
      ...(request.ceilingUsd !== undefined ? { ceilingUsd: request.ceilingUsd } : {}),
      ...(request.maxSeconds !== undefined ? { maxSeconds: request.maxSeconds } : {}),
      ...(request.fallback !== undefined ? { fallback: { provider: request.fallback.provider, model: request.fallback.model } } : {}),
    },
    grants: {
      network: request.network ?? "off",
      domains: [...(request.domains ?? [])],
      ...(request.ports !== undefined ? { ports: [...request.ports] } : {}),
      tools,
      repos,
      bins,
      binDigests,
      ...(accounts.length > 0 ? { account: accounts.join("; ") } : {}),
    },
    ...(request.digest !== undefined
      ? {
          digest: {
            topic: request.digest.topic ?? DIGEST_DEFAULT_TOPIC,
            memoryLimitMb: request.digest.memoryLimitMb ?? DIGEST_DEFAULT_MEMORY_MB,
          },
        }
      : {}),
    ...(request.review !== undefined
      ? {
          review: {
            ref: request.review.ref.trim(),
            ...(request.review.budgetMinutes !== undefined ? { budgetMinutes: request.review.budgetMinutes } : {}),
            ...(request.review.budgetTokens !== undefined ? { budgetTokens: request.review.budgetTokens } : {}),
            stallMinutes: request.review.stallMinutes ?? REVIEW_STALL_MINUTES_DEFAULT,
          },
        }
      : {}),
    ...(gate !== undefined ? { gate } : {}),
    ...(work !== undefined ? { work } : {}),
    ...(session !== undefined ? { session } : {}),
  };
  const entry: Record<string, unknown> = {
    name: request.name,
    on: fire,
    action,
    install: { argv: [...runnerNow.argv], env: { ...runnerNow.env } },
  };
  problems.push(...triggerEntryProblems(entry));
  const existing = loadTriggersConfig(ctx.projectRoot).triggers.find((t) => t.name === request.name);
  if (existing !== undefined && editing === undefined) problems.push(`name: "${request.name}" is already used by a ${existing.source === "store" ? "schedule" : "trigger"}`);
  if (problems.length > 0) return { ok: false, problems };

  const host = ctx.host ?? {};
  const plan = await planInstall(ctx.projectRoot, request.name, cadence.cron, host, runnerNow);
  if (plan.problem !== undefined) return { ok: false, problems: [`cadence: ${plan.problem}`] };
  const linger = plan.backend === "systemd" ? await lingerStatus(host) : "n/a";
  const nextRuns = nextFireRuns(fire, now, 3);
  const input: CardInput = { request, tools, repos, once, cron: cadence.cron, phrase: cadence.phrase, nextRuns, bins, binDigests, wrappers, accounts, plan, linger, gate, work, session, path: runnerNow.env["PATH"] };
  const draft: Omit<ScheduleDraft, "card" | "edit"> = { entry, cron: cadence.cron, nextRuns, plan, linger };
  if (editing === undefined) return { ok: true, draft: { ...draft, card: renderCard(input) } };
  const edited = renderEditCard(await storedCardInput(ctx, editing, now), input, editing.enabled);
  if (edited.changed.length === 0) return { ok: false, problems: ["nothing changes: every setting already has this value"] };
  return { ok: true, draft: { ...draft, card: edited.card, edit: { previousHash: editing.confirmedHash!, changed: edited.changed } } };
}

/** A stored schedule as {@link CardInput}, so an edit's card compares two of the same thing. */
async function storedCardInput(ctx: DraftContext, entry: StoredSchedule, now: Date): Promise<CardInput> {
  const { grants } = entry.action;
  const host = ctx.host ?? {};
  const plan = await planInstall(ctx.projectRoot, entry.name, entry.fire.cron, host, entry.install ?? currentRunner(host));
  const wrappers = Object.entries(grants.binDigests).flatMap(([program, pin]) => (pin.interpreter !== undefined ? [[program, pin.interpreter.realpath] as const] : []));
  return {
    request: scheduleRequestOf(entry),
    tools: grants.tools,
    repos: grants.repos,
    once: entry.fire.once,
    cron: entry.fire.cron,
    phrase: entry.fire.once ?? entry.fire.cron,
    nextRuns: nextFireRuns(entry.fire, now, 3),
    bins: grants.bins,
    binDigests: grants.binDigests,
    wrappers: Object.fromEntries(wrappers),
    accounts: grants.account !== undefined ? [grants.account] : [],
    plan,
    linger: "n/a",
    gate: entry.action.gate,
    work: entry.action.work,
    session: entry.action.session,
    path: entry.install?.env["PATH"],
  };
}

/**
 * A stored schedule as the request that would draft it again: what an editor opens filled in, and the
 * base an edit changes. A prompt that is keryx's own text (a digest's, a review's, work without notes) comes back empty.
 */
export function scheduleRequestOf(entry: StoredSchedule): ScheduleRequest {
  const { action, fire } = entry;
  const { dispatch, grants, digest, review, gate, work, session } = action;
  const request: ScheduleRequest = {
    name: entry.name,
    cadence: fire.once ?? fire.cron,
    prompt: "",
    provider: dispatch.provider,
    model: dispatch.model,
    ...(dispatch.effort !== undefined ? { effort: dispatch.effort } : {}),
    ...(dispatch.fallback !== undefined ? { fallback: dispatch.fallback } : {}),
    ...(dispatch.rates !== undefined ? { rates: dispatch.rates } : {}),
    ...(dispatch.ceilingUsd !== undefined ? { ceilingUsd: dispatch.ceilingUsd } : {}),
    maxSeconds: dispatch.maxSeconds,
    // A project session has no such choices.
    ...(session !== undefined ? { session: { allow: session.allow } } : { permissionMode: dispatch.permissionMode, network: grants.network }),
    ...(grants.domains.length > 0 ? { domains: grants.domains } : {}),
    ...(grants.ports !== undefined ? { ports: grants.ports } : {}),
    ...(session !== undefined ? {} : { tools: grants.tools, repos: grants.repos }),
    ...(digest !== undefined ? { digest: { topic: digest.topic, memoryLimitMb: digest.memoryLimitMb } } : {}),
    ...(review !== undefined ? { review } : {}),
    // Its repository is `repos`, above.
    ...(work !== undefined ? { work: { sources: work.sources, ...(work.issueLabel !== undefined ? { issueLabel: work.issueLabel } : {}), maxItems: work.maxItems, allow: work.allow } } : {}),
    ...(gate !== undefined
      ? {
          gate: {
            ...(gate.script !== undefined ? { script: { text: gate.script, interpreter: path.basename(gate.argv[0]!) as GateScriptInterpreter } } : { command: gate.argv }),
            ...(gate.onlyNew !== undefined ? { onlyNew: gate.onlyNew } : {}),
            ...(gate.timeoutSeconds !== undefined ? { timeoutSeconds: gate.timeoutSeconds } : {}),
            ...(gate.fallbackIntervalMinutes !== undefined ? { fallbackIntervalMinutes: gate.fallbackIntervalMinutes } : {}),
            ...(gate.failOn !== undefined ? { failOn: gate.failOn } : {}),
          },
        }
      : {}),
  };
  return action.prompt === promptOf(request) ? request : { ...request, prompt: action.prompt };
}

/** Settings to change: a value sets, `null` clears, an absent key keeps what is stored. */
export type ScheduleChanges = { readonly [K in Exclude<keyof ScheduleRequest, "name">]?: ScheduleRequest[K] | null };

/**
 * `base` with `changes` applied. Some settings follow another one rather than outlive it: rates and an
 * effort level belong to one model, a fallback is another model than the schedule's own, domains and ports belong to the allowlist, and a gate is either a command or a script.
 */
export function withScheduleChanges(base: ScheduleRequest, changes: ScheduleChanges): ScheduleRequest {
  const next: Record<string, unknown> = { ...base };
  const otherModel = (changes.provider ?? base.provider) !== base.provider || (changes.model ?? base.model) !== base.model;
  if (otherModel) {
    delete next["rates"];
    delete next["effort"];
    const own = { provider: changes.provider ?? base.provider, model: changes.model ?? base.model };
    if (base.fallback?.provider === own.provider && base.fallback.model === own.model) delete next["fallback"];
  }
  if ((changes.network ?? base.network) !== "allowlist") {
    delete next["domains"];
    delete next["ports"];
  }
  // What the other place to run in was given says nothing about the new one.
  if (changes.session !== undefined && (changes.session !== null) !== (base.session !== undefined)) {
    for (const field of ["permissionMode", "network", "domains", "ports", "tools", "repos"]) delete next[field];
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (changes.gate !== undefined && changes.gate !== null && base.gate !== undefined) {
    const { command, script, ...settings } = base.gate;
    const replaced = changes.gate.command !== undefined || changes.gate.script !== undefined;
    next["gate"] = { ...settings, ...(replaced ? {} : { ...(command !== undefined ? { command } : {}), ...(script !== undefined ? { script } : {}) }), ...changes.gate };
  }
  // The same for a digest's and a review's own settings: naming one keeps the others.
  if (changes.digest && base.digest !== undefined) next["digest"] = { ...base.digest, ...changes.digest };
  if (changes.review && base.review !== undefined) next["review"] = { ...base.review, ...changes.review };
  if (changes.work && base.work !== undefined) {
    const { issueLabel, ...work } = { ...base.work, ...changes.work };
    // A permission and the label belong to one source and leave with it, unless this change names them. An empty label is none.
    const label = issueLabel === "" || (changes.work.issueLabel === undefined && !work.sources.includes("issues")) ? undefined : issueLabel;
    const allow = changes.work.allow ?? (work.allow ?? []).filter((entry) => work.sources.includes(entry === "push-fixes" ? "prs" : "reviews"));
    next["work"] = { ...work, allow, ...(label !== undefined ? { issueLabel: label } : {}) };
  }
  return next as unknown as ScheduleRequest;
}

/**
 * Draft an edit: `request` is the whole schedule as it should become (start from {@link scheduleRequestOf}).
 * The card shows only what changes. Writes nothing. The stored entry must still carry this machine's
 * signature: a card that shows only differences would otherwise have the operator sign content nobody
 * confirmed. A granted program or a gate file that changed on disk is fine, because an edit pins it
 * again and the card says so.
 */
export async function draftScheduleEdit(name: string, request: ScheduleRequest, ctx: DraftContext): Promise<DraftResult> {
  const entry = findSchedule(ctx.projectRoot, name);
  if (request.name !== name) return { ok: false, problems: ["name: a schedule cannot be renamed — its timer and run history go by the name. Create a new one instead"] };
  if ((request.digest !== undefined) !== (entry.action.digest !== undefined) || (request.review !== undefined) !== (entry.action.review !== undefined) || (request.work !== undefined) !== (entry.action.work !== undefined)) {
    return { ok: false, problems: ["an agent task, a digest, a review and a schedule that works on code do not turn into each other — create a new schedule instead"] };
  }
  const changed = await confirmedContentProblem(ctx.projectRoot, entry);
  if (changed !== undefined) return { ok: false, problems: [changed.reason] };
  return buildDraft(request, ctx, entry);
}

/** An inline gate script: only its interpreter is a file to pin; the text goes into the signed entry. */
function pinScript(script: { readonly text: string; readonly interpreter?: GateScriptInterpreter }, projectRoot: string): ReturnType<typeof pinGate> | { readonly ok: true; readonly gate: Pick<AgentTaskGate, "argv" | "pin" | "script"> } {
  const text = script.text.replace(/\r\n/g, "\n");
  const problems = gateScriptProblems(text).map((p) => `gate script: ${p}`);
  const named = gateScriptProjectProblem(projectRoot, text);
  if (named !== undefined) problems.push(`gate: ${named}`);
  const pinned = pinGate([script.interpreter ?? "sh"], projectRoot);
  if (!pinned.ok) problems.push(...pinned.problems);
  if (problems.length > 0 || !pinned.ok) return { ok: false, problems };
  return { ok: true, gate: { ...pinned.gate, script: text } };
}

interface CardInput {
  request: ScheduleRequest;
  tools: readonly string[];
  repos: readonly string[];
  /** Set for a one-time schedule: its local wall time. */
  once: string | undefined;
  cron: string;
  phrase: string;
  nextRuns: readonly Date[];
  bins: Readonly<Record<string, string>>;
  binDigests: Readonly<Record<string, BinaryPin>>;
  /** Program → pinned interpreter realpath, for granted programs that are `#!` wrappers. */
  wrappers: Readonly<Record<string, string>>;
  accounts: readonly string[];
  plan: InstallPlan;
  linger: ScheduleDraft["linger"];
  gate: AgentTaskGate | undefined;
  work: WorkConfig | undefined;
  session: SessionConfig | undefined;
  /** The PATH pinned into the timer, for a project session. */
  path: string | undefined;
}

/** One setting on the card. `compare` decides whether an edit changes it, when its lines do not say it all. */
interface CardSection {
  readonly label: string;
  readonly lines: readonly string[];
  readonly compare?: unknown;
}

function renderCard(input: CardInput): string[] {
  return [
    `Schedule "${input.request.name}" — confirm to store it and install a background timer`,
    ...cardSections(input).flatMap((section) => section.lines),
    `signing key: ${scheduleKeyPath()} (outside the project; the installed timer is pinned to it)`,
    "the machine must be on; a missed run is caught up once at the next boot/wake (systemd Persistent=true, launchd) — never by cron",
  ].map(cardSafe);
}

/** The lines that differ, `-` for what goes and `+` for what comes, with an unchanged start and end only counted. */
function changedLines(before: readonly string[], after: readonly string[]): string[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return [
    ...(head > 0 ? [`  (first ${head} line(s) unchanged)`] : []),
    ...before.slice(head, before.length - tail).map((line) => `  - ${line}`),
    ...after.slice(head, after.length - tail).map((line) => `  + ${line}`),
    ...(tail > 0 ? [`  (last ${tail} line(s) unchanged)`] : []),
  ];
}

/** An edit's card: the settings that change, before and after, and the names of those that do not. */
function renderEditCard(before: CardInput, after: CardInput, enabled: boolean): { readonly card: string[]; readonly changed: string[] } {
  const old = new Map(cardSections(before).map((section) => [section.label, section]));
  const sections = cardSections(after);
  const labels = [...new Set([...sections.map((s) => s.label), ...old.keys()])];
  const key = (section: CardSection | undefined): string => JSON.stringify(section?.compare ?? section?.lines ?? []);
  const next = new Map(sections.map((section) => [section.label, section]));
  const changed = labels.filter((label) => key(old.get(label)) !== key(next.get(label)));
  const kept = labels.filter((label) => !changed.includes(label));
  const card = [
    `Change schedule "${after.request.name}" — confirm to replace these settings; its run history stays`,
    ...changed.flatMap((label) => {
      const lines = changedLines(old.get(label)?.lines ?? [], next.get(label)?.lines ?? []);
      const same = JSON.stringify(old.get(label)?.lines) === JSON.stringify(next.get(label)?.lines);
      return [`${label}:`, ...(same ? ["  same text, but a program or file it names changed on disk since it was confirmed; it is pinned again as it is now"] : lines)];
    }),
    `unchanged: ${kept.join(", ") || "nothing"}`,
    ...(enabled ? [] : ["the schedule is paused and stays paused"]),
  ].map(cardSafe);
  return { card, changed };
}

function cardSections(input: CardInput): CardSection[] {
  const { request, plan } = input;
  const network = request.network ?? "off";
  const domains = request.domains ?? [];
  const ports = request.ports;
  const tools = input.tools;
  const digest = request.digest;
  const lingerLine =
    plan.backend === "systemd"
      ? input.linger === "yes"
        ? "linger: on — the timer runs even while you are logged out"
        : input.linger === "no"
          ? "linger: off — the timer runs only while you are logged in (keryx never enables linger; `loginctl enable-linger` is yours to run)"
          : "linger: unknown — could not read it; assume the timer runs only while you are logged in"
      : plan.backend === "launchd"
        ? "linger: n/a — a LaunchAgent runs only while you are logged in"
        : "linger: n/a — cron runs while the machine is on; runs missed while it was off are NOT caught up";
  // Line breaks are part of the task, so a prompt of several lines is shown as it is written.
  const promptLabel = request.work !== undefined ? "notes for the agent" : "prompt";
  const promptLines = promptOf(request).split("\n");
  const task: CardSection =
    digest !== undefined
      ? { label: "digest", lines: [`digest: GitHub (read-only) and the product board for ${input.repos.join(", ")}; delivered to this project's remote session topic, or the "${digest.topic ?? DIGEST_DEFAULT_TOPIC}" topic when it has none; memory limit ${digest.memoryLimitMb ?? DIGEST_DEFAULT_MEMORY_MB} MiB`] }
      : request.review !== undefined
        ? {
            label: "review",
            lines: [
              `review: autonomous review (profile review-autonomous) of ${request.review.ref}, nobody at the keyboard — questions are answered by the safe default and journaled; stops at ${request.review.budgetMinutes ?? "no"} min / ${request.review.budgetTokens ?? "no"} tokens and after ${request.review.stallMinutes ?? REVIEW_STALL_MINUTES_DEFAULT} min without progress; reviews the source only (no browser checks); trusts the OS sandbox`,
            ],
          }
        : { label: promptLabel, lines: promptLines.length === 1 ? [`${promptLabel}: ${promptLines[0]}`] : [`${promptLabel}:`, ...promptLines.map((line) => `  | ${line}`)] };
  const { work, session } = input;
  return [
    {
      label: "cadence",
      lines: [
        input.once !== undefined
          ? `cadence: once, at ${describeOnce(input.once)} local time${input.phrase !== input.once ? ` (${input.phrase})` : ""}; after that run the timer is removed. It may start up to ${ONCE_LATE_LIMIT_DAYS} days late, never later`
          : `cadence: ${input.cron}${input.phrase !== input.cron ? ` (${input.phrase})` : ""}`,
        `next runs: ${input.nextRuns.length === 0 ? "none within a year" : `${input.nextRuns.map(localTime).join(", ")} (local time)`}`,
      ],
      compare: [input.cron, input.once],
    },
    ...(work !== undefined
      ? [
          { label: "work", lines: workCardLines(work) },
          { label: "what it sends without asking", lines: workPermissionLines(work.allow) },
        ]
      : []),
    ...(session !== undefined
      ? [
          { label: "where it runs", lines: [...sessionCardLines(), `  GitHub account: ${input.accounts.join("; ") || "none (gh is not installed)"}`] },
          { label: "what it sends without asking", lines: sessionPermissionLines(session.allow) },
        ]
      : []),
    task,
    {
      label: "runner",
      lines: [
        `runner: ${request.provider}/${request.model}${request.effort !== undefined ? `, reasoning effort ${request.effort}` : ""}, permission mode ${scheduleMode(request)}${session !== undefined ? "" : SCHEDULE_MODE_CARD_NOTE[scheduleMode(request)]}`,
      ],
    },
    ...(request.fallback !== undefined
      ? [
          {
            label: "fallback model",
            lines: [
              `fallback model: ${request.fallback.provider}/${request.fallback.model}, only when ${request.provider}/${request.model} does not answer or its key is not accepted; it does the task from the start with its own ${request.maxSeconds ?? DEFAULT_AGENT_TASK_MAX_SECONDS}s, and its cost reads "cost unknown"`,
            ],
            // Its line also names the schedule's own model and time limit, which are not its settings.
            compare: [request.fallback.provider, request.fallback.model],
          },
        ]
      : []),
    {
      label: "cost and time limit",
      lines: [
        `cost: reported in every run's report, never a limit${request.ceilingUsd !== undefined ? ` — a run over its $${request.ceilingUsd} ceiling is reported "over the ceiling" and not stopped` : ""}; ${
          request.rates !== undefined ? `rates $${request.rates.inputUsdPerMTok}/$${request.rates.outputUsdPerMTok} per M tokens in/out` : "no rates, so the cost reads \"cost unknown\""
        }; max ${request.maxSeconds ?? DEFAULT_AGENT_TASK_MAX_SECONDS}s per ${work !== undefined ? "item" : "run"}`,
      ],
    },
    ...(session !== undefined ? [] : [{
      label: "network",
      lines: [
        `network: ${
          network === "full"
            ? FULL_NETWORK_CARD_WARNING
            : network === "allowlist"
              ? `allowlist - ${domains.join(", ") || "(no domains — every request refused)"}, port ${ports !== undefined && ports.length > 0 ? ports.join("/") : "443 (CONNECT) / 80 (HTTP) default"} — governs ONLY the agent's shell commands; the model call and granted tools already run outside the sandbox`
              : "off (the agent's shell has no network)"
        }`,
      ],
    } satisfies CardSection,
    {
      label: "granted tools",
      lines: [
        tools.length === 0
          ? "granted tools: none"
          : work !== undefined
            ? `GitHub access (used by keryx itself, outside the sandbox and with YOUR credentials; the agent gets the redacted text and no GitHub tool): ${tools.join(", ")}`
            : `granted tools (run by keryx outside the sandbox with YOUR credentials; the model sees only redacted output): ${tools.join(", ")}`,
        ...tools.map((id) => {
          const spec = grantedToolSpec(id);
          return `  - ${id}: ${spec !== undefined ? input.bins[spec.program] ?? "(unresolved)" : "(unknown)"}`;
        }),
        ...Object.entries(input.wrappers).map(
          ([program, interpreter]) =>
            `  ${program}: script wrapper ${input.bins[program]} (interpreter ${interpreter}) — pinned; it runs from an empty directory, so it cannot see the project`,
        ),
        ...(tools.length > 0 ? [`  repositories: ${input.repos.join(", ")}`, `  account: ${input.accounts.join("; ") || "unknown"}`] : []),
      ],
      compare: [tools, input.repos, input.accounts.join("; "), Object.entries(input.binDigests).map(([program, pin]) => [program, input.bins[program], pinnedContent(pin)])],
    } satisfies CardSection]),
    ...(input.gate !== undefined
      ? [{ label: "gate", lines: gateCardLines(input.gate), compare: { ...input.gate, pin: pinnedContent(input.gate.pin), argPins: Object.entries(input.gate.argPins ?? {}).map(([i, pin]) => [i, pinnedContent(pin)]) } }]
      : []),
    {
      label: "timer",
      lines:
        digest !== undefined
          ? ["install: none — `keryx serve` runs this schedule (there is no OS timer); keep `keryx serve` running"]
          : [`install: ${plan.backend} — ${plan.location}`, `runs: ${plan.execStart}`, ...(input.path !== undefined ? [`with your PATH: ${input.path}`] : []), lingerLine],
      compare: digest !== undefined ? "serve" : [plan.backend, plan.location, plan.execStart, input.path],
    },
  ];
}

/** What a pin says about a file's content: not its inode or time, which change without the file changing. */
function pinnedContent(pin: BinaryPin): readonly (string | undefined)[] {
  return [pin.realpath, pin.sha256, pin.interpreter?.realpath, pin.interpreter?.sha256];
}

/**
 * Flow 562: what the card says about a gate. The operator confirms exactly this command.
 * The limits are read from the constants that enforce them, never restated as literals.
 */
export function gateCardLines(gate: AgentTaskGate): string[] {
  const pinnedArgs = Object.entries(gate.argPins ?? {});
  const namesPaths = gate.argv.slice(1).some((arg) => gateArgumentPaths(arg).some((p) => path.isAbsolute(p)));
  const script = gate.script?.replace(/\n$/, "").split("\n");
  return [
    `gate (run by keryx OUTSIDE the sandbox with YOUR credentials and network, before every model turn): ${gate.argv.map((a) => JSON.stringify(a)).join(" ")}${script !== undefined ? " <the script below>" : ""}`,
    ...(script !== undefined
      ? [`  script, ${script.length} line(s), stored in the schedule and signed; READ IT, your yes lets it run unattended:`, ...script.map((line, i) => `  ${String(i + 1).padStart(3)}| ${line}`)]
      : []),
    `  program pinned: ${gate.pin.realpath}${gate.pin.interpreter !== undefined ? ` (script; interpreter ${gate.pin.interpreter.realpath} pinned)` : ""}; runs from an empty directory, no shell`,
    ...(pinnedArgs.length > 0
      ? [`  argument files pinned: ${pinnedArgs.map(([index, pin]) => `${JSON.stringify(pin.realpath)} (argument ${index})`).join(", ")}`]
      : []),
    ...(namesPaths
      ? ["  a gate may not create or rewrite the files its arguments name: a changed pinned file, or a file that appears later at a path an argument names, refuses the run (keep state in \"handled:\" lines)"]
      : []),
    `  no output → no model turn ("skipped, no work"); each output line is a work item passed to the turn (redacted, at most ${GATE_MAX_ITEMS}); a "handled: <item>" line removes that item`,
    ...(gate.onlyNew === true
      ? [`  only new items: an item an earlier run finished with starts no turn while the gate keeps printing it; once the gate stops printing it, it counts as new again (a failed turn is retried, at most ${GATE_ITEM_MAX_ATTEMPTS} times)`]
      : []),
    `  limits: ${gate.timeoutSeconds ?? DEFAULT_GATE_TIMEOUT_SECONDS}s timeout, ${GATE_MAX_STDOUT_BYTES / 1024} KB output, ${GATE_MAX_STDERR_BYTES / 1024} KB stderr; a network or credential failure starts nothing; any other failure${gate.failOn !== undefined ? ` (or output matching ${gate.failOn.map((p) => `/${p}/`).join(", ")})` : ""} starts one full run at most every ${gate.fallbackIntervalMinutes ?? DEFAULT_GATE_FALLBACK_MINUTES} min`,
  ];
}

export interface CreateResult {
  readonly name: string;
  readonly backend: string;
  readonly unit: string;
  readonly confirmedHash: string;
}

/** The card may have waited for its answer past the one time it names; the timer would then fire next year. */
function assertOnceAhead(draft: ScheduleDraft, now: Date): void {
  const once = (draft.entry["on"] as { once?: string } | undefined)?.once;
  if (once !== undefined && (parseOnceValue(once)?.getTime() ?? 0) <= now.getTime()) {
    throw new Error(`${describeOnce(once)} passed before the schedule was confirmed; pick a new time`);
  }
}

/**
 * CONFIRM: store the drafted entry with its content hash and install its timer. Call this only
 * after the operator has said yes to `draft.card`.
 */
export async function confirmSchedule(projectRoot: string, draft: ScheduleDraft, host: ScheduleHost = {}, now: Date = new Date()): Promise<CreateResult> {
  assertOnceAhead(draft, now);
  const stored = await addConfirmedSchedule(projectRoot, draft.entry);
  // Flow 389: a digest is fired by `keryx serve`, so no OS timer is installed for it.
  if ((draft.entry["action"] as { digest?: unknown } | undefined)?.digest !== undefined) {
    // Anchored at creation: a cron time that passes before serve first ticks is a missed slot, not a skipped one.
    await anchorDigest(projectRoot, stored.name, new Date());
    return { name: stored.name, backend: "serve", unit: "keryx serve", confirmedHash: stored.confirmedHash };
  }
  try {
    const installed = await installSchedule(projectRoot, stored.name, draft.cron, host, draft.entry["install"] as ConfirmedRunner);
    return { name: stored.name, backend: installed.backend, unit: installed.unit, confirmedHash: stored.confirmedHash };
  } catch (error) {
    await removeStoredSchedule(projectRoot, stored.name).catch(() => false);
    throw error;
  }
}

export interface EditResult {
  readonly name: string;
  readonly changed: readonly string[];
  /** What happened to the OS timer: rewritten, or left alone (nothing it holds changed, the schedule is paused, or `keryx serve` runs it). */
  readonly timer: "updated" | "unchanged" | "paused" | "serve";
}

/** One line for whoever confirmed the edit. */
export function editResultLine(result: EditResult): string {
  const timer = { updated: "its timer is updated", unchanged: "its timer stays as it was", paused: "it stays paused", serve: "`keryx serve` uses it from its next tick" }[result.timer];
  return `"${result.name}" changed (${result.changed.join(", ")}); ${timer}.`;
}

/**
 * CONFIRM an edit: replace the stored entry with the drafted one, signed again, and rewrite the timer
 * when its cadence or runner changed. Call this only after the operator has said yes to `draft.card`.
 * If the timer cannot be rewritten, the previous entry and timer are put back.
 */
export async function confirmScheduleEdit(projectRoot: string, draft: ScheduleDraft, host: ScheduleHost = {}, now: Date = new Date()): Promise<EditResult> {
  if (draft.edit === undefined) throw new Error("this draft creates a schedule; it does not edit one");
  assertOnceAhead(draft, now);
  const { previousHash, changed } = draft.edit;
  const before = findSchedule(projectRoot, String(draft.entry["name"]));
  const { name } = before;
  const { previous } = await replaceConfirmedSchedule(projectRoot, previousHash, draft.entry);
  // An `onlyNew` gate remembers what ITS lines were: another gate starts with an empty memory.
  if (changed.includes("gate")) {
    const gate = (draft.entry["action"] as { gate?: AgentTaskGate }).gate;
    const same = JSON.stringify([gate?.argv, gate?.script]) === JSON.stringify([before.action.gate?.argv, before.action.gate?.script]);
    if (!same) await forgetGateItems(projectRoot, name);
  }
  if (before.action.digest !== undefined) {
    // Anchored now, as at creation: a time of the new cadence that already passed today is not a missed run.
    if (draft.cron !== before.fire.cron) await anchorDigest(projectRoot, name, new Date());
    return { name, changed, timer: "serve" };
  }
  // A paused schedule has no running timer; resume writes it from the stored entry.
  if (!before.enabled) return { name, changed, timer: "paused" };
  if (!changed.includes("cadence") && !changed.includes("timer")) return { name, changed, timer: "unchanged" };
  // A one-time run whose time has come has taken its timer down, or is about to: there is none to stop or to put back.
  const spent = onceIsDue(before.fire, now);
  try {
    // Stopped first: `systemctl enable --now` does not restart a timer that is already running.
    if (spent) await uninstallSchedule(projectRoot, name, before.fire.cron, host, before.install);
    else await pauseSchedule(projectRoot, name, before.fire.cron, host, before.install);
    await installSchedule(projectRoot, name, draft.cron, host, draft.entry["install"] as ConfirmedRunner);
  } catch (error) {
    await putBackSchedule(projectRoot, previous);
    const putBack = spent ? Promise.resolve() : installSchedule(projectRoot, name, before.fire.cron, host, before.install);
    const restored = await putBack.then(
      () => "the schedule is as it was before",
      (again: unknown) => `its previous settings are stored again, but its timer could not be restored either (${again instanceof Error ? again.message : String(again)}) — run \`keryx schedule resume ${name}\``,
    );
    throw new Error(`${error instanceof Error ? error.message : String(error)}; ${restored}`, { cause: error });
  }
  return { name, changed, timer: "updated" };
}

/** One row of `keryx schedule list`, `/schedules` and the sidebar. */
export interface ScheduleSummary {
  readonly name: string;
  readonly cron: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly nextRun: Date | undefined;
  /** Set for a one-time schedule: its local wall time, and whether it is still to run. */
  readonly once?: { readonly at: string; readonly state: OnceState };
  readonly last: { readonly at: string; readonly outcome: string; readonly usd: number | undefined; readonly refusal?: string; readonly detail: string } | undefined;
  readonly reportPath: string | undefined;
  /** Set while the schedule is broken (`runs` > 0) or works only on its fallback model (`runs` is 0). */
  readonly failing?: Pick<FailureEpisode, "since" | "runs" | "kind">;
  readonly entry: TriggerEntry & { action: AgentTaskAction };
}

/** A schedule from the per-machine store. */
export type StoredSchedule = TriggerEntry & { action: AgentTaskAction; fire: { kind: "schedule"; cron: string; once?: string } };

function scheduleEntries(projectRoot: string): StoredSchedule[] {
  return loadTriggersConfig(projectRoot).triggers.filter(
    (t): t is StoredSchedule =>
      t.source === "store" && t.action.kind === "agent-task" && t.fire.kind === "schedule",
  );
}

/** The newest report file for `name`, repo-relative. */
export function latestReportPath(projectRoot: string, name: string): string | undefined {
  const dir = path.join(triggerReportsDir(projectRoot), name);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return undefined;
  }
  const newest = names[names.length - 1];
  return newest === undefined ? undefined : path.relative(projectRoot, path.join(dir, newest));
}

/** Every stored schedule, with its install state, next run and last outcome. */
export async function listSchedules(projectRoot: string, options: { host?: ScheduleHost; now?: () => Date; records?: readonly TriggerRunRecord[] } = {}): Promise<ScheduleSummary[]> {
  let records = options.records;
  if (records === undefined) {
    const read = await readTriggerRuns(projectRoot);
    records = read.state === "present" ? read.records : [];
  }
  const outcomes = latestRunByTrigger(records.filter((r) => r.outcome !== "reserved"));
  const now = (options.now ?? (() => new Date()))();
  const out: ScheduleSummary[] = [];
  for (const entry of scheduleEntries(projectRoot)) {
    const record = outcomes.get(entry.name);
    // A digest has no OS timer: `keryx serve` fires it, so "installed" is always true for it.
    const installed =
      entry.action.digest !== undefined ||
      (await isScheduleInstalled(projectRoot, entry.name, entry.fire.cron, options.host ?? {}, entry.install).catch(() => false));
    const episode = await readFailureEpisode(projectRoot, entry.name);
    out.push({
      name: entry.name,
      cron: entry.fire.cron,
      enabled: entry.enabled,
      installed,
      nextRun: entry.enabled ? nextFireRuns(entry.fire, now, 1)[0] : undefined,
      ...(entry.fire.once !== undefined
        ? { once: { at: entry.fire.once, state: onceState(entry.fire.once, record?.outcome === "no-op" ? undefined : record?.at, now) } }
        : {}),
      last:
        record === undefined
          ? undefined
          : {
              at: record.at,
              outcome: record.outcome,
              usd: record.cost.recorded ? record.cost.usd : undefined,
              ...(record.agentTask?.refusal !== undefined ? { refusal: record.agentTask.refusal } : {}),
              detail: record.detail,
            },
      reportPath: record?.agentTask?.reportPath ?? latestReportPath(projectRoot, entry.name),
      ...(episode !== undefined && episode.owner === entry.confirmedHash ? { failing: { since: episode.since, runs: episode.runs, kind: episode.kind } } : {}),
      entry,
    });
  }
  return out;
}

export function findSchedule(projectRoot: string, name: string): StoredSchedule {
  const entry = scheduleEntries(projectRoot).find((e) => e.name === name);
  if (entry === undefined) throw new Error(`no schedule named "${name}" (keryx schedule list shows them)`);
  return entry;
}

/** Pause: disable the timer and mark the entry disabled. A fire while paused records `no-op`. */
export async function pauseStoredSchedule(projectRoot: string, name: string, host: ScheduleHost = {}): Promise<void> {
  const entry = findSchedule(projectRoot, name);
  await setScheduleEnabled(projectRoot, name, false);
  if (entry.action.digest !== undefined) return;
  await pauseSchedule(projectRoot, name, entry.fire.cron, host, entry.install);
}

/**
 * Resume: re-enable both. No new confirmation is asked, so resume first proves the entry is
 * still exactly what was confirmed (L1: the MAC and every binary pin), and it reinstalls the
 * CONFIRMED runner (M1), never the invocation of whichever process pressed the key.
 */
export async function resumeStoredSchedule(projectRoot: string, name: string, host: ScheduleHost = {}, now: Date = new Date()): Promise<void> {
  const entry = findSchedule(projectRoot, name);
  if (onceIsDue(entry.fire, now)) {
    throw new Error(`resume refused: "${name}" was a one-time run for ${describeOnce(entry.fire.once!)}, which has passed; create it again with a new time`);
  }
  const verified = await verifyStoredSchedule(projectRoot, entry);
  if (!verified.ok) throw new Error(`resume refused: ${verified.reason}`);
  if (entry.install === undefined) {
    throw new Error(`resume refused: schedule "${name}" has no confirmed runner recorded — remove it and create it again`);
  }
  if (entry.action.digest === undefined) await resumeSchedule(projectRoot, name, entry.fire.cron, host, entry.install);
  else await markDigestResumed(projectRoot, name);
  await setScheduleEnabled(projectRoot, name, true);
}

/**
 * A one-time schedule has had its run: take its timer down and keep the entry, so its report and
 * outcome stay in the list. Called by that run itself, after its record is written. `once` is the time
 * that run was for: a schedule edited to another time or cadence meanwhile keeps its new timer.
 */
export async function finishOneTimeSchedule(projectRoot: string, name: string, once: string | undefined, host: ScheduleHost = {}): Promise<void> {
  const entry = findSchedule(projectRoot, name);
  if (entry.fire.once === undefined || entry.fire.once !== once) return;
  await uninstallSchedule(projectRoot, name, entry.fire.cron, host, entry.install, { fromOwnRun: true });
}

/** L1: is the stored entry still exactly what was confirmed? Shown on the Overview tab. */
export async function scheduleVerification(projectRoot: string, name: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const entry = scheduleEntries(projectRoot).find((e) => e.name === name);
  if (entry === undefined) return { ok: false, reason: `no schedule named "${name}"` };
  const verified = await verifyStoredSchedule(projectRoot, entry);
  return verified.ok ? verified : { ok: false, reason: verified.reason };
}

/** An `onlyNew` gate's memory goes with its schedule: the same one created again must start fresh. Best effort. */
async function forgetGateItems(projectRoot: string, name: string): Promise<void> {
  const read = await readScheduleState(projectRoot, name);
  if (read.state !== "present" || read.value.gateSeen === undefined) return;
  const { gateSeen: _forgotten, ...rest } = read.value;
  await writeScheduleState(projectRoot, name, rest).catch(() => {});
}

/** Remove: uninstall the timer (only our own files) and delete the entry. Callers confirm first. */
export async function removeSchedule(projectRoot: string, name: string, host: ScheduleHost = {}): Promise<{ removed: readonly string[]; skipped: readonly string[] }> {
  const entry = findSchedule(projectRoot, name);
  const result = entry.action.digest !== undefined ? { removed: [], skipped: [] } : await uninstallSchedule(projectRoot, name, entry.fire.cron, host, entry.install);
  await removeStoredSchedule(projectRoot, name);
  await forgetGateItems(projectRoot, name);
  // The same schedule created again carries the same signature, so its old failures must not go with it.
  await writeFailureEpisode(projectRoot, name, undefined).catch(() => {});
  return result;
}

