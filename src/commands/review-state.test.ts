import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { printReviewHelpFor, reviewCommand } from "./review";
import { parseFindings, parsePlan, parseReviewer, parseUsage, runReviewState, STATE_USAGE } from "./review-state";

const sha = (c: string) => c.repeat(40);
const URL = "https://github.com/org/repo/pull/12";
const ID = "org-repo-12-alice";
let root: string;
let out: string[];
let err: string[];
const real = { log: console.log, error: console.error, write: process.stdout.write.bind(process.stdout), exitCode: process.exitCode, env: process.env.KERYX_REVIEW_SESSION_ID };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-review-state-cli-"));
  mkdirSync(path.join(root, ".metaproject"));
  out = [];
  err = [];
  console.log = (...parts: unknown[]) => { out.push(`${parts.join(" ")}\n`); };
  console.error = (...parts: unknown[]) => { err.push(parts.join(" ")); };
  process.stdout.write = ((chunk: string | Uint8Array, cb?: (error?: Error | null) => void) => {
    out.push(String(chunk));
    cb?.();
    return true;
  }) as typeof process.stdout.write;
  process.exitCode = 0;
  delete process.env.KERYX_REVIEW_SESSION_ID;
});
afterEach(() => {
  console.log = real.log;
  console.error = real.error;
  process.stdout.write = real.write;
  process.exitCode = real.exitCode;
  if (real.env === undefined) delete process.env.KERYX_REVIEW_SESSION_ID;
  else process.env.KERYX_REVIEW_SESSION_ID = real.env;
  rmSync(root, { recursive: true, force: true });
});

/** Run `keryx review state …` through the review group and return stdout, stderr and the exit code. */
async function state(...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  out = [];
  err = [];
  process.exitCode = 0;
  await reviewCommand(["state", ...args, "--cwd", root]);
  const code = Number(process.exitCode ?? 0);
  process.exitCode = 0;
  return { stdout: out.join(""), stderr: err.join("\n"), code };
}
async function stateJson(...args: string[]) {
  const result = await state(...args, "--json");
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout);
}
const openArgs = (head = sha("b"), ...rest: string[]) => ["open", "--pr", URL, "--base", sha("a"), "--head", head, "--viewer", "alice", "--settings", "k1", ...rest];

describe("verbs and --json shape (AC4)", () => {
  test("open creates, reuses for another session, passes on a new head and advances after publication", async () => {
    const first = await stateJson(...openArgs(sha("b"), "--session", "s1", "--source", "desktop"));
    expect(Object.keys(first)).toEqual(["version", "review", "round", "action"]);
    expect(first.version).toBe(1);
    expect(first.action).toBe("created");
    expect(first.review).toMatchObject({ schema: "keryx.review", version: 1, id: ID, source: "desktop", state: "reviewing" });
    const reused = await stateJson(...openArgs(sha("b"), "--session", "s2"));
    expect(reused.action).toBe("reused");
    expect(reused.round.sessions.map((s: { id: string }) => s.id)).toEqual(["s1", "s2"]);
    // Flow 566 (R1): before publication a new head is the round's next pass.
    const passed = await stateJson(...openArgs(sha("c")));
    expect(passed).toMatchObject({ action: "passed", round: { number: 1, headSha: sha("c"), passes: [{ number: 1, headSha: sha("b") }, { number: 2, headSha: sha("c") }] } });
    await stateJson("publish", "--review", ID, "--verdict", "comment");
    const advanced = await stateJson(...openArgs(sha("d")));
    expect(advanced).toMatchObject({ action: "advanced", round: { number: 2, previousRound: 1 } });
  });

  test("open on the published head needs --requested-at after the publication", async () => {
    await stateJson(...openArgs());
    await stateJson("publish", "--review", ID, "--verdict", "comment");
    const refusal = await state(...openArgs());
    expect(refusal.code).toBe(1);
    expect(refusal.stderr).toStartWith("error: round 1 is published; a new round opens after the author responds — keryx review advance");
    expect((await state(...openArgs(sha("b"), "--requested-at", "2020-01-01T00:00:00.000Z"))).code).toBe(1);
    const next = await stateJson(...openArgs(sha("b"), "--requested-at", "2999-01-01T00:00:00.000Z"));
    expect(next).toMatchObject({ action: "advanced", round: { number: 2, previousRound: 1 } });
  });

  test("skip closes the round (D-C1): recorded once, no pass after it, the next round on a new head or a later request", async () => {
    await stateJson(...openArgs());
    const skipped = await stateJson("skip", "--review", ID);
    expect(skipped).toMatchObject({ action: "skipped", round: { number: 1 }, review: { skips: [{ round: 1, headSha: sha("b") }], publications: [] } });
    expect((await stateJson("skip", "--review", ID, "--round", "1")).action).toBe("already-skipped");
    const refusal = await state(...openArgs());
    expect(refusal.code).toBe(1);
    expect(refusal.stderr).toStartWith("error: round 1 is skipped; a new round opens after the author responds");
    expect((await state("round", "--review", ID, "--pass", "--base", sha("a"), "--head", sha("c"))).code).toBe(1);
    expect((await state("skip", "--review", ID, "--head", "nope")).code).toBe(1);
    const next = await stateJson(...openArgs(sha("c")));
    expect(next).toMatchObject({ action: "advanced", round: { number: 2, previousRound: 1 } });
  });

  test("open takes --session from KERYX_REVIEW_SESSION_ID when not given", async () => {
    process.env.KERYX_REVIEW_SESSION_ID = "env-session";
    const result = await stateJson(...openArgs());
    expect(result.round.sessionId).toBe("env-session");
    const explicit = await stateJson(...openArgs(sha("b"), "--session", "flag-session"));
    expect(explicit.round.sessionId).toBe("flag-session");
  });

  test("round sets the skill's step fields", async () => {
    await stateJson(...openArgs());
    await stateJson("round", "--review", ID, "--package", ".metaproject/reviews/rv-1", "--state", "planning");
    await stateJson("round", "--review", ID, "--state", "dispatching", "--plan", "3,2,0/6");
    const wave = await stateJson("round", "--review", ID, "--plan", "3,2,4/6", "--reviewer", "review-logic=done:2", "--reviewer", "review-testing=failed", "--usage", "1200,0.75");
    expect(wave.round).toMatchObject({
      package: ".metaproject/reviews/rv-1", state: "dispatching",
      plan: { slices: 3, waves: 2, assignments: { done: 4, total: 6 } },
      reviewers: [{ role: "review-logic", state: "done", findings: 2 }, { role: "review-testing", state: "failed" }],
      usage: { tokens: 1200, costUsd: 0.75 },
    });
    await stateJson("round", "--review", ID, "--state", "reconciling", "--findings", "0,1,2,3");
    const ready = await stateJson("round", "--review", ID, "--state", "ready", "--verdict", "comment", "--findings", "0,1,2,3,1,1", "--usage", "2000");
    expect(ready.round).toMatchObject({ state: "ready", verdict: "comment", findings: { blocker: 0, major: 1, minor: 2, info: 3, carried: 1, rechecked: 1 }, usage: { tokens: 2000, costUsd: null } });
    expect(ready.review.state).toBe("ready");
    expect(Object.keys(ready)).toEqual(["version", "review", "round"]);
  });

  test("publish, mark, note, show and list", async () => {
    await stateJson(...openArgs());
    await stateJson("round", "--review", ID, "--state", "ready", "--verdict", "approve");
    const published = await stateJson("publish", "--review", ID, "--verdict", "approve", "--url", `${URL}#pullrequestreview-1`);
    expect(published.review.state).toBe("published");
    expect(published.review.publications).toHaveLength(1);
    expect((await stateJson("mark", "--review", ID, "--state", "stale")).review.state).toBe("stale");
    expect((await stateJson("mark", "--review", ID, "--state", "ready")).review.state).toBe("published");
    const note = await stateJson("note", "--review", ID, "--text", "provider rate limit");
    expect(note.version).toBe(1);
    const shown = await stateJson("show", "--pr", URL, "--viewer", "alice");
    expect(shown.review.id).toBe(ID);
    expect(shown.round.number).toBe(1);
    expect((await stateJson("show", "--review", ID)).review.id).toBe(ID);
    const listed = await stateJson("list");
    expect(listed).toEqual({ version: 1, reviews: [expect.objectContaining({ id: ID })], unreadable: [] });
    expect((await stateJson("list", "--pr", "https://github.com/org/repo/pull/99")).reviews).toEqual([]);
    const journal = readFileSync(path.join(root, ".metaproject/reviews/pr", ID, "journal.md"), "utf8").trimEnd().split("\n");
    expect(journal.map((line) => line.split(" ")[2])).toEqual(["open", "round", "publish", "mark", "mark", "note"]);
  });

  test("text output names the review and round", async () => {
    const result = await state(...openArgs());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`review ${ID}: reviewing`);
    expect(result.stdout).toContain("created: round 1 planning");
  });

  test("round --package records the package's PR round, and show prints it beside review.json's own number", async () => {
    const pkg = path.join(root, ".metaproject", "reviews", "rv-6");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, "round.json"), JSON.stringify({ v: 1, round: 6 }));
    await stateJson(...openArgs());
    const recorded = await stateJson("round", "--review", ID, "--package", ".metaproject/reviews/rv-6");
    expect(recorded.round).toMatchObject({ number: 1, prRound: 6, package: ".metaproject/reviews/rv-6" });
    const shown = await state("show", "--review", ID);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain("round 1 (PR round 6) planning");
    // The same number reads plainly.
    writeFileSync(path.join(pkg, "round.json"), JSON.stringify({ v: 1, round: 1 }));
    await stateJson("round", "--review", ID, "--package", ".metaproject/reviews/rv-6");
    expect((await state("show", "--review", ID)).stdout).toContain("\nround 1 planning");
  });
});

describe("refusals exit non-zero with one error line (AC3)", () => {
  test("an invalid round transition", async () => {
    await stateJson(...openArgs());
    await stateJson("round", "--review", ID, "--state", "reconciling");
    const result = await state("round", "--review", ID, "--state", "planning");
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`error: round 1 of ${ID} cannot go from reconciling to planning`);
    expect(result.stdout).toBe("");
  });

  test("a write to a ready round other than verdict, findings, usage", async () => {
    await stateJson(...openArgs());
    await stateJson("round", "--review", ID, "--state", "ready");
    const result = await state("round", "--review", ID, "--plan", "1,1,1/1");
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^error: round 1 of .* is ready; it takes only --verdict, --findings and --usage/);
    expect((await state("round", "--review", ID, "--verdict", "request-changes")).code).toBe(0);
  });

  test("a foreign review.json exits 2 and stays byte-for-byte", async () => {
    const file = path.join(root, ".metaproject/reviews/pr", ID, "review.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({ schema: "keryx.review", version: 9 });
    writeFileSync(file, text);
    const result = await state(...openArgs());
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/^error: .*version 9/);
    expect((await state("show", "--review", ID)).code).toBe(2);
    expect((await state("list")).code).toBe(2);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test("usage errors: unknown flag, bad value, missing flag, unknown verb, short SHA", async () => {
    const unknown = await state("open", "--pr", URL, "--bogus");
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toMatch(/^error: .*--bogus.*accepts --json --cwd --pr/);
    expect((await state("mark", "--review", ID, "--state", "published")).stderr).toBe("error: --state must be one of stale|closed|ready, got \"published\"");
    expect((await state("open", "--pr", URL, "--base", sha("a"))).stderr).toBe("error: review state open needs --head");
    expect((await state("fly")).stderr).toMatch(/^error: unknown review state verb "fly"/);
    expect((await state("open", "--pr", URL, "--base", sha("a"), "--head", "abc")).stderr).toMatch(/full 40-character SHA/);
    expect((await state("open", "--pr", "https://example.com/x", "--base", sha("a"), "--head", sha("b"))).code).toBe(1);
    expect((await state("show", "--review", "missing-1")).stderr).toMatch(/^error: no review missing-1/);
    expect((await state("round", "--review", ID)).stderr).toBe("error: review state round needs at least one field to set");
  });
});

describe("help (AC4)", () => {
  test("keryx review --help lists state, and state --help prints every verb", async () => {
    out = [];
    printReviewHelpFor([]);
    expect(out.join("")).toContain("keryx review state open|round|publish|mark|note|show|list");
    out = [];
    printReviewHelpFor(["state"]);
    expect(out.join("")).toBe(`${STATE_USAGE}\n`);
    out = [];
    await runReviewState(["--help"]);
    for (const verb of ["open", "round", "publish", "mark", "note", "show", "list"]) expect(out.join("")).toContain(`keryx review state ${verb} `);
    expect(out.join("")).toContain("KERYX_REVIEW_SESSION_ID");
  });
});

describe("value parsers", () => {
  test("plan, reviewer, usage and findings", () => {
    expect(parsePlan("3,2,1/6")).toEqual({ slices: 3, waves: 2, assignments: { done: 1, total: 6 } });
    expect(() => parsePlan("3,2,7/6")).toThrow(/more than total/);
    expect(() => parsePlan("3,2")).toThrow(/--plan must be/);
    expect(parseReviewer("review-logic=running")).toEqual({ role: "review-logic", state: "running" });
    expect(() => parseReviewer("review-logic=finished")).toThrow(/running\|done\|failed/);
    expect(parseUsage("10")).toEqual({ tokens: 10, costUsd: null });
    expect(parseUsage("10,0.5")).toEqual({ tokens: 10, costUsd: 0.5 });
    expect(() => parseUsage("-1")).toThrow(/--usage must be/);
    expect(parseFindings("1,2,3,4")).toEqual({ blocker: 1, major: 2, minor: 3, info: 4, carried: 0, rechecked: 0 });
    expect(() => parseFindings("1,2,3")).toThrow(/--findings must be/);
  });
});

describe("a running session keeps its launch settings (refused, never silently dropped)", () => {
  const settingsOpen = (settings: string, session: string) => ["open", "--pr", URL, "--base", sha("a"), "--head", sha("b"), "--viewer", "alice", "--settings", settings, "--session", session];

  test("the same session opening the same revision with other settings relaunches the same round", async () => {
    await stateJson(...settingsOpen("k1", "s1"));
    expect((await stateJson(...settingsOpen("k2", "s1"))).action).toBe("reused");
    expect((await stateJson(...settingsOpen("k1", "s1"))).action).toBe("reused");
    expect((await stateJson("show", "--review", ID)).review.rounds).toMatchObject([{ number: 1, settingsKey: "k1" }]);
  });

  test("another session with other settings relaunches the same round", async () => {
    await stateJson(...settingsOpen("k1", "s1"));
    expect((await stateJson(...settingsOpen("k2", "s2"))).action).toBe("reused");
    expect((await stateJson("show", "--review", ID)).review.rounds).toMatchObject([{ number: 1, settingsKey: "k2", sessionId: "s2" }]);
  });

  test("model pools in --settings that differ from the session's launch are refused with the reason", async () => {
    const pool = (model: string) => ({ strong: [{ provider: "openai", model }], middle: [], light: [] });
    const launch = (model: string) => JSON.stringify({ mode: "manual", adaptive: false, modelPools: pool(model) });
    const keys = ["KERYX_DESK_REVIEW_SHELL", "KERYX_DESK_REVIEW_PROJECT_ROOT", "KERYX_DESK_REVIEW_OPTIONS"] as const;
    const saved = keys.map((key) => process.env[key]);
    process.env.KERYX_DESK_REVIEW_SHELL = "1";
    process.env.KERYX_DESK_REVIEW_PROJECT_ROOT = root;
    process.env.KERYX_DESK_REVIEW_OPTIONS = launch("model-a");
    try {
      expect((await stateJson(...settingsOpen(launch("model-a"), "s1"))).action).toBe("created");
      const refused = await state(...settingsOpen(launch("model-b"), "s9"));
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("the model pools in --settings are not the ones this session was launched with");
      expect((await stateJson("show", "--review", ID)).review.rounds).toHaveLength(1);
      // A plain key says nothing about pools and is not judged.
      expect((await state(...settingsOpen("k1", "s9"))).code).toBe(0);
    } finally {
      keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
    }
  });
});

describe("state round --pass (flow 566)", () => {
  test("records a pass without bumping the round number; --base/--head need --pass", async () => {
    await stateJson(...openArgs());
    const passed = await stateJson("round", "--review", ID, "--pass", "--base", sha("a"), "--head", sha("c"), "--state", "dispatching");
    expect(passed.round).toMatchObject({ number: 1, headSha: sha("c"), state: "dispatching", passes: [{ number: 1, headSha: sha("b") }, { number: 2, headSha: sha("c"), state: "dispatching" }] });
    expect((await state("round", "--review", ID, "--pass", "--base", sha("a"), "--head", sha("d"))).stdout).toMatch(/round 1 pass 3 planning/);
    const loose = await state("round", "--review", ID, "--head", sha("e"));
    expect(loose.code).toBe(1);
    expect(loose.stderr).toMatch(/--base and --head go with --pass/);
    const missing = await state("round", "--review", ID, "--pass", "--head", sha("e"));
    expect(missing.code).toBe(1);
  });
});
