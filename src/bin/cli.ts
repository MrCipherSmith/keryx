#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// The entry of the shipped `bin` (`dist/cli.js`). Agent hooks and routed `ctx` calls start it thousands of times a
// day, and Bun parses a whole file before it runs any of it, so this file holds only the safe-exec guard and the
// choice between two sibling bundles: `cli-hooks.js` for those commands, `cli-main.js` (all of `src/cli.ts`) for the rest.
// See `src/cli.ts` for why the shebang and the guard are what they are.
import { ensureSafeBunExec } from "../lib/safe-exec";

/** Flags `security check-input` / `check-output` take with a value. */
const CHECK_VALUE_FLAGS = new Set(["--source", "--target", "--file", "--runtime"]);
/** The routed forms agents call instead of raw commands. Rare `ctx` subcommands stay with the full CLI. */
const CTX_ROUTED = new Set(["rg", "read", "run", "diff"]);
const ORIENT_INSTALLERS = new Set(["install-hook", "uninstall-hook"]);

/** A routed `ctx` call. A help flag before `--` is the full CLI's to answer; after `--` it belongs to the child command. */
export function isRoutedCtxInvocation(args: readonly string[]): boolean {
  if (args[0] !== "ctx" || !CTX_ROUTED.has(args[1] ?? "")) return false;
  const separator = args.indexOf("--");
  const own = separator === -1 ? args : args.slice(0, separator);
  return !own.includes("--help") && !own.includes("-h");
}

/** True only for the exact shapes a hook runs; anything else (help, unknown flag or subcommand) is the full CLI's. */
export function isHookInvocation(args: readonly string[]): boolean {
  const [command, sub, ...rest] = args;
  const isWord = (value: string | undefined): boolean => value !== undefined && !value.startsWith("-");
  if (command === "ctx") return sub === "hook" && (rest.length === 0 || (rest.length === 1 && isWord(rest[0])));
  if (command === "orient") return rest.length === 0 && (sub === undefined || (isWord(sub) && !ORIENT_INSTALLERS.has(sub as string)));
  if (command !== "security" || (sub !== "check-input" && sub !== "check-output")) return false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--json") continue;
    if (!CHECK_VALUE_FLAGS.has(rest[i] as string) || !isWord(rest[i + 1])) return false;
    i++;
  }
  return true;
}

// A specifier `bun build` cannot resolve, so it stays a runtime import and the sibling stays a separate file.
function sibling(name: string): string {
  return new URL(`./${name}.js`, import.meta.url).href;
}

async function run(): Promise<void> {
  await ensureSafeBunExec();
  const args = process.argv.slice(2);
  if (isHookInvocation(args) || isRoutedCtxInvocation(args)) {
    // A bundle that does not load falls back to the full CLI, which reaches the same decision; it must never
    // leave a hook with no decision at all. Only the import is guarded: a handler may already have read stdin.
    const hooks = await import(sibling("cli-hooks")).then(
      (module) => module as typeof import("../cli-hooks"),
      () => undefined,
    );
    if (hooks) return hooks.runHookCommand(args);
  }
  const full = (await import(sibling("cli-main"))) as typeof import("../cli");
  await full.runMain();
}

if (import.meta.main) {
  await run();
}
