// What readiness requires and what `review next` hands out come from one source (roleDispatchWaves): whatever a commit
// changes, a pass is READY without a waiver once everything `review next` planned has been answered, and never before. The
// real commands in a real git repository; only the reviewers' replies are written by the test.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git, initRepo } from "../review/git-fixture.test-helpers";
import { computeReadiness } from "../review/readiness";
import { type NextDispatch, reviewNext } from "../review/review-next";
import { reviewCommand } from "./review";

const E2E_TIMEOUT_MS = 120_000;
const ROLES = [
  "review-logic", "review-testing-practices", "review-security-code", "review-architecture", "review-backend", "review-frontend", "review-highload",
  "review-performance", "review-regression", "review-style", "review-clean-code", "review-degradation",
];
/** The reviewers a full round requires for source code. */
const FOR_CODE = ["review-logic", "review-architecture", "review-regression", "review-security-code"];

const ORIGINAL_CWD = process.cwd();
const real = { log: console.log, error: console.error, xdg: process.env.XDG_DATA_HOME };
let repo = "";
let keep = "";
let printed: string[] = [];

const at = (file: string): string => path.join(repo, file);
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
const append = (file: string, text: string): void => writeFileSync(at(file), readFileSync(at(file), "utf8") + text);
const commit = (message: string): void => {
  git(repo, "add", "-A", "--", ".", ":!.metaproject", ":!.xdg");
  git(repo, "commit", "-q", "--allow-empty", "-m", message);
};
const body = (name: string): string => `export function ${name}(a: number, b: number): number {\n  if (b === 0) return 0;\n  return a / b;\n}\n`;

const reviews = (): string => at(".metaproject/reviews");
const packages = (): string[] => (existsSync(reviews()) ? readdirSync(reviews()).filter((name) => existsSync(path.join(reviews(), name, "manifest.json"))) : []);

async function run(...args: string[]): Promise<void> {
  printed = [];
  process.exitCode = 0;
  await reviewCommand(args);
  if ((process.exitCode ?? 0) !== 0) throw new Error(`review ${args.join(" ")} exited ${process.exitCode}: ${printed.join("\n").slice(-1500)}`);
}

async function plan(pass: boolean): Promise<string> {
  const before = new Set(packages());
  await run("plan", "--target", "feature", "--ref", "main", "--json", ...(pass ? ["--pass"] : []));
  const created = packages().filter((name) => !before.has(name));
  expect(created).toHaveLength(1);
  return path.join(reviews(), created[0]!);
}

const answer = (dir: string, dispatch: NextDispatch): void => {
  mkdirSync(path.join(dir, "raw"), { recursive: true });
  writeFileSync(path.join(dir, dispatch.result), `STATUS: DONE\n\n\`\`\`json\n${JSON.stringify({ status: "DONE", reviewer: dispatch.reviewer, slices: dispatch.slices, findings: [], summary: "read" })}\n\`\`\`\n`);
};

/** Ledger and ingest over what is in raw/, then the verdict: the items that fail, with their evidence. */
async function verdict(dir: string): Promise<string[]> {
  try { await run("ledger", "build", "--package", dir); } catch { /* an open round prints its gaps and exits 1 */ }
  const head = git(repo, "rev-parse", "HEAD");
  writeFileSync(path.join(keep, "report.md"), `# Review\n\nReviewed commit ${head}\n\nEvidence level: static only — did not run: tests\n\nNo findings.\n`);
  await run("ingest", "--target", "branch", "--ref", "feature", "--review-id", path.basename(dir), "--report", path.join(keep, "report.md"), "--research", path.join(dir, "research.json"));
  const result = await computeReadiness(dir, {});
  return result.items.filter((item) => item.status === "fail").map((item) => `${item.id}: ${item.evidence}`);
}

const readJson = (file: string): Record<string, any> => JSON.parse(readFileSync(file, "utf8"));

/** Answers what `review next` plans until it plans nothing, checking on the way that the round is not READY before that. */
async function review(dir: string, options: { early?: boolean } = {}): Promise<{ roles: string[]; readBy: (file: string) => string[] }> {
  const dispatched: NextDispatch[] = [];
  for (let turn = 0; ; turn += 1) {
    expect(turn).toBeLessThan(12);
    const next = await reviewNext({ packageDir: dir, apply: true });
    expect(next.notRun).toEqual([]);
    expect(next.blocked).toEqual([]);
    if (next.done) break;
    if (options.early === true && turn === 0) {
      // One dispatch left open, a different one every time: the round may not be READY.
      const open = next.dispatches.length - 1 - (dir.length % next.dispatches.length);
      for (const [index, dispatch] of next.dispatches.entries()) if (index !== open) answer(dir, dispatch);
      expect((await verdict(dir)).join("\n")).toContain(next.dispatches[open]!.reviewer);
    }
    for (const dispatch of next.dispatches) answer(dir, dispatch);
    dispatched.push(...next.dispatches);
  }
  expect(await verdict(dir)).toEqual([]);
  expect(readJson(path.join(dir, "manifest.json")).readiness_waivers).toBeUndefined();
  const slices = readJson(path.join(dir, "slices", "manifest.json")).slices as Array<{ id: string; files: string[] }>;
  return {
    roles: [...new Set(dispatched.map((dispatch) => dispatch.reviewer))].sort(),
    readBy: (file) => [...new Set(dispatched.filter((dispatch) => slices.some((slice) => dispatch.slices.includes(slice.id) && slice.files.includes(file))).map((dispatch) => dispatch.reviewer))].sort(),
  };
}

const close = (dir: string): Promise<void> => run("complete", dir);

const save = (name: string): void => {
  rmSync(path.join(keep, name), { recursive: true, force: true });
  cpSync(reviews(), path.join(keep, name), { recursive: true });
  git(repo, "tag", "-f", name);
};
const restore = (name: string): void => {
  git(repo, "checkout", "-q", "-f", "feature");
  git(repo, "reset", "-q", "--hard", name);
  rmSync(reviews(), { recursive: true, force: true });
  cpSync(path.join(keep, name), reviews(), { recursive: true });
};

/** A reviewed and closed change of `count` source files, `src/user.ts` depending on the first; saved as `name`. */
async function reviewed(name: string, count: number): Promise<void> {
  git(repo, "checkout", "-q", "-f", "feature");
  git(repo, "reset", "-q", "--hard", "main");
  rmSync(reviews(), { recursive: true, force: true });
  for (let n = 1; n <= count; n += 1) append(`src/m${n}.ts`, body(`f${n}`));
  commit("feature");
  const first = await plan(false);
  const done = await review(first);
  if (count > 5) expect(done.roles).toEqual(expect.arrayContaining(FOR_CODE));
  await close(first);
  save(name);
}

beforeAll(async () => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-delta-ready-")));
  keep = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-delta-keep-")));
  process.env.XDG_DATA_HOME = path.join(repo, ".xdg");
  initRepo(repo);
  for (const role of ROLES) write(`.metaproject/skills/gdskills/review/${role}/SKILL.md`, `# ${role}\n`);
  for (let n = 1; n <= 8; n += 1) write(`src/m${n}.ts`, `export const v${n} = ${n};\n`);
  write("src/user.ts", 'import { v1 } from "./m1";\nimport { v2 } from "./m2";\nexport const user = v1 + v2;\n');
  commit("base");
  git(repo, "checkout", "-q", "-b", "feature");
  process.chdir(repo);
  console.log = (...args: unknown[]) => void printed.push(args.map(String).join(" "));
  console.error = console.log;
  await reviewed("light", 3);
  await reviewed("full", 8);
}, E2E_TIMEOUT_MS);

afterAll(() => {
  console.log = real.log;
  console.error = real.error;
  process.exitCode = 0;
  process.chdir(ORIGINAL_CWD);
  if (real.xdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = real.xdg;
  rmSync(repo, { recursive: true, force: true });
  rmSync(keep, { recursive: true, force: true });
});

const TEST_FILE = 'import { expect, test } from "bun:test";\ntest("a", () => expect(1).toBe(1));\n';
const importNew = (): void => write("src/user.ts", readFileSync(at("src/user.ts"), "utf8").replace("./m1", "./n1"));
/** Changes that remove a path other files may import; `importers` are the unchanged files that still do. */
const REMOVALS: Array<{ name: string; change: () => void; importers: string[] }> = [
  { name: "a rename whose importer still names the old path", change: () => renameSync(at("src/m1.ts"), at("src/n1.ts")), importers: ["src/user.ts"] },
  { name: "a rename with an edit whose importer still names the old path", change: () => { renameSync(at("src/m1.ts"), at("src/n1.ts")); append("src/n1.ts", "export const z = 1;\n"); }, importers: ["src/user.ts"] },
  { name: "a deletion of an imported file", change: () => rmSync(at("src/m1.ts")), importers: ["src/user.ts"] },
  { name: "a rename that updates its importer", change: () => { renameSync(at("src/m1.ts"), at("src/n1.ts")); importNew(); }, importers: [] },
  { name: "a rename of a file nobody imports", change: () => renameSync(at("src/m3.ts"), at("src/n3.ts")), importers: [] },
];
const dependents = (dir: string): string[] => (readJson(path.join(dir, "blast-radius.json")).files as Array<{ file: string }>).map((entry) => entry.file);

/** Deltas by what they change; `code` names the files whose changed code every reviewer of a full round has to read. */
const DELTAS: Array<{ name: string; change: () => void; code?: string[]; importers?: string[] }> = [
  ...REMOVALS,
  { name: "docs", change: () => write("docs/guide.md", "# Guide\n\nText.\n") },
  { name: "a test", change: () => write("src/m1.test.ts", TEST_FILE) },
  { name: "yml", change: () => write("src/ci.yml", "name: x\non: push\n") },
  { name: "css", change: () => write("src/a.css", ".a { color: red; }\n") },
  { name: "a comment", change: () => append("src/m1.ts", "// a note\n") },
  { name: "white space", change: () => write("src/m1.ts", readFileSync(at("src/m1.ts"), "utf8").replace("  return a", "    return a")) },
  { name: "a lockfile", change: () => write("bun.lock", "{}\n") },
  { name: "a mode change", change: () => chmodSync(at("src/m2.ts"), 0o755) },
  { name: "docs merged from main", change: () => {
    git(repo, "checkout", "-q", "main");
    write("docs/other.md", "# From main\n");
    commit("docs on main");
    git(repo, "checkout", "-q", "feature");
    git(repo, "merge", "-q", "--no-edit", "main");
    git(repo, "branch", "-q", "-f", "main", "main~1");
  } },
  { name: "one line of code", change: () => append("src/m2.ts", "export const z = 1;\n"), code: ["src/m2.ts"] },
  { name: "a changed export that another file uses", change: () => write("src/m2.ts", readFileSync(at("src/m2.ts"), "utf8").replace("v2 = 2", "v2 = 3")), code: ["src/m2.ts"] },
  { name: "code and docs", change: () => { append("src/m2.ts", "export const z = 1;\n"); write("docs/guide.md", "# Guide\n"); }, code: ["src/m2.ts"] },
  { name: "one deleted file", change: () => rmSync(at("src/m3.ts")) },
  { name: "most of the change undone", change: () => { git(repo, "checkout", "-q", "main", "--", "src/m2.ts", "src/m3.ts"); append("src/m1.ts", "export const z = 1;\n"); }, code: ["src/m1.ts"] },
  { name: "growth over the light limit", change: () => { for (let n = 1; n <= 5; n += 1) write(`src/new${n}.ts`, body(`g${n}`)); }, code: [1, 2, 3, 4, 5].map((n) => `src/new${n}.ts`) },
  { name: "nothing: a second pass on the same commit", change: () => {} },
];

for (const size of ["light", "full"] as const) {
  describe(`a commit after a reviewed ${size} change`, () => {
    for (const { name, change, code, importers } of DELTAS) {
      test(name, async () => {
        restore(size);
        change();
        if (!name.startsWith("nothing")) commit(name);
        const dir = await plan(true);
        if (importers !== undefined) expect(dependents(dir)).toEqual(importers);
        const { roles, readBy } = await review(dir, { early: true });
        if (importers !== undefined && importers.length > 0) expect(roles).toContain("review-regression");
        const full = size === "full" || name.startsWith("growth");
        for (const file of code ?? []) expect(readBy(file)).toEqual(expect.arrayContaining(full ? FOR_CODE : ["review-logic", "review-testing-practices"]));
        expect(roles).toContain("review-logic");
        await close(dir);
      }, E2E_TIMEOUT_MS);
    }
  });
}

test("a pass with nothing for a reviewer to read excuses nobody from the code that follows", async () => {
  restore("full");
  write("docs/guide.md", "# Guide\n");
  commit("docs");
  const quiet = await plan(true);
  expect((await review(quiet)).roles).not.toContain("review-regression");
  await close(quiet);
  append("src/m2.ts", "export const z = 1;\n");
  commit("code");
  expect((await review(await plan(true), { early: true })).readBy("src/m2.ts")).toEqual(expect.arrayContaining(FOR_CODE));
}, E2E_TIMEOUT_MS);

test("a delta that deletes more files than the change still holds", async () => {
  restore("light");
  for (let n = 1; n <= 5; n += 1) write(`src/new${n}.ts`, body(`g${n}`));
  commit("grow");
  const grown = await plan(true);
  await review(grown);
  await close(grown);
  for (let n = 1; n <= 5; n += 1) rmSync(at(`src/new${n}.ts`));
  append("src/m1.ts", "export const z = 1;\n");
  commit("shrink");
  const { readBy } = await review(await plan(true), { early: true });
  expect(readBy("src/m1.ts")).toContain("review-logic");
}, E2E_TIMEOUT_MS);

describe("a first pass", () => {
  const FIRST: Array<{ name: string; change: () => void; read?: boolean; importers?: string[] }> = [
    ...REMOVALS,
    { name: "seven docs files", change: () => { for (let n = 1; n <= 7; n += 1) write(`docs/d${n}.md`, `# Page ${n}\n`); }, read: true },
    { name: "seven tests", change: () => { for (let n = 1; n <= 7; n += 1) write(`src/t${n}.test.ts`, TEST_FILE); }, read: true },
    { name: "one docs file", change: () => write("docs/one.md", "# One\n"), read: true },
    { name: "seven renames, two of them still imported", change: () => { for (let n = 1; n <= 7; n += 1) renameSync(at(`src/m${n}.ts`), at(`src/n${n}.ts`)); }, importers: ["src/user.ts"] },
    { name: "a lockfile alone", change: () => write("bun.lock", "{}\n"), read: false },
  ];
  for (const { name, change, read, importers } of FIRST) {
    test(name, async () => {
      git(repo, "checkout", "-q", "-f", "feature");
      git(repo, "reset", "-q", "--hard", "main");
      rmSync(reviews(), { recursive: true, force: true });
      change();
      commit(name);
      const dir = await plan(false);
      if (importers !== undefined) expect(dependents(dir)).toEqual(importers);
      const { roles } = await review(dir, { early: true });
      if (importers !== undefined && importers.length > 0) expect(roles).toContain("review-regression");
      if (read === true) expect(roles).toContain("review-logic");
    }, E2E_TIMEOUT_MS);
  }
});
