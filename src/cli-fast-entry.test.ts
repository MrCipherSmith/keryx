// The shipped `bin` is a thin entry (`src/bin/cli.ts`) that loads `cli-hooks.js` for hook commands and
// `cli-main.js` for everything else. These tests build the three with `package.json`'s own build steps and hold the
// two paths to the same bytes, and the hook path to the small bundle.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isHookInvocation, isRoutedCtxInvocation } from "./bin/cli";

const ROOT = path.resolve(import.meta.dir, "..");
const ENTRIES = ["src/bin/cli.ts", "src/cli-hooks.ts", "src/cli.ts"];
const BUNDLES = ["cli.js", "cli-hooks.js", "cli-main.js"];

let temp = "";
let dist = "";
let project = "";

beforeAll(async () => {
  temp = mkdtempSync(path.join(tmpdir(), "keryx-fast-entry-"));
  dist = path.join(temp, "dist");
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: { build: string } };
  const steps = manifest.scripts.build.split("&&").map((step) => step.trim().split(/\s+/));
  for (const entry of ENTRIES) {
    const step = steps.find((tokens) => tokens.includes(`./${entry}`));
    if (!step) throw new Error(`no release build step for ${entry}`);
    const tokens = step.map((token, i) => (step[i - 1] === "--outdir" ? dist : token));
    const build = Bun.spawn([...tokens, "--sourcemap=external"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    const stderr = await new Response(build.stderr).text();
    if ((await build.exited) !== 0) throw new Error(`build of ${entry} failed: ${stderr.slice(0, 400)}`);
  }
}, 120_000);

afterAll(() => {
  if (temp !== "") rmSync(temp, { recursive: true, force: true });
});

/** A fresh project for every run, so nothing one run records can change what the next one prints. */
function freshProject(): string {
  project = path.join(temp, "project");
  rmSync(project, { recursive: true, force: true });
  mkdirSync(path.join(project, ".metaproject"), { recursive: true });
  writeFileSync(
    path.join(project, ".metaproject", "security.config.json"),
    JSON.stringify({
      schemaVersion: 1,
      mode: "enforced",
      rawRetention: "off",
      gate: { failOn: "critical", minConfidence: 0.5 },
      policies: {
        secrets: { action: "block" },
        pii: { action: "redact" },
        promptInjection: { action: "require-approval", minConfidence: 0.3 },
        egress: { action: "warn" },
        artifactSafety: { action: "warn" },
      },
    }),
  );
  return project;
}

async function run(bundle: string, args: string[], stdin: string): Promise<{ code: number; out: string; err: string }> {
  const cwd = freshProject();
  const child = Bun.spawn([process.execPath, "--no-env-file", "--config=/dev/null", bundle, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: path.join(temp, "home") },
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err };
}

const bash = (command: string): string => JSON.stringify({ tool_name: "Bash", tool_input: { command } });
const SECRET = `deploy with AKIAIOSFODNN7EXAMPLE and wsecret ${"A".repeat(40)}`;
const MALFORMED = '{"tool_name": "Bash", "tool_input": ';

const CASES: { name: string; args: string[]; stdin: string; code: number }[] = [
  ...["claude", "cursor"].flatMap((runtime) => [
    { name: `ctx hook ${runtime} allowed`, args: ["ctx", "hook", runtime], stdin: bash("ls"), code: 0 },
    { name: `ctx hook ${runtime} malformed`, args: ["ctx", "hook", runtime], stdin: MALFORMED, code: 0 },
    { name: `ctx hook ${runtime} empty`, args: ["ctx", "hook", runtime], stdin: "", code: 0 },
  ]),
  { name: "ctx hook refused", args: ["ctx", "hook", "claude"], stdin: bash("cat README.md"), code: 2 },
  { name: "ctx hook native search", args: ["ctx", "hook"], stdin: '{"tool_name":"Grep","tool_input":{}}', code: 2 },
  { name: "ctx hook unknown runtime", args: ["ctx", "hook", "nope"], stdin: bash("cat x"), code: 0 },
  ...["check-input", "check-output"].flatMap((sub) => [
    { name: `${sub} allowed`, args: ["security", sub, "--runtime", "claude"], stdin: "hello", code: 0 },
    { name: `${sub} refused`, args: ["security", sub, "--runtime", "claude"], stdin: SECRET, code: 2 },
    { name: `${sub} refused, no runtime`, args: ["security", sub], stdin: SECRET, code: 1 },
    { name: `${sub} malformed`, args: ["security", sub, "--runtime", "claude"], stdin: MALFORMED, code: 0 },
    { name: `${sub} empty`, args: ["security", sub, "--runtime", "claude"], stdin: "", code: 0 },
    { name: `${sub} missing file`, args: ["security", sub, "--file", "absent.txt"], stdin: "", code: 1 },
  ]),
  { name: "orient", args: ["orient"], stdin: "", code: 0 },
  { name: "orient claude", args: ["orient", "claude"], stdin: "{}", code: 0 },
];

describe("the thin entry and the full CLI", () => {
  for (const { name, args, stdin, code } of CASES) {
    test(`${name}: same stdout, stderr and exit code`, async () => {
      expect(isHookInvocation(args)).toBe(true);
      const fast = await run(path.join(dist, "cli.js"), args, stdin);
      const full = await run(path.join(dist, "cli-main.js"), args, stdin);
      expect(fast).toEqual(full);
      expect(fast.code).toBe(code);
    }, 30_000);
  }

  test("anything but a hook shape goes to the full CLI", async () => {
    for (const args of [
      [],
      ["--version"],
      ["ctx", "hook", "--help"],
      ["ctx", "hook", "claude", "extra"],
      ["ctx", "rg", "x"],
      ["security", "status"],
      ["security", "check-input", "--help"],
      ["security", "check-input", "--unknown"],
      ["security", "check-input", "--source"],
      ["orient", "--help"],
      ["orient", "install-hook"],
    ]) {
      expect([args, isHookInvocation(args)]).toEqual([args, false]);
    }
    const args = ["security", "check-input", "--help"];
    expect(await run(path.join(dist, "cli.js"), args, "")).toEqual(await run(path.join(dist, "cli-main.js"), args, ""));
  }, 30_000);
});

describe("routed ctx calls", () => {
  type Case = { name: string; args: string[]; code: number };
  /** Each run names its own artifact; everything else must be the same bytes. */
  const withoutArtifactIds = (result: { code: number; out: string; err: string }) => ({
    ...result,
    out: result.out.replaceAll(/\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]+/g, "<artifact>"),
  });

  test.each<Case>([
    { name: "rg with matches", args: ["ctx", "rg", "schemaVersion", ".metaproject"], code: 0 },
    { name: "rg without a match", args: ["ctx", "rg", "no-such-text-anywhere", ".metaproject"], code: 1 },
    { name: "rg --json", args: ["ctx", "rg", "schemaVersion", ".metaproject", "--json"], code: 0 },
    { name: "read", args: ["ctx", "read", ".metaproject/security.config.json", "--mode", "compact"], code: 0 },
    { name: "read of a missing file", args: ["ctx", "read", "absent.txt"], code: 1 },
    { name: "run", args: ["ctx", "run", "--", "echo", "--help"], code: 0 },
    { name: "run with a failing command", args: ["ctx", "run", "--", "sh", "-c", "exit 3"], code: 3 },
    { name: "run without a command", args: ["ctx", "run"], code: 1 },
  ])("$name: same stdout, stderr and exit code", async ({ args, code }) => {
    expect(isRoutedCtxInvocation(args)).toBe(true);
    const fast = withoutArtifactIds(await run(path.join(dist, "cli.js"), args, ""));
    const full = withoutArtifactIds(await run(path.join(dist, "cli-main.js"), args, ""));
    expect(fast).toEqual(full);
    expect(fast.code).toBe(code);
  }, 30_000);

  test("help and the other ctx subcommands go to the full CLI", async () => {
    for (const args of [["ctx"], ["ctx", "status"], ["ctx", "show", "latest"], ["ctx", "rg", "--help"], ["ctx", "run", "-h"], ["flow", "rg"]]) {
      expect([args, isRoutedCtxInvocation(args)]).toEqual([args, false]);
    }
    const args = ["ctx", "rg", "--help"];
    expect(await run(path.join(dist, "cli.js"), args, "")).toEqual(await run(path.join(dist, "cli-main.js"), args, ""));
  }, 30_000);
});

describe("what a hook command loads", () => {
  /** A copy of the built bin with only `present` beside it. */
  function partialDist(label: string, present: string[]): string {
    const dir = path.join(temp, label);
    mkdirSync(dir, { recursive: true });
    for (const name of present) copyFileSync(path.join(dist, name), path.join(dir, name));
    return path.join(dir, "cli.js");
  }

  test("a hook command runs without the full bundle on disk", async () => {
    const bin = partialDist("no-main", ["cli.js", "cli-hooks.js"]);
    const refused = await run(bin, ["security", "check-input", "--runtime", "claude"], SECRET);
    expect(refused.code).toBe(2);
    expect((await run(bin, ["--version"], "")).code).not.toBe(0);
  }, 30_000);

  test("a hook bundle that does not load falls back to the full CLI and still refuses", async () => {
    const bin = partialDist("no-hooks", ["cli.js", "cli-main.js"]);
    const args = ["security", "check-input", "--runtime", "claude"];
    expect(await run(bin, args, SECRET)).toEqual(await run(path.join(dist, "cli.js"), args, SECRET));
    writeFileSync(path.join(path.dirname(bin), "cli-hooks.js"), "not javascript {");
    expect((await run(bin, args, SECRET)).code).toBe(2);
  }, 30_000);

  test("the entry and the hook bundle stay small and hold none of the CLI's registry", () => {
    const [entry, hooks, main] = BUNDLES.map((name) => statSync(path.join(dist, name)).size);
    expect(entry).toBeLessThan(40_000);
    expect(hooks).toBeLessThan(2_000_000);
    expect(main).toBeGreaterThan(10_000_000);
    const { sources } = JSON.parse(readFileSync(path.join(dist, "cli-hooks.js.map"), "utf8")) as { sources: string[] };
    const modules = sources.map((source) => path.relative(ROOT, path.resolve(dist, source)));
    expect(modules).toContain("src/commands/security.ts");
    // `main()`'s setup, which the hook path skips: a handler that starts to need one of these must be looked at.
    for (const absent of [
      "src/cli.ts",
      "src/cli-registry.ts",
      "src/sac/model-turn-port.ts",
      "src/scheduler/digest-board.ts",
      "src/session/commands/open-intents.ts",
    ]) {
      expect(modules).not.toContain(absent);
    }
  });
});
