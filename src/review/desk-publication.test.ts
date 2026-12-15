import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fsHelpers from "../lib/fs";
import { publishCompletedDeskReview, requestDeskPublication } from "./desk-publication";
import { DESK_TEMPLATE_SELECTION, projectReviewOverlay, reportTemplateFingerprint } from "./desk-review-report";
import { DeskRunStore } from "./desk-run-store";
import { isolateGitDiscovery } from "./test-git-fixture";
import { publishReview } from "./publish";
import { markReview, openReviewRound, readReviewState, recordPublication, updateReviewRound, type ReviewPublication } from "./review-state";
import { readSessionAttempt, registerSessionPackage, sessionPublication } from "./session-attempt";

const key = { repo: "example/project", repositoryId: "fixture-repo-id", viewer: "fixture-reviewer", number: 7 };
const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
const envNames = ["KERYX_CONFIG_DIR", "KERYX_DATA_DIR", "PATH", "GH_TOKEN", "GITHUB_TOKEN",
  "FIXTURE_BODY", "FIXTURE_PR", "FIXTURE_NAMED_PR", "FIXTURE_DIFF", "FIXTURE_DIFF_READS",
  "FIXTURE_COMPARE", "FIXTURE_COMPARE_READS", "FIXTURE_DISCUSSION", "FIXTURE_DISCUSSION_READS", "FIXTURE_POST_FAIL", "FIXTURE_CONTINUITY", "FIXTURE_INTENT"] as const;
let saved: Partial<Record<(typeof envNames)[number], string | undefined>>;
let restoreGit: () => void;
let root: string;
let project: string;
let directory: string;
let id: string;
const confirmFixture = async () => {};

function json(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value));
}

function setPull(fields: { state?: string; baseRefOid?: string; headRefOid?: string }, viewer = key.viewer) {
  json(path.join(root, "pr.json"), { data: { viewer: { login: viewer }, repository: { id: key.repositoryId,
    pullRequest: { state: "OPEN", baseRefOid: revision.baseSha, headRefOid: revision.headSha, ...fields } } } });
}

function setHead(headRefOid: string, viewer = key.viewer) {
  setPull({ headRefOid }, viewer);
}

const posted = () => JSON.parse(readFileSync(process.env.FIXTURE_BODY!, "utf8"));
const reads = (name: "FIXTURE_COMPARE_READS" | "FIXTURE_DISCUSSION_READS") =>
  existsSync(process.env[name]!) ? readFileSync(process.env[name]!, "utf8") : "";
/** GitHub's compare status of the reviewed head against the current head, or `fail:<stderr>` for a failing gh call. */
const setCompare = (status: string) => writeFileSync(process.env.FIXTURE_COMPARE!, `${status}\n`);
const movedHead = "c".repeat(40);
const movedLine = `Reviewed commit \`${revision.headSha}\`. The pull request has moved to \`${movedHead}\` since; ` +
  "this review does not cover the newer commits.";

beforeEach(() => {
  restoreGit = isolateGitDiscovery();
  saved = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
  root = mkdtempSync(path.join(tmpdir(), "keryx-review-publication-"));
  project = path.join(root, "project");
  mkdirSync(project);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "init.templateDir=", ...args], { cwd: project });
    expect(result.exitCode).toBe(0);
  };
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/example/project.git");

  process.env.KERYX_CONFIG_DIR = path.join(root, "config");
  process.env.KERYX_DATA_DIR = path.join(root, "data");
  process.env.PATH = root + path.delimiter + saved.PATH;
  process.env.FIXTURE_BODY = path.join(root, "post.json");
  process.env.FIXTURE_PR = path.join(root, "pr.json");
  process.env.FIXTURE_DIFF = path.join(root, "diff.txt");
  process.env.FIXTURE_DIFF_READS = path.join(root, "diff-reads");
  process.env.FIXTURE_COMPARE = path.join(root, "compare.txt");
  process.env.FIXTURE_COMPARE_READS = path.join(root, "compare-reads");
  process.env.FIXTURE_DISCUSSION = path.join(root, "discussion.json");
  process.env.FIXTURE_DISCUSSION_READS = path.join(root, "discussion-reads");
  process.env.FIXTURE_CONTINUITY = root;
  delete process.env.FIXTURE_INTENT;
  setCompare("ahead");
  writeFileSync(process.env.FIXTURE_DISCUSSION, "[[]]\n");
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  delete process.env.FIXTURE_NAMED_PR;
  delete process.env.FIXTURE_POST_FAIL;
  setHead(revision.headSha);
  writeFileSync(process.env.FIXTURE_DIFF, "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n");
  const gh = path.join(root, "gh");
  writeFileSync(gh, [
    "#!/bin/sh",
    'case "$1:$4" in',
    "  auth:*) printf 'fixture-value-only\\n' ;;",
    '  api:graphql) if [ -n "$GH_TOKEN" ] && [ -n "$FIXTURE_NAMED_PR" ]; then cat "$FIXTURE_NAMED_PR"; else cat "$FIXTURE_PR"; fi ;;',
    '  api:-H) printf x >> "$FIXTURE_DIFF_READS"; cat "$FIXTURE_DIFF" ;;',
    '  api:--paginate) case "$5" in repos/example/project/pulls/*/reviews*)',
    '    printf x >> "$FIXTURE_CONTINUITY/review-reads";',
    '    if [ -f "$FIXTURE_CONTINUITY/remote-review.json" ]; then printf "["; cat "$FIXTURE_CONTINUITY/remote-review.json"; printf "]"; exit 0; fi ;; esac;',
    '    printf x >> "$FIXTURE_DISCUSSION_READS"; cat "$FIXTURE_DISCUSSION" ;;',
    '  api:repos/example/project/pulls/*/reviews/*) printf x >> "$FIXTURE_CONTINUITY/review-reads";',
    '    if [ -f "$FIXTURE_CONTINUITY/remote-review.json" ]; then cat "$FIXTURE_CONTINUITY/remote-review.json"; else printf "null"; fi ;;',
    `  api:repos/*/compare/*) printf '%s %s %s\\n' "$4" "$5" "$6" >> "$FIXTURE_COMPARE_READS"; read -r status < "$FIXTURE_COMPARE"`,
    `    case "$status" in fail:*) printf '%s\\n' "\${status#fail:}" >&2; exit 1 ;; *) printf '%s\\n' "$status" ;; esac ;;`,
    // FIXTURE_POST_FAIL: the review POST fails with this stderr line, as gh reports an HTTP error.
    '  api:--method) [ "$5" = POST ] || exit 1; printf x >> "$FIXTURE_CONTINUITY/post-count";',
    '    if [ -n "$FIXTURE_INTENT" ]; then cp "$FIXTURE_INTENT" "$FIXTURE_CONTINUITY/intent-at-post.json" || exit 1; fi;',
    '    if [ -n "$FIXTURE_POST_FAIL" ]; then cat > /dev/null; printf \'%s\\n\' "$FIXTURE_POST_FAIL" >&2; exit 1; fi;' +
      ' cat > "$FIXTURE_BODY"; printf \'{"id":23}\\n\' ;;',
    "  *) exit 1 ;;",
    "esac",
  ].join("\n"));
  chmodSync(gh, 0o700);

  const store = new DeskRunStore();
  try {
    id = store.request(project, key, revision)!;
    const attempt = store.byId(id)!;
    store.end(attempt, {
      state: "partial", phase: "Partial", reason: "Partial fixture",
      result: { reviewed: revision, coverage: "partial", verdict: "REQUEST_CHANGES",
        findings: { blocker: 0, major: 1, minor: 1, info: 0 }, report: "Fixture review." },
    });
    directory = store.directory(id);
  } finally {
    store.close();
  }
  const pkg = path.join(directory, "package");
  mkdirSync(pkg, { recursive: true });
  json(path.join(pkg, "manifest.json"), {
    reviewId: "fixture-round", status: "closed",
    target: { kind: "pr", ref: "https://github.com/example/project/pull/7", base: revision.baseSha, head: revision.headSha },
    artifacts: {}, coverage: [],
  });
  json(path.join(pkg, "findings.json"), [
    { id: "F-001", global_id: "fixture#F-001", severity: "major", reviewer: "review-logic", problem: "The filter drops active rows.",
      file: "src/a.ts", line: 1, impact: "Open rows are hidden.", suggested_fix: "Keep active rows." },
    { id: "F-002", global_id: "fixture#F-002", severity: "minor", reviewer: "review-logic", problem: "A label is ambiguous.",
      premise: { verdict: "challenged", question: "Is this label intentional?" } },
  ]);
  writeFileSync(path.join(pkg, "report.md"), "Fixture review.\nEvidence level: static only — did not run: tests\n\nNot verified: 1\n");
  mkdirSync(path.join(project, ".metaproject"));
  writeFileSync(path.join(project, ".metaproject", "review-publish-template.md"), "## Team review\n\n{{review}}\n");
});
afterEach(() => {
  for (const name of envNames) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  restoreGit();
  rmSync(root, { recursive: true, force: true });
});

test("draft questions, template and saved settings are local until one explicit submit", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.settings.verdict).toBe("changes");
  expect(preview.headMoved).toBeUndefined();
  expect(preview.questions).toMatchObject([{ id: "fixture#F-002", text: "Is this label intentional?", recommendation: "dismiss" }]);
  expect(preview.canSubmit).toBe(false);
  expect(preview.overlayAvailable).toBe(true);
  expect(preview.body).toContain("## Team review\n\n**Changes requested — 1 Major.**");
  expect(preview.body).toContain("· package round 1.");
  expect(preview.body).toContain("Evidence level: static only — did not run: tests");
  expect(preview.body).toContain("### Major");
  expect(preview.body).toContain(`/blob/${revision.headSha}/src/a.ts#L1`);
  const draft = await requestDeskPublication(project, key, { kind: "save", id,
    settings: { ...preview.settings, inline: true, overlay: false, keryxTemplate: false, answers: { "fixture#F-002": "dismiss" } } });
  expect(draft.savedAt).toBeDefined();
  expect(draft.settings).toMatchObject({ keryxTemplate: true, overlay: true });
  expect(draft.body).toContain("## Team review");
  expect(draft.body).not.toContain("A label is ambiguous");
  expect(draft.inlineCount).toBe(1);
  expect(draft.canSubmit).toBe(true);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  expect((await requestDeskPublication(project, key, { kind: "preview", id })).settings).toEqual(draft.settings);
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: draft.settings, digest: "0".repeat(64) })).rejects.toThrow("preview changed");
  const published = await requestDeskPublication(project, key,
    { kind: "submit", id, settings: draft.settings, digest: draft.digest }, confirmFixture);
  expect(published.publishedUrl).toBe("https://github.com/example/project/pull/7#pullrequestreview-23");
  expect(JSON.parse(readFileSync(process.env.FIXTURE_BODY!, "utf8"))).toMatchObject({
    event: "REQUEST_CHANGES", commit_id: revision.headSha, comments: [{ path: "src/a.ts", line: 1, side: "RIGHT" }],
  });
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: draft.settings, digest: draft.digest })).rejects.toThrow(/already been published|could not be confirmed/);
  expect(reads("FIXTURE_COMPARE_READS")).toBe("");
});

test("partial approval, a changed base and a closed pull request cannot send a review", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, verdictOverride: "suggestions" as const, answers: { "fixture#F-002": "uphold" as const } };
  const approval = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(approval.body).toContain("A label is ambiguous");
  expect(approval.blockedReason).toContain("cannot approve");
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: approval.settings, digest: approval.digest }))
    .rejects.toThrow("cannot approve");
  // A retargeted or rewritten base: GitHub does not report it ahead of the reviewed base.
  setCompare("diverged");
  for (const pull of [{ baseRefOid: "e".repeat(40), headRefOid: movedHead }, { state: "CLOSED", headRefOid: movedHead }, { state: "CLOSED" }]) {
    setPull(pull);
    const stale = await requestDeskPublication(project, key, { kind: "save", id, settings: { ...settings, verdictOverride: "comment" } });
    expect(stale.savedAt).toBeDefined();
    expect(stale.headMoved).toBeUndefined();
    expect(stale.blockedReason).toContain("revision moved");
    await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: stale.settings, digest: stale.digest }, confirmFixture))
      .rejects.toThrow("revision moved");
  }
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("a moved head publishes as is: a Comment on the reviewed commit whose first line names it", async () => {
  setHead(movedHead);
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.headMoved).toEqual({ reviewedHead: revision.headSha, currentHead: movedHead });
  expect(preview.settings).toMatchObject({ verdict: "comment", verdictOverride: "comment", inline: false });
  expect(preview.body.split("\n")[0]).toBe(movedLine);
  expect(preview.blockedReason).toContain("Answer each finding question");
  const answered = await requestDeskPublication(project, key, { kind: "preview", id,
    settings: { ...preview.settings, answers: { "fixture#F-002": "dismiss" } } });
  expect(answered.canSubmit).toBe(true);
  expect(answered.blockedReason).toBeUndefined();
  const published = await requestDeskPublication(project, key,
    { kind: "submit", id, settings: answered.settings, digest: answered.digest }, confirmFixture);
  expect(published.publishedUrl).toContain("#pullrequestreview-23");
  const sent = posted();
  expect(sent).toMatchObject({ event: "COMMENT", commit_id: revision.headSha, comments: [] });
  expect(sent.body.split("\n")[0]).toBe(movedLine);
  expect(reads("FIXTURE_COMPARE_READS").split("\n")[0])
    .toBe(`repos/${key.repo}/compare/${revision.headSha}...${movedHead}?per_page=1 --jq .status`);
});

test("a head that no longer contains the reviewed commit keeps the refusal and posts nothing", async () => {
  setHead(movedHead);
  const settings = { inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment" as const,
    verdictOverride: "comment" as const, answers: { "fixture#F-002": "dismiss" as const } };
  // A force-push or rebase (diverged), an older head (behind), and a compare call that fails for any reason.
  const statuses = ["diverged", "behind", "fail:HTTP 404: Not Found", "fail:connection reset"];
  for (const status of statuses) {
    setCompare(status);
    // Each status is really previewed: a refresh asks GitHub again instead of reusing the previous definitive answer.
    const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings, refresh: true });
    expect(preview.headMoved).toBeUndefined();
    expect(preview.body).not.toContain("Reviewed commit");
    expect(preview.blockedReason).toBe("The pull request is closed or its revision moved. You can still save this draft locally.");
    await expect(requestDeskPublication(project, key, { kind: "submit", id, settings, digest: preview.digest }, confirmFixture))
      .rejects.toThrow("revision moved");
  }
  // One compare per previewed status, plus one per refused submit whose cached answer was a failure (not cached).
  expect(reads("FIXTURE_COMPARE_READS").trim().split("\n").length).toBeGreaterThanOrEqual(statuses.length);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("a current head that is not a commit id keeps the refusal without asking GitHub to compare", async () => {
  setHead("not-a-commit");
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.headMoved).toBeUndefined();
  expect(preview.blockedReason).toContain("revision moved");
  expect(reads("FIXTURE_COMPARE_READS")).toBe("");
});

test("a moved head with General comment off names the only control that can unblock it", async () => {
  setHead(movedHead);
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: { inline: true, general: false,
    keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: "comment", answers: { "fixture#F-002": "dismiss" } } });
  expect(preview.headMoved).toBeDefined();
  expect(preview.blockedReason).toBe("Enable General comment. Inline comments are not available when publishing for an earlier commit.");
});

test("a moved head re-reads the discussion an overlay requires, and a changed discussion makes the submit stale", async () => {
  installDiscussionOverlay();
  setHead(movedHead);
  const settings = { inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment" as const,
    verdictOverride: "comment" as const, answers: { "fixture#F-002": "dismiss" as const } };
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(preview.headMoved).toBeDefined();
  expect(preview.canSubmit).toBe(true);
  expect(reads("FIXTURE_DISCUSSION_READS")).toBe("xxx");
  writeFileSync(process.env.FIXTURE_DISCUSSION!, '[[{"id":1,"body":"A new comment"}]]\n');
  // Changed before the submit: the submit's own render differs from the preview, so the digest refuses it.
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings, digest: preview.digest }, confirmFixture))
    .rejects.toThrow("stale: The review preview changed");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("a discussion that changes while the operator confirms is caught by the write-time re-read", async () => {
  installDiscussionOverlay();
  setHead(movedHead);
  const settings = { inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment" as const,
    verdictOverride: "comment" as const, answers: { "fixture#F-002": "dismiss" as const } };
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(preview.canSubmit).toBe(true);
  const confirmWhileSomeoneComments = async () => {
    writeFileSync(process.env.FIXTURE_DISCUSSION!, '[[{"id":2,"body":"Posted during confirmation"}]]\n');
  };
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings, digest: preview.digest }, confirmWhileSomeoneComments))
    .rejects.toThrow("stale: The pull request discussion changed");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  expect(existsSync(path.join(directory, "publication-receipt.json"))).toBe(false);
});

test("a review GitHub rejects with HTTP 422 is reported with the verdict hint and stays retryable", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id,
    settings: { inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "changes", verdictOverride: "changes",
      answers: { "fixture#F-002": "dismiss" } } });
  expect(preview.canSubmit).toBe(true);
  process.env.FIXTURE_POST_FAIL = "gh: Unprocessable Entity (HTTP 422)";
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: preview.settings, digest: preview.digest }, confirmFixture))
    .rejects.toThrow("configuration: GitHub rejected this review. Check the verdict and inline comments.");
  expect(existsSync(path.join(directory, "publication-receipt.json"))).toBe(false);
});

test("a moved head ignores a requested verdict and inline comments", async () => {
  setHead(movedHead);
  const settings = { inline: true, general: true, keryxTemplate: true, overlay: true, verdict: "changes" as const,
    verdictOverride: "changes" as const, answers: { "fixture#F-002": "uphold" as const } };
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(preview.settings).toMatchObject({ verdict: "comment", verdictOverride: "comment", inline: false });
  expect(preview.inlineCount).toBe(0);
  expect(existsSync(process.env.FIXTURE_DIFF_READS!)).toBe(false);
  await requestDeskPublication(project, key, { kind: "submit", id, settings, digest: preview.digest }, confirmFixture);
  expect(posted()).toMatchObject({ event: "COMMENT", commit_id: revision.headSha, comments: [] });
});

test("a head that moves again after the preview or before the write posts nothing", async () => {
  setHead(movedHead);
  const first = await requestDeskPublication(project, key, { kind: "preview", id });
  const preview = await requestDeskPublication(project, key, { kind: "preview", id,
    settings: { ...first.settings, answers: { "fixture#F-002": "dismiss" } } });
  expect(preview.canSubmit).toBe(true);
  const submit = { kind: "submit" as const, id, settings: preview.settings, digest: preview.digest };
  setHead("d".repeat(40));
  await expect(requestDeskPublication(project, key, submit, confirmFixture)).rejects.toThrow(/^stale:/);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  setHead(movedHead);
  await expect(requestDeskPublication(project, key, submit, async () => setHead("d".repeat(40)))).rejects.toThrow(/^stale:/);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  expect(existsSync(path.join(directory, "publication-receipt.json"))).toBe(false);
});

/** A completed auto-publish attempt with a complete package, so only the head decides whether it posts. */
async function automaticRun(): Promise<string> {
  const store = new DeskRunStore();
  let auto: string;
  let autoDirectory: string;
  try {
    auto = store.requestAttempt(project, key, revision, undefined, { mode: "auto", adaptive: false, autoPublish: true,
      modelPools: { strong: [], middle: [], light: [] } })!.id;
    store.end(store.byId(auto)!, { state: "completed", phase: "Complete", reason: "",
      result: { reviewed: revision, coverage: "complete", verdict: "COMMENT", findings: { blocker: 0, major: 1, minor: 0, info: 0 },
        report: "Fixture review." } });
    autoDirectory = store.directory(auto);
  } finally {
    store.close();
  }
  cpSync(path.join(directory, "package"), path.join(autoDirectory, "package"), { recursive: true });
  const findingsFile = path.join(autoDirectory, "package", "findings.json");
  json(findingsFile, JSON.parse(readFileSync(findingsFile, "utf8")).slice(0, 1));
  // A complete package needs coverage.md for readiness; without it automatic publication is refused at any head.
  writeFileSync(path.join(autoDirectory, "package", "coverage.md"), "# Coverage\n");
  json(path.join(autoDirectory, DESK_TEMPLATE_SELECTION), reportTemplateFingerprint((await projectReviewOverlay(project)).overlay));
  return auto;
}

/** A Keryx slots overlay whose instructions require re-reading the PR discussion before posting. */
function installDiscussionOverlay() {
  const templates = path.join(project, ".metaproject", "skills", "gdskills", "review", "review-orchestrator", "templates");
  mkdirSync(templates, { recursive: true });
  writeFileSync(path.join(templates, "review-report.md"), "# Review\n\n<!-- slot:how-run -->\n");
  const overlay = path.join(project, ".metaproject", "project-skills", "orchestration", "fixture-overlay", "templates");
  mkdirSync(overlay, { recursive: true });
  writeFileSync(path.join(overlay, "report-overlay.md"), [
    "```yaml", "extends: review-orchestrator", "overlay: fixture-overlay", "slots: [how-run]", "reread_discussion: true", "```",
    "", "## slot: how-run", "", "Fixture run notes.", "",
  ].join("\n"));
}

test("automatic publication posts at the reviewed head and never after the head moved", async () => {
  const auto = await automaticRun();
  setHead(movedHead);
  await expect(publishCompletedDeskReview(project, key, auto)).rejects.toThrow("publication decision in Desktop");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  setHead(revision.headSha);
  await publishCompletedDeskReview(project, key, auto);
  expect(posted()).toMatchObject({ event: "COMMENT", commit_id: revision.headSha });
});

test("automatic publication after the head moved refuses before any compare or discussion read", async () => {
  installDiscussionOverlay();
  const auto = await automaticRun();
  setHead(movedHead);
  await expect(publishCompletedDeskReview(project, key, auto)).rejects.toThrow("publication decision in Desktop");
  expect(reads("FIXTURE_COMPARE_READS")).toBe("");
  expect(reads("FIXTURE_DISCUSSION_READS")).toBe("");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("uses the standard report when a project overlay is invalid", async () => {
  writeFileSync(path.join(project, ".metaproject", "review-publish-template.md"), "## No insertion point");
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.body).toStartWith("**Changes requested — 1 Major.**");
  expect(preview.body).not.toContain("No insertion point");
  expect(preview.settings).toMatchObject({ keryxTemplate: true, overlay: false });
  expect(preview.overlayWarning).toContain("{{review}}");
});

test("editing answers recomputes an automatic verdict and preserves only an explicit override", async () => {
  const findingsFile = path.join(directory, "package", "findings.json");
  const [, held] = JSON.parse(readFileSync(findingsFile, "utf8"));
  json(findingsFile, [{ ...held, severity: "major" }]);
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.settings.verdict).toBe("comment");
  const settings = { ...preview.settings, answers: { "fixture#F-002": "uphold" as const } };
  const automatic = await requestDeskPublication(project, key, { kind: "save", id, settings });
  expect(automatic.settings.verdict).toBe("changes");
  expect((await requestDeskPublication(project, key, { kind: "preview", id })).settings.verdictOverride).toBeNull();
  await requestDeskPublication(project, key, { kind: "save", id, settings: { ...settings, verdictOverride: "comment" } });
  expect((await requestDeskPublication(project, key, { kind: "preview", id })).settings.verdict).toBe("comment");
});

test("local answers reopen without storing rendered GitHub content", async () => {
  const findingsFile = path.join(directory, "package", "findings.json");
  const [, held] = JSON.parse(readFileSync(findingsFile, "utf8"));
  json(findingsFile, Array.from({ length: 105 }, (_, index) =>
    ({ ...held, id: `F-${index}`, global_id: `fixture#F-${index}` })));
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(preview.questions).toHaveLength(105);
  const answers = Object.fromEntries(preview.questions.map(question => [question.id, "dismiss" as const]));
  await requestDeskPublication(project, key, { kind: "save", id, settings: { ...preview.settings, answers } });
  const savedDraft = JSON.parse(readFileSync(path.join(directory, "publication-draft.json"), "utf8"));
  expect(Object.keys(savedDraft).sort()).toEqual(["savedAt", "settings"]);
  expect((await requestDeskPublication(project, key, { kind: "preview", id })).settings.answers).toEqual(answers);
});

/** Round 2 of the same Review on `movedHead`: its package holds F-002 again plus a new held finding F-003. */
function updateRound(): { next: string; nextDirectory: string } {
  const moved = { baseSha: revision.baseSha, headSha: movedHead };
  const store = new DeskRunStore();
  let next: string;
  let nextDirectory: string;
  try {
    next = store.request(project, key, moved)!;
    store.end(store.byId(next)!, { state: "partial", phase: "Partial", reason: "Partial fixture",
      result: { reviewed: moved, coverage: "partial", verdict: "REQUEST_CHANGES",
        findings: { blocker: 0, major: 1, minor: 2, info: 0 }, report: "Fixture review." } });
    expect(store.byId(next)!.run.previousRunId).toBe(id);
    nextDirectory = store.directory(next);
  } finally {
    store.close();
  }
  cpSync(path.join(directory, "package"), path.join(nextDirectory, "package"), { recursive: true });
  json(path.join(nextDirectory, "package", "manifest.json"), {
    reviewId: "fixture-round", status: "closed",
    target: { kind: "pr", ref: "https://github.com/example/project/pull/7", base: moved.baseSha, head: moved.headSha },
    artifacts: {}, coverage: [],
  });
  const findingsFile = path.join(nextDirectory, "package", "findings.json");
  json(findingsFile, [...JSON.parse(readFileSync(findingsFile, "utf8")),
    { id: "F-003", global_id: "fixture#F-003", severity: "minor", reviewer: "review-logic", problem: "A new name is unclear.",
      premise: { verdict: "challenged", question: "Is the new name intentional?" } }]);
  setHead(movedHead);
  return { next, nextDirectory };
}

test("an update round pre-selects the previous round's answers by finding id, and its own draft wins", async () => {
  // Round 1's draft: an answer for F-002, an answer for a finding round 2 does not have, and settings that must not carry.
  json(path.join(directory, "publication-draft.json"), { savedAt: "2026-11-24T00:00:00.000Z", settings: {
    inline: true, general: false, keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: "comment",
    answers: { "fixture#F-002": "dismiss", "fixture#F-404": "uphold" } } });
  const { next, nextDirectory } = updateRound();
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: next });
  expect(preview.headMoved).toBeUndefined();
  expect(preview.questions.map(question => question.id)).toEqual(["fixture#F-002", "fixture#F-003"]);
  expect(preview.settings.answers).toEqual({ "fixture#F-002": "dismiss" });
  expect(preview.settings).toMatchObject({ inline: false, general: true, verdictOverride: null });
  expect(preview.blockedReason).toContain("Answer each finding question");
  expect(existsSync(path.join(nextDirectory, "publication-draft.json"))).toBe(false);

  await requestDeskPublication(project, key, { kind: "save", id: next,
    settings: { ...preview.settings, answers: { "fixture#F-002": "uphold" } } });
  const reopened = await requestDeskPublication(project, key, { kind: "preview", id: next });
  expect(reopened.settings.answers).toEqual({ "fixture#F-002": "uphold" });
});

test("an update round carries only answers that are valid for its own questions", async () => {
  json(path.join(directory, "publication-draft.json"), { savedAt: "2026-11-24T00:00:00.000Z", settings: {
    inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: null,
    answers: { "fixture#F-002": "option:not-an-option-here", "fixture#F-003": "dismiss" } } });
  const { next } = updateRound();
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: next });
  // F-003 was not a question in round 1, but an answer under its id is still that finding's answer.
  expect(preview.settings.answers).toEqual({ "fixture#F-003": "dismiss" });
});

const roundOneDraft = (answers: Record<string, string>) => json(path.join(directory, "publication-draft.json"), {
  savedAt: "2026-11-24T00:00:00.000Z", settings: { inline: false, general: true, keryxTemplate: true, overlay: true,
    verdict: "comment", verdictOverride: null, answers } });

/** A finished partial attempt for `forKey` at `head`, with round 1's package copied in; returns its id and directory. */
function finishedAttempt(forKey: typeof key, head: string): { attemptId: string; attemptDirectory: string } {
  const range = { baseSha: revision.baseSha, headSha: head };
  const store = new DeskRunStore();
  try {
    const attemptId = store.request(project, forKey, range)!;
    store.end(store.byId(attemptId)!, { state: "partial", phase: "Partial", reason: "Partial fixture",
      result: { reviewed: range, coverage: "partial", verdict: "REQUEST_CHANGES",
        findings: { blocker: 0, major: 1, minor: 1, info: 0 }, report: "Fixture review." } });
    const attemptDirectory = store.directory(attemptId);
    cpSync(path.join(directory, "package"), path.join(attemptDirectory, "package"), { recursive: true });
    json(path.join(attemptDirectory, "package", "manifest.json"), { reviewId: "fixture-round", status: "closed",
      target: { kind: "pr", ref: `https://github.com/example/project/pull/${forKey.number}`, base: range.baseSha, head },
      artifacts: {}, coverage: [] });
    return { attemptId, attemptDirectory };
  } finally {
    store.close();
  }
}

test("T14: answers come from the newest earlier round that saved a draft, walking past one without", async () => {
  roundOneDraft({ "fixture#F-002": "dismiss" });
  const round2 = finishedAttempt(key, movedHead);
  const round3 = finishedAttempt(key, "d".repeat(40));
  setHead("d".repeat(40));
  expect(existsSync(path.join(round2.attemptDirectory, "publication-draft.json"))).toBe(false);
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: round3.attemptId });
  expect(preview.settings.answers).toEqual({ "fixture#F-002": "dismiss" });
  // Once round 2 saves a draft of its own, round 3 takes that newer one.
  json(path.join(round2.attemptDirectory, "publication-draft.json"), { savedAt: "2026-11-24T00:00:00.000Z", settings: {
    inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: null,
    answers: { "fixture#F-002": "uphold" } } });
  expect((await requestDeskPublication(project, key, { kind: "preview", id: round3.attemptId })).settings.answers)
    .toEqual({ "fixture#F-002": "uphold" });
});

test("T14: an attempt of another account or pull request never lends its answers", async () => {
  // Positive control: the same Review's round 1 answers "uphold"; the newer foreign drafts below answer "dismiss".
  roundOneDraft({ "fixture#F-002": "uphold" });
  for (const other of [{ ...key, viewer: "other-reviewer" }, { ...key, number: 8 }]) {
    const foreign = finishedAttempt(other, revision.headSha);
    json(path.join(foreign.attemptDirectory, "publication-draft.json"), { savedAt: "2026-11-24T00:00:00.000Z", settings: {
      inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: null,
      answers: { "fixture#F-002": "dismiss" } } });
  }
  const { next } = updateRound();
  expect((await requestDeskPublication(project, key, { kind: "preview", id: next })).settings.answers).toEqual({ "fixture#F-002": "uphold" });
});

test("T14 B2: an archived earlier round's draft answers are not carried", async () => {
  roundOneDraft({ "fixture#F-002": "dismiss" });
  const { next } = updateRound();
  const store = new DeskRunStore();
  try {
    const first = store.byId(id)!;
    first.run.decision = { action: "archive", reason: "Withdrawn", at: "2026-11-24T01:00:00.000Z" };
    store.save(first);
  } finally {
    store.close();
  }
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: next });
  expect(preview.settings.answers).toEqual({});
});

test("T14 B2: a retry within the same round does not take answers from its own round", async () => {
  roundOneDraft({ "fixture#F-002": "dismiss" });
  const store = new DeskRunStore();
  let retry: string;
  let retryDirectory: string;
  try {
    retry = store.request(project, key, revision)!;
    expect(retry).not.toBe(id);
    store.end(store.byId(retry)!, { state: "partial", phase: "Partial", reason: "Partial fixture",
      result: { reviewed: revision, coverage: "partial", verdict: "REQUEST_CHANGES",
        findings: { blocker: 0, major: 1, minor: 1, info: 0 }, report: "Fixture review." } });
    expect(store.byId(retry)!.run).toMatchObject({ previousRunId: id, round: store.byId(id)!.run.round });
    retryDirectory = store.directory(retry);
  } finally {
    store.close();
  }
  cpSync(path.join(directory, "package"), path.join(retryDirectory, "package"), { recursive: true });
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: retry });
  expect(preview.settings.answers).toEqual({});
});

test("T14 B5: a definitive diverged head is compared once per current head; a failed compare is asked again", async () => {
  setHead(movedHead);
  setCompare("diverged");
  for (let i = 0; i < 2; i++) expect((await requestDeskPublication(project, key, { kind: "preview", id })).headMoved).toBeUndefined();
  expect(reads("FIXTURE_COMPARE_READS").trim().split("\n")).toHaveLength(1);
  // An explicit refresh asks GitHub again.
  await requestDeskPublication(project, key, { kind: "preview", id, refresh: true });
  expect(reads("FIXTURE_COMPARE_READS").trim().split("\n")).toHaveLength(2);
  rmSync(path.join(directory, "publication-preview-cache.json"));
  rmSync(process.env.FIXTURE_COMPARE_READS!);
  setCompare("fail:connection reset");
  for (let i = 0; i < 2; i++) expect((await requestDeskPublication(project, key, { kind: "preview", id })).headMoved).toBeUndefined();
  expect(reads("FIXTURE_COMPARE_READS").trim().split("\n")).toHaveLength(2);
});

test("T14 B6: an attempt superseded by a newer round of its Review is not offered as is", async () => {
  updateRound();
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: { inline: false, general: true,
    keryxTemplate: true, overlay: true, verdict: "comment", verdictOverride: "comment", answers: { "fixture#F-002": "dismiss" } } });
  expect(preview.headMoved).toBeUndefined();
  expect(preview.canSubmit).toBe(false);
  expect(preview.blockedReason).toBe("Round 2 of this review is newer. Publish from that round. You can still save this draft locally.");
  expect(reads("FIXTURE_COMPARE_READS")).toBe("");
});

const answeredComment = { inline: false, general: true, keryxTemplate: true, overlay: true, verdict: "comment" as const,
  verdictOverride: "comment" as const, answers: { "fixture#F-002": "dismiss" as const } };

test("a pull request merged at the reviewed commit publishes as a Comment only", async () => {
  setPull({ state: "MERGED" });
  // The saved verdict is ignored: Approve decides nothing on merged code.
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, refresh: true,
    settings: { ...answeredComment, verdict: "approve", verdictOverride: "approve" } });
  expect(preview.blockedReason).toBeUndefined();
  expect(preview.canSubmit).toBe(true);
  expect(preview.merged).toBe(true);
  expect(preview.settings).toMatchObject({ verdict: "comment", verdictOverride: "comment" });
  const published = await requestDeskPublication(project, key,
    { kind: "submit", id, settings: preview.settings, digest: preview.digest }, confirmFixture);
  expect(published.publishedUrl).toContain("#pullrequestreview-");
  const sent = posted();
  expect(sent).toMatchObject({ event: "COMMENT", commit_id: revision.headSha });
  expect(sent.body.split("\n")[0]).toBe(
    `Reviewed commit \`${revision.headSha}\`. The pull request was merged at this commit before the review was published; this is a post-merge comment.`);
});

test("a pull request merged at another commit publishes a general post-merge Comment pinned to the merged head", async () => {
  setPull({ state: "MERGED", headRefOid: movedHead });
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, refresh: true,
    settings: { ...answeredComment, inline: true } });
  expect(preview.blockedReason).toBeUndefined();
  expect(preview.merged).toBe(true);
  expect(preview.settings).toMatchObject({ verdict: "comment", verdictOverride: "comment", inline: false });
  expect(preview.inlineCount).toBe(0);
  const published = await requestDeskPublication(project, key,
    { kind: "submit", id, settings: preview.settings, digest: preview.digest }, confirmFixture);
  expect(published.publishedUrl).toContain("#pullrequestreview-");
  const sent = posted();
  expect(sent).toMatchObject({ event: "COMMENT", commit_id: movedHead, comments: [] });
  expect(sent.body.split("\n")[0]).toBe(`Reviewed commit \`${revision.headSha}\`. The pull request was merged at \`${movedHead}\` ` +
    "before the review was published; this is a post-merge comment and does not cover the commits after the reviewed one.");
});

test("a pull request closed without a merge stays unpublished", async () => {
  setPull({ state: "CLOSED" });
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment, refresh: true });
  expect(preview.merged).toBeUndefined();
  expect(preview.blockedReason).toBe("The pull request is closed or its revision moved. You can still save this draft locally.");
});

test("a base branch that only moved forward keeps the review current: it publishes as reviewed, inline comments included", async () => {
  const advancedBase = "e".repeat(40);
  setPull({ baseRefOid: advancedBase });
  setCompare("ahead");
  const preview = await requestDeskPublication(project, key, { kind: "preview", id, refresh: true,
    settings: { ...answeredComment, inline: true, verdict: "changes", verdictOverride: "changes" } });
  expect(preview.blockedReason).toBeUndefined();
  expect(preview.headMoved).toBeUndefined();
  expect(preview.merged).toBeUndefined();
  expect(preview.inlineCount).toBeGreaterThan(0);
  expect(reads("FIXTURE_COMPARE_READS")).toContain(`repos/${key.repo}/compare/${revision.baseSha}...${advancedBase}`);
  const published = await requestDeskPublication(project, key,
    { kind: "submit", id, settings: preview.settings, digest: preview.digest }, confirmFixture);
  expect(published.publishedUrl).toContain("#pullrequestreview-");
  expect(posted()).toMatchObject({ event: "REQUEST_CHANGES", commit_id: revision.headSha });
});

/** Round 2 of the same Review on `movedHead`, left in `state` (queued when only requested). */
function newerRound(state: "queued" | "failed" | "cancelled"): string {
  const store = new DeskRunStore();
  try {
    const next = store.request(project, key, { baseSha: revision.baseSha, headSha: movedHead })!;
    if (state !== "queued") store.end(store.byId(next)!, { state, phase: state, reason: "Fixture", result: null });
    expect(store.byId(next)!.run.round).toBe(2);
    return next;
  } finally {
    store.close();
  }
}

test("T16 B1: the superseded reason says what the newer round can do", async () => {
  setHead(movedHead);
  newerRound("queued");
  const running = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment });
  expect(running.blockedReason).toBe("Round 2 of this review is still running. Publish from it when it finishes. You can still save this draft locally.");
  expect(running.headMoved).toBeUndefined();
});

test("T16 B1: a newer round that failed or was cancelled has no result to publish from", async () => {
  setHead(movedHead);
  for (const state of ["failed", "cancelled"] as const) {
    const store = new DeskRunStore();
    try {
      for (const row of store.history(key).runs) {
        const attempt = store.byId(row.id)!;
        if (attempt.run.round === 2) { attempt.run.decision = { action: "delete", reason: "reset", at: "2026-11-24T01:00:00.000Z" }; store.save(attempt); }
      }
    } finally {
      store.close();
    }
    newerRound(state);
    const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment });
    expect(preview.blockedReason).toBe("Round 2 of this review is newer but has no result. Start a new round or save this draft locally.");
    expect(preview.canSubmit).toBe(false);
  }
});

for (const action of ["archive", "delete"] as const) {
  test(`T16 B1: a newer round withdrawn by ${action} no longer supersedes the round before it`, async () => {
    const { next } = updateRound();
    const store = new DeskRunStore();
    try {
      const newer = store.byId(next)!;
      newer.run.decision = { action, reason: "Withdrawn", at: "2026-11-24T01:00:00.000Z" };
      store.save(newer);
    } finally {
      store.close();
    }
    const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment });
    expect(preview.blockedReason).toBeUndefined();
    expect(preview.headMoved).toEqual({ reviewedHead: revision.headSha, currentHead: movedHead });
  });
}

test("T16 B2: a superseded attempt on a closed pull request or a changed base gets the closed or moved reason", async () => {
  updateRound();
  setCompare("diverged");
  for (const pull of [{ state: "CLOSED", headRefOid: movedHead }, { baseRefOid: "e".repeat(40), headRefOid: movedHead }]) {
    setPull(pull);
    const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment, refresh: true });
    expect(preview.blockedReason).toBe("The pull request is closed or its revision moved. You can still save this draft locally.");
  }
});

test("T16: a compare status GitHub does not define is neither trusted nor cached", async () => {
  setHead(movedHead);
  setCompare("unexpected-status");
  for (let i = 0; i < 2; i++) {
    const preview = await requestDeskPublication(project, key, { kind: "preview", id, settings: answeredComment });
    expect(preview.headMoved).toBeUndefined();
    expect(preview.blockedReason).toBe("The pull request is closed or its revision moved. You can still save this draft locally.");
  }
  expect(reads("FIXTURE_COMPARE_READS").trim().split("\n")).toHaveLength(2);
});

test("inline edits reuse placement in preview and explicit refresh rereads the diff", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, inline: true };
  const inline = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(inline.inlineComments).toMatchObject([{ path: "src/a.ts", line: 1, body: expect.stringContaining("Open rows") }]);
  await requestDeskPublication(project, key, { kind: "preview", id, settings: { ...settings, general: false } });
  expect(readFileSync(process.env.FIXTURE_DIFF_READS!, "utf8")).toBe("x");
  await requestDeskPublication(project, key, { kind: "preview", id, settings, refresh: true });
  expect(readFileSync(process.env.FIXTURE_DIFF_READS!, "utf8")).toBe("xx");
});

test("skipping a completed review clears the publication decision without writing to GitHub", async () => {
  const store = new DeskRunStore();
  try {
    const attempt = store.byId(id)!;
    const result = attempt.run.result!;
    store.end(attempt, { state: "completed", phase: "Complete", reason: "", result: { ...result, coverage: "complete" } });
    expect(store.history(key, id).runs[0]?.publication).toBe("pending");
    const skipped = await requestDeskPublication(project, key, { kind: "skip", id });
    expect(skipped.skipped).toBe(true);
    expect(store.history(key, id).runs[0]?.publication).toBe("skipped");
    expect((await requestDeskPublication(project, key, { kind: "preview", id })).skipped).toBe(true);
    await expect(publishCompletedDeskReview(project, key, id)).rejects.toThrow("verified local review");
    expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  } finally {
    store.close();
  }
});

test("a changed effective account or declined confirmation never reaches the write", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, answers: { "fixture#F-002": "dismiss" as const } };
  const reviewed = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  const submit = { kind: "submit" as const, id, settings: reviewed.settings, digest: reviewed.digest };
  await expect(requestDeskPublication(project, key, submit)).rejects.toThrow("Confirm the exact review");
  await expect(requestDeskPublication(project, key, submit, async () => { throw new Error("Declined fixture"); }))
    .rejects.toThrow("Declined fixture");
  process.env.FIXTURE_NAMED_PR = path.join(root, "named-pr.json");
  writeFileSync(process.env.FIXTURE_NAMED_PR, readFileSync(process.env.FIXTURE_PR!));
  setHead(revision.headSha, "new-fixture-reviewer");
  await expect(requestDeskPublication(project, key, submit)).rejects.toThrow("account or repository changed");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  expect(existsSync(path.join(directory, "publication-receipt.json"))).toBe(false);
});

test("a known CLI startup failure leaves the submission retryable", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, answers: { "fixture#F-002": "dismiss" as const } };
  const confirmed = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  const submit = { kind: "submit" as const, id, settings: confirmed.settings, digest: confirmed.digest };
  const realSpawn = Bun.spawn;
  const spawn = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) => {
    const command = args[0];
    if (Array.isArray(command) && command[1] === "api" && command.includes("POST")) {
      throw new Error("Fixture process did not start");
    }
    return Reflect.apply(realSpawn, Bun, args);
  }) as typeof Bun.spawn);
  try {
    await expect(requestDeskPublication(project, key, submit, confirmFixture)).rejects.toThrow("could not start");
    expect(existsSync(path.join(directory, "publication-receipt.json"))).toBe(false);
    expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
  } finally {
    spawn.mockRestore();
  }
  expect((await requestDeskPublication(project, key, submit, confirmFixture)).publishedUrl).toContain("#pullrequestreview-23");
});

test("a concrete report option is saved by identity and published with the finding", async () => {
  const findingsFile = path.join(directory, "package", "findings.json");
  const findings = JSON.parse(readFileSync(findingsFile, "utf8"));
  const options = ["Rename the label.", "Keep the label and add help text."];
  const writeOptions = (labels: string[]) => {
    findings[1].premise = { verdict: "owner-decision", question: "How should we clarify the label?", options: labels };
    json(findingsFile, findings);
  };
  writeOptions(options);

  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const question = preview.questions[0]!;
  expect(question.options?.map(option => option.label)).toEqual(options);
  expect(question.recommendation).toBeUndefined();
  const invalid = await requestDeskPublication(project, key, { kind: "preview", id,
    settings: { ...preview.settings, answers: { [question.id]: "uphold" } } });
  expect(invalid.settings.answers).toEqual({});
  expect(invalid.canSubmit).toBe(false);

  const selected = question.options![1]!;
  const draft = await requestDeskPublication(project, key, { kind: "save", id,
    settings: { ...preview.settings, answers: { [question.id]: selected.id } } });
  expect(draft.body).toContain(`**Selected answer:** ${selected.label}`);
  expect(draft.body).not.toContain(options[0]!);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);

  writeOptions([options[0]!]);
  const removed = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(removed.settings.answers).toEqual({});
  expect(removed.canSubmit).toBe(false);

  writeOptions([...options].reverse());
  const reopened = await requestDeskPublication(project, key, { kind: "preview", id });
  expect(reopened.settings.answers[question.id]).toBe(selected.id);
  expect(reopened.canSubmit).toBe(true);
  await requestDeskPublication(project, key,
    { kind: "submit", id, settings: reopened.settings, digest: reopened.digest }, confirmFixture);
  expect(JSON.parse(readFileSync(process.env.FIXTURE_BODY!, "utf8")).body).toContain(`**Selected answer:** ${selected.label}`);
});

test("an edited general comment replaces the generated text, survives a dialog that opened before it, and is what is posted", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, answers: { "fixture#F-002": "dismiss" as const } };
  // The operator's answers are saved first, as Desktop saves them; the edit keeps every other saved setting.
  const generated = await requestDeskPublication(project, key, { kind: "save", id, settings });
  expect(generated.edited).toBeUndefined();
  const text = "**Changes requested — 1 Major.**\n\nRewritten by the operator: the label check misses one case.";

  // An agent's edit lands in the saved draft; it publishes nothing.
  const edited = await requestDeskPublication(project, key, { kind: "edit", id, body: text });
  expect(edited.body).toBe(text);
  expect(edited.edited).toBe(true);
  expect(edited.generatedBody).toBe(generated.body);
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);

  // A dialog that opened before the edit sends its old settings without an edit of its own: the saved edit stays.
  const reopened = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(reopened.body).toBe(text);
  // The dialog's own edit wins, and null takes the draft back to the generated text.
  const mine = await requestDeskPublication(project, key, { kind: "preview", id, settings: { ...settings, bodyOverride: `${text} Mine.` } });
  expect(mine.body).toBe(`${text} Mine.`);
  expect((await requestDeskPublication(project, key, { kind: "preview", id, settings: { ...settings, bodyOverride: null } })).body).toBe(generated.body);

  const ready = await requestDeskPublication(project, key, { kind: "preview", id, settings: reopened.settings });
  await requestDeskPublication(project, key, { kind: "submit", id, settings: ready.settings, digest: ready.digest }, confirmFixture);
  const posted = JSON.parse(readFileSync(process.env.FIXTURE_BODY!, "utf8")).body as string;
  expect(posted.startsWith(text)).toBe(true);
  expect(posted).not.toContain("### Major");
});

test("an edit back to nothing restores the generated text", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  await requestDeskPublication(project, key, { kind: "edit", id, body: "Edited." });
  const restored = await requestDeskPublication(project, key, { kind: "edit", id, body: null });
  expect(restored.body).toBe(preview.body);
  expect(restored.edited).toBeUndefined();
  expect(restored.settings.bodyOverride).toBeUndefined();
});

test("the security screen reads the text a person reads, not the generated round block", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, answers: { "fixture#F-002": "dismiss" as const } };
  // Numeric ids and hashes like these sit in the round block of every review; the visible text names none of them.
  const ready = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  await requestDeskPublication(project, key, { kind: "submit", id, settings: ready.settings, digest: ready.digest }, confirmFixture);
  expect(JSON.parse(readFileSync(process.env.FIXTURE_BODY!, "utf8")).body).toContain("keryx:");
});

test("a secret written into the edited text is still withheld", async () => {
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, answers: { "fixture#F-002": "dismiss" as const },
    bodyOverride: `The fixture hard-codes ${"AKIA"}${"IOSFODNN7EXAMPLE"} on line 4.` };
  const ready = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  await expect(requestDeskPublication(project, key, { kind: "submit", id, settings: ready.settings, digest: ready.digest }, confirmFixture))
    .rejects.toThrow("security output check withheld");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("a finding collected from someone else's pull-request comment is not published as ours and sets no verdict", async () => {
  const findingsFile = path.join(directory, "package", "findings.json");
  const findings = JSON.parse(readFileSync(findingsFile, "utf8"));
  findings.push({
    id: "EXT-001", reviewer: "another-reviewer", severity: "major", source: "external",
    problem: "Raised on the pull request by another reviewer.", impact: "Raised on the pull request by another reviewer.",
    suggested_fix: "not recorded: an external comment states a problem, not a fix.",
    evidence: "review 6274781088 by another-reviewer", confidence: "high", file: "src/a.ts", line: 1,
  });
  json(findingsFile, findings);
  const preview = await requestDeskPublication(project, key, { kind: "preview", id });
  const settings = { ...preview.settings, inline: true, answers: { "fixture#F-002": "dismiss" as const } };
  const ready = await requestDeskPublication(project, key, { kind: "preview", id, settings });
  expect(ready.body).not.toContain("EXT-001");
  expect(ready.body).not.toContain("not recorded");
  expect(ready.inlineComments?.some(comment => comment.body.includes("another reviewer"))).toBe(false);
  // The fixture's own major still decides the recommendation; the external major adds nothing to it.
  expect(ready.body).toContain("1 Major");
});

/** Flow 521 AC5: a package an agent made in a session, registered as a `session` Attempt of the same Review. */
async function sessionAttempt(reviewId: string) {
  const pkg = path.join(project, ".metaproject", "reviews", reviewId);
  cpSync(path.join(directory, "package"), pkg, { recursive: true });
  json(path.join(pkg, "manifest.json"), { ...JSON.parse(readFileSync(path.join(pkg, "manifest.json"), "utf8")), reviewId });
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => key });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const store = new DeskRunStore();
  try {
    return { pkg, id: registered.record.attemptId, directory: store.directory(registered.record.attemptId) };
  } finally {
    store.close();
  }
}

test("a session attempt carries the reviewer usage its package's raw replies state", async () => {
  const pkg = path.join(project, ".metaproject", "reviews", "with-usage");
  cpSync(path.join(directory, "package"), pkg, { recursive: true });
  json(path.join(pkg, "manifest.json"), { ...JSON.parse(readFileSync(path.join(pkg, "manifest.json"), "utf8")), reviewId: "with-usage" });
  mkdirSync(path.join(pkg, "raw"), { recursive: true });
  writeFileSync(path.join(pkg, "raw", "review-logic-w1.txt"), 'STATUS: DONE\nKERYX_USAGE {"tokens_in":300,"tokens_out":20,"by":"host"}\n');
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => key });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const store = new DeskRunStore();
  try {
    const usage = store.byId(registered.record.attemptId)!.run.usage;
    expect(usage).toMatchObject({ partial: true, coordinator: {}, total: { totalTokens: 320 } });
    expect(usage?.reviewers).toHaveLength(1);
  } finally {
    store.close();
  }
});

test("a package that takes the name of a removed one leaves the earlier finished attempt alone", async () => {
  // Round 1 of a pull request: finished, registered, waiting for a publication decision.
  const first = await sessionAttempt("freed-name");
  const before = new DeskRunStore();
  const finished = before.byId(first.id)!.run;
  before.close();
  expect(finished.result?.report).toBeTruthy();
  // Its package directory is removed (another session cleaned up by name), and the next round, on a new head, opens a
  // package under the freed name. With the earlier package gone it is round 1 again.
  rmSync(first.pkg, { recursive: true, force: true });
  cpSync(path.join(directory, "package"), first.pkg, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(first.pkg, "manifest.json"), "utf8"));
  const nextHead = "c".repeat(40);
  json(path.join(first.pkg, "manifest.json"), { ...manifest, reviewId: "freed-name", target: { ...manifest.target, head: nextHead } });
  writeFileSync(path.join(first.pkg, "report.md"), "# Managed Review Report\n\nNo reviewer findings recorded yet.\n");
  const sessionId = "22222222-2222-4222-8222-222222222222";
  const register = () => registerSessionPackage({ cwd: project, packageDir: first.pkg, sessionId, resolveKey: async () => key });
  const draft = await register();
  if (!("record" in draft)) throw new Error(draft.skipped);
  expect(draft.record.attemptId).not.toBe(first.id);
  const store = new DeskRunStore();
  try {
    // The finished attempt is what it was: its range, its report, its copied package.
    expect(store.byId(first.id)?.run).toMatchObject({ state: finished.state, headSha: finished.headSha, result: { report: finished.result!.report } });
    expect(existsSync(path.join(first.directory, "package", "report.md"))).toBe(true);
    expect(readFileSync(path.join(first.directory, "package", "report.md"), "utf8")).not.toContain("No reviewer findings recorded yet.");
    expect(store.byId(draft.record.attemptId)?.run).toMatchObject({ source: "session", sessionId, state: "running", headSha: nextHead });
  } finally {
    store.close();
  }
  // Registering the new package again refreshes its own attempt.
  expect(await register()).toEqual({ record: draft.record });
});

test("a second package of one session for the same range closes the first package's draft as replaced", async () => {
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const draft = async (reviewId: string, session = sessionId, head?: string) => {
    const pkg = path.join(project, ".metaproject", "reviews", reviewId);
    cpSync(path.join(directory, "package"), pkg, { recursive: true });
    const manifest = JSON.parse(readFileSync(path.join(pkg, "manifest.json"), "utf8"));
    json(path.join(pkg, "manifest.json"), { ...manifest, reviewId, target: { ...manifest.target, ...(head && { head }) } });
    writeFileSync(path.join(pkg, "report.md"), "# Managed Review Report\n\nNo reviewer findings recorded yet.\n");
    const result = await registerSessionPackage({ cwd: project, packageDir: pkg, sessionId: session, resolveKey: async () => key });
    if (!("record" in result)) throw new Error(result.skipped);
    return result.record.attemptId;
  };
  const first = await draft("plan-once");
  const elsewhere = await draft("other-head", sessionId, "d".repeat(40));
  const stranger = await draft("other-session", "44444444-4444-4444-8444-444444444444");
  const second = await draft("plan-twice");
  const store = new DeskRunStore();
  try {
    expect(store.byId(first)?.run).toMatchObject({ state: "cancelled", phase: "Session review replaced" });
    expect(store.byId(first)?.run.finishedAt).toBeTruthy();
    expect(store.byId(second)?.run.state).toBe("running");
    // Another range of the same session and another session's draft are not this round's.
    expect(store.byId(elsewhere)?.run.state).toBe("running");
    expect(store.byId(stranger)?.run.state).toBe("running");
  } finally {
    store.close();
  }
});

test("a session draft is visible while running, releases the worker slot, and reconciles after ingest", async () => {
  const pkg = path.join(project, ".metaproject", "reviews", "session-draft");
  cpSync(path.join(directory, "package"), pkg, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(pkg, "manifest.json"), "utf8"));
  json(path.join(pkg, "manifest.json"), { ...manifest, reviewId: "session-draft" });
  const report = readFileSync(path.join(pkg, "report.md"), "utf8");
  writeFileSync(path.join(pkg, "report.md"), "# Managed Review Report\n\nNo reviewer findings recorded yet.\n");
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const result = await registerSessionPackage({ cwd: project, packageDir: pkg, sessionId, resolveKey: async () => key });
  if (!("record" in result)) throw new Error(result.skipped);
  const store = new DeskRunStore();
  try {
    expect(store.byId(result.record.attemptId)?.run).toMatchObject({ source: "session", sessionId, state: "running", finishedAt: null });
    expect(store.active(key)?.run.id).not.toBe(result.record.attemptId);
    expect(store.sessionAttempts(project, sessionId, key.viewer).map(row => row.run.id)).toContain(result.record.attemptId);
    expect(store.sessionAttempts(project, sessionId, "other-viewer")).toEqual([]);
    expect(store.sessionAttempts(project + "-other", sessionId, key.viewer)).toEqual([]);
    // The review's task remains active despite another task; once it ends, that unrelated task must not keep it running.
    store.recordSession(project, key, store.byId(result.record.attemptId)!.run, undefined, "review-task");
    store.settleSessionDrafts(project, sessionId, undefined, ["review-task", "unrelated-task"]);
    expect(store.byId(result.record.attemptId)?.run.state).toBe("running");
    expect(store.history(key).runs.find(entry => entry.id === result.record.attemptId)).not.toHaveProperty("taskToken");
    store.settleSessionDrafts(project, sessionId, undefined, ["unrelated-task"]);
    expect(store.byId(result.record.attemptId)?.run.state).toBe("partial");
    store.recordSession(project, key, { ...store.byId(result.record.attemptId)!.run, state: "running" });
    // An absent owner is reconciled without treating the session as a Desktop worker.
    const run = store.byId(result.record.attemptId)!.run;
    store.recordSession(project, key, run, { pid: 99999999, pgid: 99999999, startedAt: "gone" });
    expect(store.history(key).runs.find(entry => entry.id === run.id)).not.toHaveProperty("workerIdentity");
    await store.reconcile(key, async () => null);
    expect(store.byId(result.record.attemptId)?.run.state).toBe("partial");
  } finally { store.close(); }
  writeFileSync(path.join(pkg, "report.md"), report);
  const wrongViewer = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, viewer: "different-account" }) });
  expect(wrongViewer).toEqual({ skipped: "the package belongs to a different GitHub account or repository" });
  const finished = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => key });
  expect(finished).toEqual(result);
  const refreshed = new DeskRunStore();
  try { expect(refreshed.byId(result.record.attemptId)?.run).toMatchObject({ sessionId, result: { report } }); }
  finally { refreshed.close(); }
});

const sessionPost = () => {
  const posts: string[] = [];
  return { posts, post: async (_ref: string, _event: string, body: string) => {
    posts.push(body);
    return { ok: true, detail: "posted", url: "https://github.com/example/project/pull/7#pullrequestreview-41" };
  } };
};

test("flow 521 AC5: a session package is a session Attempt of the PR's Review, published by either path at most once", async () => {
  const session = await sessionAttempt("session-review");
  expect(await readSessionAttempt(session.pkg)).toMatchObject({ attemptId: session.id, repositoryId: key.repositoryId, viewer: key.viewer });
  const store = new DeskRunStore();
  try {
    const runs = store.history(key).runs;
    const attempt = runs.find(run => run.id === session.id)!;
    expect(attempt).toMatchObject({ source: "session", baseSha: revision.baseSha, headSha: revision.headSha, result: { reviewed: revision } });
    // The same Review as the Desktop attempt of this range.
    expect(attempt.reviewId).toBe(runs.find(run => run.id === id)!.reviewId);
  } finally {
    store.close();
  }
  // Session first: `keryx review publish` writes the Attempt's receipt and the Attempt's marker...
  const io = sessionPost();
  await publishReview(session.pkg, { partial: true, post: io.post, confirm: async () => true, publication: { directory: session.directory, id: session.id } });
  expect(io.posts[0]).toContain(`<!-- keryx-desktop-review ${session.id} -->`);
  // Desktop verifies a terminal receipt against the bound GitHub review before showing it.
  const terminalReceipt = JSON.parse(readFileSync(receiptFile(session.directory), "utf8"));
  const remoteId = Number(terminalReceipt.url.split("#pullrequestreview-")[1]);
  json(path.join(root, "remote-review.json"), { id: remoteId, user: { login: key.viewer },
    state: terminalReceipt.event === "APPROVE" ? "APPROVED" : terminalReceipt.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED",
    commit_id: revision.headSha, html_url: terminalReceipt.url });
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: session.id });
  expect(preview.publishedUrl).toBe("https://github.com/example/project/pull/7#pullrequestreview-41");
  expect(preview.canSubmit).toBe(false);
  expect(preview.blockedReason).toBe("This review has already been published.");
  expect(existsSync(process.env.FIXTURE_BODY!)).toBe(false);
});

test("flow 521 AC5: a session Attempt Desktop published is refused by keryx review publish", async () => {
  const session = await sessionAttempt("session-review-2");
  const preview = await requestDeskPublication(project, key, { kind: "preview", id: session.id });
  const settings = { ...preview.settings, verdictOverride: "comment" as const, answers: { "fixture#F-002": "dismiss" as const } };
  const draft = await requestDeskPublication(project, key, { kind: "save", id: session.id, settings });
  const published = await requestDeskPublication(project, key, { kind: "submit", id: session.id, settings: draft.settings, digest: draft.digest }, confirmFixture);
  expect(published.publishedUrl).toBe("https://github.com/example/project/pull/7#pullrequestreview-23");
  expect(posted().body).toContain(`<!-- keryx-desktop-review ${session.id} -->`);
  const io = sessionPost();
  await expect(publishReview(session.pkg, { partial: true, post: io.post, confirm: async () => true, publication: { directory: session.directory, id: session.id } }))
    .rejects.toThrow(/already been published: .*pullrequestreview-23/);
  expect(io.posts).toEqual([]);
});

test("flow 521: registering again refreshes the session Attempt and keeps Desktop's files; a store package is never a session's", async () => {
  const first = await sessionAttempt("session-review-3");
  writeFileSync(path.join(first.directory, "publication-draft.json"), "{}");
  writeFileSync(path.join(first.pkg, "report.md"), "Updated session review.\n");
  const again = await registerSessionPackage({ cwd: project, packageDir: first.pkg, resolveKey: async () => key });
  expect(again).toEqual({ record: expect.objectContaining({ attemptId: first.id }) });
  expect(readFileSync(path.join(first.directory, "package", "report.md"), "utf8")).toBe("Updated session review.\n");
  expect(existsSync(path.join(first.directory, "publication-draft.json"))).toBe(true);
  expect(existsSync(path.join(first.directory, "package", "desk-attempt.json"))).toBe(false);
  // The Desktop attempt's own package lives in the store: it is not registered as a session review.
  expect(await registerSessionPackage({ cwd: project, packageDir: path.join(directory, "package"), resolveKey: async () => key }))
    .toEqual({ skipped: "the package belongs to a Desktop review attempt" });
});

/** A session package as `review start --target <pr>` writes it: the base recorded as a branch name. */
function symbolicSessionPackage(reviewId: string) {
  const pkg = path.join(project, ".metaproject", "reviews", reviewId);
  cpSync(path.join(directory, "package"), pkg, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(pkg, "manifest.json"), "utf8"));
  json(path.join(pkg, "manifest.json"), { ...manifest, reviewId, target: { ...manifest.target, base: "origin/main" } });
  return pkg;
}

test("flow 521 round 3: a package that recorded its base as a branch registers on the pull request's base commit", async () => {
  const pkg = symbolicSessionPackage("session-symbolic");
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, baseRefOid: revision.baseSha }) });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const store = new DeskRunStore();
  try {
    expect(store.byId(registered.record.attemptId)?.run).toMatchObject({ source: "session", baseSha: revision.baseSha, headSha: revision.headSha });
  } finally {
    store.close();
  }
  // Without a base commit from either side, the reason says so instead of a silent skip.
  expect(await registerSessionPackage({ cwd: project, packageDir: symbolicSessionPackage("session-unknown"), resolveKey: async () => key }))
    .toEqual({ skipped: "neither the package nor the pull request gives the full base commit it was reviewed against" });
});

test("flow 521 round 3 / AC10: an imported URL-only receipt blocks submit until a checked read confirms the event", async () => {
  const pkg = symbolicSessionPackage("session-early");
  const url = "https://github.com/example/project/pull/7#pullrequestreview-5";
  json(receiptFile(pkg), { url });
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, baseRefOid: revision.baseSha }) });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const { attemptId } = registered.record;
  const preview = () => requestDeskPublication(project, key, { kind: "preview", id: attemptId, settings: answeredComment, refresh: true });
  const store = new DeskRunStore();
  try {
    const receipt = receiptFile(store.directory(attemptId));
    const unconfirmed = await preview();
    const blockedReason = "Publication was recorded, but its details could not be confirmed.";
    expect(counter("review-reads")).toBe(1);
    expect(unconfirmed).toMatchObject({ canSubmit: false, blockedReason });
    expect(unconfirmed).not.toHaveProperty("publishedUrl");
    expect(store.history(key, attemptId).runs[0]).not.toHaveProperty("publishedVerdict");
    const submit = () => requestDeskPublication(project, key, {
      kind: "submit", id: attemptId, settings: unconfirmed.settings, digest: unconfirmed.digest,
    }, confirmFixture);
    await expect(submit()).rejects.toThrow(blockedReason);
    expect(counter("post-count")).toBe(0);

    const remote = { id: 5, user: { login: key.viewer }, state: "COMMENTED", html_url: url, submitted_at: T5_AT };
    json(path.join(root, "remote-review.json"), { ...remote, commit_id: movedHead });
    const wrongCommit = await preview();
    expect(wrongCommit).toMatchObject({ canSubmit: false, blockedReason });
    expect(wrongCommit).not.toHaveProperty("publishedUrl");
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({ url });

    json(path.join(root, "remote-review.json"), { ...remote, commit_id: revision.headSha });
    expect(await preview()).toMatchObject({ canSubmit: false, publishedUrl: url, publishedVerdict: "comment", blockedReason: "This review has already been published." });
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({ url, event: "COMMENT", at: T5_AT, commit: revision.headSha });
    expect(store.history(key, attemptId).runs[0]).toMatchObject({ publication: "published", publishedVerdict: "comment" });
    await expect(submit()).rejects.toThrow(/already been published|could not be confirmed/);
    expect(counter("post-count")).toBe(0);
  } finally { store.close(); }
});

test("flow 521 round 3: a decided session Attempt keeps its copy; layers and payloads are never copied", async () => {
  const pkg = symbolicSessionPackage("session-decided");
  mkdirSync(path.join(pkg, "layers"));
  writeFileSync(path.join(pkg, "layers", "big.json"), "{}");
  const resolveKey = async () => ({ ...key, baseRefOid: revision.baseSha });
  const first = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey });
  if (!("record" in first)) throw new Error(first.skipped);
  const attemptDir = (() => { const store = new DeskRunStore(); try { return store.directory(first.record.attemptId); } finally { store.close(); } })();
  expect(existsSync(path.join(attemptDir, "package", "layers"))).toBe(false);
  expect(existsSync(path.join(attemptDir, "package", "report.md"))).toBe(true);
  const store = new DeskRunStore();
  try {
    const attempt = store.byId(first.record.attemptId)!;
    attempt.run.decision = { action: "close", reason: "done", at: "2026-11-24T00:00:00Z" };
    store.save(attempt);
  } finally {
    store.close();
  }
  writeFileSync(path.join(pkg, "report.md"), "Rewritten after the decision.\n");
  expect(await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey })).toEqual({ record: first.record });
  expect(readFileSync(path.join(attemptDir, "package", "report.md"), "utf8")).not.toContain("Rewritten after the decision.");
});

test("a checkout the round keeps inside its package, and installed dependencies, are not copied into the Attempt", async () => {
  const pkg = symbolicSessionPackage("session-worktree");
  // The head worktree of a round, under whatever name the session gave it: a directory with a `.git` entry.
  const worktree = path.join(pkg, "head-worktree");
  mkdirSync(path.join(worktree, "src"), { recursive: true });
  writeFileSync(path.join(worktree, ".git"), "gitdir: /elsewhere/.git/worktrees/head-worktree\n");
  writeFileSync(path.join(worktree, "src", "a.ts"), "export const a = 1;\n");
  mkdirSync(path.join(pkg, "tools", "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(pkg, "tools", "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  mkdirSync(path.join(pkg, "research-evidence"), { recursive: true });
  writeFileSync(path.join(pkg, "research-evidence", "tests-head.txt"), "ok\n");
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, baseRefOid: revision.baseSha }) });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const copy = (() => { const store = new DeskRunStore(); try { return path.join(store.directory(registered.record.attemptId), "package"); } finally { store.close(); } })();
  expect(existsSync(path.join(copy, "head-worktree"))).toBe(false);
  expect(existsSync(path.join(copy, "tools", "node_modules"))).toBe(false);
  // The evidence beside them is still copied, and the session's own package keeps its worktree.
  expect(existsSync(path.join(copy, "report.md"))).toBe(true);
  expect(existsSync(path.join(copy, "research-evidence", "tests-head.txt"))).toBe(true);
  expect(existsSync(path.join(worktree, "src", "a.ts"))).toBe(true);
});

test("flow 521 round 3: a desk-attempt.json is trusted only with a UUID for the package's own pull request", async () => {
  const pkg = symbolicSessionPackage("session-record");
  const record = { attemptId: "0b0c1d2e-0000-4000-8000-000000000001", repositoryId: key.repositoryId, viewer: key.viewer, number: key.number };
  json(path.join(pkg, "desk-attempt.json"), record);
  expect(await readSessionAttempt(pkg)).toEqual(record);
  for (const bad of [{ ...record, attemptId: "../../escape" }, { ...record, attemptId: "x --> <!--" }, { ...record, number: 8 }]) {
    json(path.join(pkg, "desk-attempt.json"), bad);
    expect(await readSessionAttempt(pkg)).toBeUndefined();
  }
});

test("flow 521 round 4: re-registering after the pull request was retargeted keeps the base the round was registered on", async () => {
  const pkg = symbolicSessionPackage("session-retarget");
  const first = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, baseRefOid: revision.baseSha }) });
  if (!("record" in first)) throw new Error(first.skipped);
  const again = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => ({ ...key, baseRefOid: "e".repeat(40) }) });
  expect(again).toEqual({ record: first.record });
  const store = new DeskRunStore();
  try {
    expect(store.byId(first.record.attemptId)?.run.baseSha).toBe(revision.baseSha);
  } finally {
    store.close();
  }
});


const T5_AT = "2026-11-24T00:00:00.000Z";
const t5Clock = { now: () => new Date(T5_AT) };
const receiptFile = (dir: string) => path.join(dir, "publication-receipt.json");
function counter(kind: "post-count" | "review-reads") {
  const file = path.join(root, kind);
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
}

async function continuityFixture(label: string, number = key.number, recommendation: "approve" | "request-changes" = "request-changes") {
  const target = { ...key, number };
  const pr = { ...target, url: `https://github.com/${target.repo}/pull/${target.number}` };
  const url = `${pr.url}#pullrequestreview-23`;
  const pkg = path.join(project, ".metaproject", "reviews", `continuity-${label}`);
  mkdirSync(pkg, { recursive: true });
  json(path.join(pkg, "manifest.json"), { reviewId: `continuity-${label}`, status: "closed",
    target: { kind: "pr", ref: pr.url, base: revision.baseSha, head: revision.headSha }, artifacts: {}, coverage: [] });
  json(path.join(pkg, "findings.json"), recommendation === "approve" ? [] : [
    { id: "F-001", severity: "major", reviewer: "review-logic", problem: "Fixture finding." },
  ]);
  writeFileSync(path.join(pkg, "report.md"), recommendation === "approve" ? "Fixture review.\n" : "Fixture review.\nNot verified: 1\n");
  writeFileSync(path.join(pkg, "coverage.md"), "# Coverage\n");
  const opened = await openReviewRound(project, { pr, viewer: target.viewer, ...revision, sessionId: "fixture-session" }, t5Clock);
  const reviewId = opened.review.id;
  await updateReviewRound(project, reviewId, { package: pkg }, t5Clock);
  await updateReviewRound(project, reviewId, { state: "ready", verdict: recommendation }, t5Clock);
  const registered = await registerSessionPackage({ cwd: project, packageDir: pkg, resolveKey: async () => target, ...t5Clock });
  if (!("record" in registered)) throw new Error(registered.skipped);
  const attemptId = registered.record.attemptId;
  const store = new DeskRunStore();
  try {
    expect(store.byId(attemptId)?.run.state).toBe("completed");
    const attemptDirectory = store.directory(attemptId);
    const preview = () => requestDeskPublication(project, target, { kind: "preview", id: attemptId, refresh: true });
    const review = () => readReviewState(project, reviewId);
    const history = () => {
      const reopened = new DeskRunStore();
      try { return reopened.history(target, attemptId).runs[0]; }
      finally { reopened.close(); }
    };
    return { attemptId, attemptDirectory, pkg, pr, url, reviewId, target, preview, review, history };
  } finally { store.close(); }
}

type ContinuityFixture = Awaited<ReturnType<typeof continuityFixture>>;
function remoteReview(fixture: ContinuityFixture, state = "COMMENTED", fields: Record<string, unknown> = {}) {
  json(path.join(root, "remote-review.json"), { id: 23, user: { login: key.viewer }, state,
    commit_id: revision.headSha, html_url: fixture.url, submitted_at: T5_AT,
    body: `<!-- keryx-desktop-review ${fixture.attemptId} -->`, ...fields });
}

async function commentSubmit(fixture: ContinuityFixture) {
  const draft = await requestDeskPublication(project, fixture.target,
    { kind: "preview", id: fixture.attemptId, settings: answeredComment });
  expect(draft.canSubmit).toBe(true);
  const request = { kind: "submit" as const, id: fixture.attemptId, settings: draft.settings, digest: draft.digest };
  return (confirm = confirmFixture) => requestDeskPublication(project, fixture.target, request, confirm);
}

test("a preview completes during confirmation and a changed saved draft invalidates the submission", async () => {
  const fixture = await continuityFixture("confirmation-preview");
  const submit = await commentSubmit(fixture);
  await expect(submit(async () => {
    const preview = await fixture.preview();
    expect(preview.canSubmit).toBe(true);
    await requestDeskPublication(project, fixture.target, { kind: "save", id: fixture.attemptId,
      settings: { ...preview.settings, general: false } });
  })).rejects.toThrow(/stale:/);
  expect(counter("post-count")).toBe(0);
}, 15000);

test("a receipt or account change during confirmation refuses the POST", async () => {
  const fixture = await continuityFixture("confirmation-receipt");
  const submit = await commentSubmit(fixture);
  await expect(submit(async () => { json(receiptFile(fixture.pkg), {}); }))
    .rejects.toThrow(/unknown|uncertain/i);
  expect(counter("post-count")).toBe(0);
  rmSync(receiptFile(fixture.pkg));
  await expect(submit(async () => { setHead(revision.headSha, "another-viewer"); }))
    .rejects.toThrow(/account or repository changed/i);
  expect(counter("post-count")).toBe(0);
});

test("a removed linked session source gives a safe diagnostic", async () => {
  const fixture = await continuityFixture("missing-source");
  rmSync(fixture.pkg, { recursive: true });
  await expect(fixture.preview()).rejects.toThrow("access: The original session publication package could not be verified.");
  expect(counter("post-count")).toBe(0);
});

test("a linked preview reads the scoped source manifest only once and rechecks it on the next preview", async () => {
  const fixture = await continuityFixture("manifest-reads");
  const original = fsPromises.readFile;
  let reads = 0;
  const countedRead = ((...args: Parameters<typeof original>) => {
    if (args[0] === path.join(fixture.pkg, "manifest.json")) reads++;
    return original(...args);
  }) as typeof original;
  const read = spyOn(fsPromises, "readFile").mockImplementation(countedRead);
  try {
    expect((await fixture.preview()).canSubmit).toBe(true);
    // One scoped read and the strict binding reader's separate manifest check.
    expect(reads).toBe(2);
    const manifest = JSON.parse(readFileSync(path.join(fixture.pkg, "manifest.json"), "utf8"));
    json(path.join(fixture.pkg, "manifest.json"), { ...manifest, target: { ...manifest.target, head: movedHead } });
    await expect(fixture.preview()).rejects.toThrow(/access:/);
    expect(counter("post-count")).toBe(0);
  } finally { read.mockRestore(); }
});

test("a source binding changed during confirmation refuses the POST", async () => {
  const fixture = await continuityFixture("binding-confirmation");
  const submit = await commentSubmit(fixture);
  await expect(submit(async () => {
    json(path.join(fixture.pkg, "desk-attempt.json"), { attemptId: fixture.attemptId, repositoryId: "foreign", viewer: key.viewer, number: key.number });
  })).rejects.toThrow(/access:/);
  expect(counter("post-count")).toBe(0);
});

test("two confirmed submissions still produce at most one POST", async () => {
  const fixture = await continuityFixture("two-confirmations");
  const submit = await commentSubmit(fixture);
  const both = Promise.withResolvers<void>();
  let entered = 0;
  const confirm = async () => { if (++entered === 2) both.resolve(); await both.promise; };
  const results = await Promise.allSettled([submit(confirm), submit(confirm)]);
  expect(entered).toBe(2);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(counter("post-count")).toBe(1);
}, 15000);

const countedPost = (url: string) => async () => {
  appendFileSync(path.join(root, "post-count"), "x");
  return { ok: true, detail: "posted", url };
};

const publicationRows = (fixture: ContinuityFixture, verdict: ReviewPublication["verdict"]): ReviewPublication[] =>
  [{ round: 1, headSha: revision.headSha, verdict, url: fixture.url, at: T5_AT }];

test("a failed mirrored intent rolls back only the freshly created copy before POST", async () => {
  const fixture = await continuityFixture("intent-write-failure");
  const submit = await commentSubmit(fixture);
  const original = fsHelpers.writeFileAtomicIfAbsent;
  const write = spyOn(fsHelpers, "writeFileAtomicIfAbsent").mockImplementation(async (file, content) => {
    if (file === receiptFile(fixture.pkg)) {
      json(file, { posted: true });
      throw new Error("fixture mirror write failure");
    }
    return original(file, content);
  });
  try {
    await expect(submit()).rejects.toThrow("fixture mirror write failure");
    expect(counter("post-count")).toBe(0);
    expect(existsSync(receiptFile(fixture.attemptDirectory))).toBe(false);
    expect(JSON.parse(readFileSync(receiptFile(fixture.pkg), "utf8"))).toEqual({ posted: true });
  } finally { write.mockRestore(); }
});

test("a confirmed submission stays visible when local projection fails and can be repaired", async () => {
  const fixture = await continuityFixture("projection-failure");
  const submit = await commentSubmit(fixture);
  const original = fsHelpers.writeFileAtomic;
  const write = spyOn(fsHelpers, "writeFileAtomic").mockImplementation(async (file, content, options) => {
    if (file.endsWith("/review.json")) throw new Error("fixture projection failure");
    return original(file, content, options);
  });
  try {
    expect(await submit()).toMatchObject({ publishedUrl: fixture.url, publishedVerdict: "comment", canSubmit: false });
    remoteReview(fixture);
    expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, publishedVerdict: "comment", canSubmit: false });
    expect(counter("post-count")).toBe(1);
    expect((await fixture.review())?.publications).toEqual([]);
  } finally { write.mockRestore(); }
  expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, canSubmit: false });
  expect((await fixture.review())?.publications).toHaveLength(1);
  expect(counter("post-count")).toBe(1);
});

test.each([
  { label: "A", number: 7, recommendation: "approve", event: "APPROVE", verdict: "approve", remote: "APPROVED" },
  { label: "B", number: 8, recommendation: "request-changes", event: "COMMENT", verdict: "comment", remote: "COMMENTED" },
] as const)("T5 AC1: $label receipt survives a projection crash and two reopens", async scenario => {
  const fixture = await continuityFixture(scenario.label, scenario.number, scenario.recommendation);
  // Snapshot after the receipt write but before review.json. No simulated POST here.
  json(receiptFile(fixture.attemptDirectory), { url: fixture.url, event: scenario.event, at: T5_AT });
  remoteReview(fixture, scenario.remote);
  expect(await fixture.review()).toMatchObject({ state: "ready", publications: [] });
  const projections = [];
  for (let reopen = 0; reopen < 2; reopen++) {
    expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, canSubmit: false });
    expect(fixture.history()).toMatchObject({ publication: "published", publishedVerdict: scenario.verdict, headSha: revision.headSha });
    const review = await fixture.review();
    projections.push({ state: review?.state, publications: review?.publications, recommendation: review?.rounds[0]?.verdict });
  }
  expect(counter("post-count")).toBe(0);
  expect(projections).toEqual(Array.from({ length: 2 }, () => ({ state: "published",
    publications: publicationRows(fixture, scenario.verdict), recommendation: scenario.recommendation })));
});

test.each(["newer", "stale", "closed"] as const)("T5 AC1: receipt repair preserves %s state", async state => {
  const fixture = await continuityFixture(state);
  if (state === "newer") {
    await openReviewRound(project, { pr: fixture.pr, viewer: key.viewer,
      baseSha: revision.baseSha, headSha: movedHead, sessionId: "next-fixture-session" }, t5Clock);
    await updateReviewRound(project, fixture.reviewId, { state: "ready", verdict: "approve" }, t5Clock);
  } else {
    await markReview(project, fixture.reviewId, state, t5Clock);
  }
  const before = await fixture.review();
  json(receiptFile(fixture.attemptDirectory), { url: fixture.url, event: "COMMENT", at: T5_AT });
  remoteReview(fixture);
  await fixture.preview();
  expect(counter("post-count")).toBe(0);
  expect(await fixture.review()).toMatchObject({ state: before?.state, rounds: before?.rounds,
    publications: publicationRows(fixture, "comment") });
});


test("T5 AC2: Desktop double submit, session publisher and auto share one POST", async () => {
  const fixture = await continuityFixture("race", key.number, "approve");
  const store = new DeskRunStore();
  try {
    const attempt = store.byId(fixture.attemptId);
    if (!attempt || attempt.run.state !== "completed") throw new Error("Race needs a completed attempt");
    attempt.run.options = { mode: "auto", adaptive: false, autoPublish: true, modelPools: { strong: [], middle: [], light: [] } };
    store.save(attempt);
  } finally { store.close(); }
  json(path.join(fixture.attemptDirectory, DESK_TEMPLATE_SELECTION), reportTemplateFingerprint((await projectReviewOverlay(project)).overlay));
  const submit = await commentSubmit(fixture);
  const binding = await sessionPublication(fixture.pkg, undefined, () => {});
  expect(binding?.id).toBe(fixture.attemptId);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  process.env.FIXTURE_INTENT = receiptFile(fixture.attemptDirectory);
  const first = submit(async () => { entered.resolve(); await release.promise; });
  await Promise.race([entered.promise, first]);
  const cli = publishReview(fixture.pkg, { ...(binding && { publication: binding }), confirm: async () => true,
    readiness: { prLookup: async () => ({ exists: true, state: "OPEN", headSha: revision.headSha }) },
    post: countedPost(fixture.url) });
  const results = Promise.allSettled([first, submit(), cli, publishCompletedDeskReview(project, key, fixture.attemptId)]);
  // All three contenders have started while the first confirmation is still outstanding.
  const beforeRelease = counter("post-count");
  release.resolve();
  const settled = await results;
  expect(beforeRelease).toBe(0);
  expect(settled.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(counter("post-count")).toBe(1);
  const intentAtPost = path.join(root, "intent-at-post.json");
  if (existsSync(intentAtPost)) expect(JSON.parse(readFileSync(intentAtPost, "utf8"))).not.toHaveProperty("url");
  for (const duplicate of settled.filter(result => result.status === "rejected")) {
    if (duplicate.status === "rejected") expect(String(duplicate.reason)).toMatch(/already.*publish|could not be confirmed|stale:/i);
  }
});

test.each([
  { label: "intent before POST", bytes: "{}", inPackage: false },
  { label: "damaged receipt", bytes: "{", inPackage: false },
  { label: "intent only in the session package", bytes: "{}", inPackage: true },
])("T5 AC9: $label blocks retry after reopening", async scenario => {
  const fixture = await continuityFixture("incomplete");
  const submit = await commentSubmit(fixture);
  writeFileSync(receiptFile(scenario.inPackage ? fixture.pkg : fixture.attemptDirectory), scenario.bytes);
  const retry = await Promise.allSettled([submit()]);
  expect(counter("post-count")).toBe(0);
  expect(retry[0]?.status).toBe("rejected");
  const pending = await fixture.preview().catch((error: unknown) => error);
  expect(pending).not.toBeInstanceOf(Error);
  if (pending instanceof Error) return;
  if (!pending || typeof pending !== "object" || !("canSubmit" in pending) || !("blockedReason" in pending)) {
    throw new Error("Expected a publication state explaining the uncertain receipt");
  }
  expect(pending.canSubmit).toBe(false);
  expect(pending).not.toHaveProperty("publishedUrl");
  expect(pending).toHaveProperty("publicationUncertain", true);
  expect(pending.blockedReason).toMatch(/unknown|uncertain|could not be confirmed/i);
  expect((await fixture.review())?.publications).toEqual([]);
});

test("failed registration transaction does not publish a dangling binding", async () => {
  const pkg = path.join(project, ".metaproject", "reviews", "failed-registration");
  cpSync(path.join(directory, "package"), pkg, { recursive: true });
  const store = new DeskRunStore();
  const atomic = spyOn(store, "atomic").mockImplementation(() => { throw new Error("transaction failed"); });
  try {
    await expect(registerSessionPackage({ cwd: project, packageDir: pkg, store, resolveKey: async () => key }))
      .rejects.toThrow("transaction failed");
    expect(existsSync(path.join(pkg, "desk-attempt.json"))).toBe(false);
    atomic.mockRestore();
    const retry = await registerSessionPackage({ cwd: project, packageDir: pkg, store, resolveKey: async () => key });
    expect("record" in retry).toBe(true);
  } finally {
    atomic.mockRestore();
    store.close();
  }
});

test("post-merge intent recovers against its outbound commit", async () => {
  const fixture = await continuityFixture("merged-recovery");
  setPull({ state: "MERGED", headRefOid: movedHead });
  json(receiptFile(fixture.attemptDirectory), { commit: movedHead });
  remoteReview(fixture, "COMMENTED", { commit_id: movedHead });
  const state = await fixture.preview();
  expect(state.publishedUrl).toBe(fixture.url);
  expect(state.canSubmit).toBe(false);
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual(publicationRows(fixture, "comment"));
});

test("an imported complete receipt requires remote author and commit verification", async () => {
  const fixture = await continuityFixture("imported-provenance");
  json(receiptFile(fixture.pkg), { url: fixture.url, event: "APPROVE" });
  remoteReview(fixture, "APPROVED", { user: { login: "another-viewer" } });
  const state = await fixture.preview();
  expect(state.canSubmit).toBe(false);
  expect(state.publicationUncertain).toBe(true);
  expect(state.publishedUrl).toBeUndefined();
  expect(fixture.history()?.publication).not.toBe("published");
  expect(fixture.history()?.publishedVerdict).toBeUndefined();
  expect((await fixture.review())?.publications).toEqual([]);
  expect(counter("post-count")).toBe(0);
});

test("T7 AC9: conflicting receipt copies neither authorize a POST nor project a result", async () => {
  const fixture = await continuityFixture("conflicting-copies");
  const submit = await commentSubmit(fixture);
  json(receiptFile(fixture.attemptDirectory), { url: fixture.url, event: "COMMENT" });
  json(receiptFile(fixture.pkg), { url: fixture.url, event: "APPROVE" });
  const state = await fixture.preview();
  expect(state).toMatchObject({ canSubmit: false, blockedReason: expect.stringMatching(/unknown|uncertain/i) });
  expect(state).not.toHaveProperty("publishedUrl");
  expect(fixture.history()?.publication).not.toBe("published");
  expect(fixture.history()?.publishedVerdict).toBeUndefined();
  const board: import("./board-badges").BadgeSnapshot = { version: 1, repositoryId: key.repositoryId, viewer: key.viewer, cards: [{ number: key.number, ...revision }] };
  const store = new DeskRunStore();
  try { store.attachBadges(board); } finally { store.close(); }
  expect(board.cards[0]?.localReview?.published).toBeUndefined();
  await expect(submit()).rejects.toThrow(/unknown|uncertain/i);
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual([]);
});

test("T7 AC11: definite refusal invalidates the old preview and requires another confirmation", async () => {
  const fixture = await continuityFixture("refused");
  const submit = await commentSubmit(fixture);
  process.env.FIXTURE_POST_FAIL = "gh: Forbidden (HTTP 403)";
  await expect(submit()).rejects.toThrow(/^permission:/);
  expect(counter("post-count")).toBe(1);
  expect(existsSync(receiptFile(fixture.attemptDirectory))).toBe(false);
  expect(existsSync(receiptFile(fixture.pkg))).toBe(false);
  delete process.env.FIXTURE_POST_FAIL;
  await expect(submit()).rejects.toThrow(/^stale:/);
  const retry = await commentSubmit(fixture);
  await expect(retry(async () => { throw new Error("permission: refused by operator"); })).rejects.toThrow(/refused by operator/);
  expect(counter("post-count")).toBe(1);
  expect(await retry()).toMatchObject({ publishedUrl: fixture.url });
  expect(counter("post-count")).toBe(2);
  for (const dir of [fixture.pkg, fixture.attemptDirectory]) {
    expect(JSON.parse(readFileSync(receiptFile(dir), "utf8"))).toMatchObject({ url: fixture.url, event: "COMMENT" });
  }
});

test("T5 AC9: a lost POST response stays uncertain until checked reading proves acceptance", async () => {
  const fixture = await continuityFixture("timeout");
  const submit = await commentSubmit(fixture);
  process.env.FIXTURE_INTENT = receiptFile(fixture.attemptDirectory);
  process.env.FIXTURE_POST_FAIL = "fixture: timeout awaiting response";
  await expect(submit()).rejects.toThrow(/could not be confirmed|unknown|uncertain/i);
  expect(counter("post-count")).toBe(1);
  expect(JSON.parse(readFileSync(path.join(root, "intent-at-post.json"), "utf8"))).not.toHaveProperty("url");
  expect(await fixture.preview()).toMatchObject({ canSubmit: false, blockedReason: expect.stringMatching(/unknown|uncertain/i) });
  await expect(submit()).rejects.toThrow(/unknown|uncertain|could not be confirmed/i);
  expect((await fixture.review())?.publications).toEqual([]);
  remoteReview(fixture);
  expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, canSubmit: false });
  expect(counter("review-reads")).toBeGreaterThan(0);
  expect(counter("post-count")).toBe(1);
  expect((await fixture.review())?.publications).toEqual(publicationRows(fixture, "comment"));
});

test.each(["url", "posted"] as const)("T5 AC10: legacy %s without evidence does not borrow a draft verdict", async legacy => {
  const fixture = await continuityFixture("legacy");
  json(path.join(fixture.attemptDirectory, "publication-draft.json"), { settings: { ...answeredComment, verdict: "changes", verdictOverride: "changes" }, savedAt: T5_AT });
  json(receiptFile(fixture.attemptDirectory), legacy === "url" ? { url: fixture.url } : { posted: true });
  const preview = await fixture.preview();
  expect(preview.canSubmit).toBe(false);
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual([]);
  expect(fixture.history()?.publishedVerdict).toBeUndefined();
  expect(preview.blockedReason).toMatch(/details.*(unconfirmed|not confirmed|could not be confirmed)/i);
});

test.each([
  { label: "foreign author", fields: { user: { login: "fixture-other-viewer" } } },
  { label: "foreign commit", fields: { commit_id: movedHead } },
  { label: "unrelated marker", fields: { body: "Unrelated fixture review." } },
])("T5 AC10: marker reconciliation refuses a $label", async ({ fields }) => {
  const fixture = await continuityFixture("foreign-review");
  json(receiptFile(fixture.attemptDirectory), {});
  remoteReview(fixture, "COMMENTED", fields);
  const preview = await fixture.preview();
  expect(counter("review-reads")).toBeGreaterThan(0);
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual([]);
  expect(preview.canSubmit).toBe(false);
  expect(preview.publishedUrl).toBeUndefined();
});

test.each([
  "https://example.invalid/example/project/pull/7#pullrequestreview-23",
  "https://github.com/example/other/pull/7#pullrequestreview-23",
  "https://github.com/example/project/pull/8#pullrequestreview-23",
  "https://github.com/example/project/pull/7#pullrequestreview-invalid",
])("T5 AC10: rejects an unbound receipt URL (%s)", async url => {
  const fixture = await continuityFixture("bad-url");
  json(receiptFile(fixture.attemptDirectory), { url, event: "COMMENT", at: T5_AT });
  const preview = await fixture.preview().catch((error: unknown) => error);
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual([]);
  if (preview instanceof Error) expect(preview.message).toMatch(/access|configuration|identity|receipt/i);
  else {
    expect(preview).toMatchObject({ canSubmit: false });
    expect(preview).not.toHaveProperty("publishedUrl");
  }
});

test("T5 AC10: a foreign attempt ID cannot authorize or receive a session POST", async () => {
  const source = await continuityFixture("source");
  const other = await continuityFixture("other", 8);
  json(path.join(source.pkg, "desk-attempt.json"), { attemptId: other.attemptId, repositoryId: key.repositoryId,
    viewer: key.viewer, number: key.number });
  const before = await other.review();
  const attempt = async () => {
    const binding = await sessionPublication(source.pkg, undefined, () => {});
    return publishReview(source.pkg, { partial: true, ...(binding && { publication: binding }), confirm: async () => true,
      post: countedPost(source.url) });
  };
  const result = await Promise.allSettled([attempt()]);
  expect(await other.review()).toEqual(before);
  expect({ posts: counter("post-count"), foreignReceipt: existsSync(receiptFile(other.attemptDirectory)), status: result[0]?.status })
    .toEqual({ posts: 0, foreignReceipt: false, status: "rejected" });
});


test("T5 AC10: legacy URL is promoted only with a checked review event", async () => {
  const fixture = await continuityFixture("legacy-confirmed");
  json(receiptFile(fixture.attemptDirectory), { url: fixture.url });
  remoteReview(fixture);
  expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, canSubmit: false });
  expect(counter("post-count")).toBe(0);
  expect(counter("review-reads")).toBeGreaterThan(0);
  expect((await fixture.review())?.publications).toEqual(publicationRows(fixture, "comment"));
});

test("a legacy PR-only receipt is reconciled by the verified marker without reposting", async () => {
  const fixture = await continuityFixture("legacy-pr-url");
  json(receiptFile(fixture.attemptDirectory), { url: fixture.pr.url });
  remoteReview(fixture);
  expect(await fixture.preview()).toMatchObject({ publishedUrl: fixture.url, canSubmit: false });
  expect(counter("post-count")).toBe(0);
  expect((await fixture.review())?.publications).toEqual(publicationRows(fixture, "comment"));
});

test("a legacy PR-only receipt stays uncertain without a matching marker", async () => {
  const fixture = await continuityFixture("legacy-pr-no-marker");
  json(receiptFile(fixture.attemptDirectory), { url: fixture.pr.url });
  remoteReview(fixture, "COMMENTED", { body: "Unrelated fixture review." });
  const state = await fixture.preview();
  expect(state).toMatchObject({ canSubmit: false, publicationUncertain: true });
  expect(state.publishedUrl).toBeUndefined();
  expect((await fixture.review())?.publications).toEqual([]);
  expect(counter("post-count")).toBe(0);
});

test("a verified publication with a legacy local record requests an upgrade without duplicating it", async () => {
  const fixture = await continuityFixture("legacy-row");
  await recordPublication(project, fixture.reviewId, { verdict: "comment" }, t5Clock);
  const before = await fixture.review();
  json(receiptFile(fixture.attemptDirectory), { url: fixture.url, event: "COMMENT" });
  remoteReview(fixture);
  const state = await fixture.preview();
  expect(state).toMatchObject({ publishedUrl: fixture.url, canSubmit: false, blockedReason: expect.stringMatching(/upgrade/i) });
  expect((await fixture.review())?.publications).toEqual(before?.publications);
  expect(counter("post-count")).toBe(0);
});

test.each([
  { label: "viewer", change: { viewer: "fixture-other-viewer" } },
  { label: "repository ID", change: { repositoryId: "fixture-other-repo-id" } },
  { label: "repository name", change: { repo: "example/other" } },
  { label: "PR number", change: { number: 8 } },
])("T5 AC10: a mismatched $label cannot submit to the bound attempt", async ({ change }) => {
  const fixture = await continuityFixture("foreign-key");
  const draft = await fixture.preview();
  expect(draft.canSubmit).toBe(true);
  const before = await fixture.review();
  await expect(requestDeskPublication(project, { ...fixture.target, ...change }, {
    kind: "submit", id: fixture.attemptId, settings: draft.settings, digest: draft.digest,
  }, confirmFixture)).rejects.toThrow(/access|identity|target/i);
  expect(counter("post-count")).toBe(0);
  expect(existsSync(receiptFile(fixture.attemptDirectory))).toBe(false);
  expect(await fixture.review()).toEqual(before);
});


test.each(["base", "head"] as const)("T5 AC10: a mismatched package %s cannot submit or change the bound review", async field => {
  const fixture = await continuityFixture("foreign-revision");
  const submit = await commentSubmit(fixture);
  const before = await fixture.review();
  const manifest = path.join(fixture.attemptDirectory, "package", "manifest.json");
  json(manifest, { reviewId: "continuity-foreign-revision", status: "closed", artifacts: {}, coverage: [],
    target: { kind: "pr", ref: fixture.pr.url, base: revision.baseSha, head: revision.headSha, [field]: movedHead } });
  await expect(submit()).rejects.toThrow(/matching local package|identity|revision/i);
  expect(counter("post-count")).toBe(0);
  expect(existsSync(receiptFile(fixture.attemptDirectory))).toBe(false);
  expect(await fixture.review()).toEqual(before);
});
