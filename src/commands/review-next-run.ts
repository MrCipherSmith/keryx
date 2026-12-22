// Flow 567 (T5): the spawner `keryx review next --run` uses — each reviewer is a headless, read-only `keryx shell`.
//
// Outside a session there is no `spawn_subagent` to call, so each reviewer runs as its own `keryx shell --no-tui
// --agent --print` child of THIS keryx build (`keryxSelfCommand`), with every tool that writes, runs a command, reaches
// the network, asks a question or spawns further children denied by name. Its printed reply is the result the
// dispatch core saves to the driver's `result`.

import { keryxSelfCommand } from "../harness/tool/builtin/metaproject-tools";
import type { DispatchWaveDeps, ReviewerSpawn } from "../review/dispatch-wave";

/** Tools a reviewer child never gets: it reads, and nothing else. */
export const REVIEWER_CHILD_DENIED_TOOLS = ["shell_exec", "apply_patch", "spawn_subagent", "review_dispatch", "web_fetch", "web_search", "ask_user"] as const;
/** The longest one reviewer child may run. */
export const REVIEWER_CHILD_TIMEOUT_MS = 15 * 60_000;
/** The most of a child's stdout kept; the rest is dropped and marked. */
const REVIEWER_CHILD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** The tail of stderr kept for a failure message. */
const STDERR_TAIL_BYTES = 4_000;

const RATE_LIMIT = /\b(rate[- ]?limit(?:ed)?|too many requests|overloaded|429)\b/i;

/** The argv after `keryx` for one reviewer child. */
export function reviewerChildArgv(request: ReviewerSpawn): string[] {
  const { model } = request;
  return [
    "shell",
    "--no-tui",
    "--agent",
    "--ask",
    "--deny-tools",
    REVIEWER_CHILD_DENIED_TOOLS.join(","),
    ...(model.provider !== undefined && model.model !== undefined && model.inherit !== true ? ["--provider", model.provider, "--model", model.model] : []),
    "--print",
    request.task,
  ];
}

/** Reads a stream into at most `cap` bytes, counting what it dropped. */
async function readCapped(stream: ReadableStream<Uint8Array>, cap: number, keep: "head" | "tail"): Promise<string> {
  const chunks: Uint8Array[] = [];
  let held = 0;
  let dropped = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    held += chunk.byteLength;
    while (held > cap && chunks.length > 0) {
      if (keep === "tail") {
        const first = chunks.shift() as Uint8Array; // non-empty: the loop condition holds
        held -= first.byteLength;
        dropped += first.byteLength;
      } else {
        const last = chunks.pop() as Uint8Array; // non-empty: the loop condition holds
        held -= last.byteLength;
        dropped += last.byteLength;
      }
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return dropped === 0 ? text : keep === "head" ? `${text}\n…(${dropped} bytes dropped)` : text;
}

/** A spawner over headless `keryx shell` children, run from the project root. */
export function cliReviewerSpawner(command: readonly string[] = keryxSelfCommand()): DispatchWaveDeps["spawn"] {
  return async (request) => {
    const proc = Bun.spawn([...command, ...reviewerChildArgv(request)], {
      cwd: request.projectRoot,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: REVIEWER_CHILD_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      readCapped(proc.stdout, REVIEWER_CHILD_MAX_OUTPUT_BYTES, "head"),
      readCapped(proc.stderr, STDERR_TAIL_BYTES, "tail"),
      proc.exited,
    ]);
    if (exitCode === 0) return { text: stdout };
    if (RATE_LIMIT.test(stderr) || RATE_LIMIT.test(stdout)) return { text: `STATUS: RATE_LIMITED\n${stderr.trim() || stdout.trim()}` };
    throw new Error(`keryx shell for ${request.reviewer} exited ${exitCode}${proc.signalCode ? ` (${proc.signalCode})` : ""}: ${(stderr.trim() || stdout.trim()).slice(-600)}`);
  };
}
