// The live status of one assistant-chat turn, for its Telegram status message (operator request, 2026-12-17).
//
// The chat process records what the turn does (tool calls, the first line of its current reasoning, the tokens it
// wrote) and writes it to `chat-status/<turnId>.json` in the assistant directory, atomically and at most about once a
// second. The assistant process reads those files and keeps one message per turn up to date in the turn's topic
// (turn-status-message.ts), then removes the file when the turn has ended. Nothing here talks to Telegram.

import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { redactSensitiveText } from "../security/service";
import { replyFields, type TurnReplyTarget } from "./chat-mailbox";
import { assistantDirPath, ensureAssistantDir } from "./paths";

export type TurnPhase = "thinking" | "tool" | "writing";
export type TurnState = "running" | "done" | "failed" | "stopped";

export interface TurnStatus {
  turnId: string;
  /** The driven session whose topic the turn answers in (the message it answers was written there); absent: the machine topic. */
  session?: string;
  /** The message the turn answers (see `replyFields`). */
  replyTo?: number;
  replyChat?: number;
  replyToKey?: string;
  startedAt: string;
  /** When the file was last written. */
  updatedAt: string;
  /** When the turn last did something new: a tool call, a reasoning line, a token count, text. */
  progressAt: string;
  phase: TurnPhase;
  /** The last few progress lines, oldest first, redacted. */
  lines: string[];
  /** Output tokens of the turn so far. */
  tokens: number;
  toolCount: number;
  state: TurnState;
  endedAt?: string;
}

/** Lines kept in the file and shown in the message. */
export const STATUS_LINES_MAX = 10;
/** Longest progress line, in characters. */
export const STATUS_LINE_MAX = 80;
/** The least time between two writes of one turn's file while it runs. */
export const STATUS_WRITE_INTERVAL_MS = 1_000;

export const turnStatusDir = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-status");
const statusFile = (dir: string | undefined, turnId: string): string => path.join(turnStatusDir(dir), `${turnId}.json`);
const validId = (turnId: string): boolean => /^[\w-]+$/.test(turnId);

export function newTurnId(now: number = Date.now()): string {
  return `${String(now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`;
}

export function writeTurnStatus(dir: string | undefined, status: TurnStatus): void {
  if (!validId(status.turnId)) return;
  ensureAssistantDir(dir);
  mkdirSync(turnStatusDir(dir), { recursive: true, mode: 0o700 });
  writeOwnerOnlyFileAtomic(statusFile(dir, status.turnId), `${JSON.stringify(status)}\n`);
}

export function readTurnStatus(dir: string | undefined, turnId: string): TurnStatus | undefined {
  if (!validId(turnId)) return undefined;
  const read = readConfigFile(statusFile(dir, turnId));
  if (!read.ok) return undefined;
  try {
    const value = JSON.parse(read.text) as Partial<TurnStatus> | null;
    if (typeof value?.turnId !== "string" || typeof value.startedAt !== "string" || !Array.isArray(value.lines)) return undefined;
    return value as TurnStatus;
  } catch {
    return undefined;
  }
}

/** Every turn status file, oldest turn first. A file that cannot be read as one is removed. */
export function listTurnStatuses(dir: string | undefined): TurnStatus[] {
  let names: string[];
  try {
    names = readdirSync(turnStatusDir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const status = readTurnStatus(dir, name.slice(0, -".json".length));
    if (status !== undefined) return [status];
    removeFile(path.join(turnStatusDir(dir), name));
    return [];
  });
}

export function removeTurnStatus(dir: string | undefined, turnId: string): void {
  if (validId(turnId)) removeFile(statusFile(dir, turnId));
}

function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

/** One line, redacted, at most `max` characters. */
export function statusLine(text: string, max: number = STATUS_LINE_MAX): string {
  const flat = redactSensitiveText(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
const base = (value: string): string => path.basename(value.replace(/[\\/]+$/, "")) || value;

/** A tool call as one short line: `$ gh pr list …`, `Read a.ts`, `project_session_send → shop`. */
export function describeToolCall(name: string, input: unknown): string {
  const args = input !== null && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const command = str(args["command"]) ?? str(args["cmd"]);
  if (command !== undefined) return statusLine(`$ ${command}`);
  const file = str(args["path"]) ?? str(args["file_path"]) ?? str(args["file"]);
  if (file !== undefined) {
    if (/read|view|cat/i.test(name)) return statusLine(`Read ${base(file)}`);
    if (/write|edit|patch|create/i.test(name)) return statusLine(`Edit ${base(file)}`);
    return statusLine(`${name} ${base(file)}`);
  }
  const target = str(args["project"]) ?? str(args["session"]) ?? str(args["sessionId"]) ?? str(args["target"]);
  if (target !== undefined) return statusLine(`${name} → ${base(target)}`);
  const query = str(args["query"]) ?? str(args["pattern"]) ?? str(args["url"]);
  if (query !== undefined) return statusLine(`${name} ${query}`);
  return statusLine(name);
}

/** The first line of a reasoning text that says something, without markdown marks. */
function firstThoughtLine(text: string): string | undefined {
  for (const raw of text.split("\n")) {
    const line = raw.replace(/[*_`#>]+/g, "").trim();
    if (line !== "") return line;
  }
  return undefined;
}

export interface TurnStatusRecorder {
  /** A piece of the model's reasoning. */
  thought(chunk: string): void;
  /** A tool call, with its arguments as the model gave them. */
  tool(name: string, input: unknown): void;
  /** A piece of the reply. */
  text(chunk: string): void;
  /** Output tokens of one model call. */
  usage(outputTokens: number): void;
  finish(state: Exclude<TurnState, "running">): void;
}

export interface TurnStatusRecorderOptions {
  dir?: string;
  turnId: string;
  /** See `TurnStatus.session`. */
  session?: string;
  reply?: TurnReplyTarget;
  now?: () => number;
  intervalMs?: number;
}

/**
 * Records one turn and writes its status file: once at the start, then at most every `intervalMs` while it runs (a
 * change inside the window is written when the window ends), and once at the end. A write that fails is skipped: the
 * status is only a view, and the turn never waits for it.
 */
export function createTurnStatusRecorder(options: TurnStatusRecorderOptions): TurnStatusRecorder {
  const now = options.now ?? Date.now;
  const interval = options.intervalMs ?? STATUS_WRITE_INTERVAL_MS;
  const startedAt = new Date(now()).toISOString();
  const status: TurnStatus = {
    turnId: options.turnId,
    ...(options.session === undefined ? {} : { session: options.session }),
    ...replyFields(options.reply),
    startedAt,
    updatedAt: startedAt,
    progressAt: startedAt,
    phase: "thinking",
    lines: [],
    tokens: 0,
    toolCount: 0,
    state: "running",
  };
  let thinking = "";
  /** Whether the last line is the reasoning line of the block being written. */
  let thoughtLine = false;
  let lastWrite = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;

  const write = (): void => {
    timer = undefined;
    lastWrite = now();
    status.updatedAt = new Date(lastWrite).toISOString();
    try {
      writeTurnStatus(options.dir, status);
    } catch {
      // The status is a view; the turn goes on.
    }
  };
  const changed = (): void => {
    status.progressAt = new Date(now()).toISOString();
    if (finished) return;
    const wait = lastWrite + interval - now();
    if (wait <= 0) {
      if (timer !== undefined) clearTimeout(timer);
      write();
    } else if (timer === undefined) {
      timer = setTimeout(write, wait);
      timer.unref?.();
    }
  };
  const push = (line: string): void => {
    if (line === "") return;
    status.lines = [...status.lines, line].slice(-STATUS_LINES_MAX);
  };
  const endThought = (): void => {
    thinking = "";
    thoughtLine = false;
  };

  write();
  return {
    thought(chunk) {
      if (finished) return;
      thinking += chunk;
      status.phase = "thinking";
      const first = firstThoughtLine(thinking);
      if (first !== undefined) {
        const line = `💭 ${statusLine(first)}`;
        if (thoughtLine) status.lines = [...status.lines.slice(0, -1), line];
        else push(line);
        thoughtLine = true;
      }
      changed();
    },
    tool(name, input) {
      if (finished) return;
      endThought();
      status.phase = "tool";
      status.toolCount += 1;
      push(describeToolCall(name, input));
      changed();
    },
    text(chunk) {
      if (finished || chunk === "") return;
      endThought();
      const was = status.phase;
      status.phase = "writing";
      if (was !== "writing") changed();
    },
    usage(outputTokens) {
      if (finished || !(outputTokens > 0)) return;
      status.tokens += outputTokens;
      changed();
    },
    finish(state) {
      if (finished) return;
      finished = true;
      if (timer !== undefined) clearTimeout(timer);
      status.state = state;
      status.endedAt = new Date(now()).toISOString();
      write();
    },
  };
}
