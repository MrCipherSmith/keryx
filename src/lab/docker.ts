// Every call `keryx lab` makes to Docker, and the limits each of its containers runs under. The isolation of the lab is
// the network built here: an `internal` bridge with the `isolated` gateway mode. `internal` alone still lets a container
// reach services of the computer through the gateway address.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { LabError } from "./errors";

export const LAB_LABEL = "dev.keryx.lab";
export const LAB_ROLE_LABEL = "dev.keryx.lab.role";
/** The unprivileged user of the keryx image (deploy/lab/Dockerfile). */
export const LAB_UID = 10001;
/** Docker Engine 28 is the first release with the `isolated` gateway mode; older ones ignore the unknown option. */
const MIN_ENGINE_MAJOR = 28;
const GATEWAY_MODE = "com.docker.network.bridge.gateway_mode_ipv4";

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  readonly stdin?: string | Uint8Array | undefined;
  /** A file whose contents become stdin. */
  readonly stdinFile?: string | undefined;
  /** A file that receives stdout, up to `maxFileBytes`. */
  readonly stdoutFile?: string | undefined;
  readonly maxFileBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
  /** Hand the operator's terminal to the command. */
  readonly inherit?: boolean | undefined;
}

export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

const DOCKER_ENV = ["PATH", "HOME", "TERM", "COLORTERM", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR", "TMPDIR"];
const MAX_CAPTURE = 16 * 1024 * 1024;

/** Only what a local tool needs to run: provider keys in the operator's environment stay out of it. */
export function toolEnv(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of DOCKER_ENV) {
    const value = env[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Stop a command and everything it started: `git` leaves helpers behind that hold its pipes open. */
function killGroup(child: ChildProcess): void {
  try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

const active = new Set<ChildProcess>();
/** Stop every command that runs now. For Ctrl-C: the commands are not in the terminal's own group. */
export function killActive(): void { for (const child of active) killGroup(child); }

export const exec: Exec = async (command, args, options = {}) => {
  const { createReadStream, createWriteStream } = await import("node:fs");
  return await new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: toolEnv(),
      stdio: options.inherit ? "inherit" : ["pipe", "pipe", "pipe"],
      detached: !options.inherit,
    });
    if (!options.inherit) active.add(child);
    let stdout = "";
    let stderr = "";
    let failure: string | undefined;
    const stop = (why: string): void => {
      failure ??= why;
      if (options.inherit) child.kill("SIGKILL");
      else killGroup(child);
    };
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => stop(`${command} ${args[0] ?? ""} ran out of time`), options.timeoutMs);
    let fileDone: Promise<void> = Promise.resolve();
    if (!options.inherit) {
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (chunk: string) => { if (stderr.length < MAX_CAPTURE) stderr += chunk; });
      if (options.stdoutFile !== undefined) {
        const limit = options.maxFileBytes ?? Number.MAX_SAFE_INTEGER;
        const file = createWriteStream(options.stdoutFile, { flags: "wx", mode: 0o600 });
        fileDone = new Promise((done) => { file.on("close", () => done()); });
        file.on("error", (error) => stop(error.message));
        let written = 0;
        child.stdout!.on("data", (chunk: Buffer) => {
          written += chunk.length;
          if (written > limit) { stop(`the answer is larger than ${limit} bytes`); return; }
          if (!file.write(chunk)) { child.stdout!.pause(); file.once("drain", () => child.stdout!.resume()); }
        });
        child.stdout!.on("close", () => file.end());
      } else {
        child.stdout!.setEncoding("utf8");
        child.stdout!.on("data", (chunk: string) => {
          // Cut output would look like a complete answer.
          if (stdout.length + chunk.length > MAX_CAPTURE) stop(`${command} ${args[0] ?? ""} answered with more than ${MAX_CAPTURE} characters`);
          else stdout += chunk;
        });
      }
      child.stdin!.on("error", () => { /* The command may end without reading all of its input. */ });
      if (options.stdinFile !== undefined) createReadStream(options.stdinFile).on("error", (e) => stop(e.message)).pipe(child.stdin!);
      else child.stdin!.end(options.stdin ?? "");
    }
    child.on("error", (error) => { clearTimeout(timer); active.delete(child); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      active.delete(child);
      void fileDone.then(() => resolve({ code: failure === undefined ? (code ?? 1) : 1, stdout, stderr: failure ?? stderr }));
    });
  });
};

/** Processes and threads for the work on the project: with 20 tasks side by side, nx alone needs more than 1000 (measured). */
export const WORK_PIDS = 4096;

/**
 * Flags for every container of the lab, whatever it runs. `runTmp` is for the ones that hold the project: tools put
 * programs and native modules in `/tmp` and start them there, and Docker forbids that unless asked.
 */
export function hardening(options: { readonly user: string; readonly memoryBytes: number; readonly pids?: number; readonly tmpBytes?: number; readonly runTmp?: boolean }): string[] {
  return [
    "--user", options.user,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--read-only",
    "--tmpfs", `/tmp:rw,nosuid,nodev,${options.runTmp === true ? "exec" : "noexec"},size=${options.tmpBytes ?? 512 * 1024 * 1024}`,
    "--memory", String(options.memoryBytes),
    "--pids-limit", String(options.pids ?? 256),
    "--init",
  ];
}

/** Docker adds the proxy variables of its own settings to every container; an explicit empty value wins over them. */
export const NO_PROXY_ENV: readonly string[] = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "FTP_PROXY", "NO_PROXY"]
  .flatMap((name) => ["-e", `${name}=`, "-e", `${name.toLowerCase()}=`]);

export interface EngineInfo {
  readonly version: string;
  readonly memoryBytes: number;
  readonly cpus: number;
  readonly platform: string;
}

export interface LabNames {
  readonly network: string;
  readonly keryx: string;
  readonly model: string;
  readonly work: string;
  readonly home: string;
}

export function labNames(name: string): LabNames {
  const base = `keryx-lab-${name}`;
  return { network: base, keryx: `${base}-keryx`, model: `${base}-model`, work: `${base}-work`, home: `${base}-home` };
}

/** Why a created network does not isolate, or undefined when its settings do. */
export function networkProblem(raw: unknown): string | undefined {
  const net = (Array.isArray(raw) ? raw[0] : raw) as { Internal?: unknown; EnableIPv6?: unknown; Driver?: unknown; Options?: Record<string, unknown> | null } | undefined;
  if (net === undefined || net === null) return "Docker does not show the network";
  if (net.Driver !== "bridge") return "it is not a bridge network";
  if (net.Internal !== true) return "it is not internal";
  if (net.EnableIPv6 !== false) return "IPv6 is on";
  if (net.Options?.[GATEWAY_MODE] !== "isolated") return "the isolated gateway mode is missing";
  return undefined;
}

export class Docker {
  constructor(private readonly run: Exec = exec) {}

  async raw(args: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    try {
      return await this.run("docker", args, options);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new LabError("Docker is not installed, or `docker` is not on PATH.");
      throw error;
    }
  }

  /** Run and fail with Docker's own words. */
  async ok(args: readonly string[], options?: ExecOptions, what = `docker ${args[0] ?? ""}`): Promise<string> {
    const result = await this.raw(args, options);
    if (result.code !== 0) throw new LabError(`${what} failed: ${lastLines(result.stderr) || `exit code ${result.code}`}`, 1);
    return result.stdout;
  }

  /**
   * A container for one command, gone afterwards whatever happens: killing the `docker` command alone would leave it
   * running with the volumes of the lab. `args` is what follows `docker run`.
   */
  async once(args: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    const container = `keryx-lab-once-${randomUUID()}`;
    const result = await this.raw(["run", "--rm", "--name", container, ...args], options);
    if (result.code !== 0) await this.raw(["rm", "--force", container], { timeoutMs: 30_000 });
    return result;
  }

  async onceOk(args: readonly string[], options: ExecOptions, what: string): Promise<string> {
    const result = await this.once(args, options);
    if (result.code !== 0) throw new LabError(`${what} failed: ${lastLines(result.stderr) || `exit code ${result.code}`}`, 1);
    return result.stdout;
  }

  /** The engine, or a refusal when it is missing, remote or too old to isolate. */
  async engine(): Promise<EngineInfo> {
    const info = await this.raw(["info", "--format", "{{json .}}"], { timeoutMs: 30_000 });
    let parsed: { ServerVersion?: string; MemTotal?: number; NCPU?: number; OSType?: string; OperatingSystem?: string } = {};
    try { parsed = JSON.parse(info.stdout) as typeof parsed; } catch { /* Reported below. */ }
    if (info.code !== 0 || parsed.ServerVersion === undefined || parsed.ServerVersion === "") {
      throw new LabError(`Docker does not answer. Start Docker Desktop, OrbStack or the Docker service and try again. ${lastLines(info.stderr)}`.trim());
    }
    if (parsed.OSType !== "linux") throw new LabError("The lab needs Linux containers.");
    const context = await this.raw(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { timeoutMs: 30_000 });
    const endpoint = process.env.DOCKER_HOST || context.stdout.trim();
    if (/^(tcp|ssh|https?):/i.test(endpoint)) throw new LabError("Docker runs on another computer (its address is remote). The lab needs Docker on this one.");
    if (Number.parseInt(parsed.ServerVersion, 10) < MIN_ENGINE_MAJOR) {
      throw new LabError(`Docker Engine ${parsed.ServerVersion} cannot isolate a network from this computer. Version ${MIN_ENGINE_MAJOR} or newer is needed.`);
    }
    return {
      version: parsed.ServerVersion,
      memoryBytes: parsed.MemTotal ?? 0,
      cpus: parsed.NCPU ?? 1,
      platform: parsed.OperatingSystem ?? "Docker",
    };
  }

  async createNetwork(name: string): Promise<void> {
    const { network } = labNames(name);
    const seen = await this.raw(["network", "inspect", network]);
    if (seen.code !== 0) {
      await this.ok([
        "network", "create", "--driver", "bridge", "--internal", "--ipv6=false",
        "--opt", `${GATEWAY_MODE}=isolated`, "--label", `${LAB_LABEL}=${name}`, network,
      ]);
    }
    // Checked on the network that exists, not on the flags asked for.
    const made = JSON.parse(await this.ok(["network", "inspect", network])) as unknown;
    const problem = networkProblem(made);
    if (problem !== undefined) throw new LabError(`The Docker network ${network} does not isolate: ${problem}.`);
  }

  async createVolume(name: string, volume: string): Promise<boolean> {
    const seen = await this.raw(["volume", "inspect", "--format", `{{index .Labels "${LAB_LABEL}"}}`, volume]);
    if (seen.code === 0) {
      if (seen.stdout.trim() !== name) throw new LabError(`The Docker volume ${volume} exists and does not belong to this lab.`);
      return false;
    }
    await this.ok(["volume", "create", "--label", `${LAB_LABEL}=${name}`, volume]);
    return true;
  }

  /** Containers of one lab, or of every lab, found by label: a name alone could belong to something else. */
  async containers(filter: { readonly name?: string; readonly role?: string; readonly running?: boolean }): Promise<string[]> {
    const out = await this.ok([
      "ps", "--quiet", ...(filter.running ? [] : ["--all"]),
      "--filter", filter.name === undefined ? `label=${LAB_LABEL}` : `label=${LAB_LABEL}=${filter.name}`,
      ...(filter.role === undefined ? [] : ["--filter", `label=${LAB_ROLE_LABEL}=${filter.role}`]),
    ]);
    return out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  }

  async removeContainers(name: string): Promise<void> {
    const ids = await this.containers({ name });
    await this.remove(ids);
  }

  /** Remove containers. One that is going away by itself makes `docker rm` fail, and that is no reason to stop. */
  async remove(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const out = await this.raw(["rm", "--force", ...ids]);
    const real = out.stderr.split("\n").filter((line) => line.trim() !== "" && !/No such container|is already in progress/i.test(line));
    if (out.code !== 0 && real.length > 0) throw new LabError(`docker rm failed: ${lastLines(real.join("\n"))}`, 1);
  }
}

export function labels(name: string, role: string): string[] {
  return ["--label", `${LAB_LABEL}=${name}`, "--label", `${LAB_ROLE_LABEL}=${role}`];
}

export function lastLines(text: string, count = 3): string {
  return text.trim().split("\n").slice(-count).join(" ").slice(-600);
}
