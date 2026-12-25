// What a delta pass may leave to the pass before it: only a range `review start` recorded, over a completed pass that
// covered the rest. Real git repositories, no network.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requiredReviewers } from "./coverage";
import { commitFiles, git, initRepo } from "./git-fixture.test-helpers";
import { createManagedReviewPackage } from "./managed";
import { findPreviousRound } from "./prior-round";
import { computeReadiness } from "./readiness";
import { recordedDelta, roundCatchUp } from "./recorded-delta";
import { packageCoverageErrors } from "./research";
import { catchUpFiles, readRoundRecord, writeRoundRecord, type RoundRecord } from "./round-record";
import { secondLookRoles } from "./round-split";
import { buildReviewScope } from "./scope";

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

type Pass = { id: string; at: string; files: readonly string[]; changedLines?: number; status?: string; ref?: string; reviewers?: readonly string[]; round: Partial<RoundRecord> };

/** The full reviewer set of a change of source files. */
const everyone = async (): Promise<string[]> => (await requiredReviewers(root, "all", FILES, { depth: "full", blastRadius: true })).required;
const lightSet = async (): Promise<string[]> => (await requiredReviewers(root, "all", FILES, { depth: "light" })).required;

/** A package as `review start` and `review plan` leave it, with its round record stamped. */
async function writePass(pass: Pass): Promise<void> {
  mkdirSync(packageDir(pass.id), { recursive: true });
  json(pass.id, "manifest.json", {
    schemaVersion: 1, reviewId: pass.id, mode: "review-flow", status: pass.status ?? "closed",
    target: { kind: "pr", ref: pass.ref ?? PR, base, head: pass.at }, createdAt: "2026-12-01T00:00:00.000Z", artifacts: { report: "report.md", findings: "findings.json", research: "research.json" },
  });
  json(pass.id, "findings.json", []);
  json(pass.id, "research.json", { version: 1, scopeReviewed: true, rawReconciled: true, obligations: [], dispatch: { mode: "all", selected: pass.reviewers ?? await everyone(), runs: [] } });
  json(pass.id, "scope-files.json", { version: 1, files: pass.files, changedLines: pass.changedLines ?? 1 });
  json(pass.id, "blast-radius.json", { files: [], changedFiles: pass.files });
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

  test("a small delta of a large change needs the reviewers the whole change needs, and no more", async () => {
    expect(await packageCoverageErrors(packageDir("p2"), { mode: "all", depth: "full", selected: await everyone(), runs: [] })).toEqual([]);
    expect((await packageCoverageErrors(packageDir("p2"), { mode: "all", depth: "light", selected: await lightSet(), runs: [] })).join("\n")).toContain("12 files exceeds 5");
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

/** A later pass as the pipeline makes it: the round `review start` detects, its scope, and one slice per kind of code. */
async function openPass(id: string, at: string, scope?: readonly string[]): Promise<RoundRecord> {
  const { round } = await findPreviousRound({ kind: "pr", ref: PR }, at, { cwd: root, github: async () => ({ status: "not-consulted", detail: "offline (test)" }), registry: [], pass: true, excludeReviewId: id });
  const cut = buildReviewScope(git(root, "diff", "-U20", round.weakPrevious === undefined ? round.range.base! : base, at));
  const files = scope ?? cut.files;
  await writePass({ id, at, files, changedLines: cut.counts.changedLinesRetained, status: "draft", round });
  json(id, "scope.json", cut);
  const catchUp = await roundCatchUp(packageDir(id), round);
  const recorded = { ...round, ...(catchUp === undefined ? {} : { catchUp }) };
  await writeRoundRecord(packageDir(id), recorded, [], { targetKey: "pr:acme/app#7" });
  return recorded;
}

/** This pass's dispatch: every selected reviewer read the delta's slice; `rest` read the slice of the unchanged code too. */
async function dispatchOf(id: string, selected: readonly string[], rest: readonly string[] = selected): Promise<Record<string, unknown>> {
  const round = readRoundRecord(packageDir(id))!;
  const unchanged = [...new Set((round.secondLookHunks ?? []).map((hunk) => hunk.file))];
  const slices = [
    { id: "slice-01", path: "slice-01.diff", bytes: 10, files: read(id, "scope-files.json").files, kind: "new", roles: selected },
    ...(unchanged.length === 0 ? [] : [{ id: "slice-02", path: "slice-02.diff", bytes: 10, files: unchanged, kind: "second-look", roles: secondLookRoles(unchanged, round) }]),
  ];
  mkdirSync(path.join(packageDir(id), "slices"), { recursive: true });
  json(id, "slices/manifest.json", { slices, omissions: [] });
  const runs = selected.map((reviewer) => ({ reviewer, status: "complete", coveredSlices: ["slice-01", ...(rest.includes(reviewer) && unchanged.length > 0 ? ["slice-02"] : [])] }));
  return { mode: "all", depth: selected.includes("review-architecture") ? "full" : "light", selected, runs };
}

/** Why the pass cannot be completed with this dispatch: the reviewer gate and the pull request's file list. */
async function blockers(id: string, dispatch: Record<string, unknown>): Promise<string> {
  const files = git(root, "diff", "--name-only", "-z", base, String((read(id, "manifest.json").target as { head: string }).head)).split("\0").filter(Boolean);
  const item = await prFilesItem(id, files);
  return [...await packageCoverageErrors(packageDir(id), dispatch), ...(item.status === "pass" ? [] : [item.evidence])].join("\n");
}

function closePass(id: string, dispatch: Record<string, unknown>): void {
  json(id, "research.json", { version: 1, scopeReviewed: true, rawReconciled: true, obligations: [], dispatch });
  patchManifest(id, { status: "closed" });
}

/** Start the pull request again, from `files`, reviewed by one completed pass. */
async function reviewedChange(files: Record<string, string>, reviewers: readonly string[]): Promise<void> {
  for (const id of ["p1", "p2"]) rmSync(packageDir(id), { recursive: true });
  git(root, "checkout", "-q", "-B", "feat", base);
  reviewed = commitFiles(root, files, "feature");
  await writePass({ id: "p1", at: reviewed, files: Object.keys(files), reviewers, round: {} });
}

const lines = (count: number, from = 0): string => Array.from({ length: count }, (_, at) => `export const n${from + at} = ${at};\n`).join("");

describe("a change that grows past the light limits by deltas", () => {
  const added = (from: number, to: number): Record<string, string> => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, at) => [`src/new${from + at}.ts`, lines(2)]));
  const grown = (count: number): Record<string, string> => ({ "src/m1.ts": `export const v = 1;\n${lines(count)}` });
  const cases: Array<[string, Record<string, string>, Array<Record<string, string>>]> = [
    ["5 files, one delta", added(1, 3), [added(4, 8)]],
    ["5 files, two deltas", added(1, 3), [added(4, 5), added(6, 6)]],
    ["5 files, three deltas", added(1, 3), [added(4, 4), added(5, 5), added(6, 7)]],
    ["300 lines, one delta", grown(250), [grown(310)]],
    ["300 lines, two deltas", grown(250), [grown(280), grown(310)]],
    ["300 lines, three deltas", grown(250), [grown(270), grown(290), grown(310)]],
  ];

  for (const [name, first, deltas] of cases) test(`${name}: the last one needs the full set over all of it, and can be completed`, async () => {
    const [light, full] = [await lightSet(), await everyone()];
    await reviewedChange(first, light);
    const known = new Set(Object.keys(first));
    for (const [index, files] of deltas.entries()) {
      const id = `p${index + 2}`;
      const round = await openPass(id, commitFiles(root, files, id));
      expect(round.mode).toBe("delta");
      if (index < deltas.length - 1) {
        expect(round.catchUp).toBeUndefined();
        const dispatch = await dispatchOf(id, light);
        expect(await blockers(id, dispatch)).toBe("");
        closePass(id, dispatch);
        for (const file of Object.keys(files)) known.add(file);
        continue;
      }
      expect(round.catchUp?.["review-architecture"]).toEqual([...known].sort());
      expect(round.catchUp?.["review-regression"]).toEqual([...known].sort());
      expect(round.catchUp?.["review-logic"]).toBeUndefined();
      expect(await blockers(id, await dispatchOf(id, light))).toContain("review-architecture");
      // The full set over the delta alone is not enough: it has not read what the light passes read.
      const short = await blockers(id, await dispatchOf(id, full, light));
      expect(short).toContain("the whole change needs review-architecture");
      expect(short).toContain([...known].sort()[0]!);
      const dispatch = await dispatchOf(id, full);
      expect(await blockers(id, dispatch)).toBe("");
      closePass(id, dispatch);
    }
    // The next small delta has nothing left to catch up on.
    const last = `p${deltas.length + 2}`;
    expect((await openPass(last, commitFiles(root, { "src/m2.ts": "export const v = 3;\n" }, "small"))).catchUp).toBeUndefined();
    expect(await blockers(last, await dispatchOf(last, full))).toBe("");
  });

  test("a round record without the catch-up is refused, however complete its own scope is", async () => {
    await reviewedChange(added(1, 3), await lightSet());
    const round = await openPass("p2", commitFiles(root, added(4, 8), "more"));
    await writeRoundRecord(packageDir("p2"), { ...round, catchUp: undefined }, [], { targetKey: "pr:acme/app#7" });
    expect(await blockers("p2", await dispatchOf("p2", await everyone()))).toContain("the whole change needs review-architecture");
  });

  test("a reviewer left out of the earlier pass is owed what that pass read", async () => {
    const full = await everyone();
    await writePass({ id: "p1", at: reviewed, files: FILES, reviewers: full.filter((reviewer) => reviewer !== "review-highload"), round: {} });
    rmSync(packageDir("p2"), { recursive: true });
    const round = await openPass("p2", head);
    expect(Object.keys(round.catchUp ?? {})).toEqual(["review-highload"]);
    expect(await blockers("p2", await dispatchOf("p2", full))).toBe("");
  });

  test("a move does not hide code the new reviewers have not read", async () => {
    await reviewedChange(added(1, 3), await lightSet());
    git(root, "mv", "src/new1.ts", "src/moved.ts");
    const round = await openPass("p2", commitFiles(root, added(4, 8), "move and more"));
    expect(round.catchUp?.["review-architecture"]).toEqual(["src/moved.ts", "src/new2.ts", "src/new3.ts"]);
  });
});

describe("a file one pass left unread is not covered in the next", () => {
  /** The middle pass changes m4 and m5, reads only m5, and is closed with the operator's waiver of what it left out. */
  async function middle(waive: "scope" | "slice"): Promise<void> {
    rmSync(packageDir("p2"), { recursive: true });
    commitChange(FILES[3]!, "m4");
    const at = commitChange(FILES[4]!, "m5");
    await openPass("p2", at, waive === "scope" ? [FILES[0]!, FILES[4]!] : undefined);
    const dispatch = await dispatchOf("p2", await everyone());
    if (waive === "slice") {
      json("p2", "slices/manifest.json", { slices: [...(read("p2", "slices/manifest.json").slices as Array<Record<string, unknown>>).map((slice) => (slice.id === "slice-01" ? { ...slice, files: [FILES[0], FILES[4]] } : slice)), { id: "slice-03", path: "slice-03.diff", bytes: 10, files: [FILES[3]], kind: "new", roles: ["review-logic"] }], omissions: [] });
      dispatch.coverageWaiver = { operatorQuote: "leave m4 for now", time: "2026-12-01T00:00:00.000Z", files: [FILES[3]] };
    }
    closePass("p2", dispatch);
    patchManifest("p2", { readiness_waivers: [{ item: waive === "scope" ? "pr-files" : "files-covered", operator_quote: "leave m4 for now", time: "2026-12-01T00:00:00.000Z" }] });
  }

  for (const waive of ["scope", "slice"] as const) for (const changedAgain of [false, true]) test(`waived by ${waive}, ${changedAgain ? "changed again" : "the same content"}: the next pass has it read`, async () => {
    await middle(waive);
    const files = changedAgain ? [FILES[1]!, FILES[3]!] : [FILES[1]!];
    let at = "";
    for (const file of files) at = commitChange(file, `edit ${file}`);
    const round = await openPass("p3", at);
    if (round.weakPrevious !== undefined) return expect(read("p3", "scope-files.json").files).toEqual(FILES);
    expect(catchUpFiles(round)).toEqual([FILES[3]!]);
    const full = await everyone();
    const unread = await blockers("p3", await dispatchOf("p3", full, []));
    expect(unread).toContain(`read ${FILES[3]}`);
    expect(await blockers("p3", await dispatchOf("p3", full))).toBe("");
    // Without the catch-up in the record it is named again, not called covered.
    await writeRoundRecord(packageDir("p3"), { ...round, catchUp: undefined }, [], { targetKey: "pr:acme/app#7" });
    expect(await blockers("p3", await dispatchOf("p3", full))).toContain(FILES[3]!);
  });
});

describe("a change with nothing to read in it", () => {
  const settled = async (at: string): Promise<{ blockers: string; evidence: string }> => {
    await openPass("p2", at);
    const files = git(root, "diff", "--name-only", "-z", base, at).split("\0").filter(Boolean);
    return { blockers: await blockers("p2", await dispatchOf("p2", await everyone())), evidence: (await prFilesItem("p2", files)).evidence };
  };

  test("a pure rename and a mode change are named as filtered, and need no waiver", async () => {
    git(root, "mv", FILES[1]!, "src/n2.ts");
    chmodSync(path.join(root, FILES[2]!), 0o755);
    git(root, "add", FILES[2]!);
    const { blockers: left, evidence } = await settled(commitChange(FILES[3]!, "rename, mode, edit"));
    expect(left).toBe("");
    expect(evidence).toContain("2 intentionally filtered");
    expect(evidence).toContain("src/n2.ts");
    // And the pass after it has nobody read them again.
    closePass("p2", await dispatchOf("p2", await everyone()));
    expect((await openPass("p3", commitChange(FILES[4]!, "later"))).catchUp).toBeUndefined();
  });

  test("a rename with an edit in it is read", async () => {
    rmSync(packageDir("p2"), { recursive: true });
    git(root, "mv", FILES[1]!, "src/n2.ts");
    const at = commitFiles(root, { "src/n2.ts": "export const v = 1;\nexport const w = 2;\nexport const more = 1;\n" }, "rename and edit");
    await openPass("p2", at, [FILES[0]!]);
    expect(await blockers("p2", await dispatchOf("p2", await everyone()))).toContain("src/n2.ts");
  });

  test("a file name outside ASCII, or with a space, is in the scope under its own name", async () => {
    const at = commitFiles(root, { "src/\u00e9.ts": "export const e = 1;\n", "src/a b.ts": "export const s = 1;\n" }, "names");
    const { blockers: left } = await settled(at);
    expect(read("p2", "scope-files.json").files).toEqual(expect.arrayContaining(["src/\u00e9.ts", "src/a b.ts"]));
    expect(left).toBe("");
  });
});
