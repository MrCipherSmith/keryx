import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runHealth } from "./run";
import { createCodeHealthService } from "./service";
import type { HealthReport } from "./types";

// A stand-in `tsc` reports one error in each file of the fixture, so the only thing that varies is the scope.
let root: string;
let project: string;

function git(...args: string[]): void {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-health-changed-"));
  project = path.join(root, "packages", "app");
  const bin = path.join(project, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, ".metaproject"), { recursive: true });
  await writeFile(path.join(root, ".gitignore"), "node_modules\n.metaproject\n");
  await writeFile(path.join(project, "tsconfig.json"), "{}\n");
  for (const name of ["kept", "edited"]) await writeFile(path.join(project, "src", `${name}.ts`), `export const ${name} = 1;\n`);
  const errors = ["kept", "edited", "added"].map((name) => `src/${name}.ts(1,1): error TS2322: broken ${name}`).join("\n");
  await writeFile(path.join(bin, "tsc"), `#!/bin/sh\ncat <<'EOF'\n${errors}\nEOF\nexit 2\n`, { mode: 0o755 });
  await writeFile(path.join(project, ".metaproject", "health.config.json"), JSON.stringify({ gate: { failOnPriorities: ["P0", "P1"] } }));
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  await writeFile(path.join(project, "src", "edited.ts"), "export const edited = 2;\n");
  await writeFile(path.join(project, "src", "added.ts"), "export const added = 1;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const files = (report: HealthReport): (string | null)[] => report.findings.map((finding) => finding.file).sort();

async function run(since?: string | null): Promise<HealthReport> {
  const scope = since === undefined ? {} : { scope: { kind: "changed" as const, since } };
  return (await runHealth({ cwd: project, sources: ["typescript"], ...scope })).report;
}

test("--changed lists and counts only findings in edited and untracked files, also in a subdirectory of the repository", async () => {
  const whole = await run();
  expect(files(whole)).toEqual(["src/added.ts", "src/edited.ts", "src/kept.ts"]);
  expect(whole.projectGate).toBeUndefined();

  const changed = await run(null);
  expect(changed.scope).toBe("changed:HEAD");
  expect(files(changed)).toEqual(["src/added.ts", "src/edited.ts"]);
  expect(changed.sources.find((source) => source.source === "typescript")?.findings).toBe(2);
  expect(changed.gate.reasons.join("\n")).toContain("1 finding(s) in files that did not change are not listed or counted");
  // The first run wrote the baseline, so only the trend differs.
  const scores = (report: HealthReport) => report.metrics.map(({ trend: _trend, ...rest }) => rest);
  expect(scores(changed)).toEqual(scores(whole));
});

test("the gate of a --changed run ignores other files, and the whole-project gate does not", async () => {
  git("add", ".");
  git("commit", "-qm", "all committed");
  const report = await run(null);
  expect(report.findings).toEqual([]);
  expect(report.gate.reasons.join("\n")).not.toContain("FAIL:");
  expect(report.projectGate?.status).toBe("fail");

  const service = createCodeHealthService();
  expect((await service.gate({ cwd: project })).status).toBe(report.gate.status);
  expect((await service.gate({ cwd: project, wholeProject: true })).status).toBe("fail");
});

test("an unknown ref reports the whole project and says so", async () => {
  const report = await run("no-such-ref");
  expect(report.scope).toBe("project");
  expect(files(report)).toHaveLength(3);
  expect(report.gate.reasons[0]).toContain("git could not list the files changed since no-such-ref");
});
