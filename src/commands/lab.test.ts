import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Docker, exec } from "../lab/docker";
import { LabStore, type LabState } from "../lab/state";
import { memoryBudget, pullPublic, operatorRefusal, runLab, type LabDeps } from "./lab";

const dirs: string[] = [];
const spies = [spyOn(console, "log"), spyOn(console, "error")];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const spy of spies) spy.mockClear();
});
const printed = (): string => spies.flatMap((spy) => spy.mock.calls.map((call) => String(call[0]))).join("\n");

/** Everything a lab command needs but Docker, which records its calls and answers as an engine with nothing in it. */
function setup(answer: (args: readonly string[]) => string | undefined = () => undefined): { deps: LabDeps; calls: string[][]; store: LabStore; questions: string[] } {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-lab-cmd-"));
  dirs.push(dir);
  const calls: string[][] = [];
  const questions: string[] = [];
  const docker = new Docker(async (_command, args) => {
    calls.push([...args]);
    if (args[0] === "info") return { code: 0, stdout: JSON.stringify({ ServerVersion: "29.0.0", OSType: "linux", MemTotal: 9e9, NCPU: 4 }), stderr: "" };
    const given = answer(args);
    return { code: args.includes("inspect") && given === undefined && args[0] !== "context" ? 1 : 0, stdout: given ?? "", stderr: "" };
  });
  return {
    calls, questions, store: new LabStore(path.join(dir, "data")),
    deps: { docker, dataDir: path.join(dir, "data"), cwd: dir, env: {}, isTerminal: true, image: { tag: "keryx-lab:test", root: dir, files: [] }, ask: async (question) => { questions.push(question); return "n"; } },
  };
}
const state = (project: string): LabState => ({ schemaVersion: 1, name: "demo", project, base: "a".repeat(40), model: { id: "m", sha256: "b".repeat(64), contextTokens: 32768 }, modelOn: "container", cacheMib: 0 });

describe("who may run it", () => {
  test("an agent may not, whatever its terminal; a pipe may not either", () => {
    for (const env of [{ KERYX_TOOL_CALL: "1" }, { KERYX_UNATTENDED: "1" }]) expect(operatorRefusal("up", env, true)).toContain("an agent cannot");
    expect(operatorRefusal("up", {}, false)).toContain("needs a terminal");
    expect(operatorRefusal("up", {}, true)).toBeUndefined();
  });
  test("the refusal comes first and has code 3; reading commands stay open", async () => {
    const { deps, calls } = setup();
    const agent = { ...deps, env: { KERYX_TOOL_CALL: "1" } };
    for (const args of [["up", "--yes"], ["pull", "x"], ["shell"], ["changes"], ["down", "--delete-work"], ["down", "--delete-models"]]) expect(await runLab(args, agent)).toBe(3);
    expect(calls).toEqual([]);
    expect(await runLab(["models"], agent)).toBe(0);
  });
});

describe("arguments", () => {
  test("wrong ones have code 2 and say what is wrong", async () => {
    const { deps } = setup();
    for (const args of [["fly"], ["up", "--nope"], ["up", "--model-on", "moon"], ["pull"], ["pull", "a", "b"], ["pull", "a", "--file", "b"], ["pull", "unknown"], ["shell", "--name", "../x"], ["toString"], ["down", "other"], ["check", "x"]]) {
      expect(await runLab(args, deps)).toBe(2);
    }
    expect(printed()).toContain("There is no model \"unknown\"");
  });
  test("a folder without git is refused before Docker is asked", async () => {
    const { deps, calls } = setup();
    expect(await runLab(["up", "--yes"], deps)).toBe(2);
    expect(printed()).toContain("not a git repository");
    expect(calls).toEqual([]);
  });
});

test("the memory for a model on the Mac leaves out what Docker may take", () => {
  expect(memoryBudget("host", { memoryBytes: 8e9 }, 17e9)).toBe(7e9);
  expect(memoryBudget("container", { memoryBytes: 8e9 }, 17e9)).toBe(6e9);
  // Other programs use the rest of this computer.
  expect(memoryBudget("container", { memoryBytes: 8e9 }, 17e9, 5e9)).toBe(3e9);
});

test("without --yes the plan is shown, and a no leaves everything as it was", async () => {
  const { deps, calls, store, questions } = setup();
  await exec("git", ["-C", deps.cwd!, "init", "-q"]);
  writeFileSync(path.join(deps.cwd!, "a"), "a");
  await exec("git", ["-C", deps.cwd!, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "x"]);
  expect(await runLab(["up", "--model", "qwen3-1.7b", "--model-on", "container", "--name", "demo"], deps)).toBe(3);
  expect(questions).toEqual(["Continue? [y/N] "]);
  expect(printed()).toContain("https://huggingface.co/");
  expect(calls.filter((args) => ["run", "build", "pull", "create"].some((word) => args.includes(word)))).toEqual([]);
  expect(store.read("demo")).toBeUndefined();
});

test("nobody is let into a lab that did not finish its check", async () => {
  const { deps, store } = setup((args) => args[0] === "ps" ? "id\n" : undefined);
  store.write(state(deps.cwd!));
  expect(await runLab(["shell", "--name", "demo"], deps)).toBe(2);
  expect(printed()).toContain("did not finish its check");
});

test("text from inside a lab cannot act on the terminal", async () => {
  const { deps, store } = setup();
  store.write(state(deps.cwd!));
  const hostile = new Docker(async (_c, args) => args[0] === "info" ? { code: 0, stdout: JSON.stringify({ ServerVersion: "29.0.0", OSType: "linux" }), stderr: "" } : { code: args[0] === "run" ? 1 : 0, stdout: "", stderr: "\u001b]0;gotcha\u0007\u001b[2J" });
  expect(await runLab(["changes", "--name", "demo"], { ...deps, docker: hostile })).toBe(1);
  expect(printed()).not.toContain("\u001b");
});

describe("down", () => {
  test("work that was not taken is named before it is deleted, and a no keeps it", async () => {
    const { deps, calls, store, questions } = setup((args) => args[0] === "volume" && args[1] === "ls" ? "keryx-lab-demo-work\n" : args.includes("inspect") ? "id" : args[0] === "run" ? `${"c".repeat(40)}\n2\n0\n` : undefined);
    store.write(state(deps.cwd!));
    expect(await runLab(["down", "--name", "demo", "--delete-work"], deps)).toBe(3);
    expect(questions[0]).toContain("commits and 2 uncommitted changes");
    expect(calls.some((args) => args[0] === "volume" && args[1] === "rm")).toBe(false);
    expect(store.read("demo")).toBeDefined();
  });
  test("a folder of the same name does not reach the lab of another project", async () => {
    const { deps, calls, store } = setup();
    const name = path.basename(deps.cwd!).toLowerCase().slice(0, 30).replace(/-+$/, "");
    store.write({ ...state("/somewhere/else"), name });
    for (const verb of ["shell", "check", "changes", "down"]) expect(await runLab([verb], deps)).toBe(2);
    expect(printed()).toContain("belongs to /somewhere/else");
    expect(calls).toEqual([]);
  });
  test("a broken record does not stand in the way", async () => {
    const { deps, store } = setup((args) => args[0] === "volume" && args[1] === "ls" ? "keryx-lab-demo-work\n" : undefined);
    writeFileSync(path.join(store.envDir("demo"), "lab.json"), "{\"schemaVersion\":9}");
    expect(await runLab(["down", "--name", "demo", "--delete-work"], { ...deps, ask: async () => "y" })).toBe(0);
    expect(store.names()).toEqual([]);
  });
  test("an unknown lab is an error, and the known ones are listed", async () => {
    const { deps, store } = setup();
    store.write(state(deps.cwd!));
    expect(await runLab(["down", "--name", "other"], deps)).toBe(2);
    expect(printed()).toContain("demo");
  });
});

test("a public image refused because of an old login is pulled once more without the logins", async () => {
  const calls: string[][] = [];
  const docker = new Docker(async (_command, args) => {
    calls.push([...args]);
    return { code: args[0] === "pull" ? 1 : 0, stdout: args[0] === "context" ? "unix:///x.sock\n" : "", stderr: "" };
  });
  expect(await pullPublic(docker, "ghcr.io/a/b@sha256:1")).toBe(true);
  const last = calls.at(-1)!;
  expect(last[0]).toBe("--config");
  expect(last.slice(-2)).toEqual(["pull", "ghcr.io/a/b@sha256:1"]);
  if (!process.env.DOCKER_HOST) expect(last).toContain("unix:///x.sock");
});
