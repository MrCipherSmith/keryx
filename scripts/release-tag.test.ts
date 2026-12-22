import { describe, expect, test } from "bun:test";
import { changelogSection, checkLiveCheck, CI_JOB, DEFAULT_REPO, parseArgs, releaseTag, type ReleaseTagDeps } from "./release-tag";

const SHA = "a".repeat(40);

function changelogWith(liveCheck: string | null, version = "0.6.10"): string {
  return [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    `## [${version}] - 2026-12-21`,
    "",
    "### Added",
    "",
    "- something",
    ...(liveCheck === null ? [] : ["", "### Live check", "", liveCheck]),
    "",
    "## [0.6.9] - 2026-12-19",
    "",
    "### Live check",
    "",
    "- Run by: someone",
    "- Build: 0.6.9",
    "- Result: pass",
    "",
  ].join("\n");
}

const PASSED = "- Run by: Aleksandr\n- Build: v0.6.10 (abc123), Keryx Desktop 0.4.9\n- Result: pass";

interface Setup {
  head?: string;
  versions?: Record<string, string>;
  runs?: unknown[];
  job?: { status: string; conclusion: string | null } | null;
  existingTag?: string;
  remoteTag?: boolean;
  changelog?: string;
}

function fake(s: Setup = {}) {
  const calls: string[][] = [];
  const versions = s.versions ?? {
    "package.json": "0.6.10",
    "apps/desktop/package.json": "0.4.9",
    "apps/desktop/src-tauri/tauri.conf.json": "0.4.9",
  };
  const deps: ReleaseTagDeps = {
    git(args) {
      calls.push(args);
      const [cmd] = args;
      if (cmd === "rev-parse") return args[1] === "HEAD" ? (s.head ?? SHA) : SHA;
      if (cmd === "show") {
        const path = args[1]!.split(":")[1]!;
        if (path === "CHANGELOG.md") return s.changelog ?? changelogWith(PASSED);
        return versions[path] ? JSON.stringify({ version: versions[path] }) : "{}";
      }
      if (cmd === "tag" && args[1] === "--list") return s.existingTag === args[2] ? args[2]! : "";
      if (cmd === "ls-remote") return s.remoteTag ? `${SHA}\trefs/tags/x` : "";
      return "";
    },
    ghApi(path) {
      if (path.includes("/workflows/ci.yml/runs")) {
        return { workflow_runs: s.runs ?? [{ id: 7, html_url: "https://gh/run/7", status: "completed", conclusion: "success" }] };
      }
      const job = s.job === undefined ? { status: "completed", conclusion: "success" } : s.job;
      return { jobs: job ? [{ name: CI_JOB, ...job }] : [{ name: "other", status: "completed", conclusion: "success" }] };
    },
  };
  return { deps, calls };
}

const base = { push: false, repo: DEFAULT_REPO };

describe("release-tag", () => {
  test("green main CI creates the annotated tag and does not push by default", () => {
    const { deps, calls } = fake();
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(true);
    expect(calls).toContainEqual(["tag", "-a", "v0.6.10", "-m", "Release v0.6.10", SHA]);
    expect(calls.some((c) => c[0] === "push")).toBe(false);
    expect(r.message).toContain("git push origin v0.6.10");
  });

  test("--desktop adds the desktop tag and --push pushes both", () => {
    const { deps, calls } = fake();
    const r = releaseTag({ ...base, version: "0.6.10", desktop: "0.4.9", push: true }, deps);
    expect(r.ok && r.tags).toEqual(["v0.6.10", "desktop-v0.4.9"]);
    expect(calls).toContainEqual(["push", "origin", "v0.6.10", "desktop-v0.4.9"]);
  });

  test("a failed job refuses and names the run", () => {
    const { deps, calls } = fake({ job: { status: "completed", conclusion: "failure" } });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("failure");
    expect(r.message).toContain("https://gh/run/7");
    expect(calls.some((c) => c[0] === "tag" && c[1] === "-a")).toBe(false);
  });

  test("a pending job refuses", () => {
    const { deps } = fake({ job: { status: "in_progress", conclusion: null } });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("still in_progress");
  });

  test("a missing run refuses", () => {
    const { deps } = fake({ runs: [] });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("No ci.yml run on main");
  });

  test("a run without the typecheck-and-tests job refuses", () => {
    const { deps } = fake({ job: null });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain(`no ${CI_JOB} job`);
  });

  test("a package.json version mismatch refuses before any CI lookup", () => {
    const { deps } = fake({ versions: { "package.json": "0.6.9" } });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("package.json");
    expect(r.message).toContain("0.6.9");
  });

  test("a desktop version mismatch refuses", () => {
    const { deps } = fake({ versions: { "package.json": "0.6.10", "apps/desktop/package.json": "0.4.8" } });
    const r = releaseTag({ ...base, version: "0.6.10", desktop: "0.4.9" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("apps/desktop/package.json");
  });

  test("HEAD that is not origin/main refuses", () => {
    const { deps } = fake({ head: "b".repeat(40) });
    expect(releaseTag({ ...base, version: "0.6.10" }, deps).ok).toBe(false);
  });

  test("an existing tag refuses, locally and on origin", () => {
    expect(releaseTag({ ...base, version: "0.6.10" }, fake({ existingTag: "v0.6.10" }).deps).ok).toBe(false);
    const remote = releaseTag({ ...base, version: "0.6.10" }, fake({ remoteTag: true }).deps);
    expect(remote.ok).toBe(false);
    expect(remote.message).toContain("cannot be reused");
  });

  test("the newest of several runs decides", () => {
    const { deps } = fake({
      runs: [
        { id: 1, html_url: "old", status: "completed", conclusion: "failure", created_at: "2026-01-01T00:00:00Z" },
        { id: 2, html_url: "new", status: "completed", conclusion: "success", created_at: "2026-01-02T00:00:00Z" },
      ],
    });
    expect(releaseTag({ ...base, version: "0.6.10" }, deps).ok).toBe(true);
  });

  test("bad input refuses", () => {
    expect(releaseTag({ ...base }, fake().deps).ok).toBe(false);
    expect(releaseTag({ ...base, version: "v0.6" }, fake().deps).ok).toBe(false);
  });

  test("a CLI version without a recorded live check refuses before any CI lookup", () => {
    const { deps, calls } = fake({ changelog: changelogWith(null) });
    const r = releaseTag({ ...base, version: "0.6.10" }, deps);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('no "### Live check" block');
    expect(r.message).toContain("docs/release/assistant-live-check.md");
    expect(calls.some((c) => c[0] === "tag" && c[1] === "-a")).toBe(false);
  });

  test("a desktop-only release does not need the CLI live check", () => {
    const { deps } = fake({ changelog: changelogWith(null) });
    expect(releaseTag({ ...base, desktop: "0.4.9" }, deps).ok).toBe(true);
  });

  test("checkLiveCheck: placeholders, a failure and a reasonless skip refuse; pass and a reasoned skip pass", () => {
    expect(checkLiveCheck(changelogWith(PASSED), "0.6.10")).toBeUndefined();
    expect(checkLiveCheck(changelogWith("- Run by: Aleksandr\n- Build: v0.6.10\n- Result: skipped: no Telegram group reachable from the release machine"), "0.6.10")).toBeUndefined();
    expect(checkLiveCheck(changelogWith("- Run by: <name>\n- Build: <version>\n- Result: <pass | fail: … | skipped: …>"), "0.6.10")).toContain("has no Run by, Build, Result");
    expect(checkLiveCheck(changelogWith("- Run by: Aleksandr\n- Build: v0.6.10\n- Result: fail: step 3, the card kept its buttons"), "0.6.10")).toContain("failed");
    expect(checkLiveCheck(changelogWith("- Run by: Aleksandr\n- Build: v0.6.10\n- Result: skipped"), "0.6.10")).toContain("without a reason");
    expect(checkLiveCheck(changelogWith("- Run by: Aleksandr\n- Build: v0.6.10\n- Result: looks fine"), "0.6.10")).toContain("must start with");
    expect(checkLiveCheck(changelogWith(PASSED, "0.6.11"), "0.6.10")).toContain("no section for [0.6.10]");
  });

  test("changelogSection stops at the next version and ignores a later version's live check", () => {
    const section = changelogSection(changelogWith(null), "0.6.10");
    expect(section).toContain("- something");
    expect(section).not.toContain("Live check");
  });

  test("parseArgs reads version, --desktop, --push and --sha", () => {
    expect(parseArgs(["0.6.10", "--desktop", "0.4.9", "--push", "--sha", "abc"])).toEqual({
      version: "0.6.10",
      desktop: "0.4.9",
      push: true,
      sha: "abc",
      repo: DEFAULT_REPO,
    });
  });
});
