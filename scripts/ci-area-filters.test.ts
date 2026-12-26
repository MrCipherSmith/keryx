// The `hub_dist` and `hub_web` areas in .github/workflows/ci.yml name the files
// the Hub image and the Hub web bundle are made of. A file they miss would let a
// pull request break one of them unseen, so this test recomputes both sets — the
// packaged archive, the scripts the jobs run and every transitive relative
// import — and fails, naming the file and its importer, when a pattern has a gap.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const HUB_WEB = "apps/hub-web";
const SOURCE = /\.[cm]?[jt]sx?$/u;
const SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".json", "/index.ts", "/index.tsx"];

interface Workflow {
  jobs: Record<string, { steps: Array<{ id?: string; run?: string }> }>;
}

const workflow = Bun.YAML.parse(readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as Workflow;
const scratch = mkdtempSync(path.join(tmpdir(), "ci-area-filters-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const isFile = (file: string) => existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile();

function areaPattern(area: string): RegExp {
  const classify = workflow.jobs["changes"]?.steps.find((step) => step.id === "areas")?.run ?? "";
  const source = new RegExp(`^\\s*\\[${area}\\]='([^']+)'$`, "mu").exec(classify)?.[1];
  if (!source) throw new Error(`ci.yml declares no pattern for ${area}`);
  return new RegExp(source, "u");
}

/** Repository scripts the job's own steps name, so a script added to the job is covered too. */
function jobScripts(job: string): string[] {
  const runs = workflow.jobs[job]?.steps.map((step) => step.run ?? "").join("\n") ?? "";
  return [...new Set(runs.match(/\bscripts\/[\w./-]+\.ts\b/gu) ?? [])];
}

/** `bun test` loads these before any test file. */
function testPreloads(): string[] {
  const config = Bun.TOML.parse(read("bunfig.toml")) as { test: { preload: string[] } };
  return config.test.preload.map((file) => path.posix.normalize(file));
}

function run(command: string[]): string {
  const child = Bun.spawnSync(command, { cwd: ROOT, env: { ...process.env, SOURCE_DATE_EPOCH: "0" } });
  if (child.exitCode !== 0) throw new Error(`${command.join(" ")} failed: ${child.stderr.toString()}`);
  return child.stdout.toString();
}

/** Every file reachable from `seeds` through relative runtime imports, with the file that pulled it in. */
function importClosure(seeds: string[]): Map<string, string> {
  const importers = new Map<string, string>();
  const queue = seeds.map((file): [string, string] => [file, "(input)"]);
  for (let next = queue.pop(); next; next = queue.pop()) {
    const [file, importer] = next;
    if (importers.has(file)) continue;
    importers.set(file, importer);
    if (!SOURCE.test(file) || file.endsWith(".d.ts")) continue;
    const transpiler = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" });
    // Type-only imports are erased, here as in the image and the bundle.
    for (const imported of transpiler.scanImports(read(file).replace(/^#!.*/u, ""))) {
      if (!imported.path.startsWith(".")) continue;
      const base = path.posix.join(path.posix.dirname(file), imported.path.replace(/[?#].*$/u, ""));
      const target = SUFFIXES.map((suffix) => base + suffix).find(isFile);
      if (!target) throw new Error(`${file} imports ${imported.path}, which is not a file of this checkout`);
      queue.push([target, file]);
    }
  }
  return importers;
}

function uncovered(files: Map<string, string>, pattern: RegExp): string[] {
  return [...files].filter(([file]) => !pattern.test(file)).map(([file, importer]) => `${file} <- ${importer}`);
}

test("hub_dist matches every file the Hub image is built and proven from", () => {
  // The packager's own file list, from the packager. It copies sources and builds nothing.
  run([process.execPath, "scripts/package-team-hub.ts", "--out", scratch]);
  const archived = run(["tar", "-tzf", path.join(scratch, "team-hub-prototype-source.tar.gz")])
    .split("\n").filter(Boolean).map((name) => name.replace(/^team-hub-prototype\//u, ""));
  expect(archived).toContain("src/hub/main.ts");
  const scripts = jobScripts("team-hub-distribution");
  expect(scripts).toContain("scripts/package-team-hub.test.ts");

  const files = importClosure([...archived, ...scripts, ...testPreloads()]);
  expect(files.size).toBeGreaterThan(archived.length);
  expect(uncovered(files, areaPattern("hub_dist"))).toEqual([]);
}, 60_000);

test("hub_web matches every file the Hub web bundle and its tests load", () => {
  const own = run(["git", "ls-files", "--", HUB_WEB]).split("\n").filter(Boolean);
  const files = importClosure([...own, ...jobScripts("hub-web-tests")]);
  // A test may read a Hub source as text, by a path relative to the package.
  for (const file of own.filter((name) => SOURCE.test(name))) {
    for (const [, literal] of read(file).matchAll(/["'`]((?:\.\.\/)+[^"'`\n]+)["'`]/gu)) {
      const target = path.posix.join(HUB_WEB, literal!);
      if (isFile(target) && !files.has(target)) files.set(target, file);
    }
  }
  expect(files.has("src/hub/remote-v2/commands.ts")).toBe(true);
  expect(uncovered(files, areaPattern("hub_web"))).toEqual([]);
}, 60_000);

test("a file outside the pattern is reported with its importer, and the areas stay narrower than src/", () => {
  const files = importClosure(["src/hub/domain.ts"]);
  expect(uncovered(files, /^src\/hub\//u)).toContain("src/flow/machine.ts <- src/hub/domain.ts");
  for (const area of ["hub_dist", "hub_web"]) {
    expect(areaPattern(area).test("src/tui/app.ts")).toBe(false);
    expect(areaPattern(area).test("src/flow/machine.ts")).toBe(true);
  }
});
