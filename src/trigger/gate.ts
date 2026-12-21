// Flow 562 (AC7, AC8): pinning, verifying and running a schedule's gate.
//
// A gate is a command the OPERATOR confirms on the schedule's card. keryx runs it
// before the model turn to find out whether there is work. It runs the way a granted
// tool runs (`../commands/trigger-agent-task.ts`), because it has the same trust: it is
// the operator's own command, not the model's, and it may need the operator's network
// and credentials (`gh pr list`, `curl` with a token) to answer.
//
//   - NO SANDBOX. The gate runs outside the unattended sandbox, as the operator, with
//     the environment the timer gives keryx, on the host network. That is why everything
//     about WHAT runs is pinned and signed:
//   - the argv is part of the signed schedule content (`./config.ts`
//     `scheduleContentCanonical` covers the whole `action`), so editing the command or
//     an argument after confirmation refuses the run (`grants-changed`);
//   - the program is pinned like a granted binary (`./granted-binary.ts`): realpath,
//     sha256, inode, mtime, a `#!` script's interpreter too, outside the project, no shim;
//   - every argument that is an absolute path to a file is pinned the same way, so the
//     script a gate hands to an interpreter cannot be swapped after confirmation; an
//     argument that names the project (or a path inside it) is refused outright, because
//     an agent can edit the project;
//   - it runs with `spawn` (no shell) from an empty keryx-owned directory, in its own
//     process group, with a wall-clock timeout and a stdout cap; on either, the whole
//     group is killed;
//   - `KERYX_TOOL_CALL=1` is set, so a keryx the gate starts refuses to create or change
//     a schedule.
//
// The model never chooses or changes any of it: the gate runs before the turn, and its
// output reaches the model only as a redacted, bounded list of items framed as data.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import type { AgentTaskGate } from "./config";
import {
  checkFile,
  identityOf,
  pinFile,
  pinGrantedBinary,
  realOr,
  resolveOnPath,
  resolvesInsideProject,
  sameIdentity,
  verifyGrantedBinary,
  type BinaryPin,
  type FilePin,
  type VerifiedFile,
} from "./granted-binary";
import type { GateRawResult } from "./gate-guard";

/** stderr kept for classification and the record (its tail). */
const GATE_STDERR_KEEP_BYTES = 16 * 1024;

function isRegularFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Why `arg` may not be a gate argument, or `undefined`. An argument that names the
 * project — the root itself, a path inside it, or a `--flag=/project/...` that embeds
 * it — would let whoever edits the project steer a command that runs with the
 * operator's credentials.
 */
export function gateArgumentProblem(projectRoot: string, arg: string): string | undefined {
  const roots = [...new Set([path.resolve(projectRoot), realOr(projectRoot)])];
  if (roots.some((root) => arg.includes(root))) {
    return `"${arg}" names this project — a gate runs outside the sandbox with your credentials, so it may not read or run project files (an agent can edit them)`;
  }
  if (path.isAbsolute(arg) && resolvesInsideProject(projectRoot, arg)) {
    return `"${arg}" resolves inside this project — a gate may not read or run project files (an agent can edit them)`;
  }
  return undefined;
}

/**
 * Pin a gate when the schedule is drafted. `command[0]` is a program name (searched on
 * PATH) or an absolute path. Returns the stored `{argv, pin, argPins?}`, or every problem.
 */
export function pinGate(
  command: readonly string[],
  projectRoot: string,
  pathEnv: string | undefined = process.env["PATH"],
): { readonly ok: true; readonly gate: Pick<AgentTaskGate, "argv" | "pin" | "argPins"> } | { readonly ok: false; readonly problems: readonly string[] } {
  const program = command[0];
  if (program === undefined || program.length === 0) return { ok: false, problems: ["gate: name the program to run"] };
  const bin = path.isAbsolute(program) ? program : resolveOnPath(program, pathEnv);
  if (bin === undefined) return { ok: false, problems: [`gate: "${program}" is not on PATH`] };
  const problems: string[] = [];
  const pinned = pinGrantedBinary(path.basename(bin), bin, projectRoot, pathEnv);
  let pin: BinaryPin | undefined;
  if (!pinned.ok) problems.push(`gate: ${pinned.reason}`);
  else pin = pinned.pin;
  const argPins: Record<string, FilePin> = {};
  command.slice(1).forEach((arg, offset) => {
    const index = offset + 1;
    const problem = gateArgumentProblem(projectRoot, arg);
    if (problem !== undefined) {
      problems.push(`gate: argument ${index}: ${problem}`);
      return;
    }
    if (path.isAbsolute(arg) && isRegularFile(arg)) {
      try {
        argPins[String(index)] = pinFile(arg);
      } catch (error) {
        problems.push(`gate: argument ${index}: ${arg} could not be read (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  });
  if (problems.length > 0 || pin === undefined) return { ok: false, problems };
  return { ok: true, gate: { argv: [bin, ...command.slice(1)], pin, ...(Object.keys(argPins).length > 0 ? { argPins } : {}) } };
}

/**
 * Re-check a stored gate before it runs (and before a paused schedule is resumed): the
 * program and every pinned argument file must be exactly what was confirmed, no argument
 * may name the project, and no absolute-path argument may name a file that was not
 * pinned. Returns the realpath to execute and the files to re-check right before exec.
 */
export async function verifyGate(
  gate: AgentTaskGate,
  projectRoot: string,
  pathEnv: string | undefined = process.env["PATH"],
): Promise<{ readonly ok: true; readonly bin: string; readonly files: readonly VerifiedFile[] } | { readonly ok: false; readonly reason: string }> {
  const program = gate.argv[0];
  if (program === undefined) return { ok: false, reason: "the gate has no program" };
  const main = await verifyGrantedBinary(path.basename(program), program, gate.pin, projectRoot, pathEnv);
  if (!main.ok) return { ok: false, reason: `gate: ${main.reason}` };
  const files: VerifiedFile[] = [...main.files];
  for (let index = 1; index < gate.argv.length; index += 1) {
    const arg = gate.argv[index]!;
    const problem = gateArgumentProblem(projectRoot, arg);
    if (problem !== undefined) return { ok: false, reason: `gate argument ${index}: ${problem}` };
    const pin = gate.argPins?.[String(index)];
    if (pin !== undefined) {
      const checked = await checkFile(`gate argument ${index}`, arg, pin);
      if (!checked.ok) return { ok: false, reason: checked.reason };
      files.push({ file: pin.realpath, identity: checked.identity });
    } else if (path.isAbsolute(arg) && isRegularFile(arg)) {
      return { ok: false, reason: `gate argument ${index} "${arg}" is a file that was not pinned when the schedule was confirmed` };
    }
  }
  return { ok: true, bin: main.realpath, files };
}

/** The first verified file whose identity changed since {@link verifyGate}, or `undefined`. */
export function changedSinceVerified(files: readonly VerifiedFile[]): string | undefined {
  return files.find((f) => !sameIdentity(f.identity, identityOf(f.file)))?.file;
}

export interface GateRunOptions {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
}

/**
 * Run the gate: `spawn` with no shell, in its own process group. On the timeout or the
 * stdout cap the whole group is killed (SIGKILL); when the gate exits, any process it
 * left behind in its group is killed too.
 */
export function runGateProcess(bin: string, args: readonly string[], options: GateRunOptions): Promise<GateRawResult> {
  return new Promise((resolve) => {
    const groups = process.platform !== "win32";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [...args], {
        cwd: options.cwd,
        env: { ...options.env, KERYX_TOOL_CALL: "1" } as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: groups,
        shell: false,
      });
    } catch (error) {
      resolve({ exitCode: null, timedOut: false, outputCapped: false, stdout: "", stderr: "", spawnError: error instanceof Error ? error.message : String(error) });
      return;
    }
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = Buffer.alloc(0);
    let timedOut = false;
    let outputCapped = false;
    let spawnError: string | undefined;
    let settled = false;
    const killGroup = (): void => {
      if (child.pid === undefined) return;
      try {
        if (groups) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (outputCapped) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxStdoutBytes) {
        outputCapped = true;
        killGroup();
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]);
      if (stderr.length > GATE_STDERR_KEEP_BYTES) stderr = stderr.subarray(stderr.length - GATE_STDERR_KEEP_BYTES);
    });
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killGroup();
      resolve({
        exitCode,
        timedOut,
        outputCapped,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: stderr.toString("utf8"),
        ...(spawnError !== undefined ? { spawnError } : {}),
      });
    };
    child.on("error", (error) => {
      spawnError = error.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
