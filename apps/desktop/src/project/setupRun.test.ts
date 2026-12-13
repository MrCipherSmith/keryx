import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "bun:test";
import { SETUP_SCENARIO_IDS, SETUP_SCENARIOS, setupScenario, type SetupScenario, type SetupStep } from "../../../../src/commands/setup-scenarios";
import { setupRunArgv, setupRunSteps, setupScript, setupTitle, type SetupRunStep } from "./setupRun";

// The required steps of each scenario, as keryx argv joined by spaces. Pinned here on purpose: a change to
// the scenarios in src/commands/setup-scenarios.ts changes what a Setup entry runs, and has to show up as a
// failing Desktop test.
const INIT = ["init --yes", "gdgraph build", "standard validate", "security policy validate"];
const REFRESH = ["update --skip-runtime --yes", "sync --apply", "wiki index", "wiki check-links", "wiki validate", "standard validate"];
const REPAIR = [
  "standard doctor",
  "status",
  "modules status",
  "update --skip-runtime --yes",
  "sync --apply",
  "wiki check-links",
  "wiki validate",
  "memory check",
  "flow check",
  "standard validate",
  "security policy validate",
];

const KERYX = "/Applications/Keryx.app/Contents/MacOS/keryx";

function scenario(id: string): SetupScenario {
  const found = setupScenario(id);
  if (!found) throw new Error(`no setup scenario "${id}"`);
  return found;
}

const step = (cli: string, required = true): SetupStep => ({ title: "Crafted step", cli, required, why: "test", note: "test" });

const header = (i: number, n: number, args: string) => `▶ [${i}/${n}] keryx ${args}`;

// --- steps ---------------------------------------------------------------------------------------------

test("AC2: setupRunSteps is each scenario's required steps, in order, as argv without the leading keryx", () => {
  expect([...SETUP_SCENARIO_IDS]).toEqual(["init", "refresh", "repair"]);
  expect(SETUP_SCENARIOS.map((s: SetupScenario) => s.id)).toEqual(["init", "refresh", "repair"]);
  expect(setupRunSteps(scenario("init")).map((s: SetupRunStep) => s.args.join(" "))).toEqual(INIT);
  expect(setupRunSteps(scenario("refresh")).map((s: SetupRunStep) => s.args.join(" "))).toEqual(REFRESH);
  expect(setupRunSteps(scenario("repair")).map((s: SetupRunStep) => s.args.join(" "))).toEqual(REPAIR);
  for (const s of SETUP_SCENARIOS) {
    const expected: SetupRunStep[] = s.steps
      .filter((st: SetupStep) => st.required)
      .map((st: SetupStep) => ({ args: st.cli.split(" ").slice(1), line: st.cli, diagnostic: st.diagnostic === true }));
    expect(setupRunSteps(s)).toEqual(expected);
  }
});

test("AC2: each step's args are separate words and its line is the command as shown", () => {
  const [first] = setupRunSteps(scenario("refresh"));
  expect(first).toEqual({ args: ["update", "--skip-runtime", "--yes"], line: "keryx update --skip-runtime --yes", diagnostic: false });
  for (const s of SETUP_SCENARIOS) {
    for (const st of setupRunSteps(s)) {
      expect(st.line).toBe(`keryx ${st.args.join(" ")}`);
      expect(st.args.includes("")).toBe(false);
      expect(st.args.includes("keryx")).toBe(false);
    }
  }
});

test("AC5: only Repair's standard doctor, status and modules status are diagnostic", () => {
  const flagged = SETUP_SCENARIOS.flatMap((s: SetupScenario) =>
    s.steps.filter((st: SetupStep) => st.required && st.diagnostic === true).map((st: SetupStep) => `${s.id}: ${st.cli}`),
  );
  expect(flagged).toEqual(["repair: keryx standard doctor", "repair: keryx status", "repair: keryx modules status"]);
  expect(setupRunSteps(scenario("repair")).map((s: SetupRunStep) => s.diagnostic)).toEqual([
    true, true, true, false, false, false, false, false, false, false, false,
  ]);
  expect(setupRunSteps(scenario("refresh")).some((s: SetupRunStep) => s.diagnostic)).toBe(false);
  expect(setupRunSteps(scenario("init")).some((s: SetupRunStep) => s.diagnostic)).toBe(false);
  expect(setupRunSteps({ steps: [{ ...step("keryx standard doctor"), diagnostic: true }] })).toEqual([
    { args: ["standard", "doctor"], line: "keryx standard doctor", diagnostic: true },
  ]);
});

test("AC2: a required step with a placeholder, a quote or shell syntax is refused", () => {
  const refused = [
    "keryx integrate <editor>",
    "keryx modules enable <name>",
    "keryx status > status.txt",
    "keryx wiki collect 'drafts'",
    'keryx wiki collect "drafts"',
    "keryx init --yes && keryx gdgraph build",
    "keryx status; rm -rf .metaproject",
    "keryx status | tee status.txt",
    "keryx status &",
    "keryx status $HOME",
    "keryx status `id`",
    "keryx status $(id)",
    "keryx (status)",
  ];
  for (const cli of refused) {
    expect(() => setupRunSteps({ steps: [step("keryx status"), step(cli)] })).toThrow(Error);
  }
});

test("AC2: a required step that is not a keryx command is refused", () => {
  for (const cli of ["rm -rf .metaproject", "npx keryx status", "keryx", "keryxx status"]) {
    expect(() => setupRunSteps({ steps: [step(cli)] })).toThrow(Error);
  }
});

test("AC2: an optional step is neither run nor checked", () => {
  expect(setupRunSteps({ steps: [step("keryx status"), step("keryx integrate <editor>", false), step("keryx doctor", false)] })).toEqual([
    { args: ["status"], line: "keryx status", diagnostic: false },
  ]);
  expect(setupRunSteps({ steps: [] })).toEqual([]);
});

test("AC2: a scenario with a refused required step gets no script, so it never runs", () => {
  const refresh = scenario("refresh");
  const crafted: SetupScenario = { ...refresh, steps: [...refresh.steps, step("keryx integrate <editor>")] };
  expect(() => setupRunArgv(crafted, KERYX)).toThrow(Error);
});

// --- argv, title and script text ------------------------------------------------------------------------

test("AC3: setupRunArgv is /bin/sh -c <script> keryx-setup <keryx path>", () => {
  for (const s of SETUP_SCENARIOS) {
    expect(setupRunArgv(s, KERYX)).toEqual(["/bin/sh", "-c", setupScript(s), "keryx-setup", KERYX]);
  }
  expect(setupScript(scenario("refresh"))).not.toBe(setupScript(scenario("repair")));
});

test("AC3: the keryx path reaches the script only as $1, never in its text", () => {
  const odd = "/Users/a b/it's $HOME/keryx";
  for (const s of SETUP_SCENARIOS) {
    const argv = setupRunArgv(s, KERYX);
    expect(argv[2]).not.toContain(KERYX);
    expect(argv[2]).not.toContain("Keryx.app");
    expect(argv[2]).toMatch(/\$\{?1\}?/);
    const other = setupRunArgv(s, odd);
    expect(other[2]).toBe(argv[2]);
    expect(other[4]).toBe(odd);
  }
});

test("AC3: the tab title is Setup · <Tab>", () => {
  expect(setupTitle(scenario("init"))).toBe("Setup · Init");
  expect(setupTitle(scenario("refresh"))).toBe("Setup · Refresh");
  expect(setupTitle(scenario("repair"))).toBe("Setup · Repair");
});

// --- the script, run for real under /bin/sh with a fake keryx -------------------------------------------

// Logs its argv and exits with FAKE_EXIT_<its non-flag words, joined by _> (0 when unset), for example
// FAKE_EXIT_standard_doctor=1 or FAKE_EXIT_wiki_check_links=3.
const FAKE_KERYX = [
  "#!/bin/sh",
  'printf \'%s\\n\' "$*" >> "$FAKE_KERYX_LOG"',
  "key=FAKE_EXIT",
  'for word in "$@"; do',
  '  case "$word" in',
  "    -*) ;;",
  '    *) key="${key}_$(printf \'%s\' "$word" | tr -c \'A-Za-z0-9\' \'_\')" ;;',
  "  esac",
  "done",
  'eval "code=\\${$key:-0}"',
  'echo "fake keryx $*"',
  'exit "$code"',
  "",
].join("\n");

// A keryx found on PATH must never run: the script runs the program it got as $1.
const PATH_KERYX = ["#!/bin/sh", 'printf \'%s\\n\' "$*" >> "$PATH_KERYX_LOG"', "exit 97", ""].join("\n");

interface ScriptRun {
  /** stdout and stderr, in the order they were written. */
  out: string;
  code: number | null;
  /** The argv each run of the fake keryx got, joined by spaces. */
  log: string[];
  /** Runs of a keryx found on PATH (always expected to be none). */
  pathKeryx: string[];
}

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function writeExecutable(file: string, text: string) {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
}

function readLines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0) : [];
}

/** Runs `/bin/sh -c <setupScript(s)> keryx-setup <fake keryx>` in a fresh project folder. */
function runSetupScript(s: SetupScenario, options: { exits?: Record<string, number>; metaproject?: boolean } = {}): ScriptRun {
  const root = mkdtempSync(join(tmpdir(), "keryx-setup-run-"));
  roots.push(root);
  // A space and a quote in the folder: the path has to arrive as one argument.
  const bin = join(root, "Keryx bin's dir");
  const pathBin = join(root, "path-bin");
  const project = join(root, "project");
  for (const dir of [bin, pathBin, project]) mkdirSync(dir);
  if (options.metaproject) {
    mkdirSync(join(project, ".metaproject"));
    writeFileSync(join(project, ".metaproject", "index.md"), "# Metaproject\n");
  }
  const fake = join(bin, "keryx");
  writeExecutable(fake, FAKE_KERYX);
  writeExecutable(join(pathBin, "keryx"), PATH_KERYX);
  const log = join(root, "keryx.log");
  const pathLog = join(root, "path-keryx.log");
  const env: Record<string, string> = { PATH: `${pathBin}:/usr/bin:/bin`, HOME: root, FAKE_KERYX_LOG: log, PATH_KERYX_LOG: pathLog };
  for (const [name, code] of Object.entries(options.exits ?? {})) env[`FAKE_EXIT_${name}`] = String(code);
  // The outer sh only sends stderr to the same pipe as stdout, then becomes exactly
  // `/bin/sh -c <script> keryx-setup <fake>`, so the output keeps the order it was written in.
  const result = spawnSync(
    "/bin/sh",
    ["-c", 'exec 2>&1; exec /bin/sh -c "$1" keryx-setup "$2"', "wrap", setupScript(s), fake],
    { cwd: project, env, encoding: "utf8", timeout: 30_000 },
  );
  return { out: `${result.stdout ?? ""}${result.stderr ?? ""}`, code: result.status, log: readLines(log), pathKeryx: readLines(pathLog) };
}

/** Every part appears in `out`, each after the one before it. */
function expectInOrder(out: string, parts: readonly string[]) {
  let at = -1;
  for (const part of parts) {
    expect(out).toContain(part);
    const next = out.indexOf(part, at + 1);
    expect(next).toBeGreaterThan(at);
    at = next;
  }
}

test("AC3: Refresh with every step passing prints each header before its step, runs all six in order and ends ✓ with exit 0", () => {
  const run = runSetupScript(scenario("refresh"), { metaproject: true });
  expectInOrder(run.out, [
    ...REFRESH.flatMap((args, i) => [header(i + 1, REFRESH.length, args), `fake keryx ${args}`]),
    "✓ Refresh: 6 steps done",
  ]);
  expect(run.out).not.toContain("diagnostics reported findings");
  expect(run.out).not.toContain("✗");
  expect(run.code).toBe(0);
  expect(run.log).toEqual(REFRESH);
  expect(run.pathKeryx).toEqual([]);
});

test("AC4: Refresh stops at a failing wiki check-links: the stop line, its exit code, and no later step", () => {
  const run = runSetupScript(scenario("refresh"), { metaproject: true, exits: { wiki_check_links: 3 } });
  expectInOrder(run.out, [
    header(4, 6, "wiki check-links"),
    "fake keryx wiki check-links",
    "✗ Refresh stopped at step 4/6: keryx wiki check-links (exit 3)",
  ]);
  expect(run.code).toBe(3);
  expect(run.log).toEqual(REFRESH.slice(0, 4));
  expect(run.out).not.toContain("▶ [5/6]");
  expect(run.out).not.toContain("✓ Refresh");
});

test("AC4: a failing first step runs nothing after it; a failing last step ends the run with its code", () => {
  const first = runSetupScript(scenario("refresh"), { metaproject: true, exits: { update: 5 } });
  expect(first.out).toContain("✗ Refresh stopped at step 1/6: keryx update --skip-runtime --yes (exit 5)");
  expect(first.code).toBe(5);
  expect(first.log).toEqual(REFRESH.slice(0, 1));
  expect(first.out).not.toContain("▶ [2/6]");

  const last = runSetupScript(scenario("refresh"), { metaproject: true, exits: { standard_validate: 1 } });
  expect(last.out).toContain("✗ Refresh stopped at step 6/6: keryx standard validate (exit 1)");
  expect(last.code).toBe(1);
  expect(last.log).toEqual(REFRESH);
  expect(last.out).not.toContain("✓ Refresh");
});

test("AC5: Repair goes on past a failing standard doctor and reports one diagnostic with findings, exit 0", () => {
  const run = runSetupScript(scenario("repair"), { metaproject: true, exits: { standard_doctor: 1 } });
  expectInOrder(run.out, [
    header(1, 11, "standard doctor"),
    "fake keryx standard doctor",
    "exit 1 (diagnostic, continuing)",
    header(2, 11, "status"),
    header(11, 11, "security policy validate"),
    "✓ Repair: 11 steps done (1 diagnostics reported findings)",
  ]);
  expect(run.log).toEqual(REPAIR);
  expect(run.out).not.toContain("✗");
  expect(run.code).toBe(0);
});

test("AC15: Repair stops when standard doctor exits 127; exit 1 still continues past that step", () => {
  const missing = runSetupScript(scenario("repair"), { metaproject: true, exits: { standard_doctor: 127 } });
  expectInOrder(missing.out, [
    header(1, 11, "standard doctor"),
    "fake keryx standard doctor",
    "✗ Repair stopped at step 1/11: keryx standard doctor (exit 127)",
  ]);
  expect(missing.code).toBe(127);
  expect(missing.log).toEqual(REPAIR.slice(0, 1));
  expect(missing.out).not.toContain("▶ [2/11]");
  expect(missing.out).not.toContain("(diagnostic, continuing)");
  expect(missing.out).not.toContain("✓ Repair");

  const findings = runSetupScript(scenario("repair"), { metaproject: true, exits: { standard_doctor: 1 } });
  expect(findings.out).toContain("exit 1 (diagnostic, continuing)");
  expect(findings.out).toContain("▶ [2/11]");
  expect(findings.code).toBe(0);
  expect(findings.log).toEqual(REPAIR);
});

test("quote escape: a tab with an apostrophe still finishes as one shell word", () => {
  const refresh = scenario("refresh");
  const crafted: SetupScenario = { ...refresh, tab: "Owner's refresh" };
  const run = runSetupScript(crafted, { metaproject: true });
  expect(run.out).toContain("✓ Owner's refresh: 6 steps done");
  expect(run.code).toBe(0);
  expect(run.log).toEqual(REFRESH);
});

test("AC5: every failing diagnostic is counted, and with none failing the summary has no findings note", () => {
  const two = runSetupScript(scenario("repair"), { metaproject: true, exits: { status: 2, modules_status: 1 } });
  expect(two.out).toContain("exit 2 (diagnostic, continuing)");
  expect(two.out).toContain("exit 1 (diagnostic, continuing)");
  expect(two.out).toContain("✓ Repair: 11 steps done (2 diagnostics reported findings)");
  expect(two.log).toEqual(REPAIR);
  expect(two.code).toBe(0);

  const clean = runSetupScript(scenario("repair"), { metaproject: true });
  expect(clean.out).toContain("✓ Repair: 11 steps done");
  expect(clean.out).not.toContain("diagnostics reported findings");
  expect(clean.out).not.toContain("(diagnostic, continuing)");
  expect(clean.code).toBe(0);
});

test("AC4, AC5: a failing non-diagnostic Repair step still stops the run after a diagnostic reported findings", () => {
  const run = runSetupScript(scenario("repair"), { metaproject: true, exits: { standard_doctor: 1, memory_check: 1 } });
  expect(run.out).toContain("exit 1 (diagnostic, continuing)");
  expect(run.out).toContain("✗ Repair stopped at step 8/11: keryx memory check (exit 1)");
  expect(run.code).toBe(1);
  expect(run.log).toEqual(REPAIR.slice(0, 8));
  expect(run.out).not.toContain("✓ Repair");
});

test("AC6: Init in a project that has .metaproject/index.md refuses, runs no keryx step and exits 2", () => {
  const run = runSetupScript(scenario("init"), { metaproject: true });
  expect(run.out).toContain("rewrites the scaffold");
  expect(run.out).toContain("Refresh or Repair");
  expect(run.code).toBe(2);
  expect(run.log).toEqual([]);
  expect(run.pathKeryx).toEqual([]);
  expect(run.out).not.toContain("▶");
  expect(run.out).not.toContain("✓ Init");
});

test("AC6: Init in a project without .metaproject/index.md runs its four steps", () => {
  const run = runSetupScript(scenario("init"));
  expectInOrder(run.out, [...INIT.map((args, i) => header(i + 1, INIT.length, args)), "✓ Init: 4 steps done"]);
  expect(run.out).not.toContain("rewrites the scaffold");
  expect(run.code).toBe(0);
  expect(run.log).toEqual(INIT);
  expect(run.pathKeryx).toEqual([]);
});
