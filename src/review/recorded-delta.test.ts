// What a delta pass may leave to the pass before it: only a range `review start` recorded, over a completed pass that
// covered the rest. Real git repositories, no network.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requiredReviewers } from "./coverage";
import { commitFiles, git, initRepo } from "./git-fixture.test-helpers";
import { createManagedReviewPackage } from "./managed";
import { findPreviousRound } from "./prior-round";
import { computeReadiness } from "./readiness";
import { recordedDelta } from "./recorded-delta";
import { packageCoverageErrors } from "./research";
import { writeRoundRecord, type RoundRecord } from "./round-record";

const PR = "https://github.com/acme/app/pull/7";
const FILES = Array.from({ length: 12 }, (_, index) => `src/m${index + 1}.ts`);

let root: string;
let base: string;
let reviewed: string;
let head: string;

const packageDir = (id: string): string => path.join(root, ".metaproject", "reviews", id);
const json = (id: string, file: string, value: unknown): void => writeFileSync(path.join(packageDir(id), file), JSON.stringify(value, null, 2));
const read = (id: string, file: string): Record<string, unknown> => JSON.parse(readFileSync(path.join(packageDir(id), file), "utf8")) as Record<string, unknown>;
const patchManifest = (id: string, patch: Record<string, unknown>): void => json(id, "manifest.json", { ...read(id, "manifest.json"), ...patch });

type Pass = { id: string; at: string; files: readonly string[]; changedLines?: number; status?: string; ref?: string; round: Partial<RoundRecord> };

/** A package as `review start` and `review plan` leave it, with its round record stamped. */
async function writePass(pass: Pass): Promise<void> {
  mkdirSync(packageDir(pass.id), { recursive: true });
  json(pass.id, "manifest.json", {
    schemaVersion: 1, reviewId: pass.id, mode: "review-flow", status: pass.status ?? "closed",
    target: { kind: "pr", ref: pass.ref ?? PR, base, head: pass.at }, createdAt: "2026-12-01T00:00:00.000Z", artifacts: { report: "report.md", findings: "findings.json", research: "research.json" },
  });
  json(pass.id, "findings.json", []);
  json(pass.id, "research.json", { version: 1, scopeReviewed: true, rawReconciled: true, obligations: [], dispatch: { runs: [] } });
  json(pass.id, "scope-files.json", { version: 1, files: pass.files, changedLines: pass.changedLines ?? 1 });
  await writeRoundRecord(packageDir(pass.id), {
    v: 1, round: 1, source: "none", sourcesTried: [], previous: null, mode: "first", range: { base, head: pass.at },
    fixHunks: [], newHunks: [], carried: [], mergeBase: base, ...pass.round,
  }, [], { targetKey: "pr:acme/app#7" });
}

const deltaRound = (over: Partial<RoundRecord> = {}): Partial<RoundRecord> => ({
  source: "local-package", mode: "delta", range: { base: reviewed, head },
  previous: { reviewId: "p1", reviewedHead: reviewed, packagePath: ".metaproject/reviews/p1" }, ...over,
});

const prFilesItem = async (id: string, files: readonly string[] = FILES) =>
  (await computeReadiness(packageDir(id), { prFiles: async () => [...files] })).items.find((item) => item.id === "pr-files")!;
const why = async (id: string): Promise<string> => {
  const check = await recordedDelta(packageDir(id));
  return check === undefined ? "not a delta" : "delta" in check ? "proven" : check.refused;
};
const commitChange = (file: string, message: string): string =>
  commitFiles(root, { [file]: `${readFileSync(path.join(root, file), "utf8")}export const more = 1;\n` }, message);

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-recorded-delta-"));
  initRepo(root);
  base = commitFiles(root, Object.fromEntries([...FILES, "src/other.ts"].map((file) => [file, "export const v = 1;\n"])), "base");
  git(root, "checkout", "-q", "-b", "feat");
  reviewed = commitFiles(root, Object.fromEntries(FILES.map((file) => [file, "export const v = 1;\nexport const w = 2;\n"])), "feature");
  head = commitChange(FILES[0]!, "small fix");
  await writePass({ id: "p1", at: reviewed, files: FILES, changedLines: 12, round: {} });
  await writePass({ id: "p2", at: head, files: [FILES[0]!], status: "draft", round: deltaRound() });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a delta pass over a completed one", () => {
  test("its files and the earlier pass's account for the pull request's list", async () => {
    expect(await why("p2")).toBe("proven");
    const item = await prFilesItem("p2");
    expect(item.status).toBe("pass");
    expect(item.evidence).toContain("covered by the earlier pass p1");
  });

  test("a small delta keeps the light round it was planned as; the same package without its record is held to the whole change", async () => {
    const light = (await requiredReviewers(root, "all", [FILES[0]!], { depth: "light" })).required;
    const dispatch = { mode: "all", depth: "light", selected: light, runs: [] };
    expect(await packageCoverageErrors(packageDir("p2"), dispatch)).toEqual([]);
    await writePass({ id: "p2", at: head, files: [FILES[0]!], status: "draft", round: {} });
    expect((await packageCoverageErrors(packageDir("p2"), dispatch)).join("\n")).toContain("12 files exceeds 5");
  });

  test("an ingested package still shows that keryx wrote its round record", async () => {
    const stamps = read("p2", "manifest.json").roundRecord;
    expect(stamps).toBeDefined();
    await createManagedReviewPackage({ cwd: root, mode: "ingest", reviewId: "p2", target: { kind: "pr", ref: PR, base, head }, reportText: "# Review\n\nNothing found.\n" });
    expect(read("p2", "manifest.json").roundRecord).toEqual(stamps);
    expect(await why("p2")).toBe("proven");
  });

  test("a third pass leans on both before it", async () => {
    patchManifest("p2", { status: "closed" });
    const third = commitChange(FILES[1]!, "another fix");
    await writePass({ id: "p3", at: third, files: [FILES[1]!], status: "draft", round: { mode: "delta", source: "local-package", range: { base: head, head: third }, previous: { reviewId: "p2", reviewedHead: head, packagePath: ".metaproject/reviews/p2" } } });
    expect((await prFilesItem("p3")).status).toBe("pass");
    // The pass in the middle vouches for its own file alone once the one under it no longer counts.
    patchManifest("p1", { status: "reviewed" });
    const item = await prFilesItem("p3");
    expect(item.status).toBe("fail");
    expect(item.evidence).toContain("not covered by an earlier pass");
  });

  test("a delta that merges the base branch in may hold files the pull request does not list", async () => {
    git(root, "checkout", "-q", "main");
    const moved = commitFiles(root, { "src/other.ts": "export const v = 2;\n" }, "base moves");
    git(root, "checkout", "-q", "feat");
    git(root, "merge", "-q", "--no-edit", "main");
    const merged = git(root, "rev-parse", "HEAD");
    await writePass({ id: "p2", at: merged, files: [FILES[0]!, "src/other.ts"], status: "draft", round: deltaRound({ range: { base: reviewed, head: merged }, mergeBase: moved }) });
    expect((await prFilesItem("p2")).status).toBe("pass");
  });
});

describe("a package that is not a proven delta stays refused when files are missing", () => {
  const refused = async (id: string, reason: string, files: readonly string[] = FILES): Promise<void> => {
    const item = await prFilesItem(id, files);
    expect(item.status).toBe("fail");
    expect(item.evidence).toContain("not in scope");
    expect(item.evidence).toContain(reason);
  };

  test("a round record edited after it was written", async () => {
    const round = read("p2", "round.json");
    json("p2", "round.json", { ...round, fixHunks: [] , modeReason: "edited" });
    await refused("p2", "changed after `keryx review start` wrote it");
  });

  test("a round record with no stamp", async () => {
    patchManifest("p2", { roundRecord: undefined });
    await refused("p2", "carries no stamp");
  });

  test("a scope narrower than the recorded range", async () => {
    const wider = commitChange(FILES[3]!, "a second file");
    await writePass({ id: "p2", at: wider, files: [FILES[0]!], status: "draft", round: deltaRound({ range: { base: reviewed, head: wider } }) });
    await refused("p2", FILES[3]!);
  });

  test("a range that starts after the head the earlier pass reviewed", async () => {
    const next = commitChange(FILES[3]!, "a second file");
    await writePass({ id: "p2", at: next, files: [FILES[3]!], status: "draft", round: deltaRound({ range: { base: head, head: next } }) });
    await refused("p2", "not the base of this range");
  });

  test("a stale range: the package reviews another head", async () => {
    const next = commitChange(FILES[3]!, "later");
    patchManifest("p2", { target: { kind: "pr", ref: PR, base, head: next } });
    await refused("p2", "its range ends at");
  });

  test("a force-push: the earlier head is not an ancestor any more", async () => {
    git(root, "checkout", "-q", "-B", "feat", base);
    const rewritten = commitFiles(root, Object.fromEntries(FILES.map((file) => [file, "export const v = 3;\n"])), "rewritten");
    await writePass({ id: "p2", at: rewritten, files: [FILES[0]!], status: "draft", round: deltaRound({ range: { base: reviewed, head: rewritten } }) });
    await refused("p2", "is not an ancestor of");
  });

  test("a base that moved to code the earlier pass never read", async () => {
    // Retargeted: the change now starts at an older commit than the one the earlier pass was cut from.
    await writePass({ id: "p1", at: reviewed, files: FILES, round: { mergeBase: reviewed } });
    await refused("p2", "the base moved");
  });

  test("an earlier pass that was not completed, whatever else it left behind", async () => {
    for (const status of ["draft", "reviewed"]) {
      patchManifest("p1", { status });
      json("p1", "published.json", { partial: true });
      await refused("p2", `it was not completed (status ${status})`);
    }
  });

  test("an earlier pass completed without its required reviewers", async () => {
    patchManifest("p1", { readiness_waivers: [{ item: "reviewers", quote: "go" }] });
    await refused("p2", "without its required reviewers");
  });

  test("an earlier pass of another pull request, or one whose package is gone", async () => {
    await writePass({ id: "p1", at: reviewed, files: FILES, ref: "https://github.com/acme/app/pull/8", round: {} });
    patchManifest("p1", { roundRecord: { ...(read("p1", "manifest.json").roundRecord as object), targetKey: "pr:acme/app#8" } });
    await refused("p2", "another target");
    rmSync(packageDir("p1"), { recursive: true });
    await refused("p2", "not in this checkout");
  });

  test("a file the earlier pass closed with uncovered", async () => {
    json("p1", "scope-files.json", { version: 1, files: FILES.slice(0, 11), changedLines: 11 });
    const item = await prFilesItem("p2");
    expect(item.status).toBe("fail");
    expect(item.evidence).toContain(`not covered by an earlier pass: ${FILES[11]}`);
  });

  test("a first-round package is no delta at all", async () => {
    await writePass({ id: "p2", at: head, files: [FILES[0]!], status: "draft", round: {} });
    expect(await why("p2")).toBe("not a delta");
    await refused("p2", "the PR lists 12");
  });
});

describe("review start over a pass that cannot vouch for the rest", () => {
  const start = () => findPreviousRound({ kind: "pr", ref: PR }, head, { cwd: root, github: async () => ({ status: "not-consulted", detail: "offline (test)" }), registry: [] });

  test("reads the whole change, so the round can still be completed", async () => {
    rmSync(packageDir("p2"), { recursive: true });
    expect((await start()).round.weakPrevious).toBeUndefined();
    patchManifest("p1", { status: "reviewed" });
    const { round } = await start();
    expect(round.mode).toBe("delta");
    expect(round.weakPrevious).toContain("it was not completed (status reviewed)");
  });
});
