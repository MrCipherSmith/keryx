// Flow 562 (AC7): drafting a schedule with a gate. The gate is pinned into the entry the
// operator confirms, shown on the card, refused on a digest/review or when it names the
// project, and reachable from `keryx schedule add --gate`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { realpathSync } from "node:fs";
import { GATE_MAX_STDOUT_BYTES } from "../trigger/config";
import { GATE_MAX_STDERR_BYTES } from "../trigger/gate";
import { GATE_MAX_ITEMS } from "../trigger/gate-guard";
import { draftSchedule, type ScheduleRequest } from "../trigger/schedules";
import { requestFromArgs } from "./schedule";

const HOST = { backend: "cron" as const, run: async () => ({ code: 0, stdout: "", stderr: "" }) };
let root = "";
let aside = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-schedule-gate-"));
  aside = await mkdtemp(path.join(tmpdir(), "keryx-schedule-gate-aside-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(aside, { recursive: true, force: true });
});

function request(extra: Partial<ScheduleRequest>): ScheduleRequest {
  return { name: "gated", cadence: "every 4 hours", prompt: "work the items", provider: "anthropic", model: "m", ...extra };
}

describe("draftSchedule with a gate", () => {
  test("the gate is pinned into the stored entry and named on the card", async () => {
    const file = path.join(aside, "find-work.sh");
    await writeFile(file, "#!/bin/sh\necho item\n", "utf8");
    await chmod(file, 0o755);
    const drafted = await draftSchedule(request({ gate: { command: ["/bin/sh", file], timeoutSeconds: 30, fallbackIntervalMinutes: 120 } }), { projectRoot: root, host: HOST });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    const gate = (drafted.draft.entry["action"] as { gate?: Record<string, unknown> }).gate;
    expect(gate?.["argv"]).toEqual(["/bin/sh", file]);
    expect(gate?.["timeoutSeconds"]).toBe(30);
    expect(gate?.["fallbackIntervalMinutes"]).toBe(120);
    expect(Object.keys((gate?.["argPins"] as Record<string, unknown>) ?? {})).toEqual(["1"]);
    const card = drafted.draft.card.join("\n");
    expect(card).toContain("gate (run by keryx OUTSIDE the sandbox with YOUR credentials and network");
    expect(card).toContain(file);
    expect(card).toContain("30s timeout");
    expect(card).toContain("at most every 120 min");
  });

  test("a gate that names the project is refused at draft time", async () => {
    const drafted = await draftSchedule(request({ gate: { command: ["/bin/sh", path.join(root, "x.sh")] } }), { projectRoot: root, host: HOST });
    expect(drafted.ok).toBe(false);
    if (drafted.ok) return;
    expect(drafted.problems.some((p) => p.includes("names this project"))).toBe(true);
  });

  test("the card names each pinned argument file, warns that rewrites refuse, and reads its limits from the constants", async () => {
    const file = path.join(aside, "find-work.sh");
    await writeFile(file, "#!/bin/sh\necho item\n", "utf8");
    await chmod(file, 0o755);
    const drafted = await draftSchedule(request({ gate: { command: ["/bin/sh", `--rcfile=${file}`] } }), { projectRoot: root, host: HOST });
    if (!drafted.ok) throw new Error(drafted.problems.join("; "));
    const card = drafted.draft.card.join("\n");
    expect(card).toContain(`argument files pinned: ${JSON.stringify(realpathSync(file))} (argument 1)`);
    expect(card).toContain("may not create or rewrite the files its arguments name");
    expect(card).toContain(`${GATE_MAX_STDOUT_BYTES / 1024} KB output, ${GATE_MAX_STDERR_BYTES / 1024} KB stderr`);
    expect(card).toContain(`at most ${GATE_MAX_ITEMS})`);
  });

  test("a '#!' script as the gate program: the card names its pinned interpreter", async () => {
    const file = path.join(aside, "find-work");
    await writeFile(file, "#!/bin/sh\necho item\n", "utf8");
    await chmod(file, 0o755);
    const drafted = await draftSchedule(request({ gate: { command: [file] } }), { projectRoot: root, host: HOST });
    if (!drafted.ok) throw new Error(drafted.problems.join("; "));
    expect(drafted.draft.card.join("\n")).toContain(`(script; interpreter ${realpathSync("/bin/sh")} pinned)`);
  });

  test("a gate on a digest is refused", async () => {
    const drafted = await draftSchedule(request({ prompt: "", digest: {}, gate: { command: ["/bin/sh"] } }), { projectRoot: root, host: HOST });
    if (drafted.ok) throw new Error("expected a refusal");
    expect(drafted.problems).toContain("gate: a gate belongs to a free-form agent task — not to a digest or a review");
  });

  test("a digest without --repo watches the project's own repository, and is refused when there is none", async () => {
    const gh = path.join(aside, "gh");
    await writeFile(gh, "#!/bin/sh\n", "utf8");
    await chmod(gh, 0o755);
    const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-C", root, ...args]).exitCode).toBe(0);
    const draft = () => draftSchedule(request({ prompt: "", digest: {} }), { projectRoot: root, host: HOST, resolveProgram: () => gh, accountOf: async () => "me" });
    git("init", "-q");
    const refused = await draft();
    expect(refused.ok ? [] : refused.problems).toContain("repos: this project has no GitHub.com remote, so name the repository to watch with --repo owner/name");
    git("remote", "add", "fork", "https://github.com/someone/app.git");
    git("remote", "add", "origin", "git@github.com:acme/app.git");
    const drafted = await draft();
    if (!drafted.ok) throw new Error(drafted.problems.join("; "));
    expect(drafted.draft.entry["action"]).toMatchObject({ grants: { repos: ["acme/app"] } });
    expect(drafted.draft.card.join("\n")).toContain("product board for acme/app;");
  });

  test("a gate on a review is refused", async () => {
    const drafted = await draftSchedule(request({ prompt: "", review: { ref: "https://github.com/o/r/pull/1" }, gate: { command: ["/bin/sh"] } }), { projectRoot: root, host: HOST });
    expect(drafted.ok).toBe(false);
  });

  test("no gate: the entry carries no gate field (schedules without a gate are unchanged)", async () => {
    const drafted = await draftSchedule(request({}), { projectRoot: root, host: HOST });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect("gate" in (drafted.draft.entry["action"] as Record<string, unknown>)).toBe(false);
    expect(drafted.draft.card.join("\n")).not.toContain("gate (");
  });
});

test("a keryx that bun runs from outside the project is not mistaken for project code", async () => {
  // As in real use, the project is the working directory: bun's own flags, read as relative paths, would be inside it.
  const invocation = { execPath: "/opt/bun/bin/bun", scriptPath: path.join(aside, "keryx", "dist", "cli.js") };
  const drafted = await draftSchedule(request({}), { projectRoot: process.cwd(), host: { ...HOST, invocation } });
  expect(drafted.ok ? [] : drafted.problems).toEqual([]);
});

describe("a gate given as a script", () => {
  const withScript = (text: string): Partial<ScheduleRequest> => ({ gate: { script: { text }, onlyNew: true } });

  test("the card prints every line of it, numbered, and the entry stores the text", async () => {
    const drafted = await draftSchedule(request(withScript("set -eu\n\nif true; then\n\techo item\nfi\n")), { projectRoot: root, host: HOST });
    if (!drafted.ok) throw new Error(drafted.problems.join("; "));
    const gate = (drafted.draft.entry["action"] as { gate: Record<string, unknown> }).gate;
    expect(gate["script"]).toBe("set -eu\n\nif true; then\n\techo item\nfi\n");
    expect((gate["argv"] as string[]).length).toBe(1);
    expect(gate["onlyNew"]).toBe(true);
    const card = drafted.draft.card;
    const first = card.findIndex((line) => line === "    1| set -eu");
    expect(card.slice(first, first + 5)).toEqual(["    1| set -eu", "    2| ", "    3| if true; then", "    4|  echo item", "    5| fi"]);
    expect(card.join("\n")).toContain("only new items");
  });

  test("a script the card could not show, or that names the project, is refused", async () => {
    for (const [text, why] of [
      ["echo a\u202eb\n", "line 1 holds control"],
      ["echo a\rrm -rf x\n", "line 1 holds control"],
      [`# ${"x".repeat(400)}\n`, "line 1 is longer"],
      ["echo a\n".repeat(200), "at most 150 lines"],
      [`git -C ${root} log\n`, "the script names this project"],
      ["  \n", "must be the script's text"],
    ] as const) {
      const drafted = await draftSchedule(request(withScript(text)), { projectRoot: root, host: HOST });
      expect(drafted.ok).toBe(false);
      if (!drafted.ok) expect(drafted.problems.join("; ")).toContain(why);
    }
  });

  test("--gate-script reads the file; --gate-interpreter and --gate-only-new go with it", async () => {
    const file = path.join(aside, "check.py");
    await writeFile(file, "print('x')\n", "utf8");
    const base = ["--name", "g", "--every", "hourly", "--prompt", "p", "--provider", "a", "--model", "m"];
    expect(requestFromArgs([...base, "--gate-script", file, "--gate-interpreter", "python3", "--gate-only-new"]).gate).toEqual({
      script: { text: "print('x')\n", interpreter: "python3" },
      onlyNew: true,
    });
    expect(() => requestFromArgs([...base, "--gate-script", file, "--gate", "sh"])).toThrow("one or the other");
    expect(() => requestFromArgs([...base, "--gate-only-new"])).toThrow("belong to a gate");
    expect(() => requestFromArgs([...base, "--gate-script", file, "--gate-interpreter", "perl"])).toThrow("must be one of");
  });
});

describe("keryx schedule add --gate flags", () => {
  const base = ["--name", "g", "--every", "hourly", "--prompt", "p", "--provider", "anthropic", "--model", "m"];
  test("--gate, --gate-arg (in order), --gate-timeout, --gate-fallback-minutes, --gate-fail-on", () => {
    const parsed = requestFromArgs([...base, "--gate", "gh", "--gate-arg", "pr", "--gate-arg=--state=open", "--gate-timeout", "20", "--gate-fallback-minutes", "90", "--gate-fail-on", "^ERROR"]);
    expect(parsed.gate).toEqual({ command: ["gh", "pr", "--state=open"], timeoutSeconds: 20, fallbackIntervalMinutes: 90, failOn: ["^ERROR"] });
  });
  test("a dashed argument in the space form is refused (it could read as --yes)", () => {
    expect(() => requestFromArgs([...base, "--gate", "gh", "--gate-arg", "--yes"])).toThrow(/--gate-arg=--yes/);
  });
  test("gate options without --gate are refused", () => {
    expect(() => requestFromArgs([...base, "--gate-arg", "x"])).toThrow(/belongs to a gate program/);
    expect(() => requestFromArgs([...base, "--gate-timeout", "5"])).toThrow(/belong to a gate/);
  });
});
