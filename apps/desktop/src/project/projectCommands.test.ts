import { expect, test } from "bun:test";
import { buildEnrichArgs, commandLine, DEFAULT_ENRICH, previewGroupsArgs, PROJECT_COMMANDS, reviewDoctorArgs, type EnrichSettings, type ProjectCommand } from "./projectCommands";

const s = (over: Partial<EnrichSettings> = {}): EnrichSettings => ({ ...DEFAULT_ENRICH, ...over });

test("the default settings run waves of 10-20 related pages, provider and model from auth.json", () => {
  expect(buildEnrichArgs(DEFAULT_ENRICH)).toEqual({
    ok: true,
    args: ["wiki", "enrich", "--all", "--group", "related", "--group-size", "10-20", "--concurrency", "4"],
  });
});

test("one job runs the whole batch in one worker, with no grouping flags", () => {
  expect(buildEnrichArgs(s({ mode: "one", concurrency: 12, groupMin: 3 }))).toEqual({ ok: true, args: ["wiki", "enrich", "--all"] });
});

test("force, provider and model are passed through", () => {
  const r = buildEnrichArgs(s({ scope: "force", provider: "anthropic", model: "claude-haiku-5-5", groupMin: 5, groupMax: 8, concurrency: 16 }));
  expect(r).toEqual({
    ok: true,
    args: [
      "wiki", "enrich", "--all", "--force",
      "--group", "related", "--group-size", "5-8", "--concurrency", "16",
      "--provider", "anthropic", "--model", "claude-haiku-5-5",
    ],
  });
});

test("blank provider and model are left to the CLI", () => {
  const r = buildEnrichArgs(s({ mode: "one", provider: "  ", model: "" }));
  expect(r).toEqual({ ok: true, args: ["wiki", "enrich", "--all"] });
});

test("ollama-style model names with a colon or slash are accepted", () => {
  const r = buildEnrichArgs(s({ mode: "one", provider: "ollama", model: "qwen3:8b" }));
  expect(r.ok && r.args.slice(-4)).toEqual(["--provider", "ollama", "--model", "qwen3:8b"]);
  expect(buildEnrichArgs(s({ mode: "one", model: "org/model-v1" })).ok).toBe(true);
});

test("invalid settings are refused with a reason", () => {
  const bad: Array<[Partial<EnrichSettings>, RegExp]> = [
    [{ workers: "external" }, /External agents/],
    [{ groupMin: 21, groupMax: 20 }, /smallest group/],
    [{ groupMin: 0 }, /1 or more/],
    [{ groupMax: 2.5 }, /whole numbers/],
    [{ concurrency: 17 }, /At most 16/],
    [{ concurrency: 0 }, /1 or more/],
    [{ provider: "--force" }, /provider/],
    [{ model: "a b" }, /model/],
    [{ model: "x;rm -rf ~" }, /model/],
  ];
  for (const [over, why] of bad) {
    const r = buildEnrichArgs(s(over));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(why);
  }
});

test("group sizes and concurrency do not matter in one-job mode", () => {
  expect(buildEnrichArgs(s({ mode: "one", groupMin: 50, groupMax: 2, concurrency: 99 })).ok).toBe(true);
});

test("the groups preview lists the same selection and runs nothing", () => {
  expect(previewGroupsArgs(s({ mode: "one", scope: "force", groupMin: 4, groupMax: 6 }))).toEqual({
    ok: true,
    args: ["wiki", "enrich", "--list", "--force", "--group", "related", "--group-size", "4-6"],
  });
  expect(previewGroupsArgs(s({ groupMin: 9, groupMax: 3 })).ok).toBe(false);
});

test("commandLine shows the argv as a shell would read it", () => {
  expect(commandLine(["wiki", "enrich", "--all", "--group-size", "10-20"])).toBe("keryx wiki enrich --all --group-size 10-20");
  expect(commandLine(["a b", "it's"])).toBe(`keryx 'a b' 'it'\\''s'`);
});

// The entries the menu had before the Check group and the Setup section: they stay exactly as they were.
const EXISTING: ProjectCommand[] = [
  { id: "init", group: "Project", label: "Init", description: "Set up Keryx in this project", args: ["init"] },
  { id: "update", group: "Project", label: "Update", description: "Refresh the managed Keryx files", args: ["update"] },
  { id: "wiki-status", group: "Wiki", label: "Wiki status", description: "Pages, drafts and what needs work", args: ["wiki", "status"] },
  { id: "wiki-collect", group: "Wiki", label: "Wiki collect", description: "Draft pages from graph, health and test data", args: ["wiki", "collect"] },
  { id: "wiki-index", group: "Wiki", label: "Wiki index", description: "Rebuild the wiki index", args: ["wiki", "index"] },
  { id: "wiki-validate", group: "Wiki", label: "Wiki validate", description: "Metadata, links and index checks", args: ["wiki", "validate"] },
  { id: "wiki-freshness", group: "Wiki", label: "Wiki freshness", description: "Pages the code has moved under", args: ["wiki", "freshness"] },
  { id: "wiki-refresh", group: "Wiki", label: "Wiki refresh", description: "Regenerate Reference blocks from the graph", args: ["wiki", "refresh"] },
];

/** One group's entries in menu order, without the free-text description. */
const inGroup = (group: string) =>
  PROJECT_COMMANDS.filter((c) => c.group === group).map((c) => ({ id: c.id, label: c.label, args: [...c.args] }));

test("AC8: the menu commands fall in the Project, Check and Wiki groups, each with a unique id", () => {
  const ids = PROJECT_COMMANDS.map((c) => c.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...new Set(PROJECT_COMMANDS.map((c) => c.group))].sort()).toEqual(["Check", "Project", "Wiki"]);
  for (const c of PROJECT_COMMANDS) expect(c.description.trim().length).toBeGreaterThan(0);
  // Enrich has its own dialog, not a bare menu entry.
  expect(PROJECT_COMMANDS.some((c) => c.args.includes("enrich"))).toBe(false);
});

test("AC8: Project adds Graph build (gdgraph build) and Sync (sync --apply) after Init and Update", () => {
  expect(inGroup("Project")).toEqual([
    { id: "init", label: "Init", args: ["init"] },
    { id: "update", label: "Update", args: ["update"] },
    { id: "graph-build", label: "Graph build", args: ["gdgraph", "build"] },
    { id: "sync", label: "Sync", args: ["sync", "--apply"] },
  ]);
});

test("AC8: the Check group holds Status, Doctor, Standard doctor and Review doctor", () => {
  expect(inGroup("Check")).toEqual([
    { id: "status", label: "Status", args: ["status"] },
    { id: "doctor", label: "Doctor", args: ["doctor"] },
    { id: "standard-doctor", label: "Standard doctor", args: ["standard", "doctor"] },
    { id: "review-doctor", label: "Review doctor", args: ["review", "doctor", "--exit-zero"] },
  ]);
});

test("Diagnose runs the review doctor for that pull request's URL", () => {
  expect(reviewDoctorArgs("Org/Repo", 9409)).toEqual(["review", "doctor", "--pr", "https://github.com/Org/Repo/pull/9409", "--exit-zero"]);
  expect(commandLine(reviewDoctorArgs("Org/Repo", 9409))).toBe("keryx review doctor --pr https://github.com/Org/Repo/pull/9409 --exit-zero");
});

test("AC8: Init, Update and the six Wiki entries are unchanged", () => {
  for (const want of EXISTING) expect(PROJECT_COMMANDS.find((c) => c.id === want.id)).toEqual(want);
  expect(inGroup("Wiki").map((c) => c.id)).toEqual(["wiki-status", "wiki-collect", "wiki-index", "wiki-validate", "wiki-freshness", "wiki-refresh"]);
});
