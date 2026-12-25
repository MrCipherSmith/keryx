// Flow 567 (T5): the spawner `keryx review next --run` uses — each reviewer is a headless, read-only `keryx shell`.
//
// Outside a session there is no `spawn_subagent` to call, so each reviewer runs as its own `keryx shell --no-tui
// --agent --print` child of THIS keryx build (`keryxSelfCommand`), and it gets the tools on one list only: a tool added
// to keryx later, or one of a connected server, is withheld until somebody puts it there. Its reply and token use are read
// from its `--events-file`, never from the session it renders, and saved to the driver's `result`.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { keryxSelfCommand } from "../harness/tool/builtin/metaproject-tools";
import { saveDispatchRecord } from "../harness/tool/builtin/spawn-subagent-tool";
import { classifyReply, type DispatchWaveDeps, type ReviewerSpawn, type SpawnReply } from "../review/dispatch-wave";

/**
 * The only tools a reviewer child gets: what a read-only `spawn_subagent` child has, and the working memory of its own
 * temporary session (`slate_note` writes there, never into the project).
 */
export const REVIEWER_CHILD_ALLOWED_TOOLS = [
  "get_cwd", "list_dir", "read_file", "search_code", "graph_find", "graph_query", "graph_symbol", "graph_affected", "graph_path",
  "repomap", "test_related", "health_status", "memory_search", "read_wiki", "wiki_ask", "wiki_evidence", "wiki_backlinks",
  "wiki_freshness", "wiki_resolve", "flow_status", "skills_catalog", "skill_load", "skills_resolve_context",
  "slate_read", "slate_note", "slate_trail", "recall_step", "history_search",
] as const;
/**
 * The longest one model request of a reviewer child waits for retries. The wave retries a rate-limited reviewer itself,
 * after the provider's `retry-after`, so a child that kept trying would hold every other reviewer's result.
 */
export const REVIEWER_CHILD_RETRY_LIMIT_SECONDS = 60;
/** The longest one reviewer child may run. */
export const REVIEWER_CHILD_TIMEOUT_MS = 15 * 60_000;
/** The most of a child's stdout kept; the rest is dropped and marked. */
const REVIEWER_CHILD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** The tail of stderr kept for a failure message. */
const STDERR_TAIL_BYTES = 4_000;

const RATE_LIMIT = /\b(rate[- ]?limit(?:ed)?|too many requests|overloaded|429)\b/i;

/** The argv after `keryx` for one reviewer child. */
export function reviewerChildArgv(request: ReviewerSpawn, eventsFile: string): string[] {
  const { model } = request;
  return [
    "shell",
    "--no-tui",
    "--agent",
    "--ask",
    "--allow-tools",
    REVIEWER_CHILD_ALLOWED_TOOLS.join(","),
    "--retry-limit",
    String(REVIEWER_CHILD_RETRY_LIMIT_SECONDS),
    ...(model.provider !== undefined && model.model !== undefined && model.inherit !== true ? ["--provider", model.provider, "--model", model.model] : []),
    "--events-file",
    eventsFile,
    "--events-max-field",
    String(REVIEWER_CHILD_EVENT_FIELD),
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

/** The per-field cap of the child's events file: its final text must never be clipped, or the result object is cut. */
const REVIEWER_CHILD_EVENT_FIELD = 4 * 1024 * 1024;

/** What a reviewer child did, read from its events file. */
export type ReviewerChildRun = {
  /** The child's last assistant text: the reply, without the banner, tool lines or indentation of the rendered session. */
  text: string;
  /** Summed over the child's provider requests; absent when none reported any. */
  usage?: { tokens_in: number; tokens_out: number; model?: string };
  /** The turn ran to its end; false for a child that was killed or crashed. */
  ended: boolean;
  errorMessage?: string;
};

type ChildEvent = {
  type?: unknown;
  text?: unknown;
  provider?: unknown;
  model?: unknown;
  errorMessage?: unknown;
  usage?: { inputTokens?: unknown; outputTokens?: unknown };
};

function parseChildEvent(line: string): ChildEvent | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" ? value : undefined;
  } catch {
    return undefined; // a blank line, or the torn last line of a killed child
  }
}

const tokenCount = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Folds the child's `--events-file` NDJSON. */
export function readReviewerChildEvents(ndjson: string): ReviewerChildRun {
  const run: ReviewerChildRun = { text: "", ended: false };
  let model: string | undefined;
  for (const line of ndjson.split("\n")) {
    const event = parseChildEvent(line);
    if (event === undefined) continue;
    if (event.type === "turn_start" && typeof event.provider === "string" && typeof event.model === "string") model = `${event.provider}/${event.model}`;
    if (event.type === "assistant" && typeof event.text === "string" && event.text.trim() !== "") run.text = event.text;
    if (event.type === "usage") {
      const tokensIn = tokenCount(event.usage?.inputTokens);
      const tokensOut = tokenCount(event.usage?.outputTokens);
      if (tokensIn !== undefined || tokensOut !== undefined) {
        run.usage = { tokens_in: (run.usage?.tokens_in ?? 0) + (tokensIn ?? 0), tokens_out: (run.usage?.tokens_out ?? 0) + (tokensOut ?? 0) };
      }
    }
    if (event.type === "turn_end") {
      run.ended = true;
      if (typeof event.errorMessage === "string") run.errorMessage = event.errorMessage;
    }
  }
  if (run.usage !== undefined && model !== undefined) run.usage.model = model;
  return run;
}

/** The shell's own error and retry notices in its rendered output; a tool result that mentions a limit is not one. */
const shellNotices = (stdout: string): string =>
  stdout.split("\n").map((line) => line.trim()).filter((line) => /^\[(?:error|recovering)\]/.test(line)).join("\n");

/**
 * The environment of one reviewer child. Its data directory is a private temporary one, so its session (which it needs:
 * the slate and `recall_step` live there) never joins the operator's project sessions; credentials and settings stay in
 * the config directory. It stays off the agent bus: a wave would otherwise announce itself to every open shell.
 */
export function reviewerChildEnv(dataDir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, KERYX_DATA_DIR: dataDir, KERYX_BUS: "off" };
}

/** A spawner over headless `keryx shell` children, run from the project root. */
export function cliReviewerSpawner(command: readonly string[] = keryxSelfCommand()): DispatchWaveDeps["spawn"] {
  return async (request) => {
    const scratch = await mkdtemp(path.join(tmpdir(), "keryx-reviewer-"));
    try {
      return await runReviewerChild(command, request, scratch);
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

async function runReviewerChild(command: readonly string[], request: ReviewerSpawn, scratch: string): Promise<SpawnReply> {
  const eventsFile = path.join(scratch, "events.ndjson");
  const proc = Bun.spawn([...command, ...reviewerChildArgv(request, eventsFile)], {
    cwd: request.projectRoot,
    env: reviewerChildEnv(path.join(scratch, "data")),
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
  const run = readReviewerChildEvents(await readFile(eventsFile, "utf8").catch(() => ""));
  const complete = exitCode === 0 && run.ended && run.errorMessage === undefined;
  // Saved as `spawn_subagent` saves a child's: the reply, then its `KERYX_USAGE` line; an earlier attempt's usage at the
  // same path is kept. A child that did not finish is saved too when it left text or cost something.
  if (complete || run.text !== "" || run.usage !== undefined) {
    const saved = await saveDispatchRecord(request.resultPath, {
      text: run.text,
      final: complete,
      usage: run.usage === undefined ? undefined : { ...run.usage, ...(complete ? {} : { partial: true as const }) },
    });
    if ("error" in saved) throw new Error(`reply not saved to ${request.resultFile}: ${saved.error}`);
  }
  const notices = [run.errorMessage, shellNotices(stdout), stderr.trim()].filter(Boolean).join("\n");
  if ((!complete || classifyReply(run.text) !== "ok") && RATE_LIMIT.test(notices)) return { text: `STATUS: RATE_LIMITED\n${notices}`, saved: true };
  if (complete) return { text: run.text, saved: true };
  const how = exitCode !== 0 ? `exited ${exitCode}${proc.signalCode ? ` (${proc.signalCode})` : ""}` : run.ended ? "failed" : "ended without recording a turn";
  throw new Error(`keryx shell for ${request.reviewer} ${how}: ${(notices || stdout.trim()).slice(-600)}`);
}
