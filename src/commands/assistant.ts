// `keryx assistant` — the operator assistant's command line (flow 540, task T8, AC1, AC13, AC14, R17).
//
// The assistant is one background process per machine (src/assistant/process.ts). This file is only
// the thin verb layer over it:
//
//   start | stop | status [--json] | pending [--json] | revoke <id> --reason <why>
//   telegram set-token | telegram set-chat <chatId> <userId,...>
//   run (hidden, foreground loop the detached child executes)
//
// `status --json` and `pending --json` print the view shapes of src/assistant/display.ts exactly, the
// same shapes the Shell `/assistant` command and the Desktop panel render. Nothing here prints a bot
// token: `set-token` reads it from stdin or a prompt without echo and hands it to the owner-only
// token file, and every message it prints is built from fixed words.
//
// There is no `reset-breaker` verb: the breaker is phase A2.

import { optionValue, rejectUnknownFlags } from "../lib/args";
import { buildPendingView, buildStatusView, renderPendingText, renderStatusText } from "../assistant/display";
import { revokeDecision } from "../assistant/journal";
import { runAssistant, startAssistant, stopAssistant, type RunAssistantOptions, type RunAssistantResult } from "../assistant/process";
import { saveAssistantBotToken, saveAssistantTelegramConfig } from "../assistant/telegram-config";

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
  run?: (options: RunAssistantOptions) => Promise<RunAssistantResult>;
  /** The process that receives SIGTERM and SIGINT for `run`. Default: the real process. */
  signalTarget?: SignalTarget;
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

/** Positional words of `args`: flags are dropped, and so is the value that follows a value flag. */
function positionals(args: readonly string[], valueFlags: readonly string[]): string[] {
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument.startsWith("--")) {
      if (valueFlags.includes(argument)) index += 1;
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

async function runStart(args: string[]): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant start", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  const result = await startAssistant({ ...(dir === undefined ? {} : { dir }), readyTimeoutMs: START_READY_MS });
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
  rejectUnknownFlags(args, JSON_FLAGS, "assistant pending", { valueFlags: [HIDDEN_DIR_FLAG] });
  const rows = buildPendingView(dirOf(args));
  console.log(args.includes("--json") ? JSON.stringify(rows, null, 2) : renderPendingText(rows).trimEnd());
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

/** Read a whole piped stdin, or prompt on a terminal without echoing what is typed. */
export async function readSecretFromStdin(): Promise<string> {
  const input = process.stdin;
  if (input.isTTY !== true) {
    const chunks: Buffer[] = [];
    for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks).toString("utf8");
  }
  process.stderr.write("Bot token (input is hidden): ");
  return new Promise<string>((resolve, reject) => {
    let text = "";
    const finish = (error?: Error): void => {
      input.setRawMode(false);
      input.off("data", onData);
      input.pause();
      process.stderr.write("\n");
      if (error === undefined) resolve(text);
      else reject(error);
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
        else text += char;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

async function runTelegram(args: string[], deps: AssistantCommandDeps): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "set-token") {
    rejectUnknownFlags(rest, [HIDDEN_DIR_FLAG], "assistant telegram set-token", { valueFlags: [HIDDEN_DIR_FLAG] });
    let token: string;
    try {
      token = await (deps.readSecret ?? readSecretFromStdin)();
    } catch {
      fail("The token was not read.");
      return;
    }
    const dir = dirOf(rest);
    const saved = saveAssistantBotToken(token, dir);
    if (saved.ok) console.log("Bot token saved (owner-only file). It is not shown again.");
    else fail(saved.reason);
    return;
  }
  if (sub === "set-chat") {
    rejectUnknownFlags(rest, [HIDDEN_DIR_FLAG], "assistant telegram set-chat", { valueFlags: [HIDDEN_DIR_FLAG] });
    const [chat, users] = positionals(rest, [HIDDEN_DIR_FLAG]);
    const usage = "Usage: keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...>";
    if (chat === undefined || users === undefined) {
      fail(usage);
      return;
    }
    const chatId = Number(chat);
    const userIds = users.split(",").map((part) => part.trim());
    const parsed = userIds.map(Number);
    if (!Number.isSafeInteger(chatId) || chatId === 0 || parsed.length === 0 || parsed.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      fail(`The chat id and every user id must be whole numbers (user ids positive). ${usage}`);
      return;
    }
    const dir = dirOf(rest);
    const saved = saveAssistantTelegramConfig({ chatId, allowedUserIds: parsed }, dir);
    if (saved.ok) {
      console.log(`Telegram chat set to ${chatId} with ${parsed.length} allowed user${parsed.length === 1 ? "" : "s"}.`);
      // The running assistant re-reads the chat and the allowlist on every press and poll (callbacks.ts readLiveTelegram).
      console.log("This applies immediately: a running assistant uses the new chat and allowlist from its next press or poll; no restart is needed.");
    }
    else fail(saved.reason);
    return;
  }
  fail(`Unknown assistant telegram subcommand: ${sub ?? "(none)"}. Use set-token or set-chat.`);
}

/** The hidden foreground loop. SIGTERM and SIGINT abort it, which is what `keryx assistant stop` sends. */
async function runForeground(args: string[], deps: AssistantCommandDeps): Promise<void> {
  rejectUnknownFlags(args, [HIDDEN_DIR_FLAG], "assistant run", { valueFlags: [HIDDEN_DIR_FLAG] });
  const dir = dirOf(args);
  const controller = new AbortController();
  const target = deps.signalTarget ?? process;
  const abort = (): void => controller.abort();
  target.once("SIGTERM", abort);
  target.once("SIGINT", abort);
  try {
    const result = await (deps.run ?? runAssistant)({ ...(dir === undefined ? {} : { dir }), signal: controller.signal });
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
  if (command === "pending") return runPending(rest);
  if (command === "revoke") return runRevoke(rest);
  if (command === "telegram") return runTelegram(rest, deps);
  if (command === "run") return runForeground(rest, deps);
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
  keryx assistant pending [--json]
  keryx assistant revoke <request-id> --reason "<why>"
  keryx assistant telegram set-token
  keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...>

The assistant watches the requests that opted-in sessions hand it (set KERYX_ASSISTANT=1 for
the session). It never answers on its own in this release: every request goes to you in its
own Telegram topic with a suggested answer, and a session whose request is not answered in time
falls back to its usual prompts.

start runs it as a detached background process; stop sends SIGTERM and waits, and never kills
by force. status shows whether it runs, whether its Telegram bot is set up, which session
sources it covers, the sessions it sees and what is pending. pending lists the requests
waiting for an answer. --json prints exactly what the Shell /assistant command and the
Desktop panel read.

revoke marks a recorded operator answer as revoked in the assistant's own journal. It does
not undo what the session already did with that answer.

telegram set-token reads the bot token from standard input (pipe it) or asks for it without
echo, and stores it in an owner-only file. The token is never printed. telegram set-chat saves
the supergroup id and the Telegram user ids whose button presses count; nobody else can answer.
`);
}
