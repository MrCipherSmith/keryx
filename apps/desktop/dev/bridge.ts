// Browser dev mode bridge: a local stand-in for the Tauri Rust core.
//
// `bun run dev:browser` starts this next to Vite. The web view (only in a Vite
// dev build, outside Tauri) connects to ws://127.0.0.1:1421 and calls the same
// commands the Rust core exposes:
//
//   acp_start(cwd, noProfile) / acp_send(message) / acp_stop()
//   settings_get / settings_set / settings_add_recent / version_check(found)
//   app_update_check (always null: dev mode runs no Keryx.app) / app_update_run (refused)
//   flows_list(cwd) / flows_get(cwd, dir) / flows_action(cwd, dir, action) / flows_watch(cwd)
//   assistant_status / assistant_settings(action)
//   assistant_acp_start / assistant_acp_send(message) / assistant_acp_stop
//   assistant_send_to_project(project, text, newSession, requestId) / assistant_take_delivery / assistant_delivery_wanted(id)
//   assistant_delivery_result(id, ...)
//   assistant_attention
//
// and receives the same events: acp://message, acp://exit, acp://error,
// flows://changed, assistant://message|exit|error|detached|delivery|attention. One
// WebSocket connection is one "window" with its own keryx process; the
// assistant chat is one process for the whole bridge, driven by the
// connection that last started it (src-tauri/src/assistant_chat.rs).
// Development only: it listens on loopback and is never bundled.

import { readGitInfo } from "./gitInfo";
import { reviewBoardArgs } from "./reviewBoard";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type { ServerWebSocket, Subprocess } from "bun";
import { createChatAttachmentStore, type ChatOwner } from "./chatAttachments";
import { MAX_RIGHTS_BYTES, rightsTooLarge, settingsOutput } from "./assistantSettingsLimits";
import { githubRepositoryFromOrigin } from "../src/lib/githubPr";

import { reviewWatcherArgs, reviewRuleArgs } from "./reviewWatcher";
import { reviewRunArgs } from "./reviewRun";
import { parsePublicationRequest, publicationArgs } from "../../../src/commands/review-desk-publish";
import { SAFE_BUN_SPAWN_ARGS } from "../../../src/lib/safe-exec";
import { parseExplorerRequest } from "../../../src/integrations/metaproject-explorer-contract";

const runFile = promisify(execFile);
const PORT = 1421;
const REPO_ROOT = resolve(import.meta.dir, "../../..");
const KERYX_CMD = process.env.KERYX_DEV_CMD?.split(/\s+/).filter(Boolean)
  ?? ["bun", ...SAFE_BUN_SPAWN_ARGS, join(REPO_ROOT, "src/cli.ts")];
const MIN_KERYX_VERSION = readMinVersion();
const SETTINGS_PATH = join(homedir(), ".keryx-desktop-dev", "settings.json");
const MAX_FILE_BYTES = 16 * 1024 * 1024;

function readMinVersion(): string {
  try {
    const src = readFileSync(join(import.meta.dir, "../src-tauri/src/version.rs"), "utf8");
    return /MIN_KERYX_VERSION: &str = "([^"]+)"/.exec(src)?.[1] ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** `keryx assistant status|pending --json`: read-only, 64 KB of output, 20 s; the error text carries no process output. */
async function assistantRead(sub: "status" | "pending"): Promise<unknown> {
  try {
    const { stdout } = await runFile(KERYX_CMD[0]!, [...KERYX_CMD.slice(1), "assistant", sub, "--json"], { cwd: REPO_ROOT, timeout: 20_000, maxBuffer: 65_536 });
    return JSON.parse(String(stdout));
  } catch {
    throw new Error("The assistant status reader failed.");
  }
}

// ---- settings --------------------------------------------------------------

interface Settings {
  keryxSource: "auto" | "bundled" | "path" | "custom";
  customPath: string | null;
  recentProjects: string[];
}

function loadSettings(): Settings {
  const fallback: Settings = {
    keryxSource: "auto",
    customPath: null,
    recentProjects: [process.env.KERYX_DEV_PROJECT ?? REPO_ROOT],
  };
  try {
    return { ...fallback, ...(JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as Partial<Settings>) };
  } catch {
    return fallback;
  }
}

function saveSettings(s: Settings): Settings {
  mkdirSync(join(homedir(), ".keryx-desktop-dev"), { recursive: true });
  writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2));
  return s;
}

function semverAtLeast(found: string, required: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())?.slice(1).map(Number);
  const a = parse(found);
  const b = parse(required);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

// ---- fs/read_text_file (confined to the session cwd) -------------------------

function readTextFile(root: string, params: Record<string, unknown>): { content: string } {
  const path = typeof params.path === "string" ? params.path : "";
  if (!path) throw rpcError(-32602, "`path` must be a non-empty string");
  const line = params.line == null ? null : Number(params.line);
  const limit = params.limit == null ? null : Number(params.limit);
  if (line !== null && (!Number.isInteger(line) || line < 1)) throw rpcError(-32602, "`line` is 1-based");
  if (limit !== null && (!Number.isInteger(limit) || limit < 0)) throw rpcError(-32602, "`limit` must be a non-negative integer");
  let resolved: string;
  try {
    resolved = realpathSync(isAbsolute(path) ? path : join(root, path));
  } catch {
    throw rpcError(-32002, `file not found: ${path}`);
  }
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw rpcError(-32602, `path is outside the project folder: ${path}`);
  }
  const st = statSync(resolved);
  if (!st.isFile()) throw rpcError(-32602, `not a file: ${path}`);
  if (st.size > MAX_FILE_BYTES) throw rpcError(-32602, `file is larger than 16 MiB: ${path}`);
  const text = readFileSync(resolved, "utf8");
  if (line === null && limit === null) return { content: text };
  const lines = text.split(/(?<=\n)/);
  const start = (line ?? 1) - 1;
  return { content: lines.slice(start, limit === null ? undefined : start + limit).join("") };
}

function rpcError(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

// ---- flows (same JSON as the Rust core, flows-board.md §6) -------------------

interface FlowCard {
  hasIssue: boolean;
  id: string;
  idValid: boolean;
  dir: string;
  commandRef: string | null;
  title: string;
  status: string;
  previousStatus: string | null;
  blocked: boolean;
  owner: string | null;
  prUrl: string | null;
  baseBranch: string | null;
  tasksDone: number;
  tasksTotal: number;
  acTotal: number;
  acConfirmed: number;
  updatedAt: string | null;
  completionExceptions: boolean;
  error: string | null;
}

type Json = Record<string, unknown>;

function flowsRoot(cwd: string): string {
  return join(cwd, ".metaproject", "flows");
}

/**
 * Same rule as the Rust `is_flow_dir_name` and keryx's own listing: `^\d{3}-`, one path component, no NUL,
 * `/` or control characters. keryx resolves such a name by exact match.
 */
// eslint-disable-next-line no-control-regex
const FLOW_DIR = /^\d{3}-[^/\u0000-\u001f\u007f]*$/;
/** The names that may be pasted into a shell command unquoted. */
const COMMAND_DIR = /^\d{3}-[A-Za-z0-9._+-]*$/;

/** Flow packages only: real directories (a Dirent of a symlink is not one) with a package name. */
function flowDirs(cwd: string): string[] {
  const root = flowsRoot(cwd);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && FLOW_DIR.test(d.name))
    .map((d) => d.name)
    .sort();
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const AC_LINE = /^- (AC\d+):\s*(.*)$/;
const VERIFY_TAG = /\s*\[verify:\s*([^\]]*)\]\s*$/;

function parseCriteria(text: string | null): Array<{ id: string; text: string; verify: string | null }> {
  if (!text) return [];
  const out: Array<{ id: string; text: string; verify: string | null }> = [];
  for (const raw of text.split("\n")) {
    const m = AC_LINE.exec(raw.trimEnd());
    if (!m) continue;
    const body = m[2] ?? "";
    const v = VERIFY_TAG.exec(body);
    out.push({ id: m[1]!, text: v ? body.slice(0, v.index).trim() : body.trim(), verify: v ? v[1]!.trim() : null });
  }
  return out;
}

const JOURNAL_LINE = /^- (\d{4}-\d{2}-\d{2}T[^\s]+) - (.*)$/;

function parseJournal(text: string | null): Array<{ at: string; event: string; detail: string | null }> {
  if (!text) return [];
  const out: Array<{ at: string; event: string; detail: string | null }> = [];
  for (const raw of text.split("\n")) {
    const m = JOURNAL_LINE.exec(raw.trimEnd());
    if (!m) continue;
    const rest = m[2]!;
    const colon = rest.indexOf(": ");
    out.push(
      colon > 0
        ? { at: m[1]!, event: rest.slice(0, colon), detail: rest.slice(colon + 2) }
        : { at: m[1]!, event: rest, detail: null },
    );
  }
  return out;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** Same rule as the Rust `is_command_id`: an id fit for a command is 1 to 9 ASCII digits. */
const COMMAND_ID = /^\d{1,9}$/;

/** The flow id as the Rust core reads it: a string, or a number written as one. */
function idOf(v: unknown): string | null {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : str(v);
}

function cardFor(cwd: string, dir: string): { card: FlowCard; state: Json | null; criteria: ReturnType<typeof parseCriteria> } {
  const base = join(flowsRoot(cwd), dir);
  const idFromDir = /^(\d+)-/.exec(dir)?.[1] ?? dir;
  const criteria = parseCriteria(readOptional(join(base, "acceptance-criteria.md")));
  const empty: FlowCard = {
    id: idFromDir,
    idValid: COMMAND_ID.test(idFromDir),
    dir,
    commandRef: COMMAND_DIR.test(dir) ? dir : null,
    title: dir.replace(/^\d+-\d{4}-\d{2}-\d{2}-/, "").replace(/-/g, " "),
    status: "unknown",
    previousStatus: null,
    blocked: false,
    owner: null,
    prUrl: null,
    hasIssue: false,
    baseBranch: null,
    tasksDone: 0,
    tasksTotal: 0,
    acTotal: criteria.length,
    acConfirmed: 0,
    updatedAt: null,
    completionExceptions: false,
    error: null,
  };
  let state: Json;
  try {
    state = JSON.parse(readFileSync(join(base, "flow.json"), "utf8")) as Json;
    if (typeof state !== "object" || state === null || Array.isArray(state)) throw new Error("flow.json is not an object");
  } catch (e) {
    return { card: { ...empty, error: e instanceof Error ? e.message : String(e) }, state: null, criteria };
  }
  const tasks = Array.isArray(state.tasks) ? (state.tasks as Json[]) : [];
  const acConfirmed = (state.acConfirmed ?? {}) as Json;
  const owner = state.owner as { value?: unknown } | undefined;
  const pr = state.pr as { url?: unknown } | undefined;
  const signatures = Array.isArray(state.signatures) ? (state.signatures as Json[]) : [];
  const status = str(state.status) ?? "unknown";
  return {
    card: {
      ...empty,
      id: idOf(state.id) ?? idFromDir,
      idValid: COMMAND_ID.test(idOf(state.id) ?? idFromDir),
      title: str(state.title) ?? empty.title,
      status,
      previousStatus: str(state.previousStatus),
      blocked: status === "blocked",
      owner: str(owner?.value),
      prUrl: str(pr?.url),
      hasIssue: (state.source as Json | undefined)?.type === "github-issue",
      baseBranch: str(state.baseBranch),
      tasksDone: tasks.filter((t) => t.status === "done").length,
      tasksTotal: tasks.length,
      acConfirmed: Object.keys(acConfirmed).length,
      updatedAt: str(state.updatedAt),
      completionExceptions: signatures.some(
        (s) => s.cleanCompletion === false || (Array.isArray(s.exceptions) && s.exceptions.length > 0),
      ),
    },
    state,
    criteria,
  };
}

function flowsList(cwd: string): FlowCard[] {
  return flowDirs(cwd).map((d) => cardFor(cwd, d).card);
}

/** A flow is addressed by its directory name (ids are shared across packages): exact match only. */
function findDir(cwd: string, dir: string): string {
  if (!FLOW_DIR.test(dir)) throw new Error(`Invalid flow directory: ${JSON.stringify(dir)}`);
  if (!flowDirs(cwd).includes(dir)) throw new Error(`Flow ${dir} was not found in this project`);
  return dir;
}

function flowsGet(cwd: string, dirName: string): Json {
  const dir = findDir(cwd, dirName);
  const base = join(flowsRoot(cwd), dir);
  const { card, state, criteria } = cardFor(cwd, dir);
  const s = state ?? {};
  const acConfirmed = (s.acConfirmed ?? {}) as Record<string, { at?: string; note?: string }>;
  const acKinds = (s.acKinds ?? {}) as Record<string, { kind?: string }>;
  const tasks = Array.isArray(s.tasks) ? (s.tasks as Json[]) : [];
  const history = Array.isArray(s.history) ? (s.history as Json[]) : [];
  const journal = parseJournal(readOptional(join(base, "journal.md")));
  const seen = new Set(journal.map((j) => `${j.at}|${j.event}`));
  for (const h of history) {
    const at = str(h.at);
    const event = str(h.event);
    if (!at || !event || seen.has(`${at}|${event}`)) continue;
    seen.add(`${at}|${event}`);
    journal.push({ at, event, detail: str(h.detail) });
  }
  journal.sort((a, b) => b.at.localeCompare(a.at));
  return {
    card,
    criteria: criteria.map((c) => {
      const conf = acConfirmed[c.id];
      return {
        ...c,
        kind: acKinds[c.id]?.kind ?? null,
        confirmed: conf ? { at: conf.at ?? "", note: conf.note ?? null } : null,
      };
    }),
    tasks: tasks.map((t) => {
      const attempts = (t.attempts ?? {}) as { count?: number; log?: Json[] };
      const last = attempts.log?.[attempts.log.length - 1];
      return {
        id: str(t.id) ?? "?",
        title: str(t.title) ?? "",
        kind: str(t.kind) ?? "implement",
        status: str(t.status) ?? "todo",
        dependsOn: Array.isArray(t.dependsOn) ? (t.dependsOn as string[]) : [],
        attempts: attempts.count ?? attempts.log?.length ?? 0,
        lastAttempt: last ? { at: str(last.at) ?? "", outcome: str(last.outcome) ?? "", detail: str(last.detail) } : null,
        disposition: str(t.disposition),
        dispositionReason: str(t.dispositionReason),
      };
    }),
    journal,
    docs: {
      description: readOptional(join(base, "description.md")),
      plan: readOptional(join(base, "plan.md")),
      context: readOptional(join(base, "context.md")),
    },
    signatures: Array.isArray(s.signatures) ? s.signatures : [],
    completionAttempts: Array.isArray(s.completionAttempts) ? s.completionAttempts : [],
  };
}

const TASK_KINDS = new Set(["context", "implement", "test", "verify", "review", "docs"]);
const OUTCOMES = new Set(["started", "failed", "blocked"]);

function flowText(key: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  const text = value.trim();
  if (text.startsWith("-") || text.includes("\0") || Array.from(text).length > 4000) throw new Error(`Invalid ${key}`);
  return text;
}

/** The allowlist: argv is built here, never from a client string. */
function flowArgv(dir: string, action: Json): string[] {
  if (!FLOW_DIR.test(dir)) throw new Error(`Invalid flow directory: ${dir}`);
  const text = (k: string) => flowText(k, action[k]);
  const task = () => {
    const t = text("taskId");
    if (!/^T\d+$/.test(t)) throw new Error(`Not a task id: ${t}`);
    return t;
  };
  switch (action.type) {
    case "start":
      return ["flow", "start", dir];
    case "block":
      return ["flow", "block", dir, "--reason", text("reason")];
    case "unblock":
      return ["flow", "unblock", dir];
    case "taskAdd": {
      const kind = text("kind");
      if (!TASK_KINDS.has(kind)) throw new Error(`Unknown task kind: ${kind}`);
      return ["flow", "task", "add", dir, "--title", text("title"), "--kind", kind];
    }
    case "taskAttempt": {
      const outcome = text("outcome");
      if (!OUTCOMES.has(outcome)) throw new Error(`Unknown outcome: ${outcome}`);
      return ["flow", "task", "attempt", dir, task(), "--outcome", outcome, "--detail", text("detail")];
    }
    case "taskDone":
      return ["flow", "task", "done", dir, task()];
    case "freeze":
      return ["flow", "freeze", dir];
    case "next":
      return ["flow", "next", dir, "--json"];
    case "checkComplete":
      return ["flow", "check-complete", dir, "--json"];
    default:
      throw new Error(`Action not allowed: ${String(action.type)}`);
  }
}

async function runFlows(cwd: string, argv: string[]) {
  const proc = Bun.spawn([...KERYX_CMD, ...argv], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { ok: exitCode === 0, exitCode, stdout, stderr };
}

// ---- watch: poll flow.json mtimes per watched project -----------------------

const watched = new Map<string, { sig: string; sockets: Set<ServerWebSocket<Conn>> }>();

function flowsSignature(cwd: string): string {
  let sig = "";
  for (const d of flowDirs(cwd)) {
    try {
      sig += `${d}:${statSync(join(flowsRoot(cwd), d, "flow.json")).mtimeMs};`;
    } catch {
      sig += `${d}:x;`;
    }
  }
  return sig;
}

setInterval(() => {
  for (const [cwd, w] of watched) {
    if (w.sockets.size === 0) {
      watched.delete(cwd);
      continue;
    }
    const sig = flowsSignature(cwd);
    if (sig === w.sig) continue;
    w.sig = sig;
    for (const ws of w.sockets) emit(ws, "flows://changed", { cwd });
  }
}, 2000);

// ---- ACP process per connection --------------------------------------------

interface Conn {
  attachmentOwner: ChatOwner;
  proc: Subprocess<"pipe", "pipe", "pipe"> | null;
  root: string | null;
  gen: number;
  /** Resolved when acp_start sets the project root (flows requests may race ahead of it). */
  rootWaiters: Array<() => void>;
}

function emit(ws: ServerWebSocket<Conn>, event: string, payload: unknown): void {
  ws.send(JSON.stringify({ event, payload }));
}

function stopProc(conn: Conn): void {
  conn.gen++;
  conn.proc?.kill();
  conn.proc = null;
}

async function pumpLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line.trim()) onLine(line);
    }
  }
  if (buf.trim()) onLine(buf);
}

function acpStart(ws: ServerWebSocket<Conn>, cwd: string, noProfile: boolean) {
  const conn = ws.data;
  stopProc(conn);
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch (e) {
    throw new Error(`The project folder is not available (${cwd}): ${e instanceof Error ? e.message : e}`);
  }
  if (!statSync(root).isDirectory()) throw new Error(`Not a folder: ${cwd}`);
  // Settings' keryx source is the native app's concern; the bridge always runs KERYX_DEV_CMD.
  const settings = loadSettings();
  const cmd = KERYX_CMD;
  const args = ["acp", ...(noProfile ? [] : ["--profile", "shell"])];
  const proc = Bun.spawn([...cmd, ...args], { cwd: root, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const gen = conn.gen;
  conn.proc = proc;
  if (conn.root !== null && conn.root !== root) {
    const oldOwner = conn.attachmentOwner;
    conn.attachmentOwner = { closed: false };
    void chatStore.cleanupChatOwner(oldOwner).catch((error: unknown) => {
      console.error("[bridge] could not clean up drafts on project switch", error);
    });
  }
  conn.root = root;
  for (const wake of conn.rootWaiters.splice(0)) wake();
  let stderrTail = "";

  void pumpLines(proc.stdout, (line) => {
    if (conn.gen !== gen) return;
    let msg: Json | null = null;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      /* not JSON: forward as is, the client ignores it */
    }
    if (msg && msg.method === "fs/read_text_file" && msg.id !== undefined) {
      let reply: Json;
      try {
        reply = { jsonrpc: "2.0", id: msg.id, result: readTextFile(root, (msg.params ?? {}) as Json) };
      } catch (e) {
        const err = e as Error & { code?: number };
        reply = { jsonrpc: "2.0", id: msg.id, error: { code: err.code ?? -32603, message: err.message } };
      }
      proc.stdin.write(`${JSON.stringify(reply)}\n`);
      proc.stdin.flush();
      return;
    }
    emit(ws, "acp://message", line);
  });
  void pumpLines(proc.stderr, (line) => {
    process.stderr.write(`[keryx] ${line}\n`);
    stderrTail = `${stderrTail}${line}\n`.slice(-4000);
  });
  void proc.exited.then((code) => {
    if (conn.gen !== gen) return;
    conn.proc = null;
    emit(ws, "acp://exit", { code, stderrTail });
  });

  return {
    keryxPath: cmd.join(" "),
    source: settings.keryxSource,
    note: "Browser dev mode: keryx runs under dev/bridge.ts, not the Tauri core.",
    logPath: "(bridge stderr)",
    minKeryxVersion: MIN_KERYX_VERSION,
    canFallBack: false,
  };
}

// ---- the assistant chat (flow 541, T10): one `keryx acp --profile assistant` for the bridge ------------------
//
// Mirrors src-tauri/src/assistant_chat.rs: the connection that last called assistant_acp_start drives the process
// (receives its lines, may send); unanswered agent → client requests are handed to a new driver. The native app runs
// the bundled keryx; the bridge runs KERYX_DEV_CMD like every other dev session.

const connections = new Set<ServerWebSocket<Conn>>();

/** A `send_to_project` the bridge is answering (src-tauri/src/assistant_chat.rs InFlight). */
type InFlight = { gen: number; id: unknown; delivery: { target: ServerWebSocket<Conn>; id: number } | null; withdrawn: boolean };

const assistantChat = {
  proc: null as Subprocess<"pipe", "pipe", "pipe"> | null,
  gen: 0,
  owner: null as ServerWebSocket<Conn> | null,
  pending: new Map<string, string>(),
  info: null as Json | null,
  /** By JSON-RPC id key: the sends the bridge answers keryx for itself; never handed to a new driver. */
  inFlight: new Map<string, InFlight>(),
  /** Send ids answered or withdrawn lately: a replay of one runs nothing. */
  settled: [] as string[],
  /** Ids of the client's session/prompt requests keryx has not answered. */
  turns: new Set<string>(),
  attention: { pending: 0, turn: false },
};

const SEND_TO_PROJECT = "_keryx/assistant/send_to_project";
const SEND_CANCELLED = "cancelled: the send was withdrawn before the project's session took the text; nothing was sent";

function rememberSettled(key: string): void {
  if (assistantChat.settled.includes(key)) return;
  if (assistantChat.settled.length >= 256) assistantChat.settled.shift();
  assistantChat.settled.push(key);
}

/** Every connection hears the chat's approvals waiting and running turn (the rail's Assistant item). */
function assistantAttentionNow(): { pending: number; turn: boolean } {
  let pending = 0;
  for (const line of assistantChat.pending.values()) {
    try {
      if ((JSON.parse(line) as Json).method !== SEND_TO_PROJECT) pending++;
    } catch {
      /* kept lines are JSON */
    }
  }
  return { pending, turn: assistantChat.turns.size > 0 };
}

function announceAttention(): void {
  const now = assistantAttentionNow();
  if (now.pending === assistantChat.attention.pending && now.turn === assistantChat.attention.turn) return;
  assistantChat.attention = now;
  for (const c of connections) emit(c, "assistant://attention", now);
}

const NOT_ASSISTANT_OWNER = "The assistant chat is open in another view; open it here again to continue.";

function assistantWorkspace(): string {
  const home = process.env.KERYX_HOME || homedir();
  return join(home, ".keryx", "assistant");
}

/** The JSON-RPC id of `msg` as a map key, when it has one. */
function rpcKey(msg: Json): string | null {
  return msg.id === undefined || msg.id === null ? null : JSON.stringify(msg.id);
}

function trackAgentLine(msg: Json | null, line: string): void {
  if (!msg) return;
  if (typeof msg.method !== "string") {
    // An answer: the one to a session/prompt ends the turn.
    const key = rpcKey(msg);
    if (key !== null) assistantChat.turns.delete(key);
    return;
  }
  const key = rpcKey(msg);
  if (key !== null) {
    assistantChat.pending.delete(key);
    if (assistantChat.pending.size >= 256) assistantChat.pending.delete(assistantChat.pending.keys().next().value as string);
    assistantChat.pending.set(key, line);
  } else if (msg.method === "$/cancel_request") {
    const id = (msg.params as Json | undefined)?.requestId;
    if (id !== undefined) {
      assistantChat.pending.delete(JSON.stringify(id));
      withdrawSend(JSON.stringify(id));
    }
  }
}

/** keryx withdrew send `key`: a text no connection took yet is dropped and answered `cancelled`; a taken one stays. */
function withdrawSend(key: string): void {
  rememberSettled(key);
  const flight = assistantChat.inFlight.get(key);
  if (!flight) return;
  flight.withdrawn = true;
  const queued = flight.delivery;
  if (!queued) return;
  const delivery = deliveries.get(queued.target)?.find((d) => d.id === queued.id && !d.taken);
  delivery?.finish({ opened: false, reason: SEND_CANCELLED });
}

const CHAT_ENDED_TAKEN = "closed: the assistant chat ended after the project's session took the text; it is not submitted if it was not yet";

/**
 * The chat's process ended (exit, stop, relaunch): every send it asked for goes with it (assistant_chat.rs
 * withdraw_sends). An untaken text is dropped and answered `cancelled`; a taken one leaves the line, so the connection's
 * `assistant_delivery_wanted` says no and it is never submitted. The generation the caller bumps keeps the answers from
 * reaching keryx.
 */
function endAssistantSends(): void {
  for (const key of [...assistantChat.inFlight.keys()]) withdrawSend(key);
  for (const waiting of [...deliveries.values()]) {
    for (const delivery of [...waiting]) delivery.finish({ reason: CHAT_ENDED_TAKEN }, true);
  }
}

function assistantChatStart(ws: ServerWebSocket<Conn>): Json {
  const previous = assistantChat.owner;
  assistantChat.owner = ws;
  if (previous && previous !== ws) emit(previous, "assistant://detached", { owner: "another browser tab" });
  if (assistantChat.proc && assistantChat.info) {
    // The sends the bridge is answering are not handed over: the new driver would deliver them again.
    const handed = [...assistantChat.pending].filter(([key]) => !assistantChat.inFlight.has(key)).map(([, line]) => line);
    return { ...assistantChat.info, attached: true, pendingRequests: handed };
  }
  const workspace = assistantWorkspace();
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const proc = Bun.spawn([...KERYX_CMD, "acp", "--profile", "assistant"], { cwd: workspace, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  endAssistantSends();
  const gen = ++assistantChat.gen;
  assistantChat.proc = proc;
  assistantChat.pending.clear();
  assistantChat.inFlight.clear();
  assistantChat.settled = [];
  assistantChat.turns.clear();
  announceAttention();
  let stderrTail = "";
  void pumpLines(proc.stdout, (line) => {
    if (assistantChat.gen !== gen) return;
    let msg: Json | null = null;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      /* not JSON: forwarded as is */
    }
    if (msg && msg.method === "fs/read_text_file" && msg.id !== undefined) {
      let reply: Json;
      try {
        reply = { jsonrpc: "2.0", id: msg.id, result: readTextFile(realpathSync(workspace), (msg.params ?? {}) as Json) };
      } catch (e) {
        const err = e as Error & { code?: number };
        reply = { jsonrpc: "2.0", id: msg.id, error: { code: err.code ?? -32603, message: err.message } };
      }
      proc.stdin.write(`${JSON.stringify(reply)}\n`);
      proc.stdin.flush();
      return;
    }
    trackAgentLine(msg, line);
    announceAttention();
    if (assistantChat.owner) emit(assistantChat.owner, "assistant://message", line);
  });
  void pumpLines(proc.stderr, (line) => {
    process.stderr.write(`[keryx assistant] ${line}\n`);
    stderrTail = `${stderrTail}${line}\n`.slice(-4000);
  });
  void proc.exited.then((code) => {
    if (assistantChat.gen !== gen) return;
    endAssistantSends();
    assistantChat.gen++;
    assistantChat.proc = null;
    assistantChat.pending.clear();
    assistantChat.turns.clear();
    announceAttention();
    if (assistantChat.owner) emit(assistantChat.owner, "assistant://exit", { code, stderrTail });
  });
  assistantChat.info = {
    keryxPath: KERYX_CMD.join(" "),
    source: "bundled",
    note: "Browser dev mode: the assistant chat runs KERYX_DEV_CMD, not the bundled keryx.",
    logPath: "(bridge stderr)",
    minKeryxVersion: MIN_KERYX_VERSION,
    canFallBack: false,
  };
  return { ...assistantChat.info, attached: false, pendingRequests: [] };
}

function assistantChatSend(ws: ServerWebSocket<Conn>, message: string): null {
  if (assistantChat.owner !== ws) throw new Error(NOT_ASSISTANT_OWNER);
  const proc = assistantChat.proc;
  if (!proc) throw new Error("The assistant chat is not running.");
  proc.stdin.write(`${message}\n`);
  proc.stdin.flush();
  try {
    const msg = JSON.parse(message) as Json;
    const key = rpcKey(msg);
    if (typeof msg.method !== "string" && key !== null) assistantChat.pending.delete(key);
    if (msg.method === "session/prompt" && key !== null) assistantChat.turns.add(key);
  } catch {
    /* not JSON: nothing to track */
  }
  announceAttention();
  return null;
}

function assistantChatStop(ws: ServerWebSocket<Conn>): null {
  if (assistantChat.owner && assistantChat.owner !== ws) throw new Error(NOT_ASSISTANT_OWNER);
  endAssistantSends();
  assistantChat.gen++;
  assistantChat.proc?.kill();
  assistantChat.proc = null;
  assistantChat.pending.clear();
  assistantChat.turns.clear();
  announceAttention();
  return null;
}

// ---- assistant send_to_project: deliveries to the connection showing the project -------------------------------

const DELIVERY_TIMEOUT_MS = 45_000;
/** How much longer a send waits for the report once the connection took the text (it may be out). */
const TAKEN_REPORT_TIMEOUT_MS = 120_000;
const MAX_DELIVERIES_PER_VIEW = 16;
let nextDelivery = 0;
/** `taken`: the connection took it, so it is never dropped as "nothing was sent". `unknown` answers keryx with an error. */
type Delivery = { id: number; text: string; newSession: boolean; taken: boolean; finish: (answer: Json, unknown?: boolean) => void };
type SendAnswer = { result: Json } | { unknown: string };
/** By target connection: the texts waiting for it, oldest first (src-tauri/src/assistant_chat.rs ChatInner). */
const deliveries = new Map<ServerWebSocket<Conn>, Delivery[]>();

function leaveLine(target: ServerWebSocket<Conn>, id: number): void {
  const waiting = (deliveries.get(target) ?? []).filter((d) => d.id !== id);
  if (waiting.length) deliveries.set(target, waiting);
  else deliveries.delete(target);
}

/**
 * The driver hands send `requestId` to the bridge, which runs it once and answers keryx itself (assistant_chat.rs
 * assistant_send_to_project). True when this call ran it; false for a replay of a send answered or being answered.
 */
async function assistantSendToProject(ws: ServerWebSocket<Conn>, args: Json): Promise<boolean> {
  if (assistantChat.owner !== ws) throw new Error(NOT_ASSISTANT_OWNER);
  const requestId = args.requestId;
  const key = JSON.stringify(requestId ?? null);
  if (assistantChat.inFlight.has(key) || assistantChat.settled.includes(key)) return false;
  const gen = assistantChat.gen;
  const flight: InFlight = { gen, id: requestId, delivery: null, withdrawn: false };
  assistantChat.inFlight.set(key, flight);
  const answer = await sendClaimed(flight, args);
  if (assistantChat.gen !== gen || assistantChat.inFlight.get(key) !== flight) return true;
  assistantChat.inFlight.delete(key);
  rememberSettled(key);
  assistantChat.pending.delete(key);
  const frame = "result" in answer
    ? { jsonrpc: "2.0", id: requestId, result: answer.result }
    : { jsonrpc: "2.0", id: requestId, error: { code: -32000, message: answer.unknown } };
  assistantChat.proc?.stdin.write(`${JSON.stringify(frame)}\n`);
  assistantChat.proc?.stdin.flush();
  return true;
}

async function sendClaimed(flight: InFlight, args: Json): Promise<SendAnswer> {
  const refused = (reason: string): SendAnswer => ({ result: { opened: false, reason } });
  const project = typeof args.project === "string" ? args.project : "";
  const text = typeof args.text === "string" ? args.text : "";
  if (!isAbsolute(project)) return refused("invalid: the project must be an absolute path");
  if (!text.trim()) return refused("invalid: the text is empty");
  let real: string;
  try {
    real = realpathSync(project);
    if (!statSync(real).isDirectory()) throw new Error("not a folder");
  } catch {
    return refused(`path-missing: ${project} is not a folder on this machine`);
  }
  // The driver's own connection already shows the project: it is the target (no second view of it).
  const target = [...connections].find((c) => c.data.root === real);
  if (!target) {
    return refused(`open-failed: browser dev mode cannot open project windows; open ${project} in another tab and ask again`);
  }
  if (flight.withdrawn) return refused(SEND_CANCELLED);
  const waiting = deliveries.get(target) ?? [];
  if (waiting.length >= MAX_DELIVERIES_PER_VIEW) {
    return refused(`queue-full: ${MAX_DELIVERIES_PER_VIEW} texts already wait for this project; nothing was sent`);
  }
  const id = ++nextDelivery;
  flight.delivery = { target, id };
  const answer = new Promise<SendAnswer>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const delivery: Delivery = {
      id, text, newSession: args.newSession === true, taken: false,
      finish: (result, unknown) => {
        clearTimeout(timer);
        leaveLine(target, id);
        resolve(unknown ? { unknown: String(result.reason) } : { result });
      },
    };
    timer = setTimeout(() => {
      // A text the connection took may be out: wait for its report, and never say nothing was sent.
      if (!delivery.taken) {
        delivery.finish({ opened: false, reason: `timeout: the project's session did not take the text within ${DELIVERY_TIMEOUT_MS / 1000} s; nothing was sent` });
        return;
      }
      timer = setTimeout(() => delivery.finish({ reason: `timeout: the project's session took the text but did not say within ${(DELIVERY_TIMEOUT_MS + TAKEN_REPORT_TIMEOUT_MS) / 1000} s whether it was sent` }, true),
        TAKEN_REPORT_TIMEOUT_MS);
    }, DELIVERY_TIMEOUT_MS);
    deliveries.set(target, [...waiting, delivery]);
  });
  emit(target, "assistant://delivery", null);
  return answer;
}

function assistantDeliveryResult(ws: ServerWebSocket<Conn>, args: Json): boolean {
  const delivery = deliveries.get(ws)?.[0];
  if (!delivery || delivery.id !== args.id) return false;
  const sessionId = typeof args.sessionId === "string" && args.sessionId ? args.sessionId : null;
  const error = typeof args.error === "string" && args.error ? args.error : null;
  // `queued`: the session was running a turn and the text waits in its queue (`paused`: until the operator resumes it).
  // The answer is final.
  const queued = args.queued === true;
  delivery.finish(sessionId && !error ? { opened: true, sessionId, ...(queued ? { queued: true } : {}), ...(queued && args.paused === true ? { paused: true } : {}) }
    : { opened: false, reason: error ?? "not-ready: the project's session gave no answer; nothing was sent" });
  return true;
}

// ---- Settings → Assistant: the same fixed argv table as src-tauri/src/assistant.rs (settings_call) ------------

function settingsWord(what: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} is empty.`);
  if (value.startsWith("--")) throw new Error(`${what} cannot start with "--".`);
  // eslint-disable-next-line no-control-regex
  if (value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${what} is too long or contains control characters.`);
  return value;
}

function settingsUsers(ids: unknown): string {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("List at least one Telegram user id.");
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Every Telegram user id must be a positive whole number.");
  return ids.join(",");
}

/** The user ids a write expects to find stored: "" (not set) or positive whole numbers joined by ",". */
function settingsExpectedUsers(ids: unknown): string {
  if (!Array.isArray(ids)) throw new Error("The expected Telegram user ids are missing.");
  return ids.length === 0 ? "" : settingsUsers(ids);
}

function assistantSettingsCall(action: Json): { argv: string[]; stdin?: string; secret?: string } {
  switch (action.type) {
    case "start": return { argv: ["assistant", "start"] };
    case "stop": return { argv: ["assistant", "stop"] };
    case "configSet": {
      const key = settingsWord("The setting name", action.key);
      // chat.provider and chat.model accept an empty value: "not chosen" (review r1 F-064).
      const value = key.startsWith("chat.") && action.value === "" ? "" : settingsWord("The value", action.value);
      // The value the tab read (review r1 F-011): keryx refuses a value changed since. The `=` spelling keeps "" one argument.
      const expected = action.expected === undefined || action.expected === null ? []
        : [`--expected=${key.startsWith("chat.") && action.expected === "" ? "" : settingsWord("The expected value", action.expected)}`];
      return { argv: ["assistant", "config", "set", key, value, ...expected] };
    }
    case "configSetChatModel": {
      // An empty name is "not chosen"; the `=` spelling keeps an empty expected name one argument the CLI reads as "".
      const name = (what: string, value: unknown) => (value === "" ? "" : settingsWord(what, value));
      return {
        argv: [
          "assistant", "config", "set-chat-model",
          name("The chat provider", action.provider), name("The chat model", action.model),
          `--expected-provider=${name("The expected chat provider", action.expectedProvider)}`,
          `--expected-model=${name("The expected chat model", action.expectedModel)}`,
        ],
      };
    }
    case "configShow": return { argv: ["assistant", "config", "show", "--json"] };
    case "telegramSetToken": {
      const token = typeof action.token === "string" ? action.token.trim() : "";
      if (!token) throw new Error("The bot token is empty.");
      // eslint-disable-next-line no-control-regex
      if (token.length > 512 || /[\u0000-\u001f\u007f]/.test(token)) throw new Error("The bot token is too long or contains control characters.");
      return { argv: ["assistant", "telegram", "set-token"], stdin: token, secret: token };
    }
    // The Telegram writes carry what the tab read (review r1 F-011); null, [] and "" are "not set".
    case "telegramSetChat": {
      const chatOk = (id: unknown) => Number.isSafeInteger(id) && id !== 0;
      // A null (or, as serde reads it, a missing) expected chat id is "not set".
      const expectedChat = action.expectedChatId ?? null;
      if (!chatOk(action.chatId) || !(expectedChat === null || chatOk(expectedChat))) {
        throw new Error("The chat id must be a non-zero whole number.");
      }
      return {
        argv: [
          "assistant", "telegram", "set-chat", String(action.chatId), settingsUsers(action.userIds),
          `--expected-chat=${expectedChat === null ? "" : String(expectedChat)}`,
          `--expected-users=${settingsExpectedUsers(action.expectedUserIds)}`,
        ],
      };
    }
    case "telegramSetUsers":
      return { argv: ["assistant", "telegram", "set-users", settingsUsers(action.userIds), `--expected-users=${settingsExpectedUsers(action.expectedUserIds)}`] };
    case "telegramSetTopic": {
      const expected = action.expectedTopic === "" ? "" : settingsWord("The expected topic name", action.expectedTopic);
      return { argv: ["assistant", "telegram", "set-topic", settingsWord("The topic name", action.name), `--expected-topic=${expected}`] };
    }
    case "rightsShow": return { argv: ["assistant", "rights", "show", "--json"] };
    case "rightsSet": {
      const rights = typeof action.rights === "string" ? action.rights : "";
      if (!rights.trim()) throw new Error("The rights document is empty.");
      if (rightsTooLarge(rights)) throw new Error(`The rights document is larger than ${MAX_RIGHTS_BYTES / 1024} KiB.`);
      // The revision the tab read (review r1 F-011): keryx refuses a file at another revision and writes nothing.
      const expected = action.expectedRevision;
      if (expected !== undefined && expected !== null && !(typeof expected === "number" && Number.isSafeInteger(expected) && expected >= 0)) {
        throw new Error("The expected rights revision must be a whole number of 0 or more.");
      }
      const revisionFlag = typeof expected === "number" ? [`--expected-revision=${expected}`] : [];
      return { argv: ["assistant", "rights", "set", ...revisionFlag], stdin: rights };
    }
    default:
      throw new Error(`Assistant action not allowed: ${String(action.type)}`);
  }
}

/** The secret, and anything shaped like a Telegram bot token, never leave the bridge. */
function redactAssistantOutput(text: string, secret?: string): string {
  const withoutSecret = secret && secret.length >= 4 ? text.split(secret).join("[redacted]") : text;
  return withoutSecret.replace(/(?<![A-Za-z0-9_-])\d{5,}:[A-Za-z0-9_-]{30,}/g, "[redacted]");
}

async function assistantSettings(action: Json): Promise<Json> {
  const call = assistantSettingsCall(action);
  const signal = AbortSignal.timeout(30_000);
  const proc = Bun.spawn([...KERYX_CMD, ...call.argv], {
    cwd: REPO_ROOT,
    stdin: call.stdin === undefined ? "ignore" : new TextEncoder().encode(call.stdin),
    stdout: "pipe", stderr: "pipe", signal,
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (signal.aborted) throw new Error(`\`keryx ${call.argv.slice(0, 3).join(" ")}\` did not finish within 30 s and was stopped.`);
  const kept = settingsOutput(call.argv.slice(0, 3).join(" "), stdout, stderr);
  return {
    ok: exitCode === 0,
    exitCode,
    stdout: redactAssistantOutput(kept.stdout, call.secret),
    stderr: redactAssistantOutput(kept.stderr, call.secret),
  };
}

// ---- temporary chat images ---------------------------------------------------

const chatStore = createChatAttachmentStore({
  onRoot(dir) { process.once("exit", () => rmSync(dir, { recursive: true, force: true })); },
});

const execGitFile = promisify(execFile);
const MAX_GIT_REPOSITORY_CHILDREN = 4;
let gitRepositoryChildren = 0;

async function gitRepository(cwd: string): Promise<string | null> {
  if (gitRepositoryChildren >= MAX_GIT_REPOSITORY_CHILDREN) throw new Error("busy: too many repository lookups; try again");
  gitRepositoryChildren++;
  try {
    const { stdout } = await execGitFile("git", ["config", "--local", "--get", "remote.origin.url"], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 16 * 1024,
      killSignal: "SIGKILL",
    });
    return githubRepositoryFromOrigin(stdout);
  } catch {
    // Match native behavior when git is missing, times out, or has no usable origin.
    return null;
  } finally {
    gitRepositoryChildren--;
  }
}

// ---- dispatch ----------------------------------------------------------------

/**
 * flows_* may only touch the project this connection started (acp_start). The view requests flows
 * in parallel with starting keryx, so wait briefly for the root before refusing.
 */
async function projectCwd(conn: Conn, cwd: string): Promise<string> {
  if (!conn.root) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      conn.rootWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  let real: string;
  try {
    real = await realpath(cwd);
  } catch {
    throw new Error(`The project folder is not available (${cwd})`);
  }
  if (!conn.root || real !== conn.root) throw new Error("flows are only available for the project this window started");
  return conn.root;
}

let reviewReaders = 0;
async function runReviewCli(root: string, argv: string[], readOnly: boolean): Promise<unknown> {
  if (readOnly && reviewReaders >= 8) throw new Error("unavailable: Too many Review reads are running. Retry shortly.");
  if (readOnly) reviewReaders++;
  let stdout: string;
  try {
    const desktopAction = argv[0] === "review" && argv[1] === "desk-run" && ["start", "continue", "decide"].includes(argv[2] ?? "");
    ({ stdout } = await runFile(KERYX_CMD[0]!, [...KERYX_CMD.slice(1), ...argv], { cwd: root, timeout: 150_000, maxBuffer: 32 * 1024 * 1024,
      ...(desktopAction && { env: { ...process.env, KERYX_DESKTOP_REVIEW_ACTION: "1" } }) }));
  } catch (error) {
    const reason = (error as { stderr?: string }).stderr?.trim();
    throw new Error(reason || "unavailable: Could not run the Review reader");
  } finally {
    if (readOnly) reviewReaders--;
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error("unavailable: The selected Keryx CLI did not return a valid Review response.");
  }
}

let reviewTerminalBusy = false;

async function submitReviewInTerminal(root: string, argv: string[]): Promise<unknown> {
  if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) {
    throw new Error("permission: Run the browser dev bridge in an interactive terminal to confirm GitHub publication.");
  }
  if (reviewTerminalBusy) throw new Error("unavailable: Complete the pending review confirmation in the dev terminal.");
  reviewTerminalBusy = true;
  try {
    const child = Bun.spawn([...KERYX_CMD, ...argv], {
      cwd: root, stdin: "inherit", stdout: "pipe", stderr: "inherit",
      signal: AbortSignal.timeout(150_000),
    });
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (exitCode !== 0) throw new Error("See the dev terminal for the Review publication result.");
    return JSON.parse(stdout);
  } finally {
    reviewTerminalBusy = false;
  }
}

async function runReviewPublication(root: string, target: unknown, request: unknown): Promise<unknown> {
  const raw = JSON.stringify(request);
  if (raw === undefined) throw new Error("configuration: Missing Review publication request.");
  const { kind } = parsePublicationRequest(raw);
  const dir = await mkdtemp(join(tmpdir(), "keryx-review-"));
  try {
    const file = join(dir, "request.json");
    const argv = publicationArgs(target, file);
    await writeFile(file, raw, { flag: "wx", mode: 0o600 });
    return kind === "submit"
      ? await submitReviewInTerminal(root, argv)
      : await runReviewCli(root, argv, kind === "preview");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function handle(ws: ServerWebSocket<Conn>, cmd: string, args: Json): Promise<unknown> {
  const cwd = typeof args.cwd === "string" ? args.cwd : "";
  switch (cmd) {
    case "ssh_list_folders":
      throw new Error("Open Keryx Desktop to browse folders over SSH.");
    case "acp_start":
      if (args.sshHost !== undefined) throw new Error("Open Keryx Desktop to connect to an SSH project.");
      return acpStart(ws, cwd, args.noProfile === true);
    case "acp_send": {
      const proc = ws.data.proc;
      if (!proc) throw new Error("keryx is not running in this window");
      proc.stdin.write(`${String(args.message)}\n`);
      proc.stdin.flush();
      return null;
    }
    case "acp_stop":
      stopProc(ws.data);
      return null;
    case "save_chat_file":
      if (!ws.data.root) throw new Error("Open a project before attaching files.");
      return chatStore.saveChatFile(ws.data.attachmentOwner, args);
    case "save_chat_image":
      if (!ws.data.root) throw new Error("Open a project before pasting images.");
      return chatStore.saveChatImage(ws.data.attachmentOwner, args);
    case "discard_chat_attachment":
      return chatStore.discardChatAttachment(ws.data.attachmentOwner, args.path);
    case "commit_chat_attachments":
      return chatStore.commitChatAttachments(ws.data.attachmentOwner, args.paths, ws.data.root);
    case "local_image": {
      return chatStore.localImage(ws.data.attachmentOwner, ws.data.root, args.path);
    }
    case "assistant_status":
      return assistantRead("status");
    case "assistant_settings":
      return assistantSettings((args.action ?? {}) as Json);
    case "assistant_acp_start":
      return assistantChatStart(ws);
    case "assistant_acp_send":
      return assistantChatSend(ws, String(args.message));
    case "assistant_acp_stop":
      return assistantChatStop(ws);
    case "assistant_send_to_project":
      return assistantSendToProject(ws, args);
    case "assistant_take_delivery": {
      // Taking claims it: one at a time, and a taken text is not handed out again.
      const delivery = deliveries.get(ws)?.[0];
      if (!delivery || delivery.taken) return null;
      delivery.taken = true;
      return { id: delivery.id, text: delivery.text, newSession: delivery.newSession };
    }
    case "assistant_delivery_wanted":
      // A text this connection took is wanted while it waits for its report; gone once the chat that sent it ended.
      return (deliveries.get(ws) ?? []).some((d) => d.id === args.id);
    case "assistant_delivery_result":
      return assistantDeliveryResult(ws, args);
    case "assistant_attention":
      return assistantAttentionNow();
    case "settings_get":
      return loadSettings();
    case "settings_set": {
      const next = args.settings as Settings;
      if (next.keryxSource === "custom") {
        const raw = next.customPath?.trim();
        if (!raw) throw new Error("Choose a keryx executable.");
        const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
        if (!Bun.which(path) || !isAbsolute(path) || !(await Bun.file(path).stat()).isFile()) {
          throw new Error("The custom keryx path is not an executable file.");
        }
      }
      return saveSettings({ ...next, recentProjects: loadSettings().recentProjects });
    }
    case "settings_add_recent": {
      const s = loadSettings();
      const project = String(args.project);
      return saveSettings({ ...s, recentProjects: [project, ...s.recentProjects.filter((p) => p !== project)].slice(0, 10) });
    }
    case "version_check": {
      const found = String(args.found);
      return { ok: semverAtLeast(found, MIN_KERYX_VERSION), found, required: MIN_KERYX_VERSION };
    }
    case "app_update_check":
      return null;
    case "app_update_run":
      throw new Error("Browser dev mode runs no Keryx.app; use `keryx app update` in a terminal.");
    case "github_accounts": {
      const { action, login, skip = false } = args;
      if (action === "list" && args.cwd === undefined && login === undefined && skip === false) {
        return runReviewCli(homedir(), ["review", "accounts", "list", "--json"], true);
      }
      if (action === "project" && cwd && login === undefined && skip === false) {
        return runReviewCli(await projectCwd(ws.data, cwd), ["review", "accounts", "project", "--json"], true);
      }
      if (action === "bind" && cwd) {
        const argv = ["review", "accounts", "bind", "--json"];
        if (skip === true && login === undefined) argv.push("--skip");
        else if (skip === false && typeof login === "string" && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(login)) argv.push("--login", login);
        else throw new Error("configuration: Invalid GitHub account request.");
        return runReviewCli(await projectCwd(ws.data, cwd), argv, false);
      }
      throw new Error("configuration: Invalid GitHub account request.");
    }
    case "linked_projects": {
      // The same scoped argv as the Rust command (`linked_projects_args`).
      const { action, target, name } = args;
      const plain = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.startsWith("-") && !/[\u0000-\u001f\u007f]/.test(value);
      if (!cwd) throw new Error("configuration: Open a project to change its linked projects.");
      const argv = ["ref", String(action)];
      if (action === "list" && target === undefined && name === undefined) {
        // nothing to add
      } else if (action === "add" && plain(target) && (name === undefined || (typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)))) {
        argv.push(target, ...(typeof name === "string" ? ["--name", name] : []));
      } else if (action === "remove" && plain(target) && name === undefined) {
        argv.push(target);
      } else throw new Error("configuration: Invalid linked project request.");
      argv.push("--json");
      return runReviewCli(await projectCwd(ws.data, cwd), argv, action === "list");
    }
    case "github_login":
      throw new Error("In browser dev mode, run `gh auth login --hostname github.com --web` in a terminal, then refresh accounts.");
    case "metaproject_request": {
      const payload = JSON.stringify(args.request);
      if (!payload || new TextEncoder().encode(payload).length > 16 * 1024) throw new Error("configuration: Invalid Metaproject request.");
      try {
        const parsed = parseExplorerRequest(args.request);
        if (!("version" in parsed) && "id" in parsed && !parsed.id) throw new Error("Empty node ID.");
      } catch {
        throw new Error("configuration: Invalid Metaproject request.");
      }
      return runReviewCli(await projectCwd(ws.data, cwd), ["metaproject-explorer", "--request", payload], true);
    }
    case "issues_request": {
      const {action, login, request} = args;
      if (typeof action !== "string" || !["origin","viewer","list","detail","comments","project","move","workspace","open-session","prepare-flow"].includes(action)
        || typeof login !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(login)
        || !request || typeof request !== "object" || Array.isArray(request) || JSON.stringify(request).length > 32768) {
        throw new Error("Invalid Issues request.");
      }
      return runReviewCli(await projectCwd(ws.data, cwd), ["issues", action, "--login", login, "--request", JSON.stringify(request), "--json"],
        !["move","open-session","prepare-flow"].includes(action));
    }
    case "review_board": {
      const root = await projectCwd(ws.data, cwd);
      const argv = reviewBoardArgs(args);
      return runReviewCli(root, argv, true);
    }
    case "review_rules": {
      const root = await projectCwd(ws.data, cwd);
      return runReviewCli(root, reviewRuleArgs(args.target, args.action), (args.action as Json)?.kind === "status");
    }
    case "review_watcher": {
      const root = await projectCwd(ws.data, cwd);
      return runReviewCli(root, reviewWatcherArgs(args.target, args.action), (args.action as Json)?.kind === "status");
    }
    case "review_run": {
      const root = await projectCwd(ws.data, cwd);
      const argv = reviewRunArgs(args.target, args.action);
      return runReviewCli(root, argv, argv[2] === "status" || argv[2] === "readiness");
    }
    case "review_publish": {
      const root = await projectCwd(ws.data, cwd);
      return runReviewPublication(root, args.target, args.request);
    }
    case "flows_create":
      return runFlows(await projectCwd(ws.data, cwd), ["flow", "init", "--title", flowText("title", args.title)]);
    case "flows_list":
      return flowsList(await projectCwd(ws.data, cwd));
    case "flows_get":
      return flowsGet(await projectCwd(ws.data, cwd), String(args.dir));
    case "flows_action": {
      const root = await projectCwd(ws.data, cwd);
      return runFlows(root, flowArgv(findDir(root, String(args.dir)), (args.action ?? {}) as Json));
    }
    case "flows_watch": {
      const root = await projectCwd(ws.data, cwd);
      const w = watched.get(root) ?? { sig: flowsSignature(root), sockets: new Set() };
      w.sockets.add(ws);
      watched.set(root, w);
      return null;
    }
    case "git_repository":
      return gitRepository(await projectCwd(ws.data, cwd));
    case "git_info":
      return readGitInfo(await projectCwd(ws.data, cwd));
    case "pr_info": {
      // Same summary as src-tauri/src/pullrequest.rs, for the browser dev mode.
      return prInfo(await projectCwd(ws.data, cwd));
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

const GH_ENV = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
const THREADS_QUERY =
  "query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){reviewThreads(first:100){nodes{isResolved}}}}}";

function gh(args: string[], dir: string, timeout: number): string | null {
  try {
    const r = Bun.spawnSync(["gh", ...args], { cwd: dir, env: GH_ENV, timeout, stdin: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  } catch {
    return null; // no gh on PATH
  }
}

// biome-ignore lint/suspicious/noExplicitAny: gh's JSON is read field by field below
type Gh = Record<string, any>;

function prInfo(dir: string): Json | null {
  const text = gh(["pr", "view", "--json", "number,url,state,isDraft,reviewDecision,statusCheckRollup"], dir, 8000);
  if (!text) return null;
  let v: Gh;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (v.state !== "OPEN") return null;
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const c of (v.statusCheckRollup ?? []) as Gh[]) {
    if (c.status !== undefined) {
      if (c.status !== "COMPLETED") pending++;
      else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion)) passed++;
      else failed++;
    } else if (c.state === "SUCCESS") passed++;
    else if (c.state === "PENDING" || c.state === "EXPECTED") pending++;
    else failed++;
  }
  let unresolvedThreads = 0;
  const m = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\//.exec(v.url);
  if (m) {
    const t = gh(["api", "graphql", "-f", `query=${THREADS_QUERY}`, "-f", `o=${m[1]}`, "-f", `n=${m[2]}`, "-F", `num=${v.number}`], dir, 8000);
    try {
      const nodes = (JSON.parse(t ?? "{}").data?.repository?.pullRequest?.reviewThreads?.nodes ?? []) as Gh[];
      unresolvedThreads = nodes.filter((n) => n.isResolved === false).length;
    } catch {
      /* no thread count */
    }
  }
  return {
    number: v.number,
    url: v.url,
    isDraft: !!v.isDraft,
    reviewDecision: v.reviewDecision ?? "",
    ci: failed ? "failed" : pending ? "pending" : passed ? "passed" : "none",
    checksPassed: passed,
    checksFailed: failed,
    checksPending: pending,
    unresolvedThreads,
  };
}

Bun.serve<Conn>({
  hostname: "127.0.0.1",
  port: PORT,
  fetch(req, server) {
    // Only the Vite dev origin may drive keryx through this bridge.
    const origin = req.headers.get("origin") ?? "";
    if (!/^http:\/\/(localhost|127\.0\.0\.1):1420$/.test(origin)) {
      return new Response("forbidden origin", { status: 403 });
    }
    if (server.upgrade(req, { data: { proc: null, root: null, gen: 0, rootWaiters: [], attachmentOwner: { closed: false } } })) return undefined;
    return new Response("keryx desktop dev bridge", { status: 426 });
  },
  websocket: {
    // 5 MiB attachment as base64 (~6.7 MiB) plus JSON overhead fits comfortably.
    maxPayloadLength: 12 * 1024 * 1024,
    open(ws) {
      connections.add(ws);
    },
    async message(ws, raw) {
      let msg: { id?: number; cmd?: string; args?: Json };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      const id = msg.id ?? 0;
      try {
        const result = await handle(ws, String(msg.cmd), msg.args ?? {});
        ws.send(JSON.stringify({ id, ok: true, result: result ?? null }));
      } catch (e) {
        ws.send(JSON.stringify({ id, ok: false, error: e instanceof Error ? e.message : String(e) }));
      }
    },
    close(ws) {
      void chatStore.cleanupChatOwner(ws.data.attachmentOwner).catch((error) => {
        console.error("[bridge] chat attachment cleanup failed", error);
      });
      stopProc(ws.data);
      for (const w of watched.values()) w.sockets.delete(ws);
      connections.delete(ws);
      // The assistant chat keeps running; this tab only stops driving it, and a text waiting for it fails.
      if (assistantChat.owner === ws) assistantChat.owner = null;
      for (const delivery of deliveries.get(ws) ?? []) {
        if (delivery.taken) delivery.finish({ reason: "closed: the project was closed after its session took the text; whether it was sent is unknown" }, true);
        else delivery.finish({ opened: false, reason: "closed: the project was closed before its session took the text; nothing was sent" });
      }
    },
  },
});

// These signals skip the "exit" event by default; exiting explicitly runs the chat image root cleanup.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
  process.on(signal, () => process.exit(code));
}

console.log(`[bridge] keryx desktop dev bridge on ws://127.0.0.1:${PORT}`);
console.log(`[bridge] keryx command: ${KERYX_CMD.join(" ")}`);
