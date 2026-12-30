// The router in cli.ts refuses a subcommand that GROUP_SUBCOMMANDS does not list before the
// command sees it. These tests keep that list from drifting away from what the documentation
// promises and from what each command dispatches. The router's decision is checked through the
// same lookup it uses, so no documented command is executed by walking it.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CLI_ROUTES, USAGE_BODY, knownSubcommandsFor } from "./cli-registry";
import { GROUP_SUBCOMMANDS } from "./lib/group-subcommands";
import { SAFE_BUN_SPAWN_ARGS } from "./lib/safe-exec";

const SRC = import.meta.dir;
const REFERENCE = readFileSync(path.join(SRC, "..", "docs", "docs", "cli-reference.md"), "utf8");
const ROUTING_SOURCE = readFileSync(path.join(SRC, "commands", "routing.ts"), "utf8");

/** Written in the reference as an example of a mistyped word, so it must stay unknown. */
const TYPO_EXAMPLES = new Set(["health rn"]);

/** `keryx <command> <sub>` at the start of a line or inside backticks; `a|b` names both. */
function documentedPairs(text: string): string[] {
  const pairs: string[] = [];
  for (const match of text.matchAll(/(?:^[ \t]*|`)keryx ([a-z][a-z0-9-]*) ([a-z][a-z0-9|-]*)/gm)) {
    const command = match[1] as string;
    if (!Object.hasOwn(CLI_ROUTES, command)) continue;
    for (const sub of (match[2] as string).split("|")) {
      if (sub && !TYPO_EXAMPLES.has(`${command} ${sub}`)) pairs.push(`${command} ${sub}`);
    }
  }
  return pairs;
}

function refusedByRouter(pair: string): boolean {
  const [command, sub] = pair.split(" ") as [string, string];
  const known = knownSubcommandsFor(command);
  return known !== undefined && !known.includes(sub);
}

describe("every documented subcommand gets past the router", () => {
  test.each([
    ["docs/docs/cli-reference.md", REFERENCE],
    ["keryx --help", USAGE_BODY],
    ["keryx routing --help", ROUTING_SOURCE],
  ])("%s", (_name, text) => {
    const pairs = documentedPairs(text);
    expect(pairs.length).toBeGreaterThan(5);
    expect([...new Set(pairs.filter(refusedByRouter))]).toEqual([]);
  });
});

/** Where a group's dispatcher is, when it is not `commands/<group>.ts` `<group>Command`. */
const DISPATCHERS: Record<string, [file: string, fn: string]> = {
  session: ["sessions", "sessionsCommand"],
  permissions: ["permissions-command", "permissionsCommand"],
  research: ["research-sync", "researchCommand"],
  gdgraph: ["gdgraph", "gdgraphCommandUnlocked"],
};

/** Dispatched by the command, but let through or nested below the router's first word. */
const NOT_ROUTED: Record<string, readonly string[]> = {
  // `desktop-*` are private and let through by cli.ts itself; `bootstrap` is their action.
  serve: ["desktop-control", "desktop-channel", "bootstrap"],
  schedule: ["desktop"],
};

test("every first word a command compares against is listed for the router", () => {
  const unlisted: string[] = [];
  for (const [group, listed] of GROUP_SUBCOMMANDS) {
    const [file, fn] = DISPATCHERS[group] ?? [group, `${group}Command`];
    const source = readFileSync(path.join(SRC, "commands", `${file}.ts`), "utf8");
    const start = source.search(new RegExp(`(?:async )?function ${fn}\\(`));
    expect(start, `no dispatcher ${fn} in commands/${file}.ts`).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf("\n}\n", start));
    const words = body.matchAll(
      /(?:\b(?:command|sub|subcommand|action)\s*[!=]==\s*|\bargs\[0\]\s*[!=]==\s*|\bcase\s+)"([a-z][a-z0-9-]*)"/g,
    );
    for (const match of words) {
      const word = match[1] as string;
      if (!listed.includes(word) && !NOT_ROUTED[group]?.includes(word)) unlisted.push(`${group} ${word}`);
    }
  }
  expect([...new Set(unlisted)]).toEqual([]);
});

test("the documented routing, providers and learn subcommands reach their handlers", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-documented-route-"));
  try {
    const request = path.join(dir, "request.json");
    writeFileSync(request, "{}");
    const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir, XDG_STATE_HOME: dir, XDG_CACHE_HOME: dir };
    for (const args of [
      ["routing", "classes", "list"],
      ["routing", "settings", "list"],
      ["routing", "migrate", "--dry-run"],
      ["routing", "explain", "--request", request, "--json"],
      ["routing", "pilot", request],
      ["routing", "pilot"],
      ["providers", "rename"],
      ["learn", "probe", "--help"],
    ]) {
      const run = spawnSync(process.execPath, [...SAFE_BUN_SPAWN_ARGS, path.join(SRC, "cli.ts"), ...args], { cwd: dir, encoding: "utf8", env });
      expect(run.stdout + run.stderr, args.join(" ")).not.toContain("Unknown");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
