// `keryx assistant` — the operator assistant's command line (flow 540, task T8, AC1, AC13, AC14, R17).
//
// The assistant is one background process per machine (src/assistant/process.ts). This file is only
// the thin verb layer over it:
//
//   start | stop | status [--json] | pending [--session <id>] [--json] | history [--json] | revoke <id> --reason <why>
//   answer <id> allow|deny|answer [--json] (the answer text on stdin; Keryx Desktop's Status panel runs it)
//   answer <id> option <id|label|number> [--json] (a question's option, named strictly)
//   telegram set-token | telegram set-chat <chatId> <userId,...> [--expected-chat <id> --expected-users <list>]
//   telegram set-users <userId,...> [--expected-users <list>] | telegram set-topic <name> [--expected-topic <name>]
//   config set <key> <value> [--expected <value>] | config set-chat-model <provider> <model> [--expected-provider <p> --expected-model <m>]
//   config show [--json]
//   rights show [--json] | rights set [--expected-revision <n>] (JSON on stdin)
//   preferences list [--json] | preferences remove <id>   (the owner's preferences for the chat, ADR-0006)
//   errands [list] [--json] | errands show <id> [--json]   (the errands the chat pursues for the owner, ADR-0006)
//   errands start <name> <goal> [--limit <usd>] | errands limit <id> <usd>|none | errands cancel <id> [--reason <why>]   (the owner only)
//   audit [--since <iso|30m|24h|7d|2w>] [--project <path|name>] [--from chat|subagent|<label>] [--json]
//         (the assistant chat's shell_exec and its subagents', ADR-0003)
//   spend [--since <iso|30m|24h|7d|2w>|--day <date>|--days <n>] [--by project|session|day] [--json]
//         (what the assistant, the sessions it drives and the operator's own sessions spent, ADR-0006)
//   limits show [--json] | limits set --daily <usd> | limits set --per-errand <usd> | limits clear [--per-errand]
//         (the daily spend limit and the one an errand starts with, ADR-0006 §3)
//   digest [--now] [--send] (the daily digest of the last 24 hours, AV-5.3)
//   run (hidden, foreground loop the detached child executes)
//
// `status --json` and `pending --json` print the view shapes of src/assistant/display.ts exactly, the
// same shapes the Shell `/assistant` command and the Desktop panel render. Nothing here prints a bot
// token: `set-token` reads it from stdin or a prompt without echo and hands it to the owner-only
// token file, and every message it prints is built from fixed words. `set-token` takes no argument
// at all, so a token typed on the command line is refused without being echoed.
//
// The write verbs (flow 541, task T9, AC7, AC8) go through the same validators the loaders use:
// config.json through config-write.ts, rights.json through rights-write.ts (the operator-side writer).
//
// There is no `reset-breaker` verb: the breaker is phase A2.

import { optionValue, rejectUnknownFlags } from "../lib/args";
import { readHiddenLine } from "../lib/hidden-input";
import { buildPendingView, buildStatusView, renderPendingText, renderStatusText } from "../assistant/display";
import { expectSettings, saveAssistantTelegramConfig, setAssistantChatModel, setAssistantConfigValue, setAssistantTelegramUsers, SETTABLE_CONFIG_KEYS } from "../assistant/config-write";
import { buildHistoryView, renderHistoryText } from "../assistant/history";
import { dayWindow, lastDaysWindow, readSpend, renderSpendText, SPEND_BY, type SpendBy } from "../assistant/spend";
import { isLimitUsd, LIMIT_COUNTS, LIMITS_ENV, limitsOn, limitVerdict, loadLimits, readLimitState, stopHolds, usd } from "../assistant/limits";
import { clearDailyLimit, setDailyLimit, setErrandLimit } from "../assistant/limits-write";
import { localDay, pruneSpendLedger, SPEND_KEEP_DAYS, SPEND_LEDGER_ENV, spendLedgerOn } from "../assistant/spend-ledger";
import { fileShellAuditStore, listShellAudit, parseSince, readShellAudit, renderShellAuditText } from "../assistant/shell-audit";
import { revokeDecision } from "../assistant/journal";
import { answerRequest, ANSWER_VERBS, type AnswerInput, type AnswerVerb } from "../assistant/request-answer";
import { loadAssistantConfig } from "../assistant/config";
import { assistantConfigPath, assistantLimitsPath, assistantRightsPath } from "../assistant/paths";
import { preferencesEnabled, PREFERENCES_ENV, readPreferences, removePreference, type PreferenceDeps } from "../assistant/preferences";
import { checkErrand, ERRANDS_ENV, errandsEnabled, errandSpend, type ErrandDeps, finishErrand, limitErrand, readErrand, readErrands, startErrand, startLimit } from "../assistant/errands";
import { errandView } from "../acp/assistant-errands";
import { createErrandBook } from "../assistant/errand-book";
import { loadRights, type Rights } from "../assistant/rights";
import { replaceRightsFile } from "../assistant/rights-write";
import { ASSISTANT_SWITCHES, FLOOR_CLASSES, type AssistantConfig, type AssistantSwitch } from "../assistant/types";
import { runAssistant, startAssistant, stopAssistant, waitForAssistant, type RunAssistantOptions, type RunAssistantResult } from "../assistant/process";
import { autostartState, startThroughAutostart, turnAutostartOff, turnAutostartOn } from "../assistant/autostart";
import { assistantLogPath, trimAssistantLog } from "../assistant/log-file";
import type { ScheduleHost } from "../trigger/install";
import { assistantServiceEnabled, serviceSocketPath } from "../assistant/service-state";
import { SWITCH_ENV, switchesFromEnv, switchFromEnv } from "../assistant/switches";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { spawnChatChild, startAssistantService } from "../acp/assistant-service";
import { keryxConfigDir } from "../lib/config-dir";
import { assistantWorkspaceDir } from "../lib/keryx-home";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { selfEntryArgs } from "../lib/self-invocation";
import path from "node:path";
import { loadAssistantBot, saveAssistantBotToken } from "../assistant/telegram-config";
import { readLiveTelegram } from "../assistant/callbacks";
import { digestWindow } from "../assistant/digest-clock";
import { readDigest } from "../assistant/digest-sources";
import { sendToAssistantTopic } from "../assistant/telegram-topic";
import type { BotApi } from "../remote/types";
import { addressBookEnabled, addressBookPath, readAddressBook, refreshAddressBook, type AddressBook } from "../assistant/address-book";

const HIDDEN_DIR_FLAG = "--dir";
const JSON_FLAGS = ["--json", HIDDEN_DIR_FLAG] as const;
const START_READY_MS = 5_000;

export interface SignalTarget {
  once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  off(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}

/** Seams. The registry passes none; tests inject each of them. */
export interface AssistantCommandDeps {
  /** Reads the bot token from stdin or a prompt without echo. */
  readSecret?: () => Promise<string>;
  /** Reads a whole piped document from stdin (`rights set`, the text of `answer`). */
  readInput?: () => Promise<string>;
  /** The rights writer of `rights set`. Default: `replaceRightsFile`; tests inject a result the real one cannot reach. */
  replaceRights?: typeof replaceRightsFile;
  run?: (options: RunAssistantOptions) => Promise<RunAssistantResult>;
  /** The process that receives SIGTERM and SIGINT for `run`. Default: the real process. */
  signalTarget?: SignalTarget;
  /** Whether a person runs `answer` at a terminal (stdout is one). Default: `process.stdout.isTTY`. */
  isTerminal?: boolean;
  /** The environment `answer` reads its caller from. Default: `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The Bot API `digest --send` posts through. Default: the assistant's own bot. */
  bot?: BotApi;
  /** The launchd or systemd `autostart` talks to. Default: this machine's. */
  scheduleHost?: ScheduleHost;
}

/**
 * The environment variable Keryx Desktop sets, to `desktop`, when its Status panel runs `keryx assistant answer`
 * (src-tauri `assistant.rs`). Without it, or a terminal, `answer` refuses: an agent's shell has neither.
 *
 * It is a marker, not a secret: any process of this user could set it. What keeps an agent from answering as the
 * operator is keryx's permission floor: a `shell_exec` naming `keryx assistant answer` asks the operator in every mode
 * (command-risk.ts `touchesOperatorDecision`), whatever its environment. A script an agent wrote and then ran is not
 * read by that floor; that limit is the same as for every other operator-only command.
 */
export const ASSISTANT_ANSWER_FROM_ENV = "KERYX_ASSISTANT_ANSWER_FROM";

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

/**
 * Positional words of `args`: flags are dropped, and so is the value that follows a value flag. A flag after a value
 * flag is not its value (as in `optionValue`), so `--expected-users --dir <dir>` keeps `--dir` a flag.
 */
function positionals(args: readonly string[], valueFlags: readonly string[]): string[] {
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument.startsWith("--")) {
      if (valueFlags.includes(argument) && args[index + 1]?.startsWith("--") !== true) index += 1;
      continue;
    }
    words.push(argument);
  }
  return words;
}

function dirOf(args: string[]): string | undefined {
  const value = optionValue(args, HIDDEN_DIR_FLAG);
  return value === undefined || value.length === 0 ? undefined : value;
}

/** The plain-text address book: one line per project, then what was left out and the warnings. */
export function renderAddressBookText(book: AddressBook, file: string, flagOn: boolean): string {
  const lines = [`Address book: ${book.projects.length} project${book.projects.length === 1 ? "" : "s"}, refreshed ${book.refreshedAt} (${file})`];
  const width = Math.max(0, ...book.projects.map((entry) => entry.handle.length + 1));
  for (const entry of book.projects) {
    const marks = [entry.sources.join(","), ...(entry.alias === true ? ["alias"] : []), ...(entry.worktree === true ? ["worktree"] : []), ...(entry.stale === true ? ["stale"] : [])];
    lines.push(`  ${`@${entry.handle}`.padEnd(width)}  ${entry.path}  [${marks.join(", ")}]`);
  }
  if (book.projects.length === 0) lines.push("  (no keryx projects found)");
  if (book.skipped > 0) lines.push(`Left out: ${book.skipped} folder${book.skipped === 1 ? "" : "s"} without .metaproject/index.md, or that did not answer.`);
  for (const warning of book.warnings) lines.push(`Warning: ${warning}`);
  if (!flagOn) lines.push(`The assistant keeps this book up to date only with switches.addressBook on; run with --refresh to rebuild it by hand.`);
  return `${lines.join("\n")}\n`;
}

async function runProjects(args: string[]): Promise<void> {
  rejectUnknownFlags(args, [...JSON_FLAGS, "--refresh"], "assistant projects", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  let stored = readAddressBook(dir);
  // No book yet, or one asked for afresh: discover it here and write it, without the daemon.
  if (args.includes("--refresh") || (!stored.ok && stored.reason === "absent")) {
    await refreshAddressBook(dir === undefined ? {} : { dir });
    stored = readAddressBook(dir);
  }
  if (!stored.ok) {
    fail(`The address book cannot be used: ${stored.detail}. Run keryx assistant projects --refresh to rebuild it.`);
    return;
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(stored.book, null, 2));
    return;
  }
  console.log(renderAddressBookText(stored.book, addressBookPath(dir), addressBookEnabled(process.env, dir)).trimEnd());
}

/**
 * `digest`: the daily digest of the last 24 hours, printed. It never counts as the day's digest, and it sends nothing
 * without `--send`. On a day with nothing to report it says so, as the timer would stay silent; `--now` prints it anyway.
 */
async function runDigest(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const flags = ["--now", "--send", HIDDEN_DIR_FLAG];
  rejectUnknownFlags(args, flags, "assistant digest", { valueFlags: [HIDDEN_DIR_FLAG] });
  if (positionals(args, [HIDDEN_DIR_FLAG]).length > 0) return fail("Usage: keryx assistant digest [--now] [--send]");
  const dir = dirOf(args);
  const seam = dir === undefined ? {} : { dir };
  const digest = await readDigest({ ...digestWindow(undefined, new Date()), ...seam, ...(errandsEnabled() ? { errands: createErrandBook(seam) } : {}) });
  if (digest.quiet && !args.includes("--now")) {
    console.log("Nothing to report for the last 24 hours, so no digest would be sent. Print it anyway: keryx assistant digest --now");
    return;
  }
  console.log(digest.text);
  if (!args.includes("--send")) return;
  const telegram = readLiveTelegram(dir);
  const bot = loadAssistantBot(dir, deps.bot === undefined ? {} : { api: deps.bot });
  if (!bot.ok || telegram === undefined) return fail(`\nNot sent: ${bot.ok ? "the assistant's Telegram chat is not set up" : bot.detail}.`);
  try {
    await sendToAssistantTopic({ bot: bot.bot, telegram, ...seam }, { text: digest.text });
    console.log("\nSent to the assistant's Telegram topic.");
  } catch (error) {
    fail(`\nNot sent: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function runStart(args: string[]): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant start", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  // With autostart on, launchd or systemd starts it, and so also restarts it after a failure.
  const result = await startAssistant({ ...(dir === undefined ? { startElsewhere: () => startThroughAutostart() } : { dir }), readyTimeoutMs: START_READY_MS });
  if (result.ok) {
    console.log(`Assistant started (pid ${result.pid}).`);
    return;
  }
  if (result.reason === "already-running") {
    console.log(`Assistant is already running (pid ${result.pid}).`);
    return;
  }
  if (result.reason === "not-ready") {
    fail(`Assistant was started (pid ${result.pid ?? "unknown"}) but did not report ready in time. Check \`keryx assistant status\`.`);
    return;
  }
  fail(`Assistant could not be started${result.detail === undefined ? "" : `: ${result.detail}`}.`);
}

/**
 * `keryx assistant autostart on|off|status`: whether the system starts the assistant at login. `on` replaces an
 * assistant started by hand, so there is one, and it is the one the system watches.
 */
async function runAutostart(args: string[], deps: AssistantCommandDeps): Promise<void> {
  rejectUnknownFlags(args, ["--json"], "assistant autostart");
  const [verb, ...extra] = positionals(args, []);
  if ((verb !== "on" && verb !== "off" && verb !== "status") || extra.length > 0) {
    fail("Usage: keryx assistant autostart on|off|status [--json]");
    return;
  }
  const options = { ...(deps.scheduleHost === undefined ? {} : { host: deps.scheduleHost }), ...(deps.env === undefined ? {} : { env: deps.env }) };
  const json = args.includes("--json");
  try {
    if (verb === "status") {
      const state = await autostartState(options);
      if (json) return console.log(JSON.stringify(state, null, 2));
      if (!state.installed) return console.log("Autostart is off: the assistant starts when you start it.");
      console.log(`Autostart is on (${state.backend}): ${state.file}`);
      if (!state.loaded) console.log("The system has not loaded it. Turn it on again: keryx assistant autostart on");
      if (!state.programFound) console.log("The keryx it runs is gone. Turn it on again from the keryx you use now: keryx assistant autostart on");
      return;
    }
    if (verb === "off") {
      const removed = await turnAutostartOff(options);
      if (json) return console.log(JSON.stringify(await autostartState(options), null, 2));
      return console.log(removed ? "Autostart is off, and the assistant it ran is stopped. Start it by hand with keryx assistant start." : "Autostart is already off.");
    }
    const config = loadAssistantConfig();
    if (!config.ok) return fail(`The assistant config is invalid, so autostart stays as it was: ${config.reason}`);
    const byHand = await stopAssistant();
    if (!byHand.ok) return fail(`The running assistant (pid ${byHand.pid}) did not stop, so autostart stays as it was.`);
    let on;
    try {
      on = await turnAutostartOn(options);
    } catch (error) {
      const again = byHand.stopped ? await startAssistant({ readyTimeoutMs: START_READY_MS }) : undefined;
      throw new Error(`${error instanceof Error ? error.message : String(error)}${again === undefined ? "" : again.ok ? " The assistant runs again, started by hand." : " The assistant is stopped now; start it with keryx assistant start."}`, { cause: error });
    }
    const pid = await waitForAssistant(undefined, START_READY_MS);
    if (json) return console.log(JSON.stringify({ ...on.state, pid, switches: on.switches, leftOutKeys: on.leftOutKeys, ...(on.linger === undefined ? {} : { linger: on.linger }) }, null, 2));
    console.log(`Autostart is on (${on.state.backend}): ${on.state.file}`);
    console.log(`Switches kept: ${on.switches.length === 0 ? "none" : on.switches.join(" ")}`);
    if (on.leftOutKeys.length > 0) console.log(`Not kept, because the file holds no keys: ${on.leftOutKeys.join(", ")}. If the assistant uses one of them, save it in keryx.`);
    if (on.linger === "no") console.log("It runs while you are logged in. To keep it after logout: loginctl enable-linger");
    if (pid === null) return fail(`The assistant has not come up yet. See ${assistantLogPath()}`);
    console.log(`Assistant running (pid ${pid}). Log: ${assistantLogPath()}`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

async function runStop(args: string[]): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant stop", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  const result = await stopAssistant(dir === undefined ? {} : { dir });
  if (result.ok) {
    console.log(result.stopped ? `Assistant stopped (pid ${result.pid ?? "unknown"}).` : "Assistant is not running.");
    return;
  }
  fail(
    result.reason === "timeout"
      ? `Assistant (pid ${result.pid}) did not exit after SIGTERM. It is never killed by force; stop it yourself if it hangs.`
      : `Assistant (pid ${result.pid}) could not be signalled.`,
  );
}

async function runStatus(args: string[]): Promise<void> {
  rejectUnknownFlags(args, JSON_FLAGS, "assistant status", { valueFlags: [HIDDEN_DIR_FLAG] });
  const view = await buildStatusView(dirOf(args));
  console.log(args.includes("--json") ? JSON.stringify(view, null, 2) : renderStatusText(view).trimEnd());
}

function runPending(args: string[]): void {
  rejectUnknownFlags(args, [...JSON_FLAGS, "--session"], "assistant pending", { valueFlags: [HIDDEN_DIR_FLAG, "--session"] });
  const session = optionValue(args, "--session");
  if (args.includes("--session") && (session === undefined || session.trim().length === 0 || session.startsWith("--"))) {
    fail("Usage: keryx assistant pending [--session <session-id>] [--json]");
    return;
  }
  const all = buildPendingView(dirOf(args));
  // Matched against the row's own session id (the view's copy is redacted and clipped, so compare both).
  const rows = session === undefined ? all : all.filter((row) => row.sessionId === session.trim());
  console.log(args.includes("--json") ? JSON.stringify(rows, null, 2) : renderPendingText(rows).trimEnd());
}

function runHistory(args: string[]): void {
  rejectUnknownFlags(args, JSON_FLAGS, "assistant history", { valueFlags: [HIDDEN_DIR_FLAG] });
  const view = buildHistoryView(dirOf(args));
  console.log(args.includes("--json") ? JSON.stringify(view) : renderHistoryText(view).trimEnd());
}

/** `audit`: the `shell_exec` commands of the assistant chat and its subagents, from the shell audit journal, newest first (ADR-0003). */
function runAudit(args: string[]): void {
  rejectUnknownFlags(args, ["--json", "--since", "--project", "--from", HIDDEN_DIR_FLAG], "assistant audit", { valueFlags: ["--since", "--project", "--from", HIDDEN_DIR_FLAG] });
  const sinceText = optionValue(args, "--since");
  const since = sinceText === undefined ? undefined : parseSince(sinceText);
  if (sinceText !== undefined && since === undefined) {
    fail(`--since takes an ISO date or time (2026-12-20, 2026-12-20T10:00:00Z) or a duration (30m, 24h, 7d, 2w), not "${sinceText}".`);
    return;
  }
  const project = optionValue(args, "--project");
  if (project !== undefined && project.length === 0) {
    fail("--project takes a folder or a project name.");
    return;
  }
  const from = optionValue(args, "--from");
  if (from !== undefined && from.trim().length === 0) {
    fail("--from takes chat, subagent, or a subagent's label or id (sub:<n>).");
    return;
  }
  const { records, problems } = readShellAudit(fileShellAuditStore(dirOf(args)));
  const listed = listShellAudit(records, {
    ...(since === undefined ? {} : { since }),
    ...(project === undefined ? {} : { project }),
    ...(from === undefined ? {} : { from: from.trim() }),
  });
  if (args.includes("--json")) {
    console.log(JSON.stringify({ records: listed, problems }));
    return;
  }
  console.log(renderShellAuditText(listed, problems).trimEnd());
}

const SPEND_WINDOW_FLAGS = ["--since", "--day", "--days"] as const;

/** `spend`: what was spent per project, session or day, from the spend ledger (ADR-0006 S1). */
async function runSpend(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const valueFlags = [...SPEND_WINDOW_FLAGS, "--by", HIDDEN_DIR_FLAG];
  rejectUnknownFlags(args, ["--json", ...valueFlags], "assistant spend", { valueFlags });
  const by = optionValue(args, "--by") ?? "project";
  if (!(SPEND_BY as readonly string[]).includes(by)) return fail(`--by takes ${SPEND_BY.join(", ")}, not "${by}".`);
  const [since, day, days] = SPEND_WINDOW_FLAGS.map((flag) => optionValue(args, flag));
  if ([since, day, days].filter((value) => value !== undefined).length > 1) return fail("Give one of --since, --day and --days.");
  const now = new Date();
  let window = lastDaysWindow(1, now);
  if (since !== undefined) {
    const from = parseSince(since, now);
    if (from === undefined) return fail(`--since takes an ISO date or time (2026-12-20, 2026-12-20T10:00:00Z) or a duration (30m, 24h, 7d, 2w), not "${since}".`);
    window = { since: from, until: now };
  } else if (day !== undefined) {
    const of = dayWindow(day);
    if (of === undefined) return fail(`--day takes a date (2026-12-20), not "${day}".`);
    window = of;
  } else if (days !== undefined) {
    const count = /^\d+$/.test(days) ? Number(days) : 0;
    if (count < 1 || count > SPEND_KEEP_DAYS) return fail(`--days takes a whole number from 1 to ${SPEND_KEEP_DAYS} (older days are deleted), not "${days}".`);
    window = lastDaysWindow(count, now);
  }
  const report = await readSpend(window, { dir: dirOf(args) });
  const recording = spendLedgerOn(deps.env ?? process.env);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ recording, ...report }));
    return;
  }
  console.log(renderSpendText(report, by as SpendBy).trimEnd());
  if (!recording) console.log(`note: the spend ledger is off in this shell. A keryx started with ${SPEND_LEDGER_ENV} set like this records nothing.`);
}

/** `limits`: the owner's daily spend limit (ADR-0006 §3). */
/** A plain number of dollars; 0, which no limit can be, for anything else. */
const dollarsOf = (text: string): number => (/^\d+(?:\.\d+)?$/.test(text) ? Number(text) : 0);

function runLimits(args: string[], deps: AssistantCommandDeps): void {
  const [verb, ...rest] = args;
  const dir = dirOf(rest);
  const env = deps.env ?? process.env;
  if (verb === "show") {
    rejectUnknownFlags(rest, JSON_FLAGS, "assistant limits show", { valueFlags: [HIDDEN_DIR_FLAG] });
    return showLimits(rest.includes("--json"), dir, env);
  }
  if (verb === "set") {
    const flags = ["--daily", "--per-errand", HIDDEN_DIR_FLAG];
    rejectUnknownFlags(rest, flags, "assistant limits set", { valueFlags: flags });
    const forErrands = optionValue(rest, "--per-errand");
    if (forErrands !== undefined && optionValue(rest, "--daily") !== undefined) return fail("Set one limit at a time: --daily or --per-errand.");
    const flag = forErrands === undefined ? "--daily" : "--per-errand";
    const text = forErrands ?? optionValue(rest, "--daily") ?? "";
    const amount = dollarsOf(text);
    if (!isLimitUsd(amount)) return fail(`${flag} takes a number of dollars above 0, not "${text}". To have no limit, run keryx assistant limits clear${flag === "--daily" ? "" : " --per-errand"}.`);
    const written = forErrands === undefined ? setDailyLimit(amount, dir) : setErrandLimit(amount, dir);
    if (!written.ok) return fail(`The limit was not saved: ${written.detail}.`);
    if (forErrands !== undefined) {
      console.log(`Limit of an errand: ${usd(amount)}, for errands started from now on.`);
      return noteLimitsOff(env);
    }
    console.log(`Daily limit: ${usd(amount)}. ${LIMIT_COUNTS}`);
    const today = limitVerdict({ dir, env });
    const state = readLimitState(dir);
    // The stop is the owner's own answer: only a higher limit, or Resume on its card, takes it back.
    if (today.kind !== "off" && stopHolds(state, today)) console.log(`The assistant stays stopped for today: you pressed "Stop for today" at ${usd(state.stopped?.limitUsd ?? 0)}. Press Resume on its card, or set a limit above that.`);
    return noteLimitsOff(env);
  }
  if (verb === "clear") {
    rejectUnknownFlags(rest, ["--per-errand", HIDDEN_DIR_FLAG], "assistant limits clear", { valueFlags: [HIDDEN_DIR_FLAG] });
    const forErrands = rest.includes("--per-errand");
    const written = forErrands ? setErrandLimit(undefined, dir) : clearDailyLimit(dir);
    if (!written.ok) return fail(`The limit was not removed: ${written.detail}.`);
    console.log(forErrands ? "Errands started from now on have no limit of their own." : "No daily limit is set.");
    return;
  }
  fail("Usage: keryx assistant limits show [--json] | set --daily <usd> | set --per-errand <usd> | clear [--per-errand]");
}

function showLimits(json: boolean, dir: string | undefined, env: Readonly<Record<string, string | undefined>>): void {
  const file = loadLimits(dir);
  const today = limitVerdict({ dir, env });
  if (file.kind === "refused") process.exitCode = 1;
  if (json) {
    console.log(JSON.stringify({ schemaVersion: 1, enabled: limitsOn(env), path: assistantLimitsPath(dir), file, today }));
    return;
  }
  if (file.kind === "refused") {
    console.error(`The limit file cannot be used, so the assistant's work waits: ${file.why}`);
    return;
  }
  const limits = file.kind === "ok" ? file.limits : undefined;
  if (limits?.dailyUsd === undefined) console.log("No daily limit is set. Set one with keryx assistant limits set --daily <usd>.");
  else console.log(`Daily limit: ${usd(limits.dailyUsd)}, with a warning at ${Math.round(limits.warnAt * 100)} %. ${LIMIT_COUNTS}`);
  if (limits?.perErrandUsd !== undefined) console.log(`An errand starts with a limit of ${usd(limits.perErrandUsd)}.`);
  if (limits?.today?.day === localDay(new Date())) console.log(`Raised for today: ${usd(limits.today.usd)}`);
  if (today.kind === "unknown") console.log(`Today's spend is unknown: ${today.why}`);
  if (today.kind === "under" || today.kind === "over") console.log(`Spent today: ${usd(today.spentUsd)}${today.unpriced === 0 ? "" : `, plus ${today.unpricedText}, not counted in dollars`}`);
  noteLimitsOff(env);
}

function noteLimitsOff(env: Readonly<Record<string, string | undefined>>): void {
  if (!limitsOn(env)) console.log(`note: limits are off in this shell. An assistant started with ${LIMITS_ENV} set like this does not keep to them.`);
}

/**
 * `capabilities`: what each action of the assistant is (`read`, `change-with-card`, `never`): the chat's tools, its
 * operator cards, the keryx verbs `keryx_query` runs and the project-session requests it may answer (ADR-0004).
 */
async function runCapabilities(args: string[]): Promise<void> {
  rejectUnknownFlags(args, ["--json"], "assistant capabilities");
  const [{ capabilityApprovalEnabled, capabilityInventory, renderCapabilityInventory }, { operatorConfirmSpecs }, { assistantKeryxCardSpecs }] = await Promise.all([
    import("../assistant/capabilities"),
    import("./operator-confirm-tools"),
    import("../acp/assistant-keryx"),
  ]);
  const cards = [...operatorConfirmSpecs(), ...assistantKeryxCardSpecs()].map((spec) => spec.name);
  const rows = capabilityInventory(cards);
  const enabled = capabilityApprovalEnabled();
  if (args.includes("--json")) {
    console.log(JSON.stringify({ approvalByCapability: enabled, capabilities: rows }));
    return;
  }
  console.log(renderCapabilityInventory(rows, enabled).trimEnd());
}

/** `preferences list | remove <id>`: the owner's preferences for the assistant chat (ADR-0006). Saving one needs its card. */
async function runPreferences(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const verb = args[0];
  const rest = args.slice(1);
  const env = deps.env ?? process.env;
  const dir = dirOf(rest);
  const store: PreferenceDeps = { env, ...(dir === undefined ? {} : { dir }) };
  if (verb === "list") {
    rejectUnknownFlags(rest, JSON_FLAGS, "assistant preferences list", { valueFlags: [HIDDEN_DIR_FLAG] });
    const { preferences, unused, problem } = readPreferences(store);
    if (problem !== undefined) return fail(`The preferences cannot be read: ${problem}`);
    const enabled = preferencesEnabled(env);
    if (rest.includes("--json")) {
      const rows = preferences.map(({ id, text, why, requestId, where, confirmedAt }) => ({ id, text, why, source: { confirmedBy: "owner", card: requestId, where, at: confirmedAt } }));
      console.log(JSON.stringify({ enabled, preferences: rows, unused }));
      return;
    }
    if (preferences.length === 0) console.log("No preferences are saved. The assistant chat proposes one on a card; you confirm it there.");
    for (const { id, text, why, requestId, where, confirmedAt } of preferences) {
      console.log(`${id}  ${text}\n  why: ${why}\n  confirmed ${confirmedAt} on ${where} (card ${requestId})`);
    }
    for (const entry of unused) console.log(`${entry.id}  not used: ${entry.why}`);
    if (!enabled) console.log(`The assistant chat does not use preferences: ${PREFERENCES_ENV} turns them off here.`);
    return;
  }
  if (verb === "remove") {
    rejectUnknownFlags(rest, [HIDDEN_DIR_FLAG], "assistant preferences remove", { valueFlags: [HIDDEN_DIR_FLAG] });
    const [id, ...extra] = positionals(rest, [HIDDEN_DIR_FLAG]);
    if (id === undefined || extra.length > 0) return fail("Name one preference: keryx assistant preferences remove <id> (keryx assistant preferences list shows the ids).");
    const removed = await removePreference(id, "cli", store);
    if (!removed.ok) return fail(`Nothing was removed: ${removed.error}.`);
    console.log(`Removed ${removed.value.id}. The assistant stops reading it from its next turn; its memory entry stays, marked deprecated.`);
    if (removed.value.warning !== undefined) console.error(`Warning: ${removed.value.warning}`);
    return;
  }
  fail("Usage: keryx assistant preferences list [--json] | keryx assistant preferences remove <id>");
}

const ERRANDS_USAGE =
  'Usage: keryx assistant errands [list|show <id>] [--json] | keryx assistant errands start "<name>" "<goal>" [--limit <usd>] | keryx assistant errands limit <id> <usd>|none | keryx assistant errands cancel <id> [--reason "<why>"]';

/** `errands [list] | show <id> | start <name> <goal> | limit <id> <usd>|none | cancel <id>`: the assistant chat's errands (ADR-0006). */
async function runErrands(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const named = args[0] !== undefined && !args[0].startsWith("--");
  const verb = named ? args[0] : "list";
  const rest = named ? args.slice(1) : args;
  const env = deps.env ?? process.env;
  const dir = dirOf(rest);
  const store: ErrandDeps = { env, dir };
  const off = `The assistant chat pursues no errands: ${ERRANDS_ENV} turns them off here.`;
  if (verb === "list") {
    rejectUnknownFlags(rest, JSON_FLAGS, "assistant errands list", { valueFlags: [HIDDEN_DIR_FLAG] });
    const { errands, problems } = readErrands(dir);
    if (rest.includes("--json")) {
      console.log(JSON.stringify({ enabled: errandsEnabled(env), errands: errands.map((errand) => errandView(errand, store)), problems }));
      return;
    }
    if (errands.length === 0) console.log("There are no errands.");
    for (const { id, state, name, goal, links, activityAt, limitUsd, paused } of errands) console.log(`${id}  ${state}  ${name}\n  goal: ${goal}\n${limitUsd === undefined ? "" : `  spend limit: ${usd(limitUsd)}\n`}${paused === undefined ? "" : `  paused: ${paused.reason}\n`}  sessions: ${links.sessions.length}, last activity ${activityAt}`);
    for (const problem of problems) console.error(`Not shown: ${problem}`);
    if (!errandsEnabled(env)) console.log(off);
    return;
  }
  if (verb === "show") {
    rejectUnknownFlags(rest, JSON_FLAGS, "assistant errands show", { valueFlags: [HIDDEN_DIR_FLAG] });
    const [id, ...extra] = positionals(rest, [HIDDEN_DIR_FLAG]);
    if (id === undefined || extra.length > 0) return fail(ERRANDS_USAGE);
    const read = readErrand(id, dir);
    if (!read.ok) return fail(`The errand cannot be shown: ${read.error}.`);
    console.log(JSON.stringify(errandView(read.value, store), null, rest.includes("--json") ? 0 : 2));
    return;
  }
  if (verb !== "start" && verb !== "limit" && verb !== "cancel") return fail(ERRANDS_USAGE);
  // All are the owner's word: an agent's shell has no terminal, and its shell_exec of them always asks (command-risk.ts).
  if (!(deps.isTerminal ?? process.stdout.isTTY === true)) return fail(`Nothing was changed: errands ${verb} acts as you, so it runs only at a terminal.`);
  if (verb === "start") {
    const flags = ["--limit", HIDDEN_DIR_FLAG];
    rejectUnknownFlags(rest, flags, "assistant errands start", { valueFlags: flags });
    const [name, goal, ...extra] = positionals(rest, flags);
    const asked = optionValue(rest, "--limit");
    if (name === undefined || goal === undefined || extra.length > 0) return fail(ERRANDS_USAGE);
    if (!errandsEnabled(env)) return fail(`Nothing was started. ${off}`);
    const checked = checkErrand(name, goal);
    const limit = startLimit(asked === undefined ? undefined : dollarsOf(asked), store);
    if (!limit.ok) return fail(`Nothing was started: ${limit.error}.`);
    const started = checked.ok ? startErrand({ ...checked.value, limitUsd: limit.value, createdFrom: { surface: "cli", requestId: "cli" } }, store) : checked;
    if (!started.ok) return fail(`Nothing was started: ${started.error}.`);
    const { limitUsd } = started.value;
    console.log(`Started ${started.value.id}: ${started.value.name}\n  goal: ${started.value.goal}${limitUsd === undefined ? "" : `\n  spend limit: ${usd(limitUsd)}`}\nTell the assistant chat to work on it; it sees the errand from its next turn.`);
    return;
  }
  if (verb === "limit") {
    rejectUnknownFlags(rest, [HIDDEN_DIR_FLAG], "assistant errands limit", { valueFlags: [HIDDEN_DIR_FLAG] });
    const [id, amount, ...extra] = positionals(rest, [HIDDEN_DIR_FLAG]);
    if (id === undefined || amount === undefined || extra.length > 0) return fail(ERRANDS_USAGE);
    const before = readErrand(id, dir);
    const limited = limitErrand(id, amount === "none" ? undefined : dollarsOf(amount), store);
    if (!limited.ok) return fail(`Nothing was changed: ${limited.error}.`);
    const { limitUsd } = limited.value;
    console.log(`${id}: ${limitUsd === undefined ? "no limit of its own" : `its spend limit is ${usd(limitUsd)}`}. Spent so far: ${errandSpend(limited.value, store).words}.`);
    if (before.ok && before.value.state === "paused") console.log("It is no longer paused. Tell the assistant chat to go on with it.");
    if (limitUsd !== undefined) noteLimitsOff(env);
    return;
  }
  rejectUnknownFlags(rest, ["--reason", HIDDEN_DIR_FLAG], "assistant errands cancel", { valueFlags: ["--reason", HIDDEN_DIR_FLAG] });
  const [id, ...extra] = positionals(rest, ["--reason", HIDDEN_DIR_FLAG]);
  if (id === undefined || extra.length > 0) return fail(ERRANDS_USAGE);
  const reason = optionValue(rest, "--reason")?.trim();
  const cancelled = await finishErrand(id, { outcome: "cancelled", summary: `Cancelled by you on the command line.${reason === undefined || reason === "" ? "" : ` ${reason}`}`, by: "owner" }, store);
  if (!cancelled.ok) return fail(`Nothing was cancelled: ${cancelled.error}.`);
  console.log(`Cancelled ${id}. The running assistant sends its report; sessions still working for it are not stopped.`);
}

const REVOKE_REFUSALS: Record<string, string> = {
  "invalid-id": "That is not a request id.",
  "not-found": "No decision is recorded for that request.",
  "not-answered": "That request was never answered, so there is no answer to revoke.",
  "already-revoked": "That answer is already revoked.",
  "write-failed": "The revocation could not be written.",
};

function runRevoke(args: string[]): void {
  rejectUnknownFlags(args, ["--reason", HIDDEN_DIR_FLAG], "assistant revoke", { valueFlags: ["--reason", HIDDEN_DIR_FLAG] });
  const [id] = positionals(args, ["--reason", HIDDEN_DIR_FLAG]);
  const reason = optionValue(args, "--reason");
  if (id === undefined) {
    fail('Usage: keryx assistant revoke <request-id> --reason "<why>"');
    return;
  }
  if (reason === undefined || reason.trim().length === 0) {
    fail('A reason is required. Usage: keryx assistant revoke <request-id> --reason "<why>"');
    return;
  }
  const dir = dirOf(args);
  const result = revokeDecision(id, reason, dir);
  if (result.ok) {
    console.log(`Marked the answer to ${id} as revoked at ${result.revokedAt}. The session already acted on it; nothing was undone there.`);
    return;
  }
  fail(REVOKE_REFUSALS[result.reason] ?? "The answer could not be revoked.");
}

const ANSWER_USAGE =
  "Usage: keryx assistant answer <request-id> allow|deny|answer [--json] (the answer text on stdin), or keryx assistant answer <request-id> option <id|label|number> [--json]";
const ANSWER_TEXT_MAX = 4_000;

/**
 * The operator answers pending request `<id>` (Keryx Desktop's Status panel). `answer` reads its text, an option id or
 * label or an own answer, from stdin. Checked as a Telegram press is (src/assistant/request-answer.ts); a refusal
 * names its reason and writes nothing.
 */
async function runAnswer(args: string[], deps: AssistantCommandDeps): Promise<void> {
  rejectUnknownFlags(args, JSON_FLAGS, "assistant answer", { valueFlags: [HIDDEN_DIR_FLAG] });
  const [id, verb, chosen, extra] = positionals(args, [HIDDEN_DIR_FLAG]);
  const json = args.includes("--json");
  const refuse = (reason: string): void => {
    if (json) console.log(JSON.stringify({ ok: false, reason }));
    fail(`The answer was not recorded: ${reason}.`);
  };
  // `option <id|label|n>` names a question's option strictly (request-answer.ts `resolveOption`); the rest take no word.
  const isOption = verb === "option";
  const wellFormed = isOption ? chosen !== undefined && extra === undefined : chosen === undefined && verb !== undefined && (ANSWER_VERBS as readonly string[]).includes(verb);
  if (id === undefined || verb === undefined || !wellFormed) {
    fail(ANSWER_USAGE);
    return;
  }
  const atTerminal = deps.isTerminal ?? process.stdout.isTTY === true;
  if (!atTerminal && (deps.env ?? process.env)[ASSISTANT_ANSWER_FROM_ENV] !== "desktop") {
    return refuse("it answers as you, so it runs only at a terminal or from Keryx Desktop's Status panel");
  }
  let text: string | undefined;
  if (verb === "answer") {
    text = (await (deps.readInput ?? readPipedStdin)()).trim();
    if (text.length === 0) return refuse("the answer text is empty (pipe it on stdin)");
    if (text.length > ANSWER_TEXT_MAX) return refuse(`the answer text is longer than ${ANSWER_TEXT_MAX} characters`);
  }
  const input: AnswerInput = isOption ? { verb: "answer", option: chosen as string } : { verb: verb as AnswerVerb, ...(text === undefined ? {} : { text }) };
  const dir = dirOf(args);
  const result = answerRequest(id, input, "operator", dir === undefined ? {} : { dir });
  if (!result.ok) return refuse(result.reason);
  const option = result.option === undefined ? {} : { option: result.option };
  if (json) console.log(JSON.stringify({ ok: true, ...option }));
  else console.log(`Answered ${id}${result.option === undefined ? "" : ` with ${result.option.id} (${result.option.label})`}.`);
}

/** Read a whole piped stdin, or prompt on a terminal without echoing what is typed. */
export async function readSecretFromStdin(): Promise<string> {
  const input = process.stdin;
  if (input.isTTY !== true) {
    const chunks: Buffer[] = [];
    for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks).toString("utf8");
  }
  return readHiddenLine({ question: "Bot token (input is hidden): " });
}

async function runTelegram(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "set-token") {
    // Checked before the flag refusal, which would echo an unknown `--token=<value>` back.
    if (positionals(rest, [HIDDEN_DIR_FLAG]).length > 0 || rest.some((word) => word.startsWith("--") && word !== HIDDEN_DIR_FLAG)) {
      fail(
        "telegram set-token takes no arguments: the token is read from standard input only, so it never lands in shell history or a process list. " +
          "Pipe it (printf '%s' \"$TOKEN\" | keryx assistant telegram set-token) or run it on a terminal to be asked without echo. Nothing was saved.",
      );
      return;
    }
    let token: string;
    try {
      token = await (deps.readSecret ?? readSecretFromStdin)();
    } catch {
      fail("The token was not read.");
      return;
    }
    const dir = dirOf(rest);
    const saved = saveAssistantBotToken(token, dir);
    if (saved.ok) {
      console.log("Bot token saved (owner-only file). It is not shown again.");
      if (saved.warning !== undefined) console.log(saved.warning);
    } else fail(saved.reason);
    return;
  }
  if (sub === "set-chat") {
    runTelegramSetChat(rest);
    return;
  }
  if (sub === "set-users") {
    const flags = [EXPECTED_USERS_FLAG, HIDDEN_DIR_FLAG] as const;
    rejectUnknownFlags(rest, flags, "assistant telegram set-users", { valueFlags: flags });
    const words = positionals(rest, flags);
    if (words.length !== 1) {
      fail(SET_USERS_USAGE);
      return;
    }
    const expected = expectedFlag(rest, EXPECTED_USERS_FLAG, userListText);
    if (expected === null) return;
    const ids = (words[0] as string).split(",");
    const saved = setAssistantTelegramUsers(ids, dirOf(rest), expected);
    if (!saved.ok) {
      failNotSaved(saved);
      return;
    }
    const count = saved.config.telegram.allowedUserIds?.length ?? 0;
    console.log(`Telegram allowed users set: ${count} user${count === 1 ? "" : "s"}.`);
    console.log("This applies immediately: a running assistant uses the new allowlist from its next press or poll; no restart is needed.");
    return;
  }
  if (sub === "set-topic") {
    const flags = [EXPECTED_TOPIC_FLAG, HIDDEN_DIR_FLAG] as const;
    rejectUnknownFlags(rest, flags, "assistant telegram set-topic", { valueFlags: flags });
    const words = positionals(rest, flags);
    if (words.length !== 1) {
      fail(`${SET_TOPIC_USAGE} (quote a name with spaces)`);
      return;
    }
    const expected = expectedFlag(rest, EXPECTED_TOPIC_FLAG, (text) => text);
    if (expected === null) return;
    reportConfigSet("telegram.topicName", setAssistantConfigValue("telegram.topicName", words[0] as string, dirOf(rest), expected));
    return;
  }
  fail(`Unknown assistant telegram subcommand: ${sub ?? "(none)"}. Use set-token, set-chat, set-users or set-topic.`);
}

// ---- the values a write's caller read (review r1 F-011) ----
//
// Each write verb Settings → Assistant uses takes the values the caller read (`config show`), and keryx compares them
// with the stored ones inside the config write lock (config-write.ts expectSettings). A value that moved is refused with
// "(stale)" in the message and exit 1, and nothing is written. An empty value (`--flag=`) means "not set". Without the
// flags the write is unconditional, as before.

const EXPECTED_CHAT_FLAG = "--expected-chat";
const EXPECTED_USERS_FLAG = "--expected-users";
const EXPECTED_TOPIC_FLAG = "--expected-topic";
const EXPECTED_VALUE_FLAG = "--expected";
const SET_CHAT_USAGE = "Usage: keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...> [--expected-chat <id> --expected-users <list>]";
const SET_USERS_USAGE = "Usage: keryx assistant telegram set-users <allowedUserId,allowedUserId,...> [--expected-users <list>]";
const SET_TOPIC_USAGE = 'Usage: keryx assistant telegram set-topic "<topic name>" [--expected-topic <name>]';

/** A chat id as `config show` words it: "" (not set) or a non-zero whole number; null when it is neither. */
function chatIdText(text: string): string | null {
  if (text === "") return "";
  const value = Number(text);
  return /^-?\d+$/.test(text) && Number.isSafeInteger(value) && value !== 0 ? String(value) : null;
}

/** User ids as `config show` words them, joined by ",": "" (not set) or positive whole numbers; null otherwise. */
function userListText(text: string): string | null {
  if (text.trim() === "") return "";
  const words = text.split(",").map((word) => word.trim());
  const ids = words.map(Number);
  return words.every((word) => /^\d+$/.test(word)) && ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids.join(",") : null;
}

/** A deadline as `config show` words it: a whole number; null otherwise. */
function wholeNumberText(text: string): string | null {
  const value = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(value) ? String(value) : null;
}

/**
 * The value of expected-value flag `flag`, in the words `config show` uses (`normalize`): undefined when the flag is
 * absent, null (after the refusal is printed) when it has no value or one `normalize` cannot read.
 */
function expectedFlag(args: string[], flag: string, normalize: (text: string) => string | null): string | undefined | null {
  if (!args.some((word) => word === flag || word.startsWith(`${flag}=`))) return undefined;
  const value = optionValue(args, flag);
  const text = value === undefined ? null : normalize(value);
  if (text === null) {
    fail(`${flag} takes the value you read (config show), or an empty value (${flag}=) for not set${value === undefined ? "" : `; "${value}" is not one`}. Nothing was written.`);
    return null;
  }
  return text;
}

function failNotSaved(saved: { reason: string; stale?: true }): void {
  // "(stale)" is the word a program matches: a value moved since the caller read it (review r1 F-011).
  fail(`Not saved${saved.stale ? " (stale)" : ""}: ${saved.reason}. config.json is unchanged.`);
}

function runTelegramSetChat(rest: string[]): void {
  const flags = [EXPECTED_CHAT_FLAG, EXPECTED_USERS_FLAG, HIDDEN_DIR_FLAG] as const;
  rejectUnknownFlags(rest, flags, "assistant telegram set-chat", { valueFlags: flags });
  const [chat, users] = positionals(rest, flags);
  if (chat === undefined || users === undefined) {
    fail(SET_CHAT_USAGE);
    return;
  }
  const chatId = Number(chat);
  const userIds = users.split(",").map((part) => part.trim());
  const parsed = userIds.map(Number);
  if (!Number.isSafeInteger(chatId) || chatId === 0 || parsed.length === 0 || parsed.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    fail(`The chat id and every user id must be whole numbers (user ids positive). ${SET_CHAT_USAGE}`);
    return;
  }
  const expectedChat = expectedFlag(rest, EXPECTED_CHAT_FLAG, chatIdText);
  if (expectedChat === null) return;
  const expectedUsers = expectedFlag(rest, EXPECTED_USERS_FLAG, userListText);
  if (expectedUsers === null) return;
  if ((expectedChat === undefined) !== (expectedUsers === undefined)) {
    fail(`${EXPECTED_CHAT_FLAG} and ${EXPECTED_USERS_FLAG} go together: give both (what you read) or neither. Nothing was written. ${SET_CHAT_USAGE}`);
    return;
  }
  const precondition =
    expectedChat === undefined || expectedUsers === undefined
      ? undefined
      : expectSettings({ "telegram.chatId": expectedChat, "telegram.allowedUserIds": expectedUsers });
  const saved = saveAssistantTelegramConfig({ chatId, allowedUserIds: parsed }, dirOf(rest), precondition);
  if (!saved.ok) {
    if (saved.stale) failNotSaved(saved);
    else fail(saved.reason);
    return;
  }
  console.log(`Telegram chat set to ${chatId} with ${parsed.length} allowed user${parsed.length === 1 ? "" : "s"}.`);
  // The running assistant re-reads the chat and the allowlist on every press and poll (callbacks.ts readLiveTelegram).
  console.log("This applies immediately: a running assistant uses the new chat and allowlist from its next press or poll; no restart is needed.");
}

function reportConfigSet(key: string, saved: ReturnType<typeof setAssistantConfigValue>): void {
  if (!saved.ok) {
    failNotSaved(saved);
    return;
  }
  console.log(`Saved ${key} in config.json.`);
  // The deadline, the tiers and the topic name are read again on every request, press and poll (review r1 F-015);
  // the chat's own model is read when the assistant chat starts a session.
  if (key.startsWith("switches.")) {
    reportSwitchSet(key.slice("switches.".length) as AssistantSwitch);
    return;
  }
  console.log(
    key.startsWith("chat.")
      ? "The assistant chat reads it when it starts a chat session."
      : "This applies immediately: a running assistant uses the new value from its next request, press or poll; no restart is needed.",
  );
}

/** A switch is read once per process (switches.ts), so nothing that already runs sees the new value. */
function reportSwitchSet(name: AssistantSwitch): void {
  console.log(
    "A running assistant, chat or session keeps the old value: a switch is read once, when a process starts. To apply it, run keryx assistant stop and then keryx assistant start, and start Keryx Desktop again if it is open.",
  );
  const env = switchFromEnv(name);
  if (env !== undefined) console.log(`${SWITCH_ENV[name]} sets it to ${env} here, and that wins over the setting.`);
}

const CONFIG_SET_USAGE = `Usage: keryx assistant config set <key> <value> [--expected <value>]   (keys: ${SETTABLE_CONFIG_KEYS.join(", ")})`;
const CONFIG_SHOW_USAGE = "Usage: keryx assistant config show [--json]";
const EXPECTED_PROVIDER_FLAG = "--expected-provider";
const EXPECTED_MODEL_FLAG = "--expected-model";
const CHAT_MODEL_VALUE_FLAGS = [EXPECTED_PROVIDER_FLAG, EXPECTED_MODEL_FLAG, HIDDEN_DIR_FLAG] as const;
const CONFIG_SET_CHAT_MODEL_USAGE =
  'Usage: keryx assistant config set-chat-model <provider> <model> [--expected-provider <provider> --expected-model <model>]   ("" for not chosen)';

/**
 * `config set-chat-model` (review r2 F-018): the chat's provider and model as one locked edit. With the expected pair,
 * a pair changed since the caller read it is refused as stale, with "(stale)" in the message for a program to match.
 */
function runConfigSetChatModel(args: string[]): void {
  rejectUnknownFlags(args, CHAT_MODEL_VALUE_FLAGS, "assistant config set-chat-model", { valueFlags: CHAT_MODEL_VALUE_FLAGS });
  const words = positionals(args, CHAT_MODEL_VALUE_FLAGS);
  if (words.length !== 2) {
    fail(CONFIG_SET_CHAT_MODEL_USAGE);
    return;
  }
  const [provider, model] = words as [string, string];
  const expectedProvider = optionValue(args, EXPECTED_PROVIDER_FLAG);
  const expectedModel = optionValue(args, EXPECTED_MODEL_FLAG);
  if ((expectedProvider === undefined) !== (expectedModel === undefined)) {
    fail(`${EXPECTED_PROVIDER_FLAG} and ${EXPECTED_MODEL_FLAG} go together: give both (the pair you read) or neither. ${CONFIG_SET_CHAT_MODEL_USAGE}`);
    return;
  }
  const expected = expectedProvider === undefined || expectedModel === undefined ? undefined : { provider: expectedProvider, model: expectedModel };
  const saved = setAssistantChatModel({ provider, model }, dirOf(args), expected);
  if (!saved.ok) {
    fail(`Not saved${saved.stale ? " (stale)" : ""}: ${saved.reason}. config.json is unchanged.`);
    return;
  }
  console.log("Saved chat.provider and chat.model in config.json.");
  // Read again for every new chat session (src/commands/acp.ts readAssistantChatChoice, review r2 F-006).
  console.log("This applies immediately: the assistant chat starts its next new chat session on this pair, with no restart; a session already open keeps its model.");
}

/** `config show --json` shape, schemaVersion 1. Settings only: config.json never holds the bot token. */
export type ConfigShowView =
  | {
      schemaVersion: 1;
      outcome: "ok";
      path: string;
      source: "defaults" | "file";
      config: {
        deadlineSeconds: number;
        relayDesktopSessions: boolean;
        switches: AssistantConfig["switches"];
        /** The switches an environment variable decides here, whatever `switches` says. */
        switchesFromEnv: Partial<AssistantConfig["switches"]>;
        tiers: AssistantConfig["tiers"];
        breaker: AssistantConfig["breaker"];
        /** `null` / `[]`: not set. A `null` topic means the default `<hostname> assistant`. */
        telegram: { chatId: number | null; allowedUserIds: number[]; topicName: string | null };
        /** The assistant chat's own provider and model (review r1 F-064); `null`: not chosen. */
        chat: { provider: string | null; model: string | null };
        /** The daily digest: whether it goes out, and its local time. */
        digest: AssistantConfig["digest"];
      };
    }
  | { schemaVersion: 1; outcome: "invalid" | "unreadable"; path: string; detail: string };

function configShowView(dir: string | undefined): ConfigShowView {
  const path = assistantConfigPath(dir);
  const loaded = loadAssistantConfig(dir);
  if (!loaded.ok) {
    return { schemaVersion: 1, outcome: loaded.kind, path, detail: loaded.reason };
  }
  const { config } = loaded;
  return {
    schemaVersion: 1,
    outcome: "ok",
    path,
    source: loaded.source,
    config: {
      deadlineSeconds: config.deadlineSeconds,
      relayDesktopSessions: config.relayDesktopSessions,
      switches: { ...config.switches },
      switchesFromEnv: switchesFromEnv(),
      tiers: { ...config.tiers },
      breaker: { ...config.breaker },
      telegram: {
        chatId: config.telegram.chatId ?? null,
        allowedUserIds: [...(config.telegram.allowedUserIds ?? [])],
        topicName: config.telegram.topicName ?? null,
      },
      chat: { provider: config.chat.provider, model: config.chat.model },
      digest: { ...config.digest },
    },
  };
}

function renderConfigText(view: Extract<ConfigShowView, { outcome: "ok" }>): string {
  const { config } = view;
  const ids = config.telegram.allowedUserIds;
  return [
    view.source === "file" ? `Config file: ${view.path}` : `Config file: none at ${view.path}; the defaults apply.`,
    `deadlineSeconds: ${config.deadlineSeconds}${config.deadlineSeconds === 0 ? " (no deadline)" : ""}`,
    `relayDesktopSessions: ${config.relayDesktopSessions}`,
    ...ASSISTANT_SWITCHES.map((name) => {
      const env = config.switchesFromEnv[name];
      return `switches.${name}: ${config.switches[name]}${env === undefined ? "" : ` (${SWITCH_ENV[name]} sets it to ${env} here)`}`;
    }),
    `tiers.triage: ${config.tiers.triage}`,
    `tiers.judgement: ${config.tiers.judgement}`,
    `breaker: consecutive ${config.breaker.consecutive}, flood ${config.breaker.flood}`,
    `telegram.chatId: ${config.telegram.chatId ?? "(not set)"}`,
    `telegram.allowedUserIds: ${ids.length === 0 ? "(not set)" : ids.join(", ")}`,
    `telegram.topicName: ${config.telegram.topicName ?? "(default)"}`,
    `chat.provider: ${config.chat.provider ?? "(not chosen)"}`,
    `chat.model: ${config.chat.model ?? "(not chosen)"}`,
    `digest.enabled: ${config.digest.enabled}`,
    `digest.time: ${config.digest.time} (local time)`,
  ].join("\n");
}

function runConfigShow(args: string[]): void {
  rejectUnknownFlags(args, JSON_FLAGS, "assistant config show", { valueFlags: [HIDDEN_DIR_FLAG] });
  if (positionals(args, [HIDDEN_DIR_FLAG]).length > 0) {
    fail(CONFIG_SHOW_USAGE);
    return;
  }
  const view = configShowView(dirOf(args));
  const json = args.includes("--json");
  if (json) console.log(JSON.stringify(view, null, 2));
  if (view.outcome !== "ok") {
    if (!json) console.error(`The assistant config cannot be used (${view.outcome}): ${view.detail}`);
    // A file that is there and refused is a finding (1); one that cannot be read at all is "cannot tell" (2).
    process.exitCode = view.outcome === "unreadable" ? 2 : 1;
    return;
  }
  if (!json) console.log(renderConfigText(view));
}

function runConfig(args: string[]): void {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "show") {
    runConfigShow(rest);
    return;
  }
  if (sub === "set-chat-model") {
    runConfigSetChatModel(rest);
    return;
  }
  if (sub !== "set") {
    fail(`Unknown assistant config subcommand: ${sub ?? "(none)"}. ${CONFIG_SET_USAGE}, ${CONFIG_SET_CHAT_MODEL_USAGE}, or ${CONFIG_SHOW_USAGE}`);
    return;
  }
  const flags = [EXPECTED_VALUE_FLAG, HIDDEN_DIR_FLAG] as const;
  rejectUnknownFlags(rest, flags, "assistant config set", { valueFlags: flags });
  const words = positionals(rest, flags);
  if (words.length !== 2) {
    fail(CONFIG_SET_USAGE);
    return;
  }
  const [key, value] = words as [string, string];
  // A deadline is compared as the number `config show` printed; every other key as its text.
  const expected = expectedFlag(rest, EXPECTED_VALUE_FLAG, key === "deadlineSeconds" ? wholeNumberText : (text) => text);
  if (expected === null) return;
  reportConfigSet(key, setAssistantConfigValue(key, value, dirOf(rest), expected));
}

/** Read a whole piped stdin. A terminal is refused: the document is piped, never typed at a prompt. */
export async function readPipedStdin(): Promise<string> {
  const input = process.stdin;
  if (input.isTTY === true) throw new Error("standard input is a terminal");
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

/** `rights show --json` shape, schemaVersion 1. */
export type RightsShowView =
  | {
      schemaVersion: 1;
      outcome: "ok";
      path: string;
      source: "defaults" | "file";
      revision: number | null;
      rightsVersion: number;
      floorClasses: string[];
      rights: Rights;
    }
  | { schemaVersion: 1; outcome: "writable" | "invalid" | "unreadable"; path: string; detail: string };

function classLines(entries: Record<string, string>, indent: string): string[] {
  const keys = Object.keys(entries).sort();
  return keys.length === 0 ? [`${indent}(none)`] : keys.map((key) => `${indent}${key}: ${entries[key]}`);
}

/** What the rights leave to the assistant in work its owner asked for (assistant-hold.ts), whether a file exists or not. */
const ASKED_IN_TELEGRAM =
  "Work you ask the assistant for in Telegram: it answers that work's permission requests itself, unless the class is named here as never (in every mode) or suggest-only (in Ask), is a floor class, or the request risks something.";

function renderRightsText(view: Extract<RightsShowView, { outcome: "ok" }>): string {
  const lines = [
    view.source === "file" ? `Rights file: ${view.path} (revision ${view.revision ?? "none"})` : `Rights file: none at ${view.path}; every class is suggest-only.`,
    ASKED_IN_TELEGRAM,
    `default: ${view.rights.default}`,
    "classes:",
    ...classLines(view.rights.classes, "  "),
    "projects:",
  ];
  const projects = Object.keys(view.rights.projects).sort();
  if (projects.length === 0) lines.push("  (none)");
  for (const project of projects) lines.push(`  ${project}:`, ...classLines(view.rights.projects[project] ?? {}, "    "));
  lines.push(`Floor classes (never "answer"): ${view.floorClasses.join(", ")}`);
  return lines.join("\n");
}

function runRightsShow(args: string[]): void {
  rejectUnknownFlags(args, JSON_FLAGS, "assistant rights show", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  const path = assistantRightsPath(dir);
  const loaded = loadRights(dir);
  const json = args.includes("--json");
  if (!loaded.ok) {
    const view: RightsShowView = { schemaVersion: 1, outcome: loaded.reason, path, detail: loaded.detail };
    if (json) console.log(JSON.stringify(view, null, 2));
    else console.error(`The rights file cannot be used (${loaded.reason}): ${loaded.detail}`);
    // A file that is there and refused is a finding (1); one that cannot be read at all is "cannot tell" (2).
    process.exitCode = loaded.reason === "unreadable" ? 2 : 1;
    return;
  }
  const view: RightsShowView = {
    schemaVersion: 1,
    outcome: "ok",
    path,
    source: loaded.source,
    revision: loaded.rights.revision ?? null,
    rightsVersion: loaded.rightsVersion,
    floorClasses: [...FLOOR_CLASSES],
    rights: loaded.rights,
  };
  console.log(json ? JSON.stringify(view, null, 2) : renderRightsText(view));
}

const EXPECTED_REVISION_FLAG = "--expected-revision";
const RIGHTS_SET_FLAGS = [EXPECTED_REVISION_FLAG, HIDDEN_DIR_FLAG] as const;

/**
 * `--expected-revision <n>`: the revision the caller read (`rights show --json` `revision`, 0 when it is null).
 * Undefined when the flag is absent; null when its value is not a whole number of 0 or more.
 */
function expectedRevisionOf(args: string[]): number | undefined | null {
  if (!args.some((word) => word === EXPECTED_REVISION_FLAG || word.startsWith(`${EXPECTED_REVISION_FLAG}=`))) return undefined;
  const value = optionValue(args, EXPECTED_REVISION_FLAG);
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : null;
}

async function runRightsSet(args: string[], deps: AssistantCommandDeps): Promise<void> {
  rejectUnknownFlags(args, RIGHTS_SET_FLAGS, "assistant rights set", { valueFlags: RIGHTS_SET_FLAGS });
  if (positionals(args, RIGHTS_SET_FLAGS).length > 0) {
    fail("rights set takes no arguments: pipe the rights JSON on standard input (keryx assistant rights set < rights.json).");
    return;
  }
  const expectedRevision = expectedRevisionOf(args);
  if (expectedRevision === null) {
    fail(`${EXPECTED_REVISION_FLAG} takes the revision you read, a whole number of 0 or more (0: no rights file yet). Nothing was written.`);
    return;
  }
  let text: string;
  try {
    text = await (deps.readInput ?? readPipedStdin)();
  } catch {
    fail("Pipe the rights JSON on standard input: keryx assistant rights set < rights.json. Nothing was written.");
    process.exitCode = 2;
    return;
  }
  const result = (deps.replaceRights ?? replaceRightsFile)(text, dirOf(args), expectedRevision === undefined ? {} : { expectedRevision });
  if (result.ok) {
    console.log(`Rights saved to ${result.path} at revision ${result.revision} (read-only, mode 0444). The assistant uses them from its next request.`);
    // An assistant process started from a build before `revision` existed refuses the new key on every load (review r1 F-063).
    console.log("If the assistant was started before keryx was upgraded to this version, restart it (keryx assistant stop, then start): its loader refuses the `revision` key.");
    return;
  }
  if ("written" in result) {
    // The file is on disk and fails the read-back, so it must be checked and fixed, not retried as if nothing happened (review r1 F-031).
    fail(`Rights written but not verified: ${result.detail}. The file was written; run keryx assistant rights show to see what the assistant loads.`);
    return;
  }
  // "(stale)" is the word a program matches: the file moved past the revision it read (review r1 F-011).
  fail(`Rights not saved${result.reason === "stale" ? " (stale)" : ""}: ${result.detail}. Nothing was written.`);
  // Input that cannot be parsed or a file that cannot be read is "cannot tell" (2); a refusal is 1.
  if (result.reason === "invalid-json" || result.reason === "unreadable") process.exitCode = 2;
}

async function runRights(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "show") return runRightsShow(rest);
  if (sub === "set") return runRightsSet(rest, deps);
  fail(`Unknown assistant rights subcommand: ${sub ?? "(none)"}. Use show or set.`);
}

/**
 * The assistant service's chat (ADR-0002), when the `service` switch is on: `keryx acp --profile assistant` run by this
 * process as a supervised child, with this process as its only client. Undefined with the flag off, and for a `--dir`
 * the child cannot be pointed at (the child reads the default config directory, or the one `XDG_DATA_HOME` names).
 */
export function assistantServiceHost(
  dir: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  logError: (line: string) => void = (line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`),
): RunAssistantOptions["chatHost"] {
  if (!assistantServiceEnabled(env, dir)) return undefined;
  const childEnv: Record<string, string | undefined> = { ...env };
  if (dir !== undefined && path.resolve(dir) !== path.resolve(keryxConfigDir())) {
    if (path.basename(dir) !== "keryx") {
      logError(`keryx assistant: the assistant service needs a --dir named "keryx" (its parent becomes XDG_DATA_HOME for the chat process); ${dir} is not, so the chat stays Keryx Desktop's.`);
      return undefined;
    }
    childEnv["XDG_DATA_HOME"] = path.dirname(dir);
  }
  const argv = [process.execPath, ...selfEntryArgs(process.argv[1], SAFE_BUN_SPAWN_ARGS), "acp", "--profile", "assistant"];
  return (limits) =>
    startAssistantService({
      limits,
      ...(dir === undefined ? {} : { dir }),
      cwd: assistantWorkspaceDir(),
      // Slice 2: apps attach here (`keryx assistant attach`).
      socketPath: serviceSocketPath(dir),
      spawn: () => spawnChatChild({ argv, env: childEnv, onStderr: (line) => logError(`chat: ${line}`) }),
      logError,
      onEvent: (kind, detail) => logError(`keryx assistant service: ${kind}${detail === "" ? "" : ` ${detail}`}`),
    });
}

/** What `keryx assistant attach` reads and writes: stdin and stdout, or a test's streams. */
export interface AttachStreams {
  readonly input: NodeJS.ReadableStream;
  readonly output: { write(chunk: string | Uint8Array): unknown };
  readonly logError: (line: string) => void;
}

/**
 * `keryx assistant attach` (ADR-0002, slice 2): an ACP client's stdio piped to the assistant service's socket, byte for
 * byte, so Keryx Desktop attaches with the client it uses for `keryx acp --profile assistant`. Resolves with the exit
 * code: 0 when either side ends, 1 when no service takes the connection. Ending it ends nothing in the service.
 */
export function attachToService(socketPath: string, streams: AttachStreams): Promise<number> {
  if (!existsSync(socketPath)) {
    streams.logError(`keryx assistant attach: the assistant service is not running (no socket at ${socketPath}). Turn it on with keryx assistant config set switches.service on, then keryx assistant stop and keryx assistant start.`);
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    let connected = false;
    const onInput = (chunk: string | Uint8Array): void => {
      socket.write(chunk);
    };
    const onInputEnd = (): void => {
      socket.end();
    };
    socket.on("connect", () => {
      connected = true;
      streams.input.on("data", onInput);
      streams.input.on("end", onInputEnd);
    });
    socket.on("data", (chunk) => streams.output.write(chunk));
    socket.on("error", (error) => {
      if (!connected) streams.logError(`keryx assistant attach: the assistant service did not take the connection (${error.message}).`);
    });
    socket.on("close", () => {
      streams.input.off("data", onInput);
      streams.input.off("end", onInputEnd);
      resolve(connected ? 0 : 1);
    });
  });
}

async function runAttach(args: string[]): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant attach", { valueFlags: [HIDDEN_DIR_FLAG] });
  const code = await attachToService(serviceSocketPath(dirOf(args)), {
    input: process.stdin,
    output: process.stdout,
    logError: (line) => process.stderr.write(`${line}\n`),
  });
  // stdin may still hold the process open after the service went away.
  process.stdin.pause();
  process.stdin.destroy();
  process.exitCode = code;
}

/** The hidden foreground loop. SIGTERM and SIGINT abort it, which is what `keryx assistant stop` sends. */
async function runForeground(args: string[], deps: AssistantCommandDeps): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant run", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  trimAssistantLog(dir);
  pruneSpendLedger({ dataDir: dir });
  const chatHost = assistantServiceHost(dir, deps.env ?? process.env);
  const controller = new AbortController();
  const target = deps.signalTarget ?? process;
  const abort = (): void => controller.abort();
  target.once("SIGTERM", abort);
  target.once("SIGINT", abort);
  try {
    const result = await (deps.run ?? runAssistant)({ ...(dir === undefined ? {} : { dir }), signal: controller.signal, ...(chatHost === undefined ? {} : { chatHost }) });
    if (result.ok) return;
    if (result.reason === "already-running") fail(`Assistant is already running (pid ${result.pid}).`);
    else if (result.reason === "invalid-config") fail(`The assistant config is invalid: ${result.detail}`);
    else fail("The assistant could not take its lock.");
  } finally {
    target.off("SIGTERM", abort);
    target.off("SIGINT", abort);
  }
}

export async function assistantCommand(args: string[] = [], deps: AssistantCommandDeps = {}): Promise<void> {
  const command = args[0];
  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }
  const rest = args.slice(1);
  if (command === "start") return runStart(rest);
  if (command === "stop") return runStop(rest);
  if (command === "status") return runStatus(rest);
  if (command === "autostart") return runAutostart(rest, deps);
  if (command === "pending") return runPending(rest);
  if (command === "history") return runHistory(rest);
  if (command === "revoke") return runRevoke(rest);
  if (command === "audit") return runAudit(rest);
  if (command === "spend") return runSpend(rest, deps);
  if (command === "limits") return runLimits(rest, deps);
  if (command === "capabilities") return runCapabilities(rest);
  if (command === "answer") return runAnswer(rest, deps);
  if (command === "telegram") return runTelegram(rest, deps);
  if (command === "config") return runConfig(rest);
  if (command === "rights") return runRights(rest, deps);
  if (command === "preferences") return runPreferences(rest, deps);
  if (command === "errands") return runErrands(rest, deps);
  if (command === "run") return runForeground(rest, deps);
  if (command === "attach") return runAttach(rest);
  if (command === "projects") return runProjects(rest);
  if (command === "digest") return runDigest(rest, deps);
  console.error(`Unknown assistant subcommand: ${command}`);
  printHelp();
  process.exitCode = 1;
}

/** The single source of truth for `keryx assistant`'s own help (the registry calls it too). */
export function printAssistantHelp(): void {
  printHelp();
}

function printHelp(): void {
  console.log(`keryx assistant — the operator assistant, a per-machine background process

Usage:
  keryx assistant start
  keryx assistant stop
  keryx assistant status [--json]
  keryx assistant autostart on|off|status [--json]
  keryx assistant pending [--json]
  keryx assistant history [--json]
  keryx assistant revoke <request-id> --reason "<why>"
  keryx assistant audit [--since <iso|30m|24h|7d|2w>] [--project <folder|name>] [--from chat|subagent|<label>] [--json]
  keryx assistant spend [--since <iso|30m|24h|7d|2w>|--day <date>|--days <n>] [--by project|session|day] [--json]
  keryx assistant limits show [--json]
  keryx assistant limits set --daily <usd> | --per-errand <usd>
  keryx assistant limits clear [--per-errand]
  keryx assistant capabilities [--json]
  keryx assistant answer <request-id> allow|deny|answer [--json]   (answer: the text on stdin)
  keryx assistant telegram set-token
  keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...> [--expected-chat <id> --expected-users <list>]
  keryx assistant telegram set-users <allowedUserId,allowedUserId,...> [--expected-users <list>]
  keryx assistant telegram set-topic "<topic name>" [--expected-topic <name>]
  keryx assistant config set <key> <value> [--expected <value>]
  keryx assistant config set-chat-model <provider> <model> [--expected-provider <p> --expected-model <m>]
  keryx assistant config show [--json]
  keryx assistant rights show [--json]
  keryx assistant rights set [--expected-revision <n>] < rights.json
  keryx assistant preferences list [--json]
  keryx assistant preferences remove <id>
  keryx assistant errands [list|show <id>] [--json]
  keryx assistant errands start "<name>" "<goal>" [--limit <usd>]
  keryx assistant errands limit <id> <usd>|none
  keryx assistant errands cancel <id> [--reason "<why>"]
  keryx assistant attach
  keryx assistant projects [--refresh] [--json]
  keryx assistant digest [--now] [--send]

The assistant watches the requests that opted-in sessions hand it (desktop app sessions do by
default, see relayDesktopSessions; set KERYX_ASSISTANT=1 for
the session). The background process never answers on its own: every request goes to you in its
own Telegram topic with a suggested answer, and a session whose request is not answered in time
falls back to its usual prompts. The assistant chat in Keryx Desktop may answer the requests of a
session it gave a task to (project_request_answer), only ordinary project work by a fail-closed rule:
anything deleting, publishing, forcing or reaching outside the project stays yours. The first answer wins.

start runs it as a detached background process; stop sends SIGTERM and waits, and never kills
by force. status shows whether it runs, whether its Telegram bot is set up and the chat id it is
set to, which session sources it covers, the sessions it sees and what is pending. pending lists the requests
waiting for an answer. --json prints exactly what the Shell /assistant command and the
Desktop panel read.

autostart on makes the system (launchd on macOS, systemd on Linux) start the assistant at login and
again after a failure, starting now; an assistant started by hand is replaced. It keeps the assistant's
KERYX_* switches and the PATH of this shell, never a key or a token. stop still stops it, until the next
login or start. autostart off stops it and removes the service. Its log is <config dir>/assistant/assistant.log.

history lists the last requests the assistant relayed, newest first: project, what was asked,
how it ended and where it was answered.

answer gives your answer to a pending request, as a Telegram button would (Keryx Desktop's Status panel
runs it): allow or deny a permission, or answer a question with an option id or label, or your own words when it
takes them, piped on stdin; deny dismisses a question. A request already answered, no longer waited for, or a verb
it does not take is refused and nothing is written. It answers as you, so it runs only at a terminal or
from Keryx Desktop (which sets KERYX_ASSISTANT_ANSWER_FROM=desktop); an agent's shell_exec of it always asks you.

revoke marks a recorded operator answer as revoked in the assistant's own journal. It does
not undo what the session already did with that answer.

audit lists the shell commands the assistant chat ran (its own shell_exec and its subagents',
never a project session's), newest first: when, the command (secrets redacted), the folder, the
permission mode, how it was let run (by the mode, or a card and where it was answered, with its
request id), how it ended (exit code, killed or timed out, left running as a task) and, for a
subagent's, which subagent ran it and the chat turn that spawned it. --since keeps the commands
started since an ISO date or time or a duration back from now; --project keeps those run in a
folder (a path) or a project of that name; --from keeps the chat's own (chat), every subagent's
(subagent) or one subagent's (its label or id). --json prints the records with the output's byte
count and its redacted tail. The journal is <config dir>/assistant/journal/shell-audit.jsonl.

spend adds up the model calls recorded in the spend ledger: the assistant chat's (with what the assistant
spends on judging a session's requests), the project sessions'
it drives (from its first send to a session on), and your own sessions', which are only shown. The window
is today, or --since (as in audit), one local --day, or the last --days days; --by lists it per project
(the default), session or day. A call whose price keryx does not know is counted as unpriced with its
tokens (or as "tokens unknown" when it was cancelled or its provider reports none), never as $0, and a
ledger file that cannot be read is named. Not in it: external agents you run in a terminal tab, review and
wiki workers, digests, the model router and one-off keryx commands. Unattended runs keep their own ledger
and are listed apart. A keryx started with ${SPEND_LEDGER_ENV}=0 records nothing; the files are
<data dir>/spend/<date>.jsonl, kept ${SPEND_KEEP_DAYS} days, with no prompt, reply or key in them.

limits set puts a daily limit in dollars on what the assistant chat and the project sessions it drives
spend (the assistant's part of keryx assistant spend); limits clear removes it, and with no limit nothing
is checked. At 80 % the chat warns once a day, and once a day of calls with no known price, which are not
counted in dollars. At the limit the next message waits in the queue and a card
offers to allow one turn, to raise the limit for today or to stop for today; a turn that is running ends
before its next model call, and the chat sends nothing to project sessions. When today's spend cannot be
read, the card says so and work waits the same way. It is on by default; ${LIMITS_ENV}=0
where the assistant starts turns it off, and it needs the spend ledger (${SPEND_LEDGER_ENV}). An agent's shell_exec of limits set or
clear always asks you. The file is <config dir>/assistant/limits.json.
limits set --per-errand is the limit an errand started from then on begins with; its card shows it. You are
warned once at 80 % of it. At the limit that errand is paused, the rest goes on, and a card offers to raise
its limit, to finish the errand or to cancel it.

telegram set-token reads the bot token from standard input (pipe it) or asks for it without
echo, and stores it in an owner-only file. The token is never printed. telegram set-chat saves
the supergroup id and the Telegram user ids whose button presses count; nobody else can answer.
telegram set-users replaces only the user ids; telegram set-topic names the machine's own topic.

config set changes one setting of config.json: ${SETTABLE_CONFIG_KEYS.join(", ")}. The value is
checked exactly as the assistant checks the file; an unknown key or a bad value is refused by name
and the file is left as it was. A running assistant uses a new value from its next request, press
or poll, except a switch (switches.*): each process reads it once, so it applies when the assistant and
Keryx Desktop start again. With --expected (config set), --expected-chat and --expected-users (set-chat, both
together), --expected-users (set-users) or --expected-topic (set-topic), given the value you read
with config show (an empty value, --flag=, for not set; user ids as a comma list), the write
refuses with "(stale)" and writes nothing when that value changed since. chat.provider and chat.model choose the assistant chat's own model; they never
change the model of keryx shell or of project sessions, and config set refuses either one alone. config set-chat-model
writes both as one choice in one locked edit ("" for not chosen; a model needs its provider), so a
new chat session never starts on half of it. With --expected-provider and --expected-model (the pair
you read) it refuses with "(stale)" and writes nothing when the pair changed since. config show prints
the settings as the assistant loads them (--json: the same, for a program); config.json never holds
the bot token.

rights show prints the rights file (--json: the same, for a program). rights set reads a whole rights
document on standard input, refuses one that sets a floor class or the default to "answer" (naming
it), and writes the file read-only with its revision one above the previous file. With
--expected-revision <n> (the revision you read; 0 for no file) it refuses with "(stale)" and writes
nothing when the file is at another revision. The running assistant reads it on its next request.

preferences list prints your preferences for the assistant chat, each with the card you confirmed it on
(--json: the same, for a program). The chat proposes one on a card with its exact text, and nothing is saved until
you say yes; the text is kept in your memory (~/.keryx/memory/decisions). preferences remove takes one out of use
from the chat's next turn; its memory entry stays, marked deprecated. ${PREFERENCES_ENV}=0 where the chat starts
turns them off. An agent's shell_exec of preferences remove always asks you.

errands lists the errands: small goals the assistant chat pursues for you with the project sessions it drives,
kept across restarts. show prints one with its sessions, flows, notes and spend. The chat proposes an errand on a
card with its exact goal, and nothing starts until you say yes; errands start starts one yourself. An errand gives the
chat no new right. When one ends you get one report in Telegram; errands cancel ends one at any time. An errand
starts with the limit of limits set --per-errand, or its own with --limit; errands limit gives an open one another
limit or none, and one its limit had paused goes on. start, limit and cancel run only at a terminal, and an agent's shell_exec of them always asks you. They are on
by default; ${ERRANDS_ENV}=0 where the assistant starts turns them off.

attach connects standard input and output to the assistant chat the assistant service runs
(switches.service), speaking ACP as keryx acp --profile assistant does; Keryx Desktop runs it
while the service is on. Ending it leaves the chat running. It fails when no service runs.

projects prints the assistant's address book: the keryx projects on this machine (folders holding
.metaproject/index.md) found in the project registry, Keryx Desktop's project list, the remote session
registry and the roots in <config dir>/assistant/projects.json, each with the @handle the chat knows it
by. Two projects with the same name get handles with their parent folder (goodea/keryx); an alias in
projects.json pins one. --refresh rebuilds the book here and now, without the assistant; with
switches.addressBook on (the default) the running assistant keeps it up to date. --json prints the stored book.

digest prints the daily digest of the last 24 hours: what waits on you, what failed, what could not be
read, what ran and the spend. It sends nothing without --send, which also posts it to the assistant's
Telegram topic. A day with nothing to report says only that; --now prints the digest anyway. The running
assistant sends one by itself each day at digest.time (local, 09:00 by default; config set digest.time 08:30),
nothing on a day with nothing to report, and none with digest.enabled false. Yours never replaces it.
`);
}
