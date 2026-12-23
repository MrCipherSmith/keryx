// `keryx review --help` and `keryx review comments --help` both print a usage
// block for `comments collect|reply`. They once disagreed — the group help
// listed --outcomes as the only optional-looking flag set and omitted --result,
// --review, --self and --allow-closed-pr — so an operator reading either saw a
// different command than the parser accepts. These tests pin both texts to the
// flags the parsers accept.

import { afterEach, expect, test } from "bun:test";
import { DEFAULT_GRAPH_TIMEOUT_SECONDS, COMMENTS_COLLECT_FLAGS, COMMENTS_REPLY_FLAGS, CREATE_FLAGS, START_FLAGS, VERDICT_FLAGS, printReviewHelpFor } from "./review";

const realLog = console.log;

afterEach(() => {
  console.log = realLog;
});

function helpFor(rest: string[]): string {
  const lines: string[] = [];
  console.log = (...parts: unknown[]) => {
    lines.push(parts.join(" "));
  };
  printReviewHelpFor(rest);
  console.log = realLog;
  return lines.join("\n");
}

/** The usage entry that starts with `keryx review comments <verb>`, continuation lines included, whitespace collapsed. */
function usageEntry(help: string, verb: "collect" | "reply"): string {
  const lines = help.split("\n");
  const start = lines.findIndex((line) => line.trim().startsWith(`keryx review comments ${verb} `));
  expect(start).toBeGreaterThanOrEqual(0);
  const entry = [lines[start] ?? ""];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "" || line.trim().startsWith("keryx ") || /^\S/.test(line)) break;
    entry.push(line);
  }
  return entry.join(" ").replace(/\s+/g, " ").trim();
}

const GROUP = (): string => helpFor([]);
const OWN = (): string => helpFor(["comments"]);

test("comments reply lists every flag its parser accepts, in both helps", () => {
  for (const help of [GROUP(), OWN()]) {
    const entry = usageEntry(help, "reply");
    for (const flag of COMMENTS_REPLY_FLAGS) {
      expect(entry).toContain(flag);
    }
  }
});

test("comments collect lists every flag its parser accepts, in both helps", () => {
  for (const help of [GROUP(), OWN()]) {
    const entry = usageEntry(help, "collect");
    for (const flag of COMMENTS_COLLECT_FLAGS) {
      expect(entry).toContain(flag);
    }
  }
});

test("the group help and the comments help print the same usage entry", () => {
  expect(usageEntry(GROUP(), "reply")).toBe(usageEntry(OWN(), "reply"));
  expect(usageEntry(GROUP(), "collect")).toBe(usageEntry(OWN(), "collect"));
});

test("flow 420: the group help lists every flag attach, start and ingest accept", () => {
  const help = GROUP();
  for (const flag of CREATE_FLAGS) {
    if (flag === "--target-ref") continue;
    expect(help).toContain(flag);
  }
  expect(help).toContain("--research <ledger.json>");
});

test("Review agents help advertises the foreground owner and every root operation", () => {
  const help = helpFor(["agents"]);
  expect(help).toContain("keryx review agents serve");
  expect(help).toContain("--permission-mode trust");
  for (const operation of ["start", "plan", "capabilities", "status", "spawn", "wait", "cancel", "result"]) {
    expect(help).toContain(`keryx review agents ${operation}`);
  }
  expect(help).toContain("KERYX_REVIEW_AGENTS_ROOT_*");
});

test("verdict lists every flag its parser accepts, in both helps", () => {
  const entry = (help: string): string => {
    const line = help.split("\n").find((l) => l.trim().startsWith("keryx review verdict "));
    expect(line).toBeDefined();
    return line ?? "";
  };
  for (const help of [GROUP(), helpFor(["verdict"])]) {
    for (const flag of VERDICT_FLAGS) expect(entry(help)).toContain(flag);
  }
});

test("--outcomes is shown as required for reply, as the parser requires it", () => {
  for (const help of [GROUP(), OWN()]) {
    const entry = usageEntry(help, "reply");
    expect(entry).toContain("--outcomes <file|->");
    expect(entry).not.toContain("[--outcomes");
  }
});
test("required and estimate list every flag their parsers accept, in both helps", () => {
  for (const help of [GROUP(), helpFor(["required"])]) {
    for (const flag of ["--mode", "--scope", "--operator-quote", "--blast-radius", "--pr-context", "--depth", "--diff-lines", "--all", "--gating", "--style", "--with-role", "--package", "--json"]) expect(help).toContain(flag);
  }
  const own = helpFor(["estimate"]);
  expect(own).toContain("--package");
  expect(own).toContain("--manifest");
  expect(own).toContain("--json");
  expect(GROUP()).toContain("keryx review estimate --package");
  expect(GROUP()).toContain("--manifest <slices/manifest.json>");
  for (const help of [GROUP(), helpFor(["verdict"])]) expect(help).toContain("--raw <dir>");
});

const SUBCOMMAND_FLAGS: Record<string, readonly string[]> = {
  start: START_FLAGS,
  ingest: CREATE_FLAGS,
  required: ["--mode", "--scope", "--operator-quote", "--blast-radius", "--pr-context", "--depth", "--diff-lines", "--all", "--gating", "--style", "--with-role", "--package", "--json"],
  mutate: ["--worktree", "--spec", "--test", "--package", "--timeout-ms", "--cap", "--scratch", "--json"],
  "blast-radius": ["--ref", "--base", "--changed", "--depth", "--max-files", "--no-related-tests", "--final", "--previous", "--json", "--brief", "--out", "--package"],
  complete: ["--finding", "--disposition", "--evidence", "--waive-coverage", "--head", "--waive"],
  status: [],
};

test("each of start, ingest, required, mutate, blast-radius, complete and status prints only its own help, with every flag its parser accepts", () => {
  for (const [command, flags] of Object.entries(SUBCOMMAND_FLAGS)) {
    const help = helpFor([command, "--help"]);
    expect(help).toContain(`keryx review ${command}`);
    for (const flag of flags) expect(help).toContain(flag);
    // Not the group help: no other subcommand's usage line is in it.
    expect(help).not.toContain("keryx review slice");
    expect(help).not.toContain("keryx review budget");
  }
});

test("start and ingest document --graph-timeout and its default", () => {
  for (const command of ["start", "ingest"]) {
    const help = helpFor([command]);
    expect(help).toContain("--graph-timeout");
    expect(help).toContain(`default ${DEFAULT_GRAPH_TIMEOUT_SECONDS}`);
    expect(help).toContain("keryx review layers refresh");
  }
  expect(GROUP()).toContain("--graph-timeout");
});
