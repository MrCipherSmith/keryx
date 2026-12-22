// Test helpers of the child channel's gate (lane 3A). Nothing here starts a
// vendor CLI. Each fake process replays a transcript recorded from the real CLI
// in wave 1 (`fixtures/external/live/`), and waits where the real one waited:
//
//   - `interactiveClaude` prints the recorded stream-json lines; after each
//     `control_request` it stops until keryx writes the matching
//     `control_response` on stdin, as claude 2.1.332 does
//     (`permission-prompt-tool-stdio.stream.jsonl`).
//   - `replayCodexAppServer` plays the recorded `codex app-server` wire
//     (`app-server-*.wire.jsonl`): each message the client sent in the
//     recording is awaited from keryx before the server's next lines are
//     printed; a server request (an approval) waits for keryx's answer.
//
// A transform can rewrite a recorded line before it is printed, so one
// recording drives the publish, path and git-history cases of the gate.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExternalSpawnOptions, ExternalSpawnPort, SpawnedProcess } from "../harness/external/supervise";
import type { AcpRequestPermissionRequest, AcpRequestPermissionResponse } from "./protocol";
import type { ChildGateClientPort } from "./child-channel-gate";

export const LIVE = path.join(import.meta.dir, "..", "..", "fixtures", "external", "live");

/** The non-empty lines of a recorded fixture. */
export function recorded(rel: string): string[] {
  return readFileSync(path.join(LIVE, rel), "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0);
}

/** One process a fake port started. */
export interface FakeCall {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly stdin: string[];
  killed: boolean;
}

export interface FakePort extends ExternalSpawnPort {
  readonly calls: FakeCall[];
}

/** A process shell: a line queue for stdout, stdin capture with waiters, kill and exit. */
function processShell(call: FakeCall, play: (io: ProcessIo) => Promise<void>): SpawnedProcess {
  const out: string[] = [];
  let wake: () => void = () => undefined;
  let done = false;
  let exit: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => (exit = resolve));
  const stdinWaiters: Array<() => void> = [];
  const io: ProcessIo = {
    print(line) {
      out.push(line);
      wake();
    },
    async waitStdin(match) {
      for (;;) {
        if (call.killed) return undefined;
        const found = call.stdin.find(match);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => stdinWaiters.push(resolve));
      }
    },
    get killed() {
      return call.killed;
    },
  };
  const finish = (code: number): void => {
    if (done) return;
    done = true;
    wake();
    exit(code);
  };
  void play(io).then(
    () => finish(call.killed ? 143 : 0),
    () => finish(1),
  );
  async function* stdout(): AsyncGenerator<string> {
    for (;;) {
      if (out.length > 0) {
        yield out.shift()!;
        continue;
      }
      if (done || call.killed) return;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  // The recordings keep no stderr: the stream stays open until the process exits, as a real one does.
  async function* stderr(): AsyncGenerator<string> {
    await exited;
    yield* [];
  }
  return {
    stdout: stdout(),
    stderr: stderr(),
    writeStdin(text) {
      for (const line of text.split("\n")) if (line.trim().length > 0) call.stdin.push(line);
      for (const w of stdinWaiters.splice(0)) w();
    },
    kill() {
      if (call.killed) return;
      call.killed = true;
      for (const w of stdinWaiters.splice(0)) w();
      finish(143);
    },
    exited,
  };
}

interface ProcessIo {
  print(line: string): void;
  /** The first stdin line matching, once it has arrived; undefined when the process was killed first. */
  waitStdin(match: (line: string) => boolean): Promise<string | undefined>;
  readonly killed: boolean;
}

function parse(line: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A claude stream-json process that plays `lines` (recorded), after
 * `transform`, waiting after each `control_request` for keryx's
 * `control_response` of the same `request_id` on stdin.
 */
export function interactiveClaude(script: (call: FakeCall, n: number) => { lines: readonly string[]; transform?: (line: string) => string }): FakePort {
  const port: FakePort = {
    calls: [],
    spawn(argv: readonly string[], opts: ExternalSpawnOptions): SpawnedProcess {
      const call: FakeCall = { argv: [...argv], cwd: opts.cwd, stdin: [], killed: false };
      port.calls.push(call);
      const { lines, transform } = script(call, port.calls.length - 1);
      return processShell(call, async (io) => {
        // The real CLI reads its prompt before it prints anything.
        if ((await io.waitStdin((l) => parse(l)?.["type"] === "user")) === undefined) return;
        for (const raw of lines) {
          if (io.killed) return;
          const line = transform !== undefined ? transform(raw) : raw;
          io.print(line);
          const msg = parse(line);
          if (msg?.["type"] === "control_request") {
            const id = msg["request_id"];
            const answer = await io.waitStdin((l) => {
              const r = parse(l);
              return r?.["type"] === "control_response" && (r["response"] as Record<string, unknown> | undefined)?.["request_id"] === id;
            });
            if (answer === undefined) return;
          }
        }
      });
    },
  };
  return port;
}

/** The control responses keryx wrote on a claude process's stdin, by request id. */
export function claudeAnswers(call: FakeCall): Map<string, { behavior?: string; message?: string; subtype?: string }> {
  const out = new Map<string, { behavior?: string; message?: string; subtype?: string }>();
  for (const line of call.stdin) {
    const msg = parse(line);
    if (msg?.["type"] !== "control_response") continue;
    const response = msg["response"] as Record<string, unknown>;
    const inner = (response["response"] ?? {}) as Record<string, unknown>;
    out.set(String(response["request_id"]), {
      subtype: String(response["subtype"]),
      ...(typeof inner["behavior"] === "string" ? { behavior: inner["behavior"] } : {}),
      ...(typeof inner["message"] === "string" ? { message: inner["message"] } : {}),
    });
  }
  return out;
}

/** Rewrite the command of every recorded claude `can_use_tool` request, in order. */
export function claudeCommands(commands: readonly string[]): (line: string) => string {
  let i = 0;
  return (line) => {
    const msg = parse(line);
    if (msg?.["type"] !== "control_request") return line;
    const request = msg["request"] as Record<string, unknown>;
    const command = commands[Math.min(i, commands.length - 1)]!;
    i += 1;
    return JSON.stringify({ ...msg, request: { ...request, input: { ...(request["input"] as Record<string, unknown>), command } } });
  };
}

/**
 * A `codex app-server` that replays a recorded wire. Each recorded `out`
 * message (the client's) is awaited on stdin: a request or notification by
 * method, an answer to a server request by its id. Each `in` line is printed,
 * with a response's id mapped to the id keryx used for that request.
 */
export function replayCodexAppServer(script: (call: FakeCall, n: number) => { wire: string; transform?: (msg: Record<string, unknown>) => Record<string, unknown> }): FakePort {
  const port: FakePort = {
    calls: [],
    spawn(argv: readonly string[], opts: ExternalSpawnOptions): SpawnedProcess {
      const call: FakeCall = { argv: [...argv], cwd: opts.cwd, stdin: [], killed: false };
      port.calls.push(call);
      const { wire, transform } = script(call, port.calls.length - 1);
      const entries = recorded(wire)
        .map((l) => parse(l))
        .filter((e): e is Record<string, unknown> => e !== undefined && (e["dir"] === "in" || e["dir"] === "out"));
      return processShell(call, async (io) => {
        const idMap = new Map<unknown, unknown>();
        const consumed = new Set<string>();
        for (const entry of entries) {
          if (io.killed) return;
          const msg = entry["msg"] as Record<string, unknown>;
          if (entry["dir"] === "out") {
            const method = msg["method"];
            const line = await io.waitStdin((l) => {
              if (consumed.has(l)) return false;
              const m = parse(l);
              if (m === undefined) return false;
              return typeof method === "string" ? m["method"] === method : m["method"] === undefined && m["id"] === msg["id"];
            });
            if (line === undefined) return;
            consumed.add(line);
            if (typeof method === "string" && "id" in msg) idMap.set(msg["id"], parse(line)!["id"]);
            continue;
          }
          let printed = transform !== undefined ? transform(msg) : msg;
          if (printed["method"] === undefined && "id" in printed && idMap.has(printed["id"])) printed = { ...printed, id: idMap.get(printed["id"]) };
          io.print(JSON.stringify(printed));
        }
      });
    },
  };
  return port;
}

/** keryx's answers to the server's approval requests, by request id. */
export function codexDecisions(call: FakeCall): Map<unknown, unknown> {
  const out = new Map<unknown, unknown>();
  for (const line of call.stdin) {
    const msg = parse(line);
    if (msg !== undefined && msg["method"] === undefined && "result" in msg) out.set(msg["id"], (msg["result"] as Record<string, unknown>)["decision"] ?? msg["result"]);
  }
  return out;
}

/** The parameters keryx sent with `method`. */
export function codexSent(call: FakeCall, method: string): Record<string, unknown>[] {
  return call.stdin
    .map((l) => parse(l))
    .filter((m): m is Record<string, unknown> => m !== undefined && m["method"] === method)
    .map((m) => (m["params"] ?? {}) as Record<string, unknown>);
}

/** Rewrite the command of every recorded `item/commandExecution/requestApproval`, in order. */
export function codexCommands(commands: readonly string[], cwd?: string): (msg: Record<string, unknown>) => Record<string, unknown> {
  let i = 0;
  return (msg) => {
    if (msg["method"] !== "item/commandExecution/requestApproval") return msg;
    const command = commands[Math.min(i, commands.length - 1)]!;
    i += 1;
    const params = msg["params"] as Record<string, unknown>;
    return { ...msg, params: { ...params, command, ...(cwd !== undefined ? { cwd } : {}) } };
  };
}

/** Replace the recorded scratch directory with `dir`, so the recorded paths fall inside the test's worktree. */
export function placeIn(dir: string): (msg: Record<string, unknown>) => Record<string, unknown> {
  return (msg) => JSON.parse(JSON.stringify(msg).replace(/<scratch>\/[A-Za-z0-9._-]+/g, dir)) as Record<string, unknown>;
}

/** A client of the gate that records each `session/request_permission` and answers it with `answer`. */
export interface FakeClient extends ChildGateClientPort {
  readonly asked: AcpRequestPermissionRequest[];
  readonly withdrawn: { requestId: string; reason: string }[];
}

/**
 * `answer` returns the response, `undefined` (the client cannot be asked) or
 * `"never"` (the question stays open until withdrawn).
 */
export function fakeClient(answer: (request: AcpRequestPermissionRequest, n: number) => AcpRequestPermissionResponse | undefined | "never"): FakeClient {
  let seq = 0;
  const client: FakeClient = {
    sessionId: "sess-1234abcd",
    asked: [],
    withdrawn: [],
    ask(request, onSent) {
      client.asked.push(request);
      seq += 1;
      const id = `perm-${seq}`;
      onSent(id);
      const a = answer(request, client.asked.length - 1);
      if (a === "never") return new Promise(() => undefined);
      return Promise.resolve(a);
    },
    withdraw(requestId, reason) {
      client.withdrawn.push({ requestId, reason });
    },
  };
  return client;
}

export const ALLOW: AcpRequestPermissionResponse = { outcome: { outcome: "selected", optionId: "allow_once" } };
export const REJECT: AcpRequestPermissionResponse = { outcome: { outcome: "selected", optionId: "reject_once" } };

/** A claude turn that asks for each of `commands` in order, waits for each answer, then ends with `answer` as its text. */
export function claudeAsking(sessionRef: string, commands: readonly string[], answer: string): string[] {
  return [
    JSON.stringify({ type: "system", subtype: "init", session_id: sessionRef, tools: ["Bash"] }),
    ...commands.map((command, i) =>
      JSON.stringify({
        type: "control_request",
        request_id: `request-${i}`,
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command, description: "a command" }, tool_use_id: `toolu_${i}` },
      }),
    ),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: answer, session_id: sessionRef, total_cost_usd: 0.01, permission_denials: [] }),
  ];
}
