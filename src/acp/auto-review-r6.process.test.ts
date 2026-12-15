import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { expect, test } from "bun:test";

import { deskOptionsKey, type DeskReviewOptions } from "../review/desk-run-options";
import { DeskRunStore } from "../review/desk-run-store";
import { openReviewRound, updateReviewRound } from "../review/review-state";
import { SESSION_ATTEMPT_FILE, sessionAttemptId } from "../review/session-attempt";
import { sessionDir } from "../session/paths";
import { beginAutoReviewAssignment, readAutoReviewCheckpoints, type AutoReviewProgress } from "./automatic-review-checkpoint";
import { ACP_PROTOCOL_VERSION } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";

const key = { repo: "fixture/repo", repositoryId: "fixture", viewer: "operator", number: 41 };
const pr = { repo: key.repo, repositoryId: key.repositoryId, number: key.number, url: `https://github.com/${key.repo}/pull/${key.number}` };
const revision = { baseSha: "b".repeat(40), headSha: "a".repeat(40) };
const options: DeskReviewOptions = { mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } };
const caps = { _meta: { keryx: { automaticReviewStart: true, prepareReview: true } } };
const fixture = fileURLToPath(new URL("./auto-review-r6.process-fixture.ts", import.meta.url));
const CONTROL = "_keryx/session_auto_review";

type Wire = Frame & { event?: string; pid?: number };

function startOwner(root: string, cwd: string, phase: string) {
  const child = spawn(process.execPath, [fixture, phase, path.join(root, "data"), path.join(root, "desk")], {
    cwd, env: { HOME: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root, TMPDIR: root,
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", KERYX_R6_TEST: "1", KERYX_ACP_AUTO_REVIEW_SLICES: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  const frames: Wire[] = [];
  const arrivals = new EventTarget();
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
  child.stdin.on("error", () => {}); // A failed fixture is reported by its close event.
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    frames.push(JSON.parse(line) as Wire);
    arrivals.dispatchEvent(new Event("frame"));
  });
  async function wait(match: (frame: Wire) => boolean, label: string): Promise<Wire> {
    const deadline = AbortSignal.timeout(6_000);
    for (;;) {
      const frame = frames.find(match);
      if (frame) return frame;
      try {
        await Promise.race([once(arrivals, "frame", { signal: deadline }), closed.then(() => { throw new Error("fixture exited"); })]);
      } catch (cause) {
        throw new Error(`${phase}: waiting for ${label}; stderr: ${stderr}`, { cause });
      }
    }
  }
  let id = 0;
  return {
    pid: child.pid, frames,
    waitEvent: (event: string) => wait(f => f.event === event, event),
    request(method: string, params: object) {
      const next = ++id;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`);
      return wait(f => f.id === next && !f.method, method);
    },
    async crash() { child.kill("SIGKILL"); expect((await closed)[1]).toBe("SIGKILL"); },
    async close() { child.stdin.end(); expect((await closed)[0]).toBe(0); },
    async advancePastSessionLease() {
      child.stdin.write("fixture:advance-past-session-lease\n");
      await wait(f => f.event === "clock-advanced", "clock-advanced");
    },
    async dispose() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    },
  };
}

type Owner = ReturnType<typeof startOwner>;
const initialize = async (owner: Owner) => expect((await owner.request("initialize", {
  protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: caps,
})).error).toBeUndefined();

const newSession = async (owner: Owner, cwd: string) => {
  const opened = await owner.request("session/new", { cwd, mcpServers: [] });
  const id = opened.result?.sessionId;
  if (typeof id !== "string") throw new Error(`session/new failed: ${JSON.stringify(opened)}`);
  return id;
};
const prompt = (owner: Owner, sessionId: string, text: string, keryx?: object) => owner.request("session/prompt", {
  sessionId, prompt: [{ type: "text", text }], ...(keryx && { _meta: { keryx } }),
});

async function withOwners(phase: string, check: (fixture: Awaited<ReturnType<typeof prepare>>) => Promise<void>, second = "recover") {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-r6-")));
  const cwd = path.join(root, "project");
  await mkdir(cwd);
  const a = startOwner(root, cwd, phase);
  const b = startOwner(root, cwd, second);
  try {
    await Promise.all([initialize(a), initialize(b)]);
    await check(await prepare(root, cwd, a, b));
  } finally {
    await Promise.all([a.dispose(), b.dispose()]);
    await rm(root, { recursive: true, force: true });
  }
}

async function prepare(root: string, cwd: string, a: Owner, b: Owner) {
  const sessionId = await newSession(a, cwd);
  const { review, round } = await openReviewRound(cwd, { pr, viewer: key.viewer, sessionId, ...revision,
    source: "desktop", settingsKey: deskOptionsKey(options) });
  const scope = { reviewId: review.id, round: round.number, ...revision };
  const started = await prompt(a, sessionId, "Review the selected pull request.", {
    managedReview: scope, reviewOptions: options, automaticReviewStart: { sessionId, ...key, ...revision },
  });
  expect(started.result).toMatchObject({ stopReason: "end_turn" });
  const packageId = "r6-fixture";
  const pkg = path.join(cwd, ".metaproject", "reviews", packageId);
  await mkdir(path.join(pkg, "raw"), { recursive: true });
  const attemptId = sessionAttemptId(key, packageId, scope.round);
  await Promise.all([
    writeFile(path.join(pkg, "round.json"), JSON.stringify({ v: 1, round: scope.round })),
    writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: packageId, mode: "review-flow", status: "draft", automatic: true,
      target: { kind: "pr", ref: pr.url, base: scope.baseSha, head: scope.headSha } })),
    writeFile(path.join(pkg, SESSION_ATTEMPT_FILE), JSON.stringify({ attemptId, repositoryId: key.repositoryId, viewer: key.viewer, number: key.number })),
    writeFile(path.join(pkg, "plan.json"), '{"revision":1}'),
  ]);
  const store = new DeskRunStore(path.join(root, "desk"));
  try {
    const dir = store.directory(attemptId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "session-publication-source.json"), JSON.stringify(pkg));
    store.recordSession(cwd, key, { id: attemptId, source: "session", sessionId, ...revision, state: "partial", phase: "Fixture",
      reason: "", createdAt: "", startedAt: "", finishedAt: "", result: null });
  } finally { store.close(); }
  await updateReviewRound(cwd, scope.reviewId, { round: scope.round, state: "paused", package: pkg });
  const record = () => {
    const run = readAutoReviewCheckpoints(sessionDir(cwd, sessionId, path.join(root, "data")), sessionId).get(scope.reviewId);
    if (!run) throw new Error("Missing saved Auto checkpoint");
    return run;
  };
  return { a, b, cwd, sessionId, file: path.join(pkg, "raw", "review-logic-w1.txt"), record,
    load: () => b.request("session/load", { sessionId, cwd, mcpServers: [] }),
    resume: (owner: Owner) => prompt(owner, sessionId, "Continue", { managedReview: scope, automaticReviewContinue: true }),
    implicit: (owner: Owner) => prompt(owner, sessionId, "Review the selected pull request.", { managedReview: scope }),
  };
}

const boundaries = [
  { phase: "intent", barrier: "child-request", state: "started", file: false },
  { phase: "before-result", barrier: "before-result", state: "writing", file: false },
  { phase: "before-confirmation", barrier: "before-confirmation", state: "writing", file: true },
  { phase: "after-confirmation", barrier: "after-confirmation", state: "committed", file: true },
] satisfies { phase: string; barrier: string; state: NonNullable<AutoReviewProgress["journal"]>[number]["state"]; file: boolean }[];

test("R6: an incomplete record alone does not prove the native reviewer settled", async () => {
  await withOwners("pause", async ({ file, record }) => {
    const run = record();
    run.package = { id: "r6-fixture", dir: path.dirname(path.dirname(file)), attemptId: "fixture" };
    run.progress.lastDecision = "running";
    const writer = await beginAutoReviewAssignment(run, () => {}, file, {});
    const partial = "Partial reviewer output.";
    writer.beforeWrite(partial, false);
    await writeFile(file, partial);
    writer.committed(false);
    await expect(beginAutoReviewAssignment(run, () => {}, file, {})).rejects.toThrow(/uncertain/);
  });
}, 15_000);

test("R6: a settled partial can be retried after pause, but Stop forbids its write", async () => {
  await withOwners("pause", async ({ file, record }) => {
    const run = record();
    run.package = { id: "r6-fixture", dir: path.dirname(path.dirname(file)), attemptId: "fixture" };
    run.progress.lastDecision = "running";
    const controller = new AbortController();
    const writer = await beginAutoReviewAssignment(run, () => {}, file, { signal: controller.signal });
    run.progress.lastDecision = "paused";
    controller.abort();
    writer.settled();
    writer.beforeWrite("Partial output.", false);
    await writeFile(file, "Partial output.");
    writer.committed(false);
    run.progress.lastDecision = "running";
    const retry = await beginAutoReviewAssignment(run, () => {}, file, {});
    run.progress.lastDecision = "stopped";
    expect(() => retry.beforeWrite("late output", false)).toThrow(/no longer owns/);
  });
}, 15_000);

test.each(boundaries)("R6: a second ACP process reclaims after SIGKILL at $phase", async boundary => {
  await withOwners(boundary.phase, async ({ a, b, file, load, record, resume }) => {
    const first = resume(a);
    const firstFailure = first.then(reply => { throw new Error(`first turn settled before crash: ${JSON.stringify(reply)}`); });
    const barrier = await Promise.race([a.waitEvent(boundary.barrier), firstFailure]);
    expect(barrier.pid).toBe(a.pid);
    expect(a.pid).not.toBe(b.pid);
    const prior = record();
    expect(prior.progress.slice).toBeDefined();
    expect(prior.progress.journal?.map(entry => entry.state)).toEqual([boundary.state]);
    expect(await Bun.file(file).exists()).toBe(boundary.file);
    const bytes = boundary.file ? await readFile(file, "utf8") : undefined;
    expect((await load()).error?.data?.reason).toBe("session-leased");
    expect(b.frames.filter(f => f.event === "parent-request" || f.event === "child-request")).toHaveLength(0);
    await a.crash();
    await expect(first).rejects.toThrow(/session\/prompt/);
    // Session leasing has a heartbeat grace period separate from Auto's dead-PID lease.
    // Advance only the new owner’s fixture clock; preserve both actual on-disk leases.
    await b.advancePastSessionLease();
    expect((await load()).error).toBeUndefined();
    expect((await resume(b)).result).toMatchObject({ stopReason: "end_turn" });
    expect(b.frames.filter(f => f.event === "child-request")).toHaveLength(1);
    expect(await readFile(file.replace("w1", "w2"), "utf8")).toContain("Result from recover.");
    if (bytes !== undefined) expect(await readFile(file, "utf8")).toBe(bytes);
    else expect(await Bun.file(file).exists()).toBe(false);
    const recovered = record();
    expect(recovered.generation).not.toBe(prior.generation);
    expect(recovered.progress.counters.requests).toBe(prior.progress.counters.requests + 3);
    expect(recovered.progress.counters.tokens).toBeGreaterThan(prior.progress.counters.tokens);
    expect(recovered.progress.journal?.map(entry => entry.state)).toEqual([boundary.file ? "committed" : boundary.state, "committed"]);
  });
}, 15_000);

test("R6: Stop aborts the active reviewer; same-session overlap and restart cannot resume it", async () => {
  await withOwners("stop", async ({ a, b, file, sessionId, load, record, resume, cwd }) => {
    const first = resume(a);
    await Promise.race([a.waitEvent("child-request"), first.then(reply => { throw new Error(JSON.stringify(reply)); })]);
    expect((await resume(a)).error?.data?.condition).toBe("session-busy");
    expect((await a.request("session/load", { sessionId, cwd, mcpServers: [] })).error?.data?.condition).toBe("session-busy");
    const status = await a.request(CONTROL, { sessionId });
    const snapshot = status.result as { runs: { binding: object }[] } | undefined;
    expect(snapshot?.runs).toHaveLength(1);
    expect((await a.request(CONTROL, { sessionId, action: "stop", binding: snapshot?.runs[0]?.binding })).result).toEqual({ accepted: true });
    await a.waitEvent("child-aborted");
    expect((await first).result).toMatchObject({ stopReason: "cancelled" });
    expect(record().progress.lastDecision).toBe("stopped");
    await a.close();
    expect((await load()).error).toBeUndefined();
    expect((await resume(b)).error?.message).toMatch(/active round/i);
    expect(b.frames.filter(f => f.event === "parent-request" || f.event === "child-request")).toHaveLength(0);
    expect(await Bun.file(file).exists()).toBe(false);
    expect(record().progress.lastDecision).toBe("stopped");
  });
}, 15_000);

test("R6: Pause survives restart; only Continue resumes and prior control binding is refused", async () => {
  await withOwners("pause", async ({ a, b, sessionId, load, record, resume, implicit }) => {
    const first = resume(a);
    await Promise.race([a.waitEvent("child-request"), first.then(reply => { throw new Error(JSON.stringify(reply)); })]);
    const status = await a.request(CONTROL, { sessionId });
    const snapshot = status.result as { runs: { binding: object }[] } | undefined;
    const binding = snapshot?.runs[0]?.binding;
    if (!binding) throw new Error("Missing active control binding");
    expect((await a.request(CONTROL, { sessionId, action: "pause", binding })).result).toEqual({ accepted: true });
    await a.waitEvent("child-aborted");
    expect((await first).result).toMatchObject({ stopReason: "cancelled" });
    await a.close();
    const paused = record();
    expect(paused.progress.lastDecision).toBe("paused");
    expect((await load()).error).toBeUndefined();
    expect((await implicit(b)).error?.message).toMatch(/active round/i);
    expect(b.frames.filter(f => f.event === "parent-request" || f.event === "child-request")).toHaveLength(0);
    expect(record()).toEqual(paused);
    expect((await resume(b)).result).toMatchObject({ stopReason: "end_turn" });
    expect(record().generation).not.toBe(paused.generation);
    const firstAssignment = paused.progress.journal?.[0];
    const retriable = firstAssignment?.state === "incomplete" && firstAssignment.settled === true;
    expect(b.frames.filter(f => f.event === "child-request")).toHaveLength(retriable ? 2 : 1);
    expect((await b.request(CONTROL, { sessionId, action: "stop", binding })).error?.message).toMatch(/does not match/i);
    expect(record().progress.lastDecision).toBe("paused");
  });
}, 15_000);

test("R6: a second session in another ACP process cannot start the active native assignment", async () => {
  await withOwners("intent", async ({ a, b, cwd, file, record, resume }) => {
    const first = resume(a);
    // Install a rejection observer immediately; this process is killed during fixture cleanup.
    const firstFailed = first.then(reply => { throw new Error(JSON.stringify(reply)); });
    await Promise.race([a.waitEvent("child-request"), firstFailed]);
    expect(record().progress.journal?.map(entry => entry.state)).toEqual(["started"]);
    const parallel = await newSession(b, cwd);
    expect((await prompt(b, parallel, "Inspect this test assignment.")).result).toMatchObject({ stopReason: "end_turn" });
    // Both calls name the exact same canonical result file under the active package.
    expect({ childCalls: b.frames.filter(f => f.event === "child-request").length,
      result: await Bun.file(file).exists() ? await readFile(file, "utf8") : null }).toEqual({ childCalls: 0, result: null });
  }, "overlap");
}, 15_000);
