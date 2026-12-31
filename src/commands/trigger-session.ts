// The model turn of a schedule that runs in the project's own session (`action.session`): instead of a turn inside
// the sandbox, a `keryx shell --print` in the project, in auto mode. It is a stored session like any other, so the
// operator can open it and go on from there; what it does is read back from its events file.
//
// Everything around the turn (confirmed content, lock, gate, fallback model, report, notices) is shared with the
// sandboxed task: `./trigger-agent-task.ts`.

import { execFile, spawn as nodeSpawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { invocationArgv, resolveKeryxInvocation } from "../trigger/schedule";
import type { TriggerDispatch } from "../trigger/config";
import type { TriggerRunCost, UnattendedDenial } from "../trigger/record";
import type { SessionConfig } from "../trigger/session-config";
import { reviewRepositories } from "../review/board-github";
import { privateGitEnv } from "../review/autonomous-run";
import { projectGithubEnvironment, projectGithubLogin } from "../review/project-github-env";
import { ENV_SCHEDULED_SESSION, type GithubAccess, type ScheduledSession } from "./scheduled-session";
import { FIELD_LIMIT, type ShellEvent } from "./shell-events";
import { savedProviderBaseUrl } from "../lib/shell-config";
import { createSpendMeter } from "./trigger-dispatch";

/** Longer than any report: the final message is read from here, not only looked at. */
const EVENT_FIELD_LIMIT = FIELD_LIMIT * 50;
const KILL_GRACE_MS = 10_000;
const GH_TIMEOUT_MS = 20_000;
/** The longest a model that does not answer holds up a fallback model that could do the run. */
const FALLBACK_RETRY_SECONDS = 60;

export interface SessionProcess {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly logFile: string;
}

export interface RunningSession {
  readonly exited: Promise<number>;
  kill(signal: NodeJS.Signals): void;
}

/** Injectable seams. Production passes none. */
export interface SessionDeps {
  readonly spawn?: (process: SessionProcess) => RunningSession;
  readonly githubAccess?: (projectRoot: string) => Promise<GithubAccess>;
  readonly armTimeout?: (ms: number, fire: () => void) => () => void;
}

export interface SessionTurn {
  /** The agent's last message. */
  readonly text: string;
  readonly cost: TriggerRunCost;
  readonly sessionId?: string;
  readonly toolCalls: number;
  readonly failure?: { readonly why: string; readonly kind: "credential" | "provider" | "timeout" | "crash" | "cut-short"; readonly unanswered: boolean };
}

function gh(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ readonly ok: boolean; readonly missing: boolean; readonly text: string }> {
  return new Promise((resolve) => {
    execFile("gh", [...args], { cwd, env: { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" }, timeout: GH_TIMEOUT_MS }, (error, stdout, stderr) => {
      resolve({ ok: error === null, missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT", text: `${stdout}${stderr}`.trim() });
    });
  });
}

/** GitHub's own "you may not see this": 404 is what it answers for a private repository without access. */
export function accessDenied(text: string): string | undefined {
  if (/HTTP 404|Not Found/i.test(text)) return "GitHub answers HTTP 404: the repository does not exist for this account";
  if (/HTTP 401|Bad credentials|gh auth login/i.test(text)) return "GitHub does not accept the sign-in";
  if (/HTTP 403/i.test(text) && !/rate limit/i.test(text)) return "GitHub answers HTTP 403: access is forbidden for this account";
  return undefined;
}

/**
 * Whether the project's GitHub account can see the project's repository. Throws when an account is selected for the
 * project and its token cannot be read: the run must not go on as somebody else.
 */
export async function projectGithubAccess(projectRoot: string): Promise<GithubAccess> {
  const env = await projectGithubEnvironment(projectRoot, privateGitEnv());
  const login = (await projectGithubLogin(projectRoot)) ?? undefined;
  const who = login !== undefined ? { login } : {};
  const repo = (await reviewRepositories(projectRoot).catch(() => []))[0];
  if (repo === undefined) return { state: "none", ...who };
  const asked = await gh(["api", `repos/${repo}`, "--jq", ".full_name"], projectRoot, env);
  if (asked.ok) return { state: "ok", repo, ...who };
  if (asked.missing) return { state: "none", repo, reason: "the GitHub CLI (`gh`) is not installed or not on the PATH of this run" };
  const denied = accessDenied(asked.text);
  return denied !== undefined ? { state: "denied", repo, ...who, reason: denied } : { state: "unknown", repo, ...who, reason: "GitHub could not be asked" };
}

/** The branch the project's remote calls its default one, as far as this checkout knows. */
export function defaultBranchOf(projectRoot: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { cwd: projectRoot, env: privateGitEnv(), timeout: GH_TIMEOUT_MS }, (error, stdout) => {
      const name = error === null ? stdout.trim().replace(/^origin\//, "") : "";
      resolve(name.length > 0 ? name : undefined);
    });
  });
}

/** What the session's process is told about its schedule. */
export async function scheduledSession(projectRoot: string, schedule: string, config: SessionConfig, dispatch: Pick<TriggerDispatch, "effort">): Promise<ScheduledSession> {
  const defaultBranch = await defaultBranchOf(projectRoot);
  return { schedule, allow: config.allow, ...(defaultBranch !== undefined ? { defaultBranch } : {}), ...(dispatch.effort !== undefined ? { effort: dispatch.effort } : {}) };
}

/**
 * The command line of the session. `keryx shell` calls a provider named by flag at its default address, so the endpoint
 * the operator saved for it is passed along, as the sandboxed task uses it: the key must not go anywhere else.
 */
export function sessionArgv(dispatch: TriggerDispatch, prompt: string, eventsFile: string, configDir?: string): string[] {
  const baseUrl = dispatch.baseUrl ?? savedProviderBaseUrl(dispatch.provider, configDir);
  return [
    "shell", "--no-tui", "--agent", "--permission-mode", "auto",
    "--provider", dispatch.provider, "--model", dispatch.model,
    ...(baseUrl !== undefined ? ["--base-url", baseUrl] : []),
    // Without a second model, waiting for this one until the time is up is the best the run can do.
    ...(dispatch.fallback !== undefined ? ["--retry-limit", String(Math.min(FALLBACK_RETRY_SECONDS, Math.floor(dispatch.maxSeconds / 4)))] : []),
    // Nobody is there to ask. Everything else is what the project's own sessions have.
    "--deny-tools", "ask_user",
    "--events-file", eventsFile, "--events-max-field", String(EVENT_FIELD_LIMIT),
    "--print", prompt,
  ];
}

function defaultSpawn({ argv, cwd, env, logFile }: SessionProcess): RunningSession {
  const [program, ...before] = invocationArgv(resolveKeryxInvocation());
  const log = openSync(logFile, "a", 0o600);
  // Its own process group: what the agent started must end with it when the time is up.
  const child = nodeSpawn(program!, [...before, ...argv], { cwd, env, stdio: ["ignore", log, log], detached: process.platform !== "win32" });
  closeSync(log);
  const kill = (signal: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // Already gone.
    }
  };
  const exited = new Promise<number>((resolve) => {
    child.on("error", () => resolve(127));
    child.on("exit", (code) => resolve(code ?? 1));
  });
  return { exited, kill };
}

function eventsOf(text: string): ShellEvent[] {
  return text.split("\n").flatMap((line) => {
    try {
      return line.length > 0 ? [JSON.parse(line) as ShellEvent] : [];
    } catch {
      // The last line of a killed session may be cut.
      return [];
    }
  });
}

const CREDENTIAL_ERROR = /\b(401|403)\b|unauthori[sz]ed|authentication|api key|credential|not connected|sign[- ]?in/i;

/** One run of the task in a session of the project. `scratch` is the run's own private directory. */
export async function runSessionTurn(
  projectRoot: string,
  dispatch: TriggerDispatch,
  session: ScheduledSession,
  prompt: string,
  scratch: string,
  denials: UnattendedDenial[],
  deps: SessionDeps = {},
): Promise<SessionTurn> {
  const name = `${dispatch.provider}-${dispatch.model}`.replace(/[^A-Za-z0-9._-]/g, "-");
  const eventsFile = path.join(scratch, `events-${name}.ndjson`);
  const logFile = path.join(scratch, `session-${name}.log`);
  const { KERYX_TOOL_CALL: _nested, ...env } = privateGitEnv();
  const child = (deps.spawn ?? defaultSpawn)({
    argv: sessionArgv(dispatch, prompt, eventsFile),
    cwd: projectRoot,
    // The first command would wait for a copy of the whole project, minutes and hundreds of megabytes in a large one,
    // and a timer makes a new session every time: no `/rewind` points for the turn nobody watches.
    env: { ...env, KERYX_REWIND: "off", [ENV_SCHEDULED_SESSION]: JSON.stringify(session) },
    logFile,
  });
  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    child.kill("SIGTERM");
    killTimer ??= setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
  };
  const arm = deps.armTimeout ?? ((ms: number, fire: () => void) => {
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  });
  const disarm = arm(dispatch.maxSeconds * 1000, () => {
    timedOut = true;
    stop();
  });
  // The session has its own process group, so a stopped dispatcher has to take it along.
  const signals: readonly NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP"];
  let stoppedBy: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    stoppedBy = signal;
    stop();
  };
  for (const signal of signals) process.on(signal, onSignal);
  let exitCode: number;
  try {
    exitCode = await child.exited;
  } finally {
    disarm();
    if (killTimer !== undefined) clearTimeout(killTimer);
    for (const signal of signals) process.off(signal, onSignal);
    // What the session left running in its group ends with the run.
    child.kill("SIGKILL");
  }

  const events = eventsOf(await readFile(eventsFile, "utf8").catch(() => ""));
  const meter = createSpendMeter(dispatch, undefined, () => {});
  let text = "";
  let sessionId: string | undefined;
  let toolCalls = 0;
  let end: Extract<ShellEvent, { type: "turn_end" }> | undefined;
  let usage = 0;
  let subagents = false;
  for (const event of events) {
    if (event.type === "assistant" && event.text.trim().length > 0) text = event.text;
    else if (event.type === "session") sessionId = event.id;
    else if (event.type === "denied") denials.push({ tool: event.name, reason: event.reason });
    else if (event.type === "tool_call") {
      toolCalls += 1;
      subagents ||= event.name === "spawn_subagent" || event.name === "review_dispatch";
    }
    else if (event.type === "usage") {
      usage += 1;
      meter.onUsage(event.usage);
    } else if (event.type === "turn_end") end = event;
  }
  if (usage === 0) meter.markUsageMissing();
  const own = meter.cost();
  const cost: TriggerRunCost = subagents
    ? { recorded: false, reason: "cost unknown: the run started subagents, and their tokens are not counted here", ...(own.tokens !== undefined ? { tokens: own.tokens } : {}) }
    : own;
  const done = { text, cost, toolCalls, ...(sessionId !== undefined ? { sessionId } : {}) };
  const failed = (kind: NonNullable<SessionTurn["failure"]>["kind"], why: string, unanswered = false): SessionTurn => ({ ...done, failure: { kind, why, unanswered } });
  const silent = text === "" && toolCalls === 0;
  if (timedOut) return failed("timeout", `timed out after ${dispatch.maxSeconds}s`, silent);
  if (stoppedBy !== undefined) return failed("cut-short", `the run was stopped (${stoppedBy})`);
  if (exitCode === 0 && end !== undefined) return done;
  const reason = end?.errorMessage?.replace(/\s+/g, " ").trim();
  if (reason !== undefined) return failed(CREDENTIAL_ERROR.test(reason) ? "credential" : "provider", reason.slice(0, 400), silent);
  if (end !== undefined) return failed("cut-short", "the session ended without an answer", silent);
  const log = (await readFile(logFile, "utf8").catch(() => "")).trim().split("\n").slice(-3).join(" ").replace(/\s+/g, " ").slice(-400);
  // Before the first turn there is nothing but the start: the provider, its key or the session itself.
  return failed(CREDENTIAL_ERROR.test(log) ? "credential" : "crash", `the session did not finish (exit ${exitCode})${log.length > 0 ? `: ${log}` : ""}`, silent && events.length === 0);
}
