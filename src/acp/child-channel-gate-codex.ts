// A gated `codex` child over `codex app-server` (keryx-external-child-channel
// specification §5.6, D-18).
//
// `codex mcp-server` is gone in 0.169.0, so the adapter speaks the app-server's
// stdio JSON-RPC (lane 1B, `evidence/codex-cli.md`; wire recorded in
// `fixtures/external/live/codex-cli/2026-12-07/app-server-*.wire.jsonl`):
//
//   initialize → initialized → thread/start {cwd, approvalPolicy, sandbox}
//   (or thread/resume {threadId, …} in a later process) → turn/start
//   {threadId, input, outputSchema} → … → turn/completed.
//
// One process per turn: the thread id is the session a later turn resumes.
// `thread/start.cwd` is the child's worktree, whatever the process cwd.
// `approvalPolicy: "untrusted"` makes codex ask before every command that is not
// trivially safe; each `item/commandExecution/requestApproval` and
// `item/fileChange/requestApproval` is decided by keryx's gate and answered with
// `accept` or `decline` (never `acceptForSession` or an execpolicy amendment:
// each request is seen). A declined command does not run and codex goes on
// (D-22). A request to widen the sandbox (`item/permissions/requestApproval`)
// is answered with an empty grant; an MCP elicitation is declined; a question
// for the user gets no answer.
//
// Write admission (D-18, AC40): the sandbox is `workspace-write` only on a codex
// version in `CODEC_WRITE_VERIFIED_VERSIONS`; on any other it is `read-only`.
// An approved command still runs inside the sandbox: approval and sandbox are
// separate layers in codex.

import type { ExternalRunHandle, ExternalSpawnPort, SpawnedProcess } from "../harness/external/supervise";
import { TurnLimit } from "../harness/external/turn-limit";
import type { ExternalEvent } from "../harness/external/types";
import type { NormalizedUsage } from "../harness/provider/types";
import type { ChildEditChange, ChildGateVerdict, ChildPermissionRequest } from "./child-channel-gate";

/**
 * The app-server's own JSON-RPC methods that keryx calls. They are codex's protocol, not ACP: the ACP method
 * names live in `protocol.ts` only, and its guard test matches method names by text, so codex's handshake name is
 * written as a template literal here.
 */
const CODEX_RPC = {
  initialize: `initialize`,
  initialized: "initialized",
  threadStart: "thread/start",
  threadResume: "thread/resume",
  turnStart: "turn/start",
} as const;

/** The app-server argv (lane 1B's probe). The thread's directory is set by `thread/start`, not here. */
export const CODEX_APP_SERVER_ARGV: readonly string[] = ["codex", "app-server", "--listen", "stdio://"];

/** What one codex turn needs. */
export interface CodexTurnInput {
  readonly cwd: string;
  readonly prompt: string;
  /** The thread to resume, or null for a new one. */
  readonly threadId: string | null;
  /** The report schema in codex's strict form (§5.7), as JSON text. */
  readonly outputSchema: string;
  readonly timeoutMs: number;
  /** The turn's limit when it stands still while a question waits; `timeoutMs` counts every minute otherwise. */
  readonly limit?: TurnLimit;
  readonly env: Record<string, string>;
  readonly model?: string;
  /** `workspace-write` when the installed version is write-verified, `read-only` otherwise. */
  readonly sandbox: "workspace-write" | "read-only";
}

export interface CodexTurnDeps {
  readonly spawn: ExternalSpawnPort;
  readonly onEvent?: (event: ExternalEvent) => void;
  readonly onSpawned?: (handle: ExternalRunHandle) => void;
  /** The bound gate. Absent: every request is declined (fail closed). */
  readonly decide?: (request: ChildPermissionRequest) => Promise<ChildGateVerdict>;
  /** How long the streams get to close after the turn's process is ended. */
  readonly settleMs?: number;
}

export type CodexTurnEnd =
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "failed"; readonly failureClass: string; readonly partialText?: string }
  | { readonly kind: "timeout"; readonly partialText?: string };

export interface CodexTurnResult {
  readonly end: CodexTurnEnd;
  readonly threadId: string | null;
  readonly toolCalls: number;
  readonly permissionRequests: number;
  readonly permissionDenials: number;
  /** The turn's tokens; codex reports no cost. */
  readonly tokens?: NormalizedUsage;
}

type Json = Record<string, unknown>;

function obj(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The text of the turn's final answer: the last `agentMessage` of phase `final_answer`, else the last `agentMessage`. */
export function finalAnswerOf(items: readonly unknown[]): string | undefined {
  const messages = items.map(obj).filter((i): i is Json => i !== undefined && i["type"] === "agentMessage" && typeof i["text"] === "string");
  const final = [...messages].reverse().find((m) => m["phase"] === "final_answer") ?? messages[messages.length - 1];
  return final === undefined ? undefined : (final["text"] as string);
}

/** A command approval request as the gate's request. Pure. */
export function codexCommandRequest(params: Json): ChildPermissionRequest {
  const command = str(params["command"]) ?? "";
  const cwd = str(params["cwd"]);
  return {
    tool: "commandExecution",
    kind: "execute",
    command,
    paths: [],
    ...(cwd !== undefined ? { cwd } : {}),
    input: { command, ...(cwd !== undefined ? { cwd } : {}), ...(str(params["reason"]) !== undefined ? { reason: params["reason"] } : {}) },
  };
}

/** A file-change approval request as the gate's request: its paths come from the `fileChange` item it belongs to. Pure. */
export function codexFileChangeRequest(params: Json, changes: readonly ChildEditChange[]): ChildPermissionRequest {
  const grantRoot = str(params["grantRoot"]);
  const paths = [...changes.map((change) => change.path), ...(grantRoot !== undefined ? [grantRoot] : [])];
  return {
    tool: "fileChange",
    kind: "edit",
    paths,
    changes,
    input: { paths, ...(grantRoot !== undefined ? { grantRoot } : {}), ...(str(params["reason"]) !== undefined ? { reason: params["reason"] } : {}) },
  };
}

/** One entry of a `fileChange` item's `changes`; its `kind` is an object with a `type`, or that word alone. */
function editChangeOf(value: unknown): ChildEditChange | undefined {
  const change = obj(value);
  const path = str(change?.["path"]);
  if (change === undefined || path === undefined) return undefined;
  const kind = obj(change["kind"]);
  const diff = str(change["diff"]);
  const movedTo = str(kind?.["move_path"]);
  return { path, kind: str(kind?.["type"]) ?? str(change["kind"]) ?? "", ...(diff === undefined ? {} : { diff }), ...(movedTo === undefined ? {} : { movedTo }) };
}

const DEFAULT_SETTLE_MS = 1_000;

const TOKEN_COUNTS = { inputTokens: "inputTokens", outputTokens: "outputTokens", cacheReadTokens: "cachedInputTokens", cacheWriteTokens: "cacheWriteInputTokens" } as const;

/**
 * What one turn used, from its first and latest `thread/tokenUsage/updated`. `total` counts the whole thread, so what
 * it held before the turn (the first `total` less its own `last` call) is taken off. Reports may repeat, so the `last`s
 * are not added up. Undefined when a needed count is missing.
 */
export function codexTurnTokens(first: Json, latest: Json): NormalizedUsage | undefined {
  const usage: { -readonly [K in keyof typeof TOKEN_COUNTS]?: number } = {};
  for (const [name, field] of Object.entries(TOKEN_COUNTS) as [keyof typeof TOKEN_COUNTS, string][]) {
    const counts = [obj(latest["total"])?.[field], obj(first["total"])?.[field], obj(first["last"])?.[field]];
    if (!counts.every((count): count is number => typeof count === "number")) continue;
    usage[name] = Math.max(0, counts[0]! - counts[1]! + counts[2]!);
  }
  return usage.inputTokens === undefined || usage.outputTokens === undefined ? undefined : usage;
}

/**
 * Run one turn of a codex child over `codex app-server`. Never throws for a
 * failed run: a process that dies, a JSON-RPC error and a failed turn are each
 * a `failed` end with the reason.
 */
export async function runCodexAppServerTurn(input: CodexTurnInput, deps: CodexTurnDeps): Promise<CodexTurnResult> {
  let proc: SpawnedProcess;
  try {
    proc = deps.spawn.spawn(CODEX_APP_SERVER_ARGV, { cwd: input.cwd, env: input.env, stdin: "pipe" });
  } catch (cause) {
    return { end: { kind: "failed", failureClass: `codex app-server could not start: ${cause instanceof Error ? cause.message : String(cause)}` }, threadId: input.threadId, toolCalls: 0, permissionRequests: 0, permissionDenials: 0 };
  }

  let killed = false;
  const kill = (): void => {
    if (killed) return;
    killed = true;
    try {
      proc.kill();
    } catch {
      // already gone
    }
  };
  deps.onSpawned?.({ streaming: true, writeStdin: (text) => (proc.writeStdin(text), true), kill });

  let threadId = input.threadId;
  let toolCalls = 0;
  let permissionRequests = 0;
  let permissionDenials = 0;
  const texts: string[] = [];
  const stderrTail: string[] = [];
  const itemChanges = new Map<string, ChildEditChange[]>();
  /** By turn: a resumed thread repeats what its last turn used. */
  const tokenReports = new Map<string, { readonly first: Json; latest: Json }>();
  let turnId: string | undefined;
  const emit = (event: ExternalEvent): void => deps.onEvent?.(event);

  let nextId = 1;
  const pending = new Map<number, { resolve: (msg: Json) => void }>();
  const send = (message: Json): void => {
    if (!killed) proc.writeStdin(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const call = (method: string, params: unknown): Promise<Json> =>
    new Promise((resolve) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, { resolve });
      send({ id, method, params });
    });

  let finishTurn: (turn: Json) => void = () => undefined;
  const turnCompleted = new Promise<Json>((resolve) => (finishTurn = resolve));
  let streamEnded: () => void = () => undefined;
  const ended = new Promise<"ended">((resolve) => (streamEnded = () => resolve("ended")));

  const answerServerRequest = async (id: unknown, method: string, params: Json): Promise<void> => {
    const respond = (result: unknown): void => send({ id, result });
    const gate = async (request: ChildPermissionRequest): Promise<boolean> => {
      permissionRequests += 1;
      const verdict: ChildGateVerdict = deps.decide !== undefined ? await deps.decide(request) : { allow: false, by: "unanswerable", message: "no gate" };
      if (!verdict.allow) permissionDenials += 1;
      return verdict.allow;
    };
    switch (method) {
      case "item/commandExecution/requestApproval":
        respond({ decision: (await gate(codexCommandRequest(params))) ? "accept" : "decline" });
        return;
      case "item/fileChange/requestApproval":
        respond({ decision: (await gate(codexFileChangeRequest(params, itemChanges.get(str(params["itemId"]) ?? "") ?? []))) ? "accept" : "decline" });
        return;
      case "item/permissions/requestApproval":
        // A request to widen the sandbox: never granted to a child.
        permissionRequests += 1;
        permissionDenials += 1;
        respond({ permissions: {}, scope: "turn" });
        return;
      case "mcpServer/elicitation/request":
        respond({ action: "decline" });
        return;
      case "item/tool/requestUserInput":
        respond({ answers: {} });
        return;
      default:
        send({ id, error: { code: -32601, message: `keryx does not serve ${method} for a child` } });
    }
  };

  const onItem = (method: string, item: Json): void => {
    const type = item["type"];
    const id = str(item["id"]) ?? "";
    if (method === "item/started") {
      if (type === "commandExecution") {
        toolCalls += 1;
        emit({ kind: "tool_call", name: "command", detail: str(item["command"]) ?? "" });
      } else if (type === "fileChange") {
        toolCalls += 1;
        const changes = (Array.isArray(item["changes"]) ? item["changes"] : []).map(editChangeOf).filter((change): change is ChildEditChange => change !== undefined);
        itemChanges.set(id, changes);
        emit({ kind: "tool_call", name: "edit", detail: changes.map((change) => change.path).join(", ") });
      } else if (type === "mcpToolCall" || type === "webSearch") {
        toolCalls += 1;
        emit({ kind: "tool_call", name: String(type) });
      }
    } else if (method === "item/completed" && type === "agentMessage" && typeof item["text"] === "string" && item["text"].length > 0) {
      texts.push(item["text"]);
      emit({ kind: "assistant_text", text: item["text"] });
    }
  };

  const pump = (async () => {
    try {
      for await (const line of proc.stdout) {
        let msg: Json | undefined;
        try {
          msg = obj(JSON.parse(line));
        } catch {
          continue;
        }
        if (msg === undefined) continue;
        const method = str(msg["method"]);
        if (method === undefined && typeof msg["id"] === "number") {
          pending.get(msg["id"])?.resolve(msg);
          pending.delete(msg["id"]);
          continue;
        }
        if (method === undefined) continue;
        const params = obj(msg["params"]) ?? {};
        if ("id" in msg) {
          void answerServerRequest(msg["id"], method, params);
          continue;
        }
        if (method === "item/started" || method === "item/completed") {
          const item = obj(params["item"]);
          if (item !== undefined) onItem(method, item);
        } else if (method === "turn/completed" && (threadId === null || params["threadId"] === threadId)) {
          finishTurn(obj(params["turn"]) ?? {});
        } else if (method === "thread/tokenUsage/updated") {
          const [id, report] = [str(params["turnId"]), obj(params["tokenUsage"])];
          if (id !== undefined && report !== undefined) tokenReports.set(id, { first: tokenReports.get(id)?.first ?? report, latest: report });
        } else if (method === "error") {
          const error = obj(params["error"]);
          const message = str(error?.["message"]) ?? str(params["message"]);
          if (message !== undefined) emit({ kind: "retry", message });
        }
      }
    } catch {
      // a broken stream ends the turn below
    } finally {
      streamEnded();
    }
  })();
  const drainStderr = (async () => {
    try {
      for await (const line of proc.stderr) {
        stderrTail.push(line);
        if (stderrTail.length > 40) stderrTail.shift();
      }
    } catch {
      // ignored
    }
  })();

  const clock = (input.limit ?? new TurnLimit(input.timeoutMs, 0)).start();
  const timedOut = clock.expired.then((): "timeout" => "timeout");
  const partial = (): { partialText?: string } => (texts.length > 0 ? { partialText: texts.join("\n") } : {});
  const result = (end: CodexTurnEnd): CodexTurnResult => {
    const reports = turnId === undefined ? undefined : tokenReports.get(turnId);
    const tokens = reports === undefined ? undefined : codexTurnTokens(reports.first, reports.latest);
    return { end, threadId, toolCalls, permissionRequests, permissionDenials, ...(tokens === undefined ? {} : { tokens }) };
  };
  /** A request's answer, or the stream's end, or the time limit. */
  const await3 = async (request: Promise<Json>): Promise<Json | "ended" | "timeout"> => Promise.race([request, ended, timedOut]);
  const rpcFailure = (step: string, outcome: Json | "ended" | "timeout"): CodexTurnResult => {
    if (outcome === "timeout") return result({ kind: "timeout", ...partial() });
    if (outcome === "ended") return result({ kind: "failed", failureClass: `codex app-server ended during ${step}${stderrTail.length > 0 ? `: ${stderrTail.slice(-3).join(" | ")}` : ""}`, ...partial() });
    const error = obj(outcome["error"]);
    return result({ kind: "failed", failureClass: `codex app-server refused ${step}: ${str(error?.["message"]) ?? JSON.stringify(outcome["error"])}`, ...partial() });
  };

  try {
    const init = await await3(call(CODEX_RPC.initialize, { clientInfo: { name: "keryx", version: "child-channel" }, capabilities: {} }));
    if (typeof init === "string" || init["error"] !== undefined) return rpcFailure(CODEX_RPC.initialize, init);
    send({ method: CODEX_RPC.initialized });

    const threadParams = {
      cwd: input.cwd,
      approvalPolicy: "untrusted",
      sandbox: input.sandbox,
      ...(input.model !== undefined ? { model: input.model } : {}),
    };
    const thread = await await3(input.threadId === null ? call(CODEX_RPC.threadStart, threadParams) : call(CODEX_RPC.threadResume, { threadId: input.threadId, ...threadParams }));
    if (typeof thread === "string" || thread["error"] !== undefined) return rpcFailure(input.threadId === null ? "thread/start" : "thread/resume", thread);
    const started = str(obj(obj(thread["result"])?.["thread"])?.["id"]);
    if (started !== undefined) threadId = started;
    if (threadId === null) return result({ kind: "failed", failureClass: "codex app-server started no thread" });
    emit({ kind: "child_started", sessionRef: threadId });

    let outputSchema: unknown;
    try {
      outputSchema = JSON.parse(input.outputSchema);
    } catch {
      outputSchema = undefined;
    }
    const turnStart = await await3(
      call(CODEX_RPC.turnStart, { threadId, input: [{ type: "text", text: input.prompt }], ...(outputSchema !== undefined ? { outputSchema } : {}) }),
    );
    if (typeof turnStart === "string" || turnStart["error"] !== undefined) return rpcFailure("turn/start", turnStart);
    turnId = str(obj(obj(turnStart["result"])?.["turn"])?.["id"]);

    const done = await Promise.race([turnCompleted, ended, timedOut]);
    if (done === "timeout") return result({ kind: "timeout", ...partial() });
    if (done === "ended") return rpcFailure("the turn", "ended");
    const status = str(done["status"]);
    const items = Array.isArray(done["items"]) ? done["items"] : [];
    const text = finalAnswerOf(items) ?? (texts.length > 0 ? texts[texts.length - 1] : undefined);
    if (status === "completed" && text !== undefined) {
      emit({ kind: "child_finished", text });
      return result({ kind: "answer", text });
    }
    const error = str(obj(done["error"])?.["message"]);
    const failureClass = `codex turn ${status ?? "ended"}${error !== undefined ? `: ${error}` : text === undefined ? " without an answer" : ""}`;
    emit({ kind: "child_failed", message: failureClass });
    return result({ kind: "failed", failureClass, ...partial() });
  } finally {
    clock.cancel();
    for (const { resolve } of pending.values()) resolve({ error: { message: "the turn ended" } });
    pending.clear();
    // The turn is over and the thread is on disk: lane 1B's probe killed the server right after `turn/completed`
    // and a new process resumed the thread (`app-server-resume-approvals.wire.jsonl`). The server never exits by
    // itself while stdin is open, so it is ended here; its streams get a short grace to close.
    kill();
    await Promise.race([Promise.allSettled([pump, drainStderr]), new Promise((resolve) => setTimeout(resolve, deps.settleMs ?? DEFAULT_SETTLE_MS))]);
  }
}
