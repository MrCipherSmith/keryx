import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openReviewRound, readReviewState, stopManagedReviewRound, updateReviewRound } from "../review/review-state";
import { expect, test } from "bun:test";
import { PREPARE_REVIEW_METHOD } from "./review-draft";
import { callsOf, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

test("the model prepares the named PR in its own Desktop session and receives a configuration receipt", async () => {
  const h = shellHarness({ clientCapabilities: { _meta: { keryx: { prepareReview: true } } },
    rounds: [toolRound("call-1", "prepare_review", { target: "7", flowId: "505" }), textRound("Configuration requested.")] });
  try {
    const init = await h.initialize();
    expect(init.result).toMatchObject({ _meta: { keryx: { extensions: expect.arrayContaining([PREPARE_REVIEW_METHOD]) } } });
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Configure a review of PR 7.");
    const ask = await h.waitFor(frame => frame.method === PREPARE_REVIEW_METHOD);
    expect(ask.params as unknown).toEqual({ sessionId, target: "#7", flowId: "505" });
    h.respond(ask.id, { result: { prepared: true } });
    await h.waitFor(frame => frame.id === id);
    const calls = callsOf(h.frames, "prepare_review");
    expect(calls.announced[0]?.kind).toBe("think");
    expect(calls.updates.at(-1)?.rawOutput).toContain("Review configuration requested");
  } finally {
    await h.end();
  }
}, 15000);

test.each(["shell", "editor"] as const)("an ordinary %s connection cannot request a Desktop Review dialog", async profile => {
  const h = shellHarness({ profile, rounds: [toolRound("call-1", "prepare_review", { target: "#7" }), textRound("Done.")] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Review PR 7.");
    await h.waitFor(frame => frame.id === id);
    expect(h.frames.some(frame => frame.method === PREPARE_REVIEW_METHOD)).toBe(false);
  } finally {
    await h.end();
  }
}, 15000);

test("an ACP shell task receives its own session identity", async () => {
  const h = shellHarness({ storedMode: "trust", rounds: [
    toolRound("shell-session", "shell_exec", { command: 'printf "session=%s" "$KERYX_REVIEW_SESSION_ID"' }),
    textRound("Done."),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Check session context.");
    await h.waitFor(frame => frame.id === id);
    const output = callsOf(h.frames, "shell_exec").updates.map(update => String(update.rawOutput ?? "")).join("\n");
    expect(output).toContain(`session=${sessionId}`);
  } finally { await h.end(); }
}, 15000);

test("an ACP shell task is told the model its session runs on, so `keryx review tier` has its baseline", async () => {
  const h = shellHarness({ storedMode: "trust", rounds: [
    toolRound("shell-model", "shell_exec", { command: 'printf "model=%s/%s" "$KERYX_SESSION_PROVIDER" "$KERYX_SESSION_MODEL"' }),
    textRound("Done."),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Check the session model.");
    await h.waitFor(frame => frame.id === id);
    const output = callsOf(h.frames, "shell_exec").updates.map(update => String(update.rawOutput ?? "")).join("\n");
    // Both halves are named: an empty provider or model would print `model=/`.
    expect(output).toMatch(/model=[^/\s]+\/[^/\s]+/);
  } finally { await h.end(); }
}, 15000);

test("a review turn's launch settings reach the session's commands from the host, and only with the review they belong to", async () => {
  const h = shellHarness({ storedMode: "trust", rounds: [
    toolRound("launch-settings", "shell_exec", { command: 'printf "settings=%s" "$KERYX_REVIEW_SESSION_OPTIONS"' }),
    textRound("Done."), textRound("Nothing further."),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const { review } = await openReviewRound(h.projectDir, { pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
      viewer: "lee", sessionId, ...revision });
    const managedReview = { reviewId: review.id, round: 1, ...revision };
    const reviewOptions = { mode: "manual", adaptive: false,
      modelPools: { strong: [], middle: [{ provider: "anthropic", model: "fixture-middle" }], light: [] } };
    const send = (keryx: Record<string, unknown>) => h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Review." }], _meta: { keryx } });
    // Settings with no review, and settings that do not parse, start no turn: a host never believes they were applied.
    const orphan = send({ reviewOptions });
    expect((await h.waitFor(frame => frame.id === orphan)).error?.message).toContain("need the review they belong to");
    const malformed = send({ managedReview, reviewOptions: { ...reviewOptions, modelPools: { strong: "anthropic/fixture-middle" } } });
    expect((await h.waitFor(frame => frame.id === malformed)).error?.message).toContain("launch settings are invalid");
    const accepted = send({ managedReview, reviewOptions });
    await h.waitFor(frame => frame.id === accepted);
    const output = callsOf(h.frames, "shell_exec").updates.map(update => String(update.rawOutput ?? "")).join("\n");
    expect(output).toContain('"middle":[{"provider":"anthropic","model":"fixture-middle"}]');
  } finally { await h.end(); }
}, 15_000);

test("a review deadline refuses an expired turn and cancels a live turn awaiting the operator", async () => {
  const h = shellHarness({ storedMode: "ask", rounds: [
    toolRound("wait", "shell_exec", { command: "touch deadline-test" }), textRound("next turn"),
  ] });
  try {
    const init = await h.initialize();
    expect(init.result).toMatchObject({ _meta: { keryx: { reviewDeadline: true } } });
    const { sessionId } = await h.newSession();
    const limited = (deadline: number) => h.request("session/prompt", { sessionId,
      prompt: [{ type: "text", text: "Review." }], _meta: { keryx: { reviewDeadline: deadline } } });
    const expired = limited(Date.now() - 1);
    expect((await h.waitFor(frame => frame.id === expired)).error?.message).toContain("deadline has expired");
    const live = limited(Date.now() + 1_000);
    await h.waitFor(frame => frame.method === "session/request_permission");
    const ended = await h.waitFor(frame => frame.id === live);
    expect(ended.result).toMatchObject({ stopReason: "cancelled", _meta: { keryx: { reviewDeadlineReached: true } } });
    const next = h.prompt(sessionId, "Continue other work.");
    expect((await h.waitFor(frame => frame.id === next)).result).toMatchObject({ stopReason: "end_turn" });
  } finally { await h.end(); }
}, 15_000);

test.each(["managed stop", "unrelated stop", "disconnect"] as const)("only an explicit Stop of a managed round pauses it (%s)", async reason => {
  const h = shellHarness({ storedMode: "ask", rounds: [
    toolRound("wait", "shell_exec", { command: "touch stop-test" }), textRound("done"),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const { review } = await openReviewRound(h.projectDir, { pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
      viewer: "lee", sessionId, ...revision });
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Review." }],
      ...(reason !== "unrelated stop" && { _meta: { keryx: { managedReview: { reviewId: review.id, round: 1, ...revision } } } }) });
    await h.waitFor(frame => frame.method === "session/request_permission");
    if (reason === "disconnect") await h.end();
    else {
      h.notify("session/cancel", { sessionId });
      expect((await h.waitFor(frame => frame.id === prompt)).result).toMatchObject({ stopReason: "cancelled" });
    }
    expect((await readReviewState(h.projectDir, review.id))?.rounds[0]?.state).toBe(reason === "managed stop" ? "paused" : "planning");
  } finally { await h.end(); }
}, 15_000);

test("a prompt that continues a paused managed round puts it back to work; a Stop pauses it again", async () => {
  const h = shellHarness({ storedMode: "ask", rounds: [
    toolRound("wait", "shell_exec", { command: "touch resume-test" }), textRound("done"),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const { review } = await openReviewRound(h.projectDir, { pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
      viewer: "lee", sessionId, ...revision });
    await updateReviewRound(h.projectDir, review.id, { state: "reconciling" });
    await stopManagedReviewRound(h.projectDir, sessionId, { reviewId: review.id, round: 1, ...revision }, () => true);
    expect((await readReviewState(h.projectDir, review.id))?.rounds[0]?.state).toBe("paused");
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Continue the review." }],
      _meta: { keryx: { managedReview: { reviewId: review.id, round: 1, ...revision } } } });
    await h.waitFor(frame => frame.method === "session/request_permission");
    expect((await readReviewState(h.projectDir, review.id))?.rounds[0]?.state).toBe("reconciling");
    h.notify("session/cancel", { sessionId });
    expect((await h.waitFor(frame => frame.id === prompt)).result).toMatchObject({ stopReason: "cancelled" });
    expect((await readReviewState(h.projectDir, review.id))?.rounds[0]?.state).toBe("paused");
  } finally { await h.end(); }
}, 15_000);

test.each([
  ["the current solo verdict", true, true, "approve", "b", false],
  ["no verdict", true, true, undefined, "b", true],
  ["another revision", true, true, "approve", "c", true],
  ["an orchestrated verdict", false, true, "approve", "b", true],
  ["another session's verdict", true, false, "approve", "b", true],
] as const)("the ACP completion gate respects %s", async (_case, solo, owned, verdict, head, shouldNudge) => {
  const h = shellHarness({ storedMode: "trust", rounds: [
    toolRound("lookup", "shell_exec", { command: "keryx review status still-open" }),
    textRound("Local review was checked."), textRound("No further changes."),
  ] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const pkg = join(h.projectDir, ".metaproject", "reviews", "still-open");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "manifest.json"), JSON.stringify({
      reviewId: "still-open", mode: "review-flow", status: "draft",
    }));
    const { review } = await openReviewRound(h.projectDir, {
      pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
      viewer: "lee", sessionId: owned ? sessionId : "other-session", ...revision, source: "desktop",
      settingsKey: JSON.stringify({ mode: "manual", orchestrator: !solo, adaptive: false, modelPools: { strong: [], middle: [], light: [] } }),
    });
    await updateReviewRound(h.projectDir, review.id, { state: "dispatching" });
    if (verdict) await updateReviewRound(h.projectDir, review.id, { state: "ready", verdict });
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Finish review." }],
      _meta: { keryx: { managedReview: { reviewId: review.id, round: 1, ...revision, headSha: head.repeat(40) } } } });
    expect((await h.waitFor(frame => frame.id === prompt)).result).toMatchObject({ stopReason: "end_turn" });
    expect(JSON.stringify(h.frames).includes("Review not complete")).toBe(shouldNudge);
  } finally { await h.end(); }
}, 15_000);

test("an ordinary Fix findings turn commits and finishes even with unfinished review evidence in its session", async () => {
  const h = shellHarness({ storedMode: "trust", rounds: [
    toolRound("fix", "shell_exec", { command: "printf 'fixed\\n' > correction.txt" }),
    toolRound("stage", "shell_exec", { command: "git add correction.txt" }),
    toolRound("commit", "shell_exec", { command: "git -c user.name=Fixture -c user.email=fixture@example.test -c core.hooksPath=/dev/null commit -m 'fix: update fixture'" }),
    textRound("The fixture correction is committed."),
  ] });
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: h.projectDir, encoding: "utf8" }).trim();
    git("init", "-q");
    await h.initialize();
    const { sessionId } = await h.newSession();
    const pkg = join(h.projectDir, ".metaproject", "reviews", "still-open");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "manifest.json"), JSON.stringify({ reviewId: "still-open", mode: "review-flow", status: "draft" }));

    const id = h.prompt(sessionId, "Fix findings of review round 2 by correcting the fixture file, then commit the change.");
    expect((await h.waitFor(frame => frame.id === id)).result).toMatchObject({ stopReason: "end_turn" });
    expect(git("show", "HEAD:correction.txt")).toBe("fixed");
    expect(JSON.stringify(h.frames)).toContain("The fixture correction is committed.");
    expect(JSON.stringify(h.frames)).not.toContain("Review not complete");
  } finally { await h.end(); }
}, 15_000);
