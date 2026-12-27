// Metaproject read-only tools for interactive agent mode (flow 035 / SA-01 Flow B).
//
// These give the agent keryx's differentiator — code search, graph blast-radius,
// project memory, whole-graph queries, and wiki pages. The tools are a THIN
// PROJECTION of the single metaproject-operation descriptor source
// (metaproject-operations.ts), so adding an operation once surfaces it here.
//
// `search_code` degrades to a FIXED keryx read-only subcommand, run as a subprocess
// with an ARGV ARRAY (never a shell string, so a pattern or path argument can never
// inject a command), when the port returns an error.

import { existsSync } from "node:fs";
import { isCompiledBinaryEntry } from "../../../lib/self-invocation";
import { SAFE_BUN_SPAWN_ARGS } from "../../../lib/safe-exec";
import { resolve } from "node:path";
import { ENV_REVIEW_CALLER, ENV_REVIEW_RECORDED } from "../../../review/orchestrator-log";
import {
  METAPROJECT_OPERATIONS,
  formatAffected,
  formatMemory,
  toInteractiveTools,
} from "../metaproject-operations";
import type {
  GraphAffectedResult,
  MemorySearchResult,
  MetaprojectPort,
  SearchCodeResult,
} from "../metaproject-port";
import { confineToRoot } from "./interactive-tools";
import type { InteractiveTool, InteractiveToolResult } from "./interactive-tools";

// Re-export the formatters for backward compatibility with existing importers.
export { formatAffected, formatMemory };
export type { GraphAffectedResult, MemorySearchResult };

/** Runs `keryx <args>` and returns the captured output (or an error result). */
export type KeryxRunner = (args: string[]) => Promise<InteractiveToolResult>;

const MAX_OUTPUT_BYTES = 20_000;

/**
 * Signature of "ripgrep is unavailable" across the paths it can surface on: the
 * bare `Bun.spawn` throw (`Executable not found in $PATH: "rg"`), a generic
 * ENOENT, and the graceful `keryx ctx rg` exit message (see `MISSING_RG_MESSAGE`
 * in commands/ctx.ts). Matched only against ALREADY-failing results, so a normal
 * search result that merely contains "not found" is never rewritten.
 */
const RG_UNAVAILABLE_SIGNATURE =
  /ripgrep \(rg\) is not installed|Executable not found[^\n]*\brg\b|\brg\b[^\n]*\bENOENT\b|\bENOENT\b[^\n]*\brg\b/i;

/**
 * The model-facing diagnosis when `search_code` cannot run because ripgrep is
 * missing. Unlike the CLI message it names the *tools* the model can fall back
 * to, so the model changes approach instead of hammering a dead tool.
 */
export const SEARCH_CODE_RG_UNAVAILABLE_MESSAGE =
  "ripgrep (rg) is not installed or not on PATH, and search_code needs it. Install it " +
  "(`brew install ripgrep` / `apt install ripgrep`), or use read_file and list_dir to " +
  "inspect files directly instead of retrying search_code.";

/**
 * Rewrite a failed `search_code` result whose error is "ripgrep missing" into the
 * actionable {@link SEARCH_CODE_RG_UNAVAILABLE_MESSAGE}; pass anything else through
 * unchanged. Only error results are inspected, so successful searches are untouched.
 */
export function normalizeSearchResult(result: InteractiveToolResult): InteractiveToolResult {
  if (result.isError && RG_UNAVAILABLE_SIGNATURE.test(result.output)) {
    return { output: SEARCH_CODE_RG_UNAVAILABLE_MESSAGE, isError: true };
  }
  return result;
}

/**
 * keryx's CLI entry, derived from where this module lives rather than from a
 * file name: `src/cli.ts` three directories up in the source tree, and `cli.js`
 * beside it in the bundle (`dist/`, where every module shares one directory).
 */
const KERYX_ENTRIES: readonly string[] = [
  resolve(import.meta.dir, "..", "..", "..", "cli.ts"),
  resolve(import.meta.dir, "cli.js"),
];

/**
 * The argv that runs THIS keryx, not whichever `keryx` PATH resolves.
 *
 * The runner used to spawn `keryx` from PATH, which is routinely a different build
 * from the one running: the installed release lags the tree (memory:
 * `constraints/stale-installed-keryx-binary.md`), and in the arena a shell run
 * from source had its tools answered by the 0.2.84 release. Three shapes of
 * "this keryx":
 *
 * - from source or an npm install — `Bun.main` is the CLI entry script
 *   (`src/cli.ts`, or `dist/cli.js`, which is the package's `bin`), run by the
 *   same bun that is running now;
 * - a standalone compiled binary — `Bun.main` lives in bun's embedded filesystem
 *   and the executable IS keryx;
 * - anything else (a library consumer, a test runner) is not a keryx process, so
 *   PATH is the only honest answer left.
 */
export function keryxSelfCommand(
  main: string = Bun.main,
  execPath: string = process.execPath,
  exists: (file: string) => boolean = existsSync,
  entries: readonly string[] = KERYX_ENTRIES,
): string[] {
  // Only keryx's OWN entry. Matching any `…/src/cli.ts` would treat a host
  // application whose entry shares that common name as keryx, and hand it
  // model-influenced arguments (review F-004).
  if (entries.includes(resolve(main)) && exists(main)) {
    // R1-01: spawns `bun <cli.ts|cli.js>` directly, bypassing the shebang —
    // see `src/lib/safe-exec.ts`.
    return [execPath, ...SAFE_BUN_SPAWN_ARGS, main];
  }
  if (isCompiledBinaryEntry(main)) {
    return [execPath];
  }
  return ["keryx"];
}

/**
 * The default runner: invoke keryx via an argv array (NO shell string) from the
 * project root, capturing bounded stdout. Never throws — a failure or a missing
 * binary becomes `{ isError: true }`.
 */
export function makeKeryxRunner(
  root: string,
  command: readonly string[] = keryxSelfCommand(),
  reviewCaller?: string,
): KeryxRunner {
  // Flow 454: the tool layer above this runner records a memory call itself, so the `keryx` process it starts
  // must not record it again; a review child's runner names its child, the orchestrator's never carries a marker.
  const { [ENV_REVIEW_CALLER]: _inherited, ...inherited } = process.env;
  const env = {
    ...inherited,
    [ENV_REVIEW_RECORDED]: "1",
    ...(reviewCaller === undefined ? {} : { [ENV_REVIEW_CALLER]: reviewCaller }),
  };
  return async (args) => {
    try {
      const proc = Bun.spawn([...command, ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const exit = await proc.exited;
      const raw = stdout.trim().length > 0 ? stdout : stderr;
      const bounded =
        raw.length > MAX_OUTPUT_BYTES ? `${raw.slice(0, MAX_OUTPUT_BYTES)}\n…(truncated)` : raw;
      if (exit !== 0 && bounded.trim().length === 0) {
        return { output: `keryx ${args.join(" ")} exited with code ${exit}`, isError: true };
      }
      return { output: bounded.trim().length > 0 ? bounded : "(no output)", isError: exit !== 0 };
    } catch (cause) {
      return {
        output: `keryx is not available: ${cause instanceof Error ? cause.message : String(cause)}`,
        isError: true,
      };
    }
  };
}

/**
 * Wrap `port` so `searchCode` degrades to the subprocess `run`ner when the port
 * has no in-process backing (an `isError` result). The port is still CONSULTED
 * first (preserving the flow-037 behavior/tests); only a failed port result falls
 * back to `keryx ctx rg <pattern> [path]`. All other methods pass through.
 */
function withSearchFallback(port: MetaprojectPort, run: KeryxRunner, root: string): MetaprojectPort {
  return {
    ...port,
    async searchCode(input): Promise<SearchCodeResult> {
      const result = await port.searchCode(input);
      if (!result.isError) {
        return result;
      }
      // `--` first: the pattern is model-supplied, and a pattern such as
      // `--follow` must stay a pattern — as a flag it would make ripgrep walk
      // symlinks out of the root (flow 292 T13).
      const args = ["ctx", "rg", "--", input.pattern];
      if (input.path !== undefined) {
        // Confine the model-supplied path exactly as `read_file` does: without this,
        // `search_code {pattern: ".", path: "<any readable file>"}` is an arbitrary
        // read behind a tool the policy classifies as read-only and auto-approves.
        const confined = confineToRoot(root, input.path);
        if (confined === null) {
          return {
            pattern: input.pattern,
            path: input.path,
            output: `search_code: path escapes the project root: ${input.path}`,
            isError: true,
          };
        }
        args.push(confined);
      }
      const normalized = normalizeSearchResult(await run(args));
      return {
        pattern: input.pattern,
        ...(input.path !== undefined ? { path: input.path } : {}),
        output: normalized.output,
        isError: normalized.isError,
      };
    },
  };
}

/**
 * The read-only metaproject tools, bound to `root`: the single-source descriptor projection
 * (`toInteractiveTools(METAPROJECT_OPERATIONS, port)`), with `search_code` degrading to the
 * subprocess `run`ner when the port has no in-process backing.
 */
export function builtinMetaprojectTools(root: string, run: KeryxRunner, port: MetaprojectPort): InteractiveTool[] {
  return toInteractiveTools(METAPROJECT_OPERATIONS, withSearchFallback(port, run, root));
}
