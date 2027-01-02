// The model on the Mac itself, because Docker gives containers no GPU there. `llama-server` runs under `sandbox-exec`:
// it reads its own folder, the model and the key, uses the GPU, and accepts connections on one port of 127.0.0.1. It can
// open no connection, write no file and start no program. A background keryx process (`keryx lab relay`) starts it, joins
// it to `model-gate` in the closed network, and stops both together.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { selfEntryArgs } from "../lib/self-invocation";
import { Docker, exec, lastLines, toolEnv, type Exec } from "./docker";
import { ENGINE_MAC, gateArgs, modelKey, serverArgs } from "./engine";
import { LAB_EXIT, LabError } from "./errors";
import { startRelay } from "./mux";
import { LabStore, readJsonFile, type LabState } from "./state";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const START_LIMIT_MS = 5 * 60_000;

export function hostVariantProblem(platform: string = process.platform, arch: string = process.arch, exists: (file: string) => boolean = existsSync): string | undefined {
  if (platform !== "darwin") return "`--model-on host` works only on a Mac; here the model runs in a container.";
  if (arch !== "arm64") return "`--model-on host` needs a Mac with Apple silicon. Use `--model-on container`.";
  if (!exists(SANDBOX_EXEC)) return `${SANDBOX_EXEC} is missing, so the model cannot run in a sandbox. Use \`--model-on container\`.`;
  return undefined;
}

function quoted(value: string): string {
  if (/[\p{Cc}"\\]/u.test(value)) throw new LabError(`The path ${JSON.stringify(value)} cannot be used in a sandbox profile.`);
  return `"${value}"`;
}

/** Everything is denied except these lines. `extra` is a program the isolation check runs under the same rules. */
export function sandboxProfile(options: { readonly engineDir: string; readonly models: readonly string[]; readonly keyFile: string; readonly port: number; readonly extra?: string }): string {
  const extra = options.extra === undefined ? "" : ` (literal ${quoted(options.extra)})`;
  return `(version 1)
(deny default)
(allow process-exec (literal ${quoted(path.join(options.engineDir, "llama-server"))})${extra})
(allow file-read* (literal "/") (subpath ${quoted(options.engineDir)}) ${options.models.map((file) => `(literal ${quoted(file)})`).join(" ")}
  (literal ${quoted(options.keyFile)}) (subpath "/System/Library/Extensions")${extra})
(allow sysctl-read (sysctl-name-prefix "hw."))
(allow iokit-open (iokit-user-client-class "AGXDeviceUserClient"))
(allow mach-lookup (global-name "com.apple.MTLCompilerService"))
(allow network-bind network-inbound (local tcp "localhost:${options.port}"))
`;
}

const engineRoot = (store: LabStore): string => path.join(store.dir("engine"), ENGINE_MAC.sha256);

export function hostEngineReady(store: LabStore): boolean {
  return existsSync(path.join(engineRoot(store), "llama-server"));
}

/** Unpack an archive whose SHA-256 was already checked. */
export async function unpackHostEngine(store: LabStore, archive: string, run: Exec = exec): Promise<void> {
  const scratch = mkdtempSync(path.join(store.dir("engine"), "unpack-"));
  try {
    const out = await run("/usr/bin/tar", ["-xzf", archive, "-C", scratch], { timeoutMs: 120_000 });
    if (out.code !== 0) throw new LabError(`llama.cpp could not be unpacked: ${lastLines(out.stderr)}`, LAB_EXIT.checkFailed);
    const inner = [scratch, ...readdirSync(scratch).map((entry) => path.join(scratch, entry))].find((dir) => existsSync(path.join(dir, "llama-server")));
    if (inner === undefined) throw new LabError("The llama.cpp archive has no llama-server.", LAB_EXIT.checkFailed);
    rmSync(engineRoot(store), { recursive: true, force: true });
    renameSync(inner, engineRoot(store));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

interface ProcessMark {
  readonly pid: number;
  /** Start time and command, so that a number given to another program later is not mistaken for ours. */
  readonly mark: string;
}

interface RelayRecord {
  readonly schemaVersion: 1;
  readonly port: number;
  readonly relay: ProcessMark;
  readonly server?: ProcessMark;
}

const recordFile = (store: LabStore, name: string): string => path.join(store.envDir(name), "relay.json");
export const relayLog = (store: LabStore, name: string): string => path.join(store.envDir(name), "relay.log");

async function processMark(pid: number, run: Exec = exec): Promise<string | undefined> {
  const out = await run("/usr/bin/env", ["TZ=UTC", "LC_ALL=C", "ps", "-ww", "-o", "lstart=,command=", "-p", String(pid)], { timeoutMs: 10_000 });
  return out.code === 0 && out.stdout.trim() !== "" ? out.stdout.trim() : undefined;
}

export async function hostEnginePaths(store: LabStore, state: LabState, port: number): Promise<{ engineDir: string; models: string[]; keyFile: string; port: number }> {
  return { engineDir: realpathSync(engineRoot(store)), models: store.modelFiles(state.model.sha256, state.model.files).map((file) => realpathSync(file)), keyFile: realpathSync(modelKey(store, state.name).file), port };
}

/** An empty folder and nothing else: no proxy, no keys, no home. */
function sandboxEnv(cache: string): Record<string, string> {
  return { HOME: cache, TMPDIR: `${cache}/`, PATH: "/usr/bin" };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** True when `pid` and nobody else listens on the port: another program there would get the operator's code. */
async function ownsPort(pid: number, port: number, run: Exec = exec): Promise<boolean> {
  const out = await run("/usr/sbin/lsof", ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], { timeoutMs: 20_000 });
  const pids = out.stdout.split("\n").filter((line) => line.startsWith("p")).map((line) => Number(line.slice(1)));
  return pids.length > 0 && pids.every((found) => found === pid);
}

/** `keryx lab relay`: runs until the server ends, the gate ends, or it is told to stop. */
export async function runRelay(store: LabStore, state: LabState, image: string): Promise<void> {
  const port = await freePort();
  const paths = await hostEnginePaths(store, state, port);
  const cache = path.join(store.envDir(state.name), "cache");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const profile = path.join(store.envDir(state.name), "model.sb");
  writeOwnerOnlyFileAtomic(profile, sandboxProfile(paths));
  const relay: ProcessMark = { pid: process.pid, mark: (await processMark(process.pid)) ?? "" };
  const write = (record: RelayRecord): void => writeOwnerOnlyFileAtomic(recordFile(store, state.name), `${JSON.stringify(record)}\n`);
  write({ schemaVersion: 1, port, relay });

  const server = spawn(SANDBOX_EXEC, [
    "-f", profile, path.join(paths.engineDir, "llama-server"),
    ...serverArgs({ model: paths.models[0]!, id: state.model.id, contextTokens: state.model.contextTokens, host: "127.0.0.1", port, keyFile: paths.keyFile, cacheMib: state.cacheMib }),
    "-ngl", "99",
  ], { cwd: cache, env: sandboxEnv(realpathSync(cache)), stdio: ["ignore", "inherit", "inherit"] });
  let gate: ChildProcess | undefined;
  const ended = new Promise<string>((resolve) => {
    server.on("error", (error) => resolve(`the model server did not start: ${error.message}`));
    server.on("exit", (code, signal) => resolve(`the model server ended (${signal ?? code})`));
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => resolve("stopped"));
  });
  let over = false;
  void ended.then(() => { over = true; });
  try {
    const deadline = Date.now() + START_LIMIT_MS;
    while (!over) {
      const healthy = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (healthy) break;
      if (Date.now() > deadline) throw new Error("the model server did not become ready in time");
      await Bun.sleep(300);
    }
    if (!over) {
      if (!(await ownsPort(server.pid!, port))) throw new Error("another program listens on the port of the model");
      write({ schemaVersion: 1, port, relay, server: { pid: server.pid!, mark: (await processMark(server.pid!)) ?? "" } });
      const child = spawn("docker", gateArgs(state.name, image), { env: toolEnv(), stdio: ["pipe", "pipe", "ignore"] });
      gate = child;
      const gateEnded = new Promise<string>((resolve) => {
        child.on("error", (error) => resolve(`model-gate did not start: ${error.message}`));
        child.on("exit", (code) => resolve(`model-gate ended (${code})`));
        startRelay({ port, input: child.stdout!, output: child.stdin!, onEnd: (error) => resolve(error === undefined ? "model-gate closed its pipe" : `model-gate: ${error.message}`) });
      });
      console.log(`keryx lab relay: ready on port ${port}`);
      console.log(`keryx lab relay: ${await Promise.race([ended, gateEnded])}`);
    }
  } finally {
    // The gate goes first: once the server is gone, its port could belong to another program.
    gate?.stdin?.end();
    gate?.kill("SIGKILL");
    await new Docker().raw(["rm", "--force", `keryx-lab-${state.name}-model`]).catch(() => undefined);
    server.kill("SIGTERM");
    const gone = await Promise.race([ended, Bun.sleep(5000).then(() => undefined)]);
    if (gone === undefined || server.exitCode === null) server.kill("SIGKILL");
    rmSync(recordFile(store, state.name), { force: true });
  }
}

/** Start the relay so that it outlives this command. */
export function startRelayProcess(store: LabStore, name: string): void {
  const log = openSync(relayLog(store, name), "w", 0o600);
  try {
    const child = spawn(process.execPath, [...selfEntryArgs(process.argv[1], SAFE_BUN_SPAWN_ARGS), "lab", "relay", "--name", name], {
      detached: true,
      cwd: store.envDir(name),
      env: { ...toolEnv(), KERYX_DATA_DIR: store.dataDir },
      stdio: ["ignore", log, log],
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

export function relayPort(store: LabStore, name: string): number | undefined {
  const record = readJsonFile(recordFile(store, name)) as RelayRecord | undefined;
  return record?.server === undefined ? undefined : record.port;
}

/** Stop the relay and the server, and only them: a process whose start time or command differs is left alone. */
export async function stopRelay(store: LabStore, name: string, run: Exec = exec): Promise<void> {
  const record = readJsonFile(recordFile(store, name)) as RelayRecord | undefined;
  if (record === undefined) return;
  const ours = async (mark: ProcessMark | undefined): Promise<boolean> => mark !== undefined && mark.mark !== "" && (await processMark(mark.pid, run)) === mark.mark;
  const kill = (pid: number, signal: NodeJS.Signals): void => { try { process.kill(pid, signal); } catch { /* Already gone. */ } };
  if (await ours(record.relay)) {
    kill(record.relay.pid, "SIGTERM");
    for (let i = 0; i < 40 && (await ours(record.relay)); i++) await Bun.sleep(250);
    if (await ours(record.relay)) kill(record.relay.pid, "SIGKILL");
  }
  if (await ours(record.server)) kill(record.server!.pid, "SIGKILL");
  rmSync(recordFile(store, name), { force: true });
}

/** Run `nc` under the rules of the model server: the sandbox must refuse a connection to the internet. */
export async function probeHostEgress(store: LabStore, state: LabState, run: Exec = exec): Promise<"blocked" | "open" | "failed"> {
  const port = relayPort(store, state.name);
  if (port === undefined) return "failed";
  const nc = "/usr/bin/nc";
  const profile = path.join(store.envDir(state.name), "probe.sb");
  writeOwnerOnlyFileAtomic(profile, sandboxProfile({ ...(await hostEnginePaths(store, state, port)), extra: nc }));
  const out = await run(SANDBOX_EXEC, ["-f", profile, nc, "-v", "-z", "-w", "3", "1.1.1.1", "443"], { timeoutMs: 15_000 });
  if (out.code === 0) return "open";
  // Only the sandbox's own refusal counts: a timeout or a program that did not start proves nothing.
  return /operation not permitted/i.test(`${out.stdout}${out.stderr}`) ? "blocked" : "failed";
}
