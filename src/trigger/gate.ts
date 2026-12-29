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
//   - every path an argument hands over — the argument itself, the value of a
//     `--flag=value` / `name=value`, the value glued to a short flag (`-fVALUE`) — is
//     checked: an absolute path to an existing regular file is pinned the same way, so the
//     script a gate hands to an interpreter cannot be swapped after confirmation; a path
//     that names a directory or device (other than `/dev/null`) is refused, because it
//     cannot be pinned; a path that names the project (or a path inside it, on a path
//     boundary, through symlinks too) is refused outright, because an agent can edit the
//     project; a relative path with a `..` segment is refused, because the gate runs from
//     an empty keryx-owned directory and `..` would climb out of it. A path that names no
//     file at confirmation (`gh api /repos/o/r/pulls`) is allowed, but a file that later
//     appears there refuses the run, and so does any change to a pinned one: a gate may
//     not create or rewrite the files its arguments name (its state belongs in `handled:`
//     lines). The card says which files are pinned;
//   - it runs with `spawn` (no shell) from an empty keryx-owned directory, in its own
//     process group. The wait is bounded whatever the gate leaves behind: on the timeout
//     or the stdout/stderr cap the group is killed and the run settles at once; after the
//     gate exits, a leftover process still holding its output gets a short grace, then the
//     group is killed and the run settles with the gate's exit code;
//   - `KERYX_TOOL_CALL=1` is set, so a keryx the gate starts refuses to create or change
//     a schedule.
//
// A gate may instead carry its script inline (`AgentTaskGate.script`). The text is part of the
// signed content and is printed in full on the card; only its interpreter is a file to pin. An
// agent may WRITE such a script (`schedule_create`), and the operator's yes to the card that
// shows it is what makes it theirs.
//
// The scheduled model never chooses or changes any of it: the gate runs before the turn, and its
// output reaches the model only as a redacted, bounded list of items framed as data.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import type { AgentTaskGate } from "./config";
import {
  checkFile,
  identityOf,
  isInside,
  pinFile,
  pinGrantedBinary,
  realOr,
  resolveOnPath,
  sameIdentity,
  verifyGrantedBinary,
  type BinaryPin,
  type FilePin,
  type VerifiedFile,
} from "./granted-binary";
import type { GateRawResult } from "./gate-guard";

/** stderr kept for classification and the record (its tail). */
const GATE_STDERR_KEEP_BYTES = 16 * 1024;
/** A gate's stderr past this many bytes is an `output-cap` failure, like stdout past its cap. */
export const GATE_MAX_STDERR_BYTES = 1024 * 1024;
/** After the gate exits, how long a leftover process may keep its output open before keryx stops waiting. */
export const GATE_EXIT_GRACE_MS = 1000;
/** The only non-regular file an argument may name: a sink, nothing to swap. */
const ALLOWED_SPECIAL_FILES = new Set(["/dev/null"]);
/** What a gate is told about writing to its own argument files (`verifyGate` refusals). */
const REWRITE_NOTE = "a gate may not create or rewrite the files its arguments name (keep its state in handled: lines); re-create the schedule to confirm the new file";

/**
 * The paths one argument can hand to the program: the argument itself, the text after its
 * first `=` (`--rcfile=/x`, `name=/x`), and the text after a short flag (`-f/x`). A
 * relative one resolves in the gate's working directory, a fresh empty keryx-owned
 * directory. Paths inside free text (shell code given to `sh -c`) are not extracted: the
 * documented honest limit covers what a gate opens by itself.
 */
export function gateArgumentPaths(arg: string): string[] {
  const out = new Set<string>([arg]);
  const eq = arg.indexOf("=");
  if (eq >= 0 && eq < arg.length - 1) out.add(arg.slice(eq + 1));
  const short = /^-[A-Za-z0-9](.+)$/s.exec(arg);
  if (short !== null) out.add(short[1]!);
  return [...out];
}

/** The project root as given and through its symlinks. */
function projectRoots(projectRoot: string): string[] {
  return [...new Set([path.resolve(projectRoot), realOr(projectRoot)])];
}

/**
 * Does `text` mention `root` as a path — followed by the end, a separator, or a character
 * that cannot continue a file name? `/home/u/proj-tools` and `/home/u/proj2` do not
 * mention `/home/u/proj`; `source /home/u/proj/x.sh` and `'/home/u/proj'` do.
 */
function mentionsRoot(text: string, root: string): boolean {
  for (let at = text.indexOf(root); at >= 0; at = text.indexOf(root, at + 1)) {
    const after = text[at + root.length];
    if (after === undefined || after === "/" || after === path.sep || !/[A-Za-z0-9._~+-]/.test(after)) return true;
  }
  return false;
}

function climbsOut(relative: string): boolean {
  return relative.split(/[\\/]/).includes("..");
}

function insideProject(roots: readonly string[], candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const real = realOr(candidate);
  return roots.some((root) => isInside(root, resolved) || isInside(root, real));
}

/** `undefined` when nothing is at `file`; "file" for a regular file; otherwise what it is. */
function kindAt(file: string): "file" | "directory" | "special file" | undefined {
  try {
    const st = statSync(file);
    if (st.isFile()) return "file";
    return st.isDirectory() ? "directory" : "special file";
  } catch {
    return undefined;
  }
}

/** Why an inline script may not be a gate, or `undefined`: the same project rule as an argument's. */
export function gateScriptProjectProblem(projectRoot: string, script: string): string | undefined {
  if (!projectRoots(projectRoot).some((root) => mentionsRoot(script, root))) return undefined;
  return "the script names this project — a gate runs outside the sandbox with your credentials, so it may not read or run project files (an agent can edit them, `.git/config` included); ask the remote instead (`git ls-remote <url>`, `gh`)";
}

/**
 * Why `arg` may not be a gate argument, or `undefined`. An argument that names the
 * project — the root itself, a path inside it (as given or through a symlink), or a
 * `--flag=/project/...` / `-f/project/...` that hands one over — would let whoever edits
 * the project steer a command that runs with the operator's credentials. The comparison
 * is on path boundaries, never a text prefix. A relative path with `..` is refused: the
 * gate's working directory is empty and keryx's, so `..` can only climb out of it.
 */
export function gateArgumentProblem(projectRoot: string, arg: string): string | undefined {
  const roots = projectRoots(projectRoot);
  if (roots.some((root) => mentionsRoot(arg, root))) {
    return `"${arg}" names this project — a gate runs outside the sandbox with your credentials, so it may not read or run project files (an agent can edit them)`;
  }
  for (const candidate of gateArgumentPaths(arg)) {
    if (!path.isAbsolute(candidate)) {
      if (climbsOut(candidate)) {
        return `"${arg}" climbs out of the gate's empty working directory ("..") — name the file by its absolute path`;
      }
      continue;
    }
    if (insideProject(roots, candidate)) {
      return `"${arg}" resolves inside this project — a gate may not read or run project files (an agent can edit them)`;
    }
  }
  return undefined;
}

/** The absolute paths `arg` hands over that name something other than a regular file (`/dev/null` aside). */
function unpinnablePaths(arg: string): { readonly file: string; readonly kind: string }[] {
  const out: { file: string; kind: string }[] = [];
  for (const candidate of gateArgumentPaths(arg)) {
    if (!path.isAbsolute(candidate) || ALLOWED_SPECIAL_FILES.has(path.resolve(candidate))) continue;
    const kind = kindAt(candidate);
    if (kind !== undefined && kind !== "file") out.push({ file: candidate, kind });
  }
  return out;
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
    for (const bad of unpinnablePaths(arg)) {
      problems.push(`gate: argument ${index}: "${arg}" names ${bad.file}, a ${bad.kind}, not a regular file — keryx can pin only a regular file, so a gate may not be handed a directory or device (/dev/null aside)`);
    }
    const files = gateArgumentPaths(arg).filter((candidate) => path.isAbsolute(candidate) && kindAt(candidate) === "file");
    if (files.length > 1) {
      problems.push(`gate: argument ${index}: "${arg}" names more than one file (${files.join(", ")}) — pass each file as its own argument`);
      return;
    }
    const file = files[0];
    if (file === undefined) return;
    try {
      argPins[String(index)] = pinFile(file);
    } catch (error) {
      problems.push(`gate: argument ${index}: ${file} could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
  });
  if (problems.length > 0 || pin === undefined) return { ok: false, problems };
  return { ok: true, gate: { argv: [bin, ...command.slice(1)], pin, ...(Object.keys(argPins).length > 0 ? { argPins } : {}) } };
}

/**
 * Re-check a stored gate before it runs (and before a paused schedule is resumed): the
 * program and every pinned argument file must be exactly what was confirmed, no argument
 * may name the project, and no path an argument hands over may name a file that was not
 * pinned (or a directory or device). Returns the realpath to execute and the files to
 * re-check right before exec.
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
  const scriptProblem = gate.script === undefined ? undefined : gateScriptProjectProblem(projectRoot, gate.script);
  if (scriptProblem !== undefined) return { ok: false, reason: `gate: ${scriptProblem}` };
  for (let index = 1; index < gate.argv.length; index += 1) {
    const arg = gate.argv[index]!;
    const problem = gateArgumentProblem(projectRoot, arg);
    if (problem !== undefined) return { ok: false, reason: `gate argument ${index}: ${problem}` };
    const bad = unpinnablePaths(arg)[0];
    if (bad !== undefined) return { ok: false, reason: `gate argument ${index} "${arg}" names ${bad.file}, now a ${bad.kind} — keryx can pin only a regular file` };
    const candidates = gateArgumentPaths(arg).filter((candidate) => path.isAbsolute(candidate));
    const pin = gate.argPins?.[String(index)];
    let pinned: string | undefined;
    if (pin !== undefined) {
      pinned = candidates.find((candidate) => realOr(candidate) === pin.realpath);
      if (pinned === undefined) {
        return { ok: false, reason: `gate argument ${index} "${arg}" no longer names the pinned file ${pin.realpath} — ${REWRITE_NOTE}` };
      }
      const checked = await checkFile(`gate argument ${index}`, pinned, pin);
      if (!checked.ok) return { ok: false, reason: `${checked.reason} — ${REWRITE_NOTE}` };
      files.push({ file: pin.realpath, identity: checked.identity });
    }
    const unpinned = candidates.find((candidate) => candidate !== pinned && kindAt(candidate) === "file");
    if (unpinned !== undefined) {
      return { ok: false, reason: `gate argument ${index} "${arg}" names ${unpinned}, a file that was not there when the schedule was confirmed — ${REWRITE_NOTE}` };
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
  /** Default {@link GATE_MAX_STDERR_BYTES}. */
  readonly maxStderrBytes?: number;
  /** Default {@link GATE_EXIT_GRACE_MS}. */
  readonly exitGraceMs?: number;
}

/**
 * Run the gate: `spawn` with no shell, in its own process group. The returned promise
 * settles within the timeout (plus the exit grace) whatever the gate leaves behind:
 *
 *   - on the timeout or a stdout/stderr cap: the group is killed (SIGKILL), our ends of
 *     the pipes are destroyed and the run settles at once — a descendant that left the
 *     group (`setsid`) and still holds the pipe cannot delay it;
 *   - when the gate exits: its output gets {@link GATE_EXIT_GRACE_MS} to drain (a leftover
 *     process may hold the pipe open), then the run settles with the gate's exit code — also
 *     when the timeout fires during that grace: a gate that already exited did not time out;
 *   - on settling, a group that may still have members is killed. Before the gate is
 *     reaped its group surely exists; after, only while a member lives, so it is probed
 *     first (signal 0) — an empty group's id may be recycled, and is never signalled blind.
 */
export function runGateProcess(bin: string, args: readonly string[], options: GateRunOptions): Promise<GateRawResult> {
  return new Promise((resolve) => {
    const groups = process.platform !== "win32";
    const maxStderrBytes = options.maxStderrBytes ?? GATE_MAX_STDERR_BYTES;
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
    const stderrTail: Buffer[] = [];
    let stderrKept = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let outputCapped = false;
    let spawnError: string | undefined;
    let settled = false;
    let exited = false;
    /** The code the `exit` event reported; kept so a timeout during the grace cannot lose it. */
    let exitedWith: number | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const killGroup = (): void => {
      const pid = child.pid;
      if (pid === undefined) return;
      if (groups) {
        try {
          process.kill(-pid, "SIGKILL");
          return;
        } catch {
          // no such group (already empty): fall back to the leader, if it is still ours
        }
      }
      if (!exited) {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }
    };
    /** After the gate was reaped: does its group still have a member? */
    const groupHasMembers = (): boolean => {
      if (!groups || child.pid === undefined) return false;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      if (!exited || groupHasMembers()) killGroup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const stderr = Buffer.concat(stderrTail);
      resolve({
        exitCode,
        timedOut,
        outputCapped,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: stderr.subarray(Math.max(0, stderr.length - GATE_STDERR_KEEP_BYTES)).toString("utf8"),
        ...(spawnError !== undefined ? { spawnError } : {}),
      });
    };
    const timer = setTimeout(() => {
      // The gate already exited and only the grace for its pipes was running: that is not a
      // timeout, and the exit code it returned stands.
      if (exited) {
        finish(exitedWith);
        return;
      }
      timedOut = true;
      finish(null);
    }, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxStdoutBytes) {
        outputCapped = true;
        finish(null);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (settled) return;
      stderrBytes += chunk.length;
      if (stderrBytes > maxStderrBytes) {
        outputCapped = true;
        finish(null);
        return;
      }
      // Keep only the tail: drop whole chunks from the front while the rest still covers it.
      stderrTail.push(chunk);
      stderrKept += chunk.length;
      while (stderrTail.length > 1 && stderrKept - stderrTail[0]!.length >= GATE_STDERR_KEEP_BYTES) {
        stderrKept -= stderrTail.shift()!.length;
      }
    });
    child.on("error", (error) => {
      spawnError = error.message;
      finish(null);
    });
    child.on("exit", (code) => {
      exited = true;
      exitedWith = code;
      graceTimer = setTimeout(() => finish(code), options.exitGraceMs ?? GATE_EXIT_GRACE_MS);
    });
    child.on("close", (code) => finish(code));
  });
}
