// PAI-FKQQ3KWL96: two independent sessions, one temp checkout — delivery, attribution, write auth, stale binding.
// Fixtures only; never touches a real review package.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CALLER_ORCHESTRATOR, orchestratorLogPath, recordActiveCall, startOrchestratorLog, withOrchestratorLog } from "./orchestrator-log";
import { createManagedReviewPackage } from "./managed";
import { findReviewGateState, decideReviewGate, sessionReviewNames } from "./completion-gate";
import { authorizePackageWrite } from "./package-write-auth";
import { writeActiveReview, resolveActiveReview, ACTIVE_REVIEW_DIR } from "./active-review";
import { buildRunProfile, writeRunProfile } from "./run-profile";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";

const REPO = path.resolve(import.meta.dir, "..", "..");
const SCHEMA = path.join(REPO, "docs", "requirements", "managed-review-feedback-loop", "schemas", "managed-review-package.schema.json");

const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let root = "";

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-session-iso-"));
  mkdirSync(path.join(root, ".metaproject"), { recursive: true });
  const schemas = path.join(root, "docs", "requirements", "managed-review-feedback-loop", "schemas");
  mkdirSync(schemas, { recursive: true });
  writeFileSync(path.join(schemas, "managed-review-package.schema.json"), readFileSync(SCHEMA, "utf8"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function openPackage(reviewId: string, sessionId: string, token: string): Promise<string> {
  const created = await createManagedReviewPackage({
    cwd: root,
    mode: "review-flow",
    reviewId,
    target: { kind: "branch", ref: "feat/x" },
    coverage: [{ reviewer: "review-style", status: "skipped", reason: "fixture" }],
  });
  const dir = path.resolve(root, created.path);
  await writeRunProfile(dir, buildRunProfile({ callerToken: token, now: new Date("2026-12-14T09:00:00.000Z") }), { stampManifest: true });
  expect(await startOrchestratorLog(root, created.reviewId, created.path, token, { sessionId })).toBe(true);
  // Incomplete research so completion blockers name scope census / dispatch (delivery fixture).
  writeFileSync(
    path.join(dir, "research.json"),
    JSON.stringify({ version: 1, scopeReviewed: false, rawReconciled: false, obligations: [], dispatch: undefined }),
  );
  return dir;
}

function memoryTool(sessionId: string): InteractiveTool {
  const base: InteractiveTool = {
    definition: { name: "memory_search", description: "t", inputSchema: { type: "object" }, risk: "read" },
    invoke: async () => ({ output: "ok", isError: false }),
  };
  return withOrchestratorLog(base, { cwd: root, caller: CALLER_ORCHESTRATOR, getSessionId: () => sessionId });
}

describe("session isolation (two sessions, one checkout)", () => {
  test("1) unfinished-review gate notice stays on B: A without naming does not adopt B's package", async () => {
    const pkgB = await openPackage("pkg-b-r02", SESSION_B, "token-b");
    const since = Date.parse("2026-12-14T08:00:00.000Z");
    // Session A named nothing — project pointer and fresh mtime must not deliver B's blockers to A.
    const forA = await findReviewGateState(root, since, {});
    expect(forA?.packageDir ?? "").toBe("");
    expect(forA?.blockers.some((b) => b.includes("no review package this session"))).toBe(true);
    const gateA = decideReviewGate({
      open: forA,
      runSeen: true,
      continues: 0,
      stalls: 0,
      lastSignature: undefined,
    });
    // Placeholder blockers still continue the gate when runSeen — but they must not name B's research failures.
    if (gateA.action === "continue") {
      expect(gateA.message).not.toContain("scope census");
      expect(gateA.message).not.toContain(path.basename(pkgB));
    }
    // Session B named its package → receives the real unfinished blockers.
    const forB = await findReviewGateState(root, since, { reviewIds: ["pkg-b-r02"], packageDirs: [pkgB] });
    expect(forB?.packageDir).toBe(pkgB);
    expect(forB?.blockers.join("\n")).toMatch(/scope census|raw observations|reviewer dispatch|research/i);
  });

  test("2) A's memory_search is not in B's journal; B's own call still counts", async () => {
    const pkgB = await openPackage("pkg-b-mem", SESSION_B, "token-b");
    const toolA = memoryTool(SESSION_A);
    const toolB = memoryTool(SESSION_B);
    await toolA.invoke({ query: "impact-evidence hook-advisory-failed" });
    await toolB.invoke({ query: "stage query for B" });
    const log = readFileSync(orchestratorLogPath(pkgB), "utf8");
    expect(log).not.toContain("impact-evidence hook-advisory-failed");
    expect(log).toContain("stage query for B");
    expect(log).toContain('"caller":"orchestrator"');
    // A's session has no binding → recordActiveCall writes nowhere.
    expect(await recordActiveCall(root, { source: "tool", caller: CALLER_ORCHESTRATOR, tool: "memory_search", input: { query: "stray" } }, { sessionId: SESSION_A })).toBe(false);
  });

  test("3) unauthorized A mutate of B's package is refused; B and token continue still work", async () => {
    const pkgB = await openPackage("pkg-b-write", SESSION_B, "token-b");
    const denied = await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_A });
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) expect(denied.reason).toContain("not authorized");

    const asB = await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_B });
    expect(asB.allowed).toBe(true);

    const withToken = await authorizePackageWrite(pkgB, {
      KERYX_REVIEW_SESSION_ID: SESSION_A,
      KERYX_REVIEW_CALLER_TOKEN: "token-b",
    });
    expect(withToken.allowed).toBe(true);

    // No session context → legacy CLI path still allowed.
    expect((await authorizePackageWrite(pkgB, {})).allowed).toBe(true);
  });

  test("3b) a stray .metaproject inside the reviews root does not refuse the session that opened the review", async () => {
    const pkgB = await openPackage("pkg-b-stray", SESSION_B, "token-b");
    // An earlier `review ingest --review-id .metaproject/reviews/<id>` left this tree behind; walking up from the
    // package then stopped at `.metaproject/reviews`, where no session binding lives.
    mkdirSync(path.join(root, ".metaproject", "reviews", ".metaproject", "reviews", "pkg-old"), { recursive: true });
    expect((await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_B })).allowed).toBe(true);
    expect((await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_B }, { cwd: root })).allowed).toBe(true);
    const denied = await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_A });
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) {
      expect(denied.reason).toContain("holds no open review binding");
      expect(denied.reason).toContain("Retrying the command does not change this answer");
    }
  });

  test("3a) --review-id given as a path is refused and makes no directory", async () => {
    await expect(createManagedReviewPackage({
      cwd: root,
      mode: "ingest",
      reviewId: ".metaproject/reviews/pkg-path",
      target: { kind: "branch", ref: "feat/x" },
      coverage: [{ reviewer: "review-style", status: "skipped", reason: "fixture" }],
    })).rejects.toThrow("--review-id pkg-path");
    expect(existsSync(path.join(root, ".metaproject", "reviews", ".metaproject"))).toBe(false);
  });

  test("3c) the refusal names the package a session is bound to instead", async () => {
    const pkgA = await openPackage("pkg-a-own", SESSION_A, "token-a");
    const pkgB = await openPackage("pkg-b-other", SESSION_B, "token-b");
    const denied = await authorizePackageWrite(pkgB, { KERYX_REVIEW_SESSION_ID: SESSION_A });
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) expect(denied.reason).toContain(`bound to another package: ${pkgA}`);
  });

  test("4) missing/stale binding does not redirect event/write to another session", async () => {
    const pkgB = await openPackage("pkg-b-stale", SESSION_B, "token-b");
    // Stale: session A pointer naming a missing package.
    await writeActiveReview(root, {
      id: "gone",
      dir: path.join(root, ".metaproject", "reviews", "gone-a"),
      sessionId: SESSION_A,
      callerToken: "token-a",
    });
    expect(await resolveActiveReview(root, SESSION_A)).toBeUndefined();
    expect(await recordActiveCall(root, { source: "tool", caller: CALLER_ORCHESTRATOR, tool: "memory_search", input: { query: "hijack" } }, { sessionId: SESSION_A })).toBe(false);
    expect(readFileSync(orchestratorLogPath(pkgB), "utf8")).not.toContain("hijack");

    // Project pointer still names B, but A must not fall back to it.
    const projectPointer = JSON.parse(readFileSync(path.join(root, ACTIVE_REVIEW_DIR, "active-review.json"), "utf8")) as { id: string };
    // After writeActiveReview for gone-a, project pointer may be gone-a; restore B as project-active like a concurrent takeover.
    await writeActiveReview(root, { id: "pkg-b-stale", dir: pkgB, sessionId: SESSION_B, callerToken: "token-b" });
    expect(await resolveActiveReview(root, SESSION_A)).toBeUndefined();
    expect((await resolveActiveReview(root, SESSION_B))?.dir).toBe(pkgB);
    expect(projectPointer).toBeDefined();
  });

  test("session_reviews naming vs gate: naming from history still required for delivery", async () => {
    const pkgB = await openPackage("pkg-b-named", SESSION_B, "token-b");
    const history = [
      {
        role: "assistant" as const,
        toolCalls: [{ id: "c1", name: "shell_exec", arguments: JSON.stringify({ command: "keryx review status pkg-b-named" }) }],
        ts: "2026-12-14T09:10:00.000Z",
      },
    ];
    const named = sessionReviewNames(history, root);
    expect(named.reviewIds).toContain("pkg-b-named");
    const found = await findReviewGateState(root, Date.parse("2026-12-14T08:00:00.000Z"), named);
    expect(found?.packageDir).toBe(pkgB);
  });
});

describe("session-scoped active-review pointer files", () => {
  test("startOrchestratorLog writes sessions/<id>.json and resolve is per-session", async () => {
    const dir = await openPackage("pkg-session-file", SESSION_B, "tok");
    const sessionFile = path.join(root, ACTIVE_REVIEW_DIR, "sessions", `${SESSION_B}.json`);
    expect(existsSync(sessionFile)).toBe(true);
    expect((await resolveActiveReview(root, SESSION_B))?.dir).toBe(dir);
    expect(await resolveActiveReview(root, SESSION_A)).toBeUndefined();
  });
});
