// End-to-end driver for the external child channel (wave 4, lane 4A).
//
// Starts `keryx acp --profile shell` from this checkout as a subprocess, speaks
// ACP to it over newline-delimited JSON, answers `session/request_permission`
// by a scripted policy, and writes every frame both ways to a log. It is a
// probe, not part of the build: the scenarios live in e2e-scenarios.ts.
//
// Usage: bun e2e-driver.ts <scenario> --scratch <dir> --repo <scratch git repo> [--data <dir>]
//
// The log is raw (absolute paths, vendor ids); e2e-redact.ts turns it into the
// transcript that is committed. Nothing in here reads or prints a credential.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type Json = Record<string, unknown>;
export interface Frame {
  readonly jsonrpc?: string;
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: Json;
  readonly result?: Json;
  readonly error?: Json;
}

/** One rule of the scripted permission policy: the first rule whose pattern matches the title decides. */
export interface PolicyRule {
  readonly match: RegExp;
  readonly answer: "allow" | "deny" | "ignore";
}

export interface DriverOptions {
  readonly cwd: string;
  readonly log: string;
  readonly env?: Record<string, string>;
  readonly policy?: PolicyRule[];
}

const CLI = path.resolve(import.meta.dir, "..", "..", "..", "..", "..", "src", "cli.ts");

/** Environment keys that would hard-disable external agents or leak a CI identity into the run. */
const DROP_ENV = ["CI", "GITHUB_ACTIONS", "CONTINUOUS_INTEGRATION", "KERYX_TRANSPORT"];

export class AcpDriver {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private buf = "";
  private seq = 0;
  private readonly pending = new Map<number | string, (f: Frame) => void>();
  readonly frames: Array<{ t: number; dir: "c2s" | "s2c"; msg: Frame }> = [];
  private readonly waiters: Array<{ pred: (f: Frame) => boolean; resolve: (f: Frame) => void }> = [];
  readonly permissionLog: Array<{ title: string; answer: string }> = [];
  policy: PolicyRule[];
  private readonly t0 = Date.now();
  exited: Promise<number | null> = Promise.resolve(null);

  constructor(private readonly opts: DriverOptions) {
    this.policy = opts.policy ?? [];
    mkdirSync(path.dirname(opts.log), { recursive: true });
  }

  start(): void {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !DROP_ENV.includes(k)) env[k] = v;
    Object.assign(env, this.opts.env ?? {});
    this.proc = spawn("bun", [CLI, "acp", "--profile", "shell"], { cwd: this.opts.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.note({ event: "server-start", cwd: this.opts.cwd });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk: string) => this.note({ event: "stderr", text: chunk.slice(0, 4000) }));
    const proc = this.proc;
    this.exited = new Promise((resolve) => proc.on("exit", (code) => {
      this.note({ event: "server-exit", code });
      resolve(code);
    }));
  }

  /** Stop the server process (SIGTERM, then SIGKILL after 5 s). */
  async stop(): Promise<void> {
    const proc = this.proc;
    if (proc === undefined || proc.exitCode !== null) return;
    proc.stdin.end();
    proc.kill("SIGTERM");
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    await this.exited;
    clearTimeout(timer);
  }

  note(obj: Json): void {
    appendFileSync(this.opts.log, JSON.stringify({ t: Date.now() - this.t0, dir: "note", ...obj }) + "\n");
  }

  private record(dir: "c2s" | "s2c", msg: Frame): void {
    this.frames.push({ t: Date.now() - this.t0, dir, msg });
    appendFileSync(this.opts.log, JSON.stringify({ t: Date.now() - this.t0, dir, msg }) + "\n");
  }

  private send(msg: Frame): void {
    this.record("c2s", msg);
    this.proc?.stdin.write(JSON.stringify(msg) + "\n");
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line.length === 0) continue;
      let msg: Frame;
      try {
        msg = JSON.parse(line) as Frame;
      } catch {
        this.note({ event: "unparsed-stdout", text: line.slice(0, 2000) });
        continue;
      }
      this.record("s2c", msg);
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Frame): void {
    if (msg.id !== undefined && msg.method === undefined) {
      const cb = this.pending.get(msg.id);
      if (cb !== undefined) {
        this.pending.delete(msg.id);
        cb(msg);
      }
      return;
    }
    if (msg.id !== undefined && msg.method !== undefined) {
      void this.answerServerRequest(msg);
    }
    for (let k = this.waiters.length - 1; k >= 0; k--) {
      const w = this.waiters[k]!;
      if (w.pred(msg)) {
        this.waiters.splice(k, 1);
        w.resolve(msg);
      }
    }
  }

  private async answerServerRequest(msg: Frame): Promise<void> {
    if (msg.method === "session/request_permission") {
      const toolCall = (msg.params?.["toolCall"] ?? {}) as Json;
      const title = String(toolCall["title"] ?? "");
      const rule = this.policy.find((r) => r.match.test(title));
      const answer = rule?.answer ?? "deny";
      this.permissionLog.push({ title, answer });
      this.note({ event: "policy", title, answer });
      if (answer === "ignore") return;
      await new Promise((r) => setTimeout(r, 1500));
      const optionId = answer === "allow" ? "allow_once" : "reject_once";
      this.send({ jsonrpc: "2.0", id: msg.id!, result: { outcome: { outcome: "selected", optionId } } });
      return;
    }
    this.send({ jsonrpc: "2.0", id: msg.id!, error: { code: -32601, message: `driver does not implement ${msg.method}` } } as Frame);
  }

  request(method: string, params: Json, timeoutMs = 30 * 60_000): Promise<Frame> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, (f) => {
        clearTimeout(timer);
        resolve(f);
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** Resolve on the first frame from the server (after now) that matches. */
  waitFor(pred: (f: Frame) => boolean, timeoutMs: number, label: string): Promise<Frame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const k = this.waiters.findIndex((w) => w.resolve === done);
        if (k >= 0) this.waiters.splice(k, 1);
        reject(new Error(`timeout waiting for ${label}`));
      }, timeoutMs);
      const done = (f: Frame): void => {
        clearTimeout(timer);
        resolve(f);
      };
      this.waiters.push({ pred, resolve: done });
    });
  }

  // --- ACP convenience ----------------------------------------------------

  async initialize(managedChildren: boolean): Promise<Frame> {
    return this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...(managedChildren ? { _meta: { keryx: { managedChildren: true } } } : {}),
      },
      clientInfo: { name: "keryx-e2e-driver", version: "0.0.1" },
    });
  }

  async newSession(cwd: string): Promise<string> {
    const reply = await this.request("session/new", { cwd, mcpServers: [] });
    const id = reply.result?.["sessionId"];
    if (typeof id !== "string") throw new Error(`session/new failed: ${JSON.stringify(reply.error)}`);
    return id;
  }

  async loadSession(cwd: string, sessionId: string): Promise<Frame> {
    return this.request("session/load", { cwd, sessionId, mcpServers: [] });
  }

  async setMode(sessionId: string, modeId: "ask" | "trust" | "auto"): Promise<Frame> {
    return this.request("session/set_mode", { sessionId, modeId });
  }

  async prompt(sessionId: string, text: string, timeoutMs = 20 * 60_000): Promise<Frame> {
    return this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, timeoutMs);
  }

  /** Frames from the server of one method, optionally after a given time. */
  of(method: string, since = 0): Frame[] {
    return this.frames.filter((f) => f.dir === "s2c" && f.msg.method === method && f.t >= since).map((f) => f.msg);
  }

  /** The session's subagent upserts, newest last. */
  upserts(since = 0): Json[] {
    return this.of("_keryx/subagent", since).map((f) => (f.params?.["event"] ?? {}) as Json).filter((e) => e["kind"] === "upsert" || e["type"] === "upsert" || "status" in e);
  }

  /** Text of the agent's message chunks since a time. */
  agentText(since = 0): string {
    return this.of("session/update", since)
      .map((f) => (f.params?.["update"] ?? {}) as Json)
      .filter((u) => u["sessionUpdate"] === "agent_message_chunk")
      .map((u) => String(((u["content"] ?? {}) as Json)["text"] ?? ""))
      .join("");
  }

  now(): number {
    return Date.now() - this.t0;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const scenario = args[0];
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const scratch = flag("--scratch");
  const repo = flag("--repo");
  if (scenario === undefined || scratch === undefined || repo === undefined) {
    console.error("usage: bun e2e-driver.ts <scenario> --scratch <dir> --repo <repo>");
    process.exit(2);
  }
  const { SCENARIOS } = await import("./e2e-scenarios");
  const run = SCENARIOS[scenario];
  if (run === undefined) {
    console.error(`unknown scenario ${scenario}; one of ${Object.keys(SCENARIOS).join(", ")}`);
    process.exit(2);
  }
  const data = flag("--data") ?? path.join(scratch, "keryx-data");
  const out = await run({ scratch, repo, data, log: path.join(scratch, "logs", `${scenario}.raw.jsonl`) });
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
}
