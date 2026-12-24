import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import { CONTRACTS, contractPath } from "./contracts";
import {
  bundledRulesSourcePath,
  checkInstallDestination,
  checkInstallFile,
  installBundledRules,
  installGdskills,
} from "./install";
import {
  migrateMovedRuleOverrides,
  movedRuleNotice,
  movedRuleOverrideMessage,
  normalizeRetiredRuleContent,
  removeStaleRuntimeBuilds,
  removeUnmodifiedRetiredRules,
  retiredRuleWarning,
  staleRuntimeBuildMessage,
  staleRuntimeBuildSeverity,
} from "./guarded-fs-ops";
import { MOVED_RULES, type MovedRuleEntry, movedToPackId, RETIRED_RULE_SIZE_CAP_BYTES, RETIRED_RULES } from "./retired-rules";
import { isKeryxRuleLayer, type KeryxRuleLayer } from "./rule-references";
import { bundledPackRulesPath, bundledStacksSourcePath, stackPackInstallCommand } from "./stack-rules-install";
import { resolveProjectContext } from "./context-resolver";

test("installs real bundled gdskills, contracts, shared assets, and rules", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdskills-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(result.installedSkills).toBeGreaterThan(20);

    const jobOrchestrator = await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "job-orchestrator", "SKILL.md"),
      "utf8",
    );
    expect(jobOrchestrator).toContain("Dynamic orchestrator");
    expect(await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "job-orchestrator", "input-contract.schema.json"),
      "utf8",
    )).toContain("\"$schema\"");

    const reviewOrchestrator = await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "review", "review-orchestrator", "review-context.schema.json"),
      "utf8",
    );
    expect(reviewOrchestrator).toContain("\"$schema\"");

    const flowOrchestrator = await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md"),
      "utf8",
    );
    expect(flowOrchestrator).toContain("Task Manager-aware implementation orchestrator");
    expect(flowOrchestrator).toContain("How should this flow end?");
    expect(flowOrchestrator).toContain("Verified handoff without PR");
    expect(await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "flow-orchestrator", "input-contract.schema.json"),
      "utf8",
    )).toContain("FlowOrchestratorInput");

    const generatedMetaprojectSkill = await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "core", "entity-skill-creator", "SKILL.md"),
      "utf8",
    );
    expect(generatedMetaprojectSkill).toContain("Agent Command Contract");

    expect(await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "shared", "git-merge-base.md"),
      "utf8",
    )).toContain("merge-base");
    expect(await readFile(
      path.join(metaprojectRoot, "rules", "process", "git-rules.mdc"),
      "utf8",
    )).toContain("Git");
    expect(existsSync(path.join(metaprojectRoot, "rules", "core", "git-rules.mdc"))).toBe(false);
    await access(path.join(metaprojectRoot, "jobs"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// --- flow 257: stale per-runtime builds in an existing install ---------------
//
// install copies each bundled skill directory over the installed one and never
// deleted anything, so a project installed before the byte-identical
// SKILL.<runtime>.md copies were dropped keeps them — and a runtime export
// prefers an existing SKILL.<runtime>.md over SKILL.md.

const INSTALLED_JOB_ORCHESTRATOR = ["skills", "gdskills", "orchestration", "job-orchestrator"];

test("a per-runtime build the bundle no longer ships is removed from an existing install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillDir = path.join(metaprojectRoot, ...INSTALLED_JOB_ORCHESTRATOR);
    const bundledDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "bundled", "skills", "orchestration", "job-orchestrator");
    // Precondition: the bundle ships SKILL.md alone for this skill.
    expect(existsSync(path.join(bundledDir, "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(bundledDir, "SKILL.codex.md"))).toBe(false);

    // What a pre-257 install left behind, plus files that must survive.
    for (const stale of ["SKILL.codex.md", "SKILL.cursor.md", "SKILL.zed.md", "SKILL.opencode.md"]) {
      await writeFile(path.join(skillDir, stale), "# stale build from an older keryx\n", "utf8");
    }
    await writeFile(path.join(skillDir, "SKILL.detail.md"), "stale companion, replaced by the bundled one\n", "utf8");
    await writeFile(path.join(skillDir, "SKILL.claude.md"), "not a harness build name\n", "utf8");
    await writeFile(path.join(skillDir, "notes.md"), "unrelated file\n", "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    for (const stale of ["SKILL.codex.md", "SKILL.cursor.md", "SKILL.zed.md", "SKILL.opencode.md"]) {
      expect(existsSync(path.join(skillDir, stale))).toBe(false);
    }
    // Only runtime-build names are touched.
    // job-orchestrator ships a SKILL.detail.md, so install refreshes it from the
    // bundle; what matters is that the build sweep did not remove it.
    expect(await readFile(path.join(skillDir, "SKILL.detail.md"), "utf8"))
      .toBe(await readFile(path.join(bundledDir, "SKILL.detail.md"), "utf8"));
    expect(await readFile(path.join(skillDir, "SKILL.claude.md"), "utf8")).toBe("not a harness build name\n");
    expect(await readFile(path.join(skillDir, "notes.md"), "utf8")).toBe("unrelated file\n");
    expect(await readFile(path.join(skillDir, "SKILL.md"), "utf8"))
      .toBe(await readFile(path.join(bundledDir, "SKILL.md"), "utf8"));
    // Nothing is content-gated here, so a removal must never be silent: the
    // operator gets one notice per file that left their tree, and no others.
    const removals = result.notices.filter((notice) => notice.includes("was removed"));
    expect(removals.sort()).toEqual([
      "SKILL.codex.md",
      "SKILL.cursor.md",
      "SKILL.opencode.md",
      "SKILL.zed.md",
    ].map((stale) => `.metaproject/skills/gdskills/orchestration/job-orchestrator/${stale} was removed: a per-runtime build keryx no longer ships (that runtime now reads SKILL.md), which every later runtime export would otherwise have kept preferring over the current SKILL.md`));
    expect(result.warnings.filter((warning) => warning.includes("kept because"))).toEqual([]);
    // A clean sweep asks nothing of the operator; the one warning is for the
    // hand-written companion above, which the install saved before replacing.
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toStartWith("skills/gdskills/orchestration/job-orchestrator: SKILL.detail.md differed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a per-runtime build the bundle still ships is kept by the sweep, one it does not is removed", async () => {
  // No shipped skill has a per-runtime build any more (flow 488 removed the
  // last ones), so rule 3 of `removeStaleRuntimeBuilds` — a still-shipped name
  // is left alone — is exercised against a synthetic bundle written to a temp
  // directory and handed to the sweep through its `bundledSkillSource` seam.
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const skillsRoot = path.join(root, ".metaproject", "skills", "gdskills");
    const skillDir = path.join(skillsRoot, "orchestration", "job-orchestrator");
    const bundledDir = path.join(root, "bundle", "orchestration", "job-orchestrator");
    await mkdir(skillDir, { recursive: true });
    await mkdir(bundledDir, { recursive: true });
    for (const shipped of ["SKILL.md", "SKILL.codex.md", "SKILL.cursor.md"]) {
      await writeFile(path.join(bundledDir, shipped), `# bundled ${shipped}\n`, "utf8");
    }
    for (const installed of ["SKILL.md", "SKILL.codex.md", "SKILL.cursor.md", "SKILL.zed.md"]) {
      await writeFile(path.join(skillDir, installed), `# installed ${installed}\n`, "utf8");
    }

    const outcomes = await removeStaleRuntimeBuilds(skillsRoot, {
      unlink: (target) => rm(target),
      bundledSkillSource: (category, name) => path.join(root, "bundle", category, name),
    });

    // Not shipped for this skill: removed, and reported.
    expect(outcomes).toEqual([{ path: path.join(skillDir, "SKILL.zed.md"), action: "removed" }]);
    expect(existsSync(path.join(skillDir, "SKILL.zed.md"))).toBe(false);
    // Shipped: left alone by the sweep (the copy that precedes it refreshes them).
    for (const kept of ["SKILL.md", "SKILL.codex.md", "SKILL.cursor.md"]) {
      expect(await readFile(path.join(skillDir, kept), "utf8")).toBe(`# installed ${kept}\n`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a project-skill's SKILL.codex.md is never touched by install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    // A project-skill that happens to share a bundled skill's name and category
    // path shape — install must still leave it alone.
    const projectSkillDir = path.join(metaprojectRoot, "project-skills", "orchestration", "job-orchestrator");
    await mkdir(projectSkillDir, { recursive: true });
    await writeFile(path.join(projectSkillDir, "SKILL.md"), "# project skill\n", "utf8");
    await writeFile(path.join(projectSkillDir, "SKILL.codex.md"), "# project codex build\n", "utf8");
    // …and a skill directory in the gdskills tree that keryx does not ship.
    const unmanagedDir = path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "not-a-bundled-skill");
    await mkdir(unmanagedDir, { recursive: true });
    await writeFile(path.join(unmanagedDir, "SKILL.codex.md"), "# someone else's build\n", "utf8");

    await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(path.join(projectSkillDir, "SKILL.codex.md"), "utf8")).toBe("# project codex build\n");
    expect(await readFile(path.join(unmanagedDir, "SKILL.codex.md"), "utf8")).toBe("# someone else's build\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlink at a stale build name is kept, not followed, and warned about", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillDir = path.join(metaprojectRoot, ...INSTALLED_JOB_ORCHESTRATOR);
    const target = path.join(root, "outside-target.md");
    await writeFile(target, "outside\n", "utf8");
    await symlink(target, path.join(skillDir, "SKILL.codex.md"));

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect((await lstat(path.join(skillDir, "SKILL.codex.md"))).isSymbolicLink()).toBe(true);
    expect(await readFile(target, "utf8")).toBe("outside\n");
    const warning = result.warnings.find((entry) => entry.includes("per-runtime build"));
    expect(warning).toContain(".metaproject/skills/gdskills/orchestration/job-orchestrator/SKILL.codex.md");
    expect(warning).toContain("not a regular file");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Round-2 minor: every stale-build outcome used to land in `warnings`, so the
// first `keryx update` after this release printed ~88 lines under "Warnings"
// for a sweep that did exactly what it was built to do — and buried the one
// line that needed a human. The two kinds are separated at the result, not at
// the print, so all three call sites (skills.ts / update.ts / init.ts) inherit
// the split.
test("a successful removal is a notice, and a build kept behind a symlink is a warning", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillDir = path.join(metaprojectRoot, ...INSTALLED_JOB_ORCHESTRATOR);
    // One genuine stale build, which the sweep removes…
    await writeFile(path.join(skillDir, "SKILL.zed.md"), "# stale build\n", "utf8");
    // …and one the sweep must refuse to touch, which leaves work behind.
    const target = path.join(root, "outside-target.md");
    await writeFile(target, "outside\n", "utf8");
    await symlink(target, path.join(skillDir, "SKILL.codex.md"));

    const result = await installGdskills(metaprojectRoot, "recommended");

    const removal = `.metaproject/skills/gdskills/orchestration/job-orchestrator/SKILL.zed.md`;
    expect(result.notices.filter((notice) => notice.includes(removal))).toHaveLength(1);
    // The load-bearing half: the successful removal is NOWHERE in `warnings`.
    expect(result.warnings.filter((warning) => warning.includes("SKILL.zed.md"))).toEqual([]);
    expect(result.warnings.filter((warning) => warning.includes("was removed"))).toEqual([]);

    const kept = result.warnings.filter((warning) => warning.includes("SKILL.codex.md"));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain("not a regular file");
    // …and the kept one is not quietly duplicated into the notices either.
    expect(result.notices.filter((notice) => notice.includes("SKILL.codex.md"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stale build whose removal fails is kept and becomes a warning, without aborting", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillsRoot = path.join(metaprojectRoot, "skills", "gdskills");
    const skillDir = path.join(skillsRoot, ...INSTALLED_JOB_ORCHESTRATOR.slice(2));
    await writeFile(path.join(skillDir, "SKILL.codex.md"), "stale\n", "utf8");
    await writeFile(path.join(skillDir, "SKILL.zed.md"), "stale\n", "utf8");

    const outcomes = await removeStaleRuntimeBuilds(skillsRoot, {
      unlink: async (target) => {
        if (target.endsWith("SKILL.codex.md")) {
          throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        }
        await rm(target);
      },
    });

    // One failure did not stop the next entry.
    expect(existsSync(path.join(skillDir, "SKILL.codex.md"))).toBe(true);
    expect(existsSync(path.join(skillDir, "SKILL.zed.md"))).toBe(false);
    expect(outcomes.map((outcome) => `${path.basename(outcome.path)}:${outcome.action}`).sort())
      .toEqual(["SKILL.codex.md:kept-error", "SKILL.zed.md:removed"]);

    const messages = outcomes.map((outcome) => staleRuntimeBuildMessage(outcome, root));
    // Both halves are reported: the failure to act, and the file that went.
    expect(messages).toHaveLength(2);
    const kept = messages.find((message) => message.includes("SKILL.codex.md"));
    expect(kept).toContain(".metaproject/skills/gdskills/orchestration/job-orchestrator/SKILL.codex.md");
    expect(kept).toContain("could not be removed (EPERM)");
    expect(messages.find((message) => message.includes("SKILL.zed.md")))
      .toContain(".metaproject/skills/gdskills/orchestration/job-orchestrator/SKILL.zed.md was removed");
    // …under different headings: the unlink that failed left a file behind.
    expect(outcomes.map(staleRuntimeBuildSeverity).sort()).toEqual(["notice", "warning"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// --- round-1 major: the sweep must not delete through a symlinked parent ----
//
// The sweep composes `<skillsRoot>/<category>/<name>/SKILL.<runtime>.md` and
// lstat'ed only the last component, so any symlinked *parent* was followed and
// the unlink landed in the link's target, outside `.metaproject`.

test("a skill directory reached through a symlink is not swept, and the target keeps its files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillsRoot = path.join(metaprojectRoot, "skills", "gdskills");
    const skillDir = path.join(skillsRoot, ...INSTALLED_JOB_ORCHESTRATOR.slice(2));

    // Relocate one installed skill behind a symlink — the shape a shared
    // checkout or a moved tree produces — and put a hand-written build in the
    // target, which is not keryx's to delete.
    const relocated = path.join(root, "shared-skills", "job-orchestrator");
    await mkdir(relocated, { recursive: true });
    await rm(skillDir, { recursive: true, force: true });
    await symlink(relocated, skillDir);
    await writeFile(path.join(relocated, "SKILL.zed.md"), "# hand-written, not keryx's\n", "utf8");

    // The sweep is driven directly, not through a second `installGdskills`.
    // That second install would reach the `cp(bundledDir, skillDir, { force })`
    // in `installGdskills` with `skillDir` now a symlink, and on Linux `fs.cp`
    // refuses to overwrite a non-directory with a directory —
    // `ERR_FS_CP_DIR_TO_NON_DIR` / `EISDIR` — and aborts the whole install
    // BEFORE the sweep runs, so the test never reached its own subject there.
    // macOS's `cp` happens to accept it, which is the only reason that form
    // passed at all.
    // The claim belongs to `removeStaleRuntimeBuilds`, so it is made of
    // `removeStaleRuntimeBuilds`, on every platform. A `skipped-dir` outcome
    // does reach `result.warnings` through a real install — the test below
    // plants the link one level up, at a category, where the copy destination
    // is still a directory `mkdir` just created. It is the link AT THE SKILL
    // DIRECTORY, this shape, that the copy cannot survive on Linux.
    const outcomes = await removeStaleRuntimeBuilds(skillsRoot);

    expect(await readFile(path.join(relocated, "SKILL.zed.md"), "utf8")).toBe("# hand-written, not keryx's\n");
    expect((await lstat(skillDir)).isSymbolicLink()).toBe(true);
    // One outcome for the linked skill and nothing else: the rest of the freshly
    // installed tree holds no build the bundle stopped shipping.
    expect(outcomes).toEqual([
      { path: skillDir, blockedAt: skillDir, action: "skipped-dir", reason: "symlink" },
    ]);
    const warning = staleRuntimeBuildMessage(outcomes[0]!, root);
    expect(staleRuntimeBuildSeverity(outcomes[0]!)).toBe("warning");
    expect(warning).toContain(".metaproject/skills/gdskills/orchestration/job-orchestrator was not swept");
    expect(warning).toContain("it is a symlink, and keryx will not delete through one");
    // Refusing to sweep is not refusing to warn about the wrong thing: no
    // removal was claimed for a tree keryx did not touch.
    expect(outcomes.filter((outcome) => staleRuntimeBuildSeverity(outcome) === "notice")).toEqual([]);
    expect(outcomes.filter((outcome) => outcome.action === "removed")).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// R1-F1 fix: this test used to assert that a symlinked CATEGORY directory was
// followed for the write (only the sweep refused it) — that asymmetry was
// exactly the escape the review found (a category link lets `mkdirContained`'s
// pre-fix `mkdir(..., { recursive: true })` predecessor create
// `<skillsRoot>/<category>/<name>` INSIDE the linked-to tree, outside
// `.metaproject` entirely). `mkdirContainedOrWarn` now walks every segment —
// `skillsRoot` -> the symlinked category -> the skill name — and refuses the
// moment the category segment resolves outside `metaprojectRoot`, so the
// write is skipped (with a warning) the same way the sweep already refused to
// delete through it. Nothing is written to the linked-to tree at all.
test("a symlinked category: neither the copy nor the sweep follows the link, and both refusals reach warnings", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillsRoot = path.join(metaprojectRoot, "skills", "gdskills");
    const [category] = INSTALLED_JOB_ORCHESTRATOR.slice(2);
    const categoryDir = path.join(skillsRoot, category!);

    // Relocate the whole category behind a link, and leave a hand-written build
    // in the target so a sweep (or a write) that followed the link would have
    // something to touch.
    const relocated = path.join(root, "shared-skills", category!);
    await mkdir(path.join(relocated, "job-orchestrator"), { recursive: true });
    await rm(categoryDir, { recursive: true, force: true });
    await symlink(relocated, categoryDir);
    await writeFile(
      path.join(relocated, "job-orchestrator", "SKILL.zed.md"),
      "# hand-written, not keryx's\n",
      "utf8",
    );

    const result = await installGdskills(metaprojectRoot, "recommended");

    // Nothing was written through the link: no canonical build landed in the
    // relocated tree, and the hand-written file is untouched.
    expect(existsSync(path.join(relocated, "job-orchestrator", "SKILL.md"))).toBe(false);
    expect(await readFile(path.join(relocated, "job-orchestrator", "SKILL.zed.md"), "utf8")).toBe(
      "# hand-written, not keryx's\n",
    );
    expect((await lstat(categoryDir)).isSymbolicLink()).toBe(true);

    // The install-side refusal (mkdirContainedOrWarn, per skill under the
    // linked category) reaches `warnings`.
    const installRefusal = result.warnings.filter((warning) => warning.includes("was not created because"));
    expect(installRefusal.length).toBeGreaterThan(0);
    for (const warning of installRefusal) {
      expect(warning).toContain(`skills/gdskills/${category}/`);
      expect(warning).toContain("refuses to write through a symlink");
    }
    expect(installRefusal.some((warning) => warning.includes("job-orchestrator"))).toBe(true);

    // The sweep's own, independent refusal (removeStaleRuntimeBuilds) also
    // still reaches `warnings` — its containment walk was not touched by this
    // fix and keeps refusing to delete through the link.
    const sweepRefusal = result.warnings.filter((warning) => warning.includes("was not swept"));
    expect(sweepRefusal).toHaveLength(1);
    expect(sweepRefusal[0]).toContain(`.metaproject/skills/gdskills/${category} was not swept`);
    expect(sweepRefusal[0]).toContain("it is a symlink, and keryx will not delete through one");
    // A refusal is not a removal, and the category is named once, not once per
    // skill inside it.
    expect(result.notices.filter((notice) => notice.includes("was not swept"))).toEqual([]);
    expect(result.notices.filter((notice) => notice.includes("SKILL.zed.md"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlinked skills root is skipped whole, with one notice for the tree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    // The skills root itself is the link: every composed path below it would
    // resolve into someone else's tree.
    const shared = path.join(root, "shared", "gdskills");
    const sharedSkillDir = path.join(shared, "orchestration", "job-orchestrator");
    await mkdir(sharedSkillDir, { recursive: true });
    await writeFile(path.join(sharedSkillDir, "SKILL.zed.md"), "# hand-written\n", "utf8");

    const metaprojectRoot = path.join(root, ".metaproject");
    await mkdir(path.join(metaprojectRoot, "skills"), { recursive: true });
    const skillsRoot = path.join(metaprojectRoot, "skills", "gdskills");
    await symlink(shared, skillsRoot);

    const outcomes = await removeStaleRuntimeBuilds(skillsRoot);

    expect(await readFile(path.join(sharedSkillDir, "SKILL.zed.md"), "utf8")).toBe("# hand-written\n");
    // One notice for the whole tree — not one per bundled skill in the catalogue.
    expect(outcomes).toEqual([
      { path: skillsRoot, blockedAt: skillsRoot, action: "skipped-dir", reason: "symlink" },
    ]);
    const warning = staleRuntimeBuildMessage(outcomes[0]!, root);
    expect(staleRuntimeBuildSeverity(outcomes[0]!)).toBe("warning");
    expect(warning).toContain(".metaproject/skills/gdskills was not swept");
    expect(warning).toContain("it is a symlink, and keryx will not delete through one");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only an exactly-matching directory entry is removed, so a differently-cased file survives", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-stale-builds-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const skillDir = path.join(metaprojectRoot, ...INSTALLED_JOB_ORCHESTRATOR);
    // On a case-insensitive filesystem (macOS, Windows) a composed
    // `SKILL.codex.md` resolves to this file, so lstat+unlink would delete the
    // user's own file and report it under the canonical spelling. Matching a
    // real directory entry by exact name cannot do that. On a case-sensitive
    // filesystem this is simply an unrelated file, which must also survive.
    await writeFile(path.join(skillDir, "skill.codex.md"), "# my own notes\n", "utf8");
    // A genuine stale build alongside it, to prove exact matching still removes.
    await writeFile(path.join(skillDir, "SKILL.zed.md"), "# stale build\n", "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    const survivors = await readdir(skillDir);
    expect(survivors).toContain("skill.codex.md");
    expect(await readFile(path.join(skillDir, "skill.codex.md"), "utf8")).toBe("# my own notes\n");
    expect(survivors).not.toContain("SKILL.zed.md");
    const removals = result.notices.filter((notice) => notice.includes("was removed"));
    expect(removals).toHaveLength(1);
    expect(removals[0]).toContain("SKILL.zed.md was removed");
    expect(result.notices.filter((notice) => notice.toLowerCase().includes("skill.codex.md"))).toEqual([]);
    expect(result.warnings.filter((warning) => warning.toLowerCase().includes("skill.codex.md"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bundled gdskills do not embed developer-specific absolute paths", async () => {
  const bundledRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "bundled");
  // Guard against a developer's real home directory or machine-specific paths
  // leaking into the portable, bundled skills. The generic placeholders
  // `/Users/dev` and `/Users/...` used in examples are allowed.
  const forbidden = [
    /\/Users\/(?!dev\b|user\b|\.\.\.)[A-Za-z][\w.-]*/,
    /\/home\/(?!dev\b|user\b|\.\.\.)[A-Za-z][\w.-]*/,
  ];
  const violations: string[] = [];

  for (const filePath of await listFiles(bundledRoot)) {
    const content = await readFile(filePath, "utf8");
    for (const pattern of forbidden) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(bundledRoot, filePath)}: ${pattern.source}`);
      }
    }
  }

  expect(violations).toEqual([]);
});

// `.metaproject/rules/core/` is a generated install target: `installBundledRules`
// copies `src/gdskills/bundled/rules/core/` over it with `force: true` on every
// `keryx init`, `keryx update` and `keryx skills install`.
//
// So an edit made to the installed copy alone ships nowhere and is reverted by
// the next update — silently, because nothing compared the two. That happened:
// the fix correcting this protocol from four statuses to five was written to the
// install target only, and an `installGdskills` run put the stale text back.
//
// The equivalent drift for skills is caught by review discipline; this makes it
// caught by the build.
test("every bundled rule is byte-identical to its installed copy in this repo", async () => {
  const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const source = path.join(repoRoot, "src", "gdskills", "bundled", "rules", "core");
  const installed = path.join(repoRoot, ".metaproject", "rules", "core");

  const drifted: string[] = [];
  for (const file of await listFiles(source)) {
    const relative = path.relative(source, file);
    const target = path.join(installed, relative);
    let targetText: string;
    try {
      targetText = await readFile(target, "utf8");
    } catch {
      drifted.push(`${relative}: missing from .metaproject/rules/core`);
      continue;
    }
    if (await readFile(file, "utf8") !== targetText) {
      drifted.push(`${relative}: bundled source and installed copy differ`);
    }
  }
  expect(drifted).toEqual([]);
});

// The contract mirror had the same drift the rules mirror had, and worse: the
// installer carried its OWN list of five file names beside a registry of five
// entries, and the job-orchestrator state schema was in neither. It could
// therefore not be validated (`keryx skills contracts validate` could not load
// it) and was not installed. `installContracts` now derives from `CONTRACTS`;
// these two tests are what makes that derivation load-bearing.
test("every registered contract is installed into core/gdskills/contracts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-contracts-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");

    // Non-vacuity: the registry must actually name the contract this closes.
    expect(CONTRACTS.map((contract) => contract.name)).toContain("job-orchestrator-state");

    for (const contract of CONTRACTS) {
      const installed = await readFile(
        path.join(metaprojectRoot, "core", "gdskills", "contracts", contract.fileName),
        "utf8",
      );
      expect(installed).toBe(await readFile(contractPath(contract), "utf8"));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("this repo's installed contracts are byte-identical to their sources", async () => {
  const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const drifted: string[] = [];
  for (const contract of CONTRACTS) {
    const target = path.join(repoRoot, ".metaproject", "core", "gdskills", "contracts", contract.fileName);
    try {
      if ((await readFile(target, "utf8")) !== (await readFile(contractPath(contract), "utf8"))) {
        drifted.push(`${contract.fileName}: source and installed copy differ`);
      }
    } catch {
      drifted.push(`${contract.fileName}: missing from .metaproject/core/gdskills/contracts`);
    }
  }
  expect(drifted).toEqual([]);
});

// AC2: installing over a project that holds an unmodified copy of a retired
// bundled rule removes it; a modified copy is kept and reported.
//
// `RETIRED_RULES` records the sha256 of every version of
// `review-agent-profile.mdc` and `review-strict-profile.mdc` that ever
// shipped (see retired-rules.ts) — this file no longer exists anywhere in
// `bundled/rules/core/`, so a plain `cp` force-copy can never remove it from
// an installed project on its own; `installBundledRules` has to do that
// itself by comparing content hashes.
const retiredFixturesRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "retired-rules");

test("an unmodified retired rule is removed from an existing install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName));
    // Sanity check on the fixture itself: if this ever fails, the fixture no
    // longer matches a version this project actually shipped, and the test
    // below would be exercising the wrong scenario.
    const fixtureHash = createHash("sha256").update(unmodifiedContent).digest("hex");
    expect(retiredEntry.shippedSha256).toContain(fixtureHash);

    await writeFile(path.join(rulesCore, retiredEntry.fileName), unmodifiedContent);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(existsSync(path.join(rulesCore, retiredEntry.fileName))).toBe(false);
    expect(result.warnings).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a modified retired rule is kept and reported as a warning", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName), "utf8");
    const modifiedContent = `${unmodifiedContent}\n<!-- project-local note added after install -->\n`;
    await writeFile(path.join(rulesCore, retiredEntry.fileName), modifiedContent, "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(path.join(rulesCore, retiredEntry.fileName), "utf8")).toBe(modifiedContent);
    expect(result.warnings).toEqual([
      `${retiredEntry.fileName} is no longer shipped by keryx (${retiredEntry.reason}); kept because it differs from every shipped version — delete it, or rename it if you still rely on it`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Round-1 finding T-002: the two tests above only ever exercise
// `RETIRED_RULES[0]` (`review-agent-profile.mdc`, one shipped hash).
// `review-strict-profile.mdc` and its second shipped hash (the ff9dd071
// revision) were never driven through the installer at all — a wrong hash
// for either version would leave an unmodified copy installed forever with
// every test above still green. These tests loop over every (entry,
// shippedSha256) pair, backed by a byte-exact fixture per shipped version
// (src/gdskills/__fixtures__/retired-rules/), recovered with
// `git show <shipped-blob>:src/gdskills/bundled/rules/core/<name> >
// __fixtures__/retired-rules/<name>.<short-sha>.mdc` for the multi-version
// entry, matching the naming convention already used for the single-version
// entry (`review-agent-profile.mdc`, no suffix).
//
// The fixtures below are hashed with the installer's own
// `normalizeRetiredRuleContent` (imported from install.ts, round-2 finding
// T-008 — this used to be a hand-copied duplicate that could silently
// drift from the real function): decode UTF-8, strip one leading BOM,
// `\r\n` -> `\n`. The registered hashes are of the shipped files
// LF/BOM-less already, so normalisation is a no-op for these fixtures, but
// hashing the same way here means a future entry that recorded a hash of
// non-normalised content would be caught by these tests too.

type RetiredRuleFixtureCase = {
  /** `RetiredRuleEntry.fileName` this fixture is a version of. */
  fileName: string;
  /** File name inside `__fixtures__/retired-rules/`. */
  fixtureFile: string;
  /** sha256 (of normalised content) this fixture actually hashes to. */
  sha256: string;
};

/**
 * Every fixture file registered under `__fixtures__/retired-rules/` for a
 * `RETIRED_RULES` entry, paired with the entry it belongs to and the hash it
 * hashes to. An entry with one shipped version uses the fixture at its bare
 * `fileName`; an entry with more than one shipped version uses every fixture
 * whose name is `<basename>.<anything>.<ext>` (e.g.
 * `review-strict-profile.fd43d35a.mdc`) — the short git commit each version
 * was recovered from, not part of the content hash itself.
 */
async function listRetiredRuleFixtureCases(): Promise<RetiredRuleFixtureCase[]> {
  const allFixtureFiles = await readdir(retiredFixturesRoot);
  const cases: RetiredRuleFixtureCase[] = [];
  for (const entry of RETIRED_RULES) {
    const parsed = path.parse(entry.fileName);
    const fixtureFiles =
      entry.shippedSha256.length === 1
        ? [entry.fileName]
        : allFixtureFiles
            .filter((name) => name.startsWith(`${parsed.name}.`) && name.endsWith(parsed.ext))
            .sort();
    for (const fixtureFile of fixtureFiles) {
      const content = await readFile(path.join(retiredFixturesRoot, fixtureFile));
      const sha256 = createHash("sha256").update(normalizeRetiredRuleContent(content)).digest("hex");
      cases.push({ fileName: entry.fileName, fixtureFile, sha256 });
    }
  }
  return cases;
}

test("every RETIRED_RULES shippedSha256, for every registered entry, has a byte-exact fixture", async () => {
  const cases = await listRetiredRuleFixtureCases();
  for (const entry of RETIRED_RULES) {
    const hashesFromFixtures = cases.filter((c) => c.fileName === entry.fileName).map((c) => c.sha256);
    for (const shippedSha256 of entry.shippedSha256) {
      expect(hashesFromFixtures).toContain(shippedSha256);
    }
  }
});

test("an unmodified copy of every shipped version of every retired rule is removed", async () => {
  const cases = await listRetiredRuleFixtureCases();
  // Guard the loop itself: if fixture discovery came back empty, every
  // assertion below would vacuously pass instead of exercising anything.
  expect(cases.length).toBeGreaterThanOrEqual(
    RETIRED_RULES.reduce((total, entry) => total + entry.shippedSha256.length, 0),
  );

  for (const { fileName, fixtureFile } of cases) {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-t002-"));
    try {
      const metaprojectRoot = path.join(root, ".metaproject");
      const rulesCore = path.join(metaprojectRoot, "rules", "core");
      await mkdir(rulesCore, { recursive: true });

      const fixtureContent = await readFile(path.join(retiredFixturesRoot, fixtureFile));
      await writeFile(path.join(rulesCore, fileName), fixtureContent);

      const result = await installGdskills(metaprojectRoot, "recommended");

      expect(existsSync(path.join(rulesCore, fileName))).toBe(false);
      expect(result.warnings).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

// Round-1 finding S-001: `removeUnmodifiedRetiredRules` used to gate on
// `existsSync` + `readFile` with no `lstat`/`isFile`, no size bound, and no
// try/catch — a directory, symlink, FIFO, or unreadable file at a retired
// name would abort the whole install (or worse) before the catalog,
// manifest, and contracts were written. `.metaproject/rules/core` is
// git-tracked, so a project's repo can plant any of these. The tests below
// each assert the install still completes (catalog + manifest written).

test("a directory at a retired rule's name is kept, warned about, and does not abort the install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const dirPath = path.join(rulesCore, retiredEntry.fileName);
    await mkdir(dirPath, { recursive: true });
    await writeFile(path.join(dirPath, "placeholder.txt"), "not a rule file\n", "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    // The install completed: catalog and manifest were actually written,
    // not aborted partway through by the directory.
    await access(result.catalogPath);
    await access(result.manifestPath);
    expect((await lstat(dirPath)).isDirectory()).toBe(true);
    await access(path.join(dirPath, "placeholder.txt"));
    expect(result.warnings).toEqual([
      `${retiredEntry.fileName} is no longer shipped by keryx (${retiredEntry.reason}); kept because it is not a regular file (a symlink, directory, or similar) — keryx will not read or remove it; delete or rename it yourself if appropriate`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlink at a retired rule's name is kept and its target is left untouched", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName));
    const targetPath = path.join(root, "shared-target.mdc");
    await writeFile(targetPath, unmodifiedContent);
    const linkPath = path.join(rulesCore, retiredEntry.fileName);
    await symlink(targetPath, linkPath);

    const result = await installGdskills(metaprojectRoot, "recommended");

    // `lstat` never followed the link, so it was judged (and kept) without
    // ever reading through it — the target is untouched, byte for byte.
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await readFile(targetPath)).toEqual(unmodifiedContent);
    expect(result.warnings).toEqual([
      `${retiredEntry.fileName} is no longer shipped by keryx (${retiredEntry.reason}); kept because it is not a regular file (a symlink, directory, or similar) — keryx will not read or remove it; delete or rename it yourself if appropriate`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unreadable retired rule file is kept, warned about, and does not abort the install", async () => {
  // Root bypasses permission bits, so chmod 000 would still be readable —
  // skip rather than assert a false negative.
  if (process.getuid?.() === 0) {
    return;
  }

  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const filePath = path.join(rulesCore, retiredEntry.fileName);
    await writeFile(filePath, "some content that is about to become unreadable\n", "utf8");
    await chmod(filePath, 0o000);

    try {
      const result = await installGdskills(metaprojectRoot, "recommended");

      expect(existsSync(filePath)).toBe(true);
      expect(result.warnings).toHaveLength(1);
      const [warning] = result.warnings;
      expect(warning).toStartWith(`${retiredEntry.fileName} is no longer shipped by keryx`);
      expect(warning).toContain("could not be read (EACCES)");
    } finally {
      // Restore permissions so the outer `rm` can clean up the tmp dir.
      await chmod(filePath, 0o644).catch(() => {});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Round-2 finding L-008: an unmodified retired copy that fails only at the
// `unlink` step (the file itself was read and hash-matched fine) used to be
// reported with the same "could not be read" wording as a genuine read
// failure. This drives that path specifically: unlike the chmod-000 test
// above, the file stays readable — only removing it from its directory
// fails, because the directory itself has no write permission.
// The unlink-failure branch itself, on every platform: a confirmed-unmodified
// copy whose removal fails is kept, and the warning names the removal — not a
// read — as what failed (round-2 finding L-008). The failure is injected
// because no filesystem setup makes only this one unlink fail portably.
test("a confirmed-unmodified retired rule whose removal fails is kept and reported as a removal failure", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const rulesCore = path.join(root, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const filePath = path.join(rulesCore, retiredEntry.fileName);
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName), "utf8");
    await writeFile(filePath, unmodifiedContent, "utf8");

    const attempted: string[] = [];
    const outcomes = await removeUnmodifiedRetiredRules(rulesCore, {
      unlink: async (target) => {
        attempted.push(target);
        throw Object.assign(new Error(`EACCES: permission denied, unlink '${target}'`), { code: "EACCES" });
      },
    });

    // The unlink was reached, so the file was read and matched a shipped hash.
    expect(attempted).toEqual([filePath]);
    expect(outcomes).toEqual([
      { fileName: retiredEntry.fileName, action: "kept-error", stage: "unlink", errorCode: "EACCES" },
    ]);
    expect(await readFile(filePath, "utf8")).toBe(unmodifiedContent);

    const [outcome] = outcomes;
    if (!outcome) {
      throw new Error("expected exactly one outcome");
    }
    const warning = retiredRuleWarning(outcome) ?? "";
    expect(warning).toStartWith(`${retiredEntry.fileName} is no longer shipped by keryx`);
    expect(warning).toContain("matches a shipped version but could not be removed (EACCES)");
    expect(warning).not.toContain("could not be read");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unmodified retired rule in a read-only rules/core directory is kept, warned about as a removal failure (not a read failure), and does not abort the install", async () => {
  // Unlinking a file requires write permission on its *containing
  // directory*, not the file itself — root bypasses that check, and
  // directory permission bits don't carry the same meaning on Windows.
  // macOS only: on Linux, Bun's `cp({ force: true })` unlinks each
  // destination before copying, so a read-only rules/core aborts the bulk
  // rule copy before the retired-rule cleanup runs (seen in CI on PR #533).
  // The test above covers the removal-failure branch on every platform.
  if (process.getuid?.() === 0 || process.platform !== "darwin") {
    return;
  }

  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");

    // First install populates rules/core normally, while it's still
    // writable.
    await installGdskills(metaprojectRoot, "recommended");

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const filePath = path.join(rulesCore, retiredEntry.fileName);
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName), "utf8");
    await writeFile(filePath, unmodifiedContent, "utf8");

    // A retired name isn't in the bundle anymore, so the second install's
    // `cp` never needs to create *this* directory entry — every bundled
    // file it does write already exists from the first install, and
    // overwriting an existing file in place only needs write permission on
    // that file, not on the directory. On macOS, where Bun's `cp` overwrites
    // in place, making rules/core read-only here blocks nothing but this
    // function's own `unlink` call (hence the platform gate above).
    await chmod(rulesCore, 0o555);

    try {
      const result = await installGdskills(metaprojectRoot, "recommended");

      expect(existsSync(filePath)).toBe(true);
      expect(await readFile(filePath, "utf8")).toBe(unmodifiedContent);
      expect(result.warnings).toHaveLength(1);
      const [warning] = result.warnings;
      expect(warning).toStartWith(`${retiredEntry.fileName} is no longer shipped by keryx`);
      expect(warning).toContain("matches a shipped version but could not be removed (EACCES)");
      expect(warning).not.toContain("could not be read");
    } finally {
      // Restore permissions so the outer `rm` can clean up the tmp dir.
      await chmod(rulesCore, 0o755).catch(() => {});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a CRLF copy of an unmodified retired rule is removed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName), "utf8");
    const crlfContent = unmodifiedContent.replace(/\n/g, "\r\n");
    // Sanity check: this only exercises the CRLF path if the fixture
    // actually contains a line break to convert.
    expect(crlfContent).not.toBe(unmodifiedContent);
    await writeFile(path.join(rulesCore, retiredEntry.fileName), crlfContent, "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(existsSync(path.join(rulesCore, retiredEntry.fileName))).toBe(false);
    expect(result.warnings).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a UTF-8 BOM-prefixed copy of an unmodified retired rule is removed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName), "utf8");
    const bomContent = String.fromCharCode(0xfeff) + unmodifiedContent;
    await writeFile(path.join(rulesCore, retiredEntry.fileName), bomContent, "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(existsSync(path.join(rulesCore, retiredEntry.fileName))).toBe(false);
    expect(result.warnings).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an oversized regular file at a retired rule's name is kept, warned about, and does not abort the install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const filePath = path.join(rulesCore, retiredEntry.fileName);
    const oversizedContent = "x".repeat(RETIRED_RULE_SIZE_CAP_BYTES + 1);
    await writeFile(filePath, oversizedContent, "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(existsSync(filePath)).toBe(true);
    expect(result.warnings).toEqual([
      `${retiredEntry.fileName} is no longer shipped by keryx (${retiredEntry.reason}); kept because it is ${oversizedContent.length} bytes, far larger than any version keryx ever shipped under this name — inspect it, then delete or rename it if appropriate`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a FIFO at a retired rule's name is kept, warned about, and does not hang or abort the install", async () => {
  // `mkfifo` isn't available on Windows, and with lstat-first the installer
  // never opens the FIFO anyway (that's the property this test pins).
  if (process.platform === "win32") {
    return;
  }

  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }
    const fifoPath = path.join(rulesCore, retiredEntry.fileName);
    const mkfifo = Bun.spawnSync(["mkfifo", fifoPath]);
    if (mkfifo.exitCode !== 0) {
      throw new Error(`mkfifo failed: ${mkfifo.stderr.toString()}`);
    }

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect((await lstat(fifoPath)).isFIFO()).toBe(true);
    expect(result.warnings).toEqual([
      `${retiredEntry.fileName} is no longer shipped by keryx (${retiredEntry.reason}); kept because it is not a regular file (a symlink, directory, or similar) — keryx will not read or remove it; delete or rename it yourself if appropriate`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("no retired files present is a no-op with no warnings", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(result.warnings).toEqual([]);
    for (const retired of RETIRED_RULES) {
      expect(existsSync(path.join(metaprojectRoot, "rules", "core", retired.fileName))).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a non-retired custom rule in rules/core is left untouched", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-retired-rules-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const rulesCore = path.join(metaprojectRoot, "rules", "core");
    await mkdir(rulesCore, { recursive: true });

    const customRulePath = path.join(rulesCore, "our-team-conventions.mdc");
    const customContent = "# Our Team Conventions\n\nAlways bring coffee.\n";
    await writeFile(customRulePath, customContent, "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(await readFile(customRulePath, "utf8")).toBe(customContent);
    expect(result.warnings).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Guard for AC2's premise: a rule cannot be both currently shipped and
// registered as retired. If a name ever reappeared in the bundle while still
// listed in RETIRED_RULES, `removeUnmodifiedRetiredRules` would delete a
// freshly (re-)installed, currently-shipped rule the moment its content
// happened to match an old retired hash — and if it didn't match, every
// fresh install of that rule would be permanently misreported as "kept
// because it was modified".
test("no retired rule name is present in the currently bundled rules", async () => {
  const bundledRulesCore = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "bundled",
    "rules",
    "core",
  );
  const bundledFileNames = new Set(
    (await readdir(bundledRulesCore, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name),
  );

  const overlap = RETIRED_RULES.map((rule) => rule.fileName).filter((name) => bundledFileNames.has(name));
  expect(overlap).toEqual([]);
});

// A symlink at an install destination is a real shape — a shared checkout, a
// relocated tree, a skill kept under version control elsewhere — and the two
// platforms used to disagree about it in opposite, equally wrong directions:
//
//   Linux: `cp(dir, symlink, { recursive: true })` throws
//     ERR_FS_CP_DIR_TO_NON_DIR (EISDIR) straight out of `installGdskills`, so
//     nothing at all is installed — not one rule, contract or skill — because
//     the bulk skill copy runs before everything else.
//   macOS: the same call *succeeds* by following the link and writing the
//     bundled tree into whatever directory it points at, silently overwriting
//     files outside `.metaproject`.
//
// Because macOS quietly "worked", this only ever surfaced in Linux CI. These
// tests are deliberately not gated to one platform: each asserts both halves
// (the link and its target are untouched, AND the install still completed), so
// either regression fails the suite on either OS.

test("a symlinked skill directory is skipped with a warning and the rest of the install completes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdskills-symlink-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const relativeSkillDir = path.join("skills", "gdskills", "orchestration", "job-orchestrator");
    const skillDir = path.join(metaprojectRoot, relativeSkillDir);

    // A skill directory kept somewhere else and linked into the install tree.
    const elsewhere = path.join(root, "elsewhere", "job-orchestrator");
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, "SKILL.md"), "my own job-orchestrator\n", "utf8");

    await mkdir(path.dirname(skillDir), { recursive: true });
    await symlink(elsewhere, skillDir);

    const result = await installGdskills(metaprojectRoot, "recommended");

    // The link is still a link, and nothing was written through it: the
    // linked directory holds exactly what it held before, byte for byte.
    expect((await lstat(skillDir)).isSymbolicLink()).toBe(true);
    expect(await readdir(elsewhere)).toEqual(["SKILL.md"]);
    expect(await readFile(path.join(elsewhere, "SKILL.md"), "utf8")).toBe("my own job-orchestrator\n");

    expect(result.warnings).toContain(
      `${relativeSkillDir} was not updated because it is a symlink (-> ${elsewhere}); keryx will not write `
      + `through it — replace it with a real directory to let keryx manage it, or update whatever `
      + `the link points at yourself`,
    );

    // The rest of the install ran to completion — this is the half that was
    // lost entirely on Linux. Catalog, manifest, contracts, rules, and the
    // other skills are all present.
    await access(result.catalogPath);
    await access(result.manifestPath);
    for (const contract of CONTRACTS) {
      await access(path.join(metaprojectRoot, "core", "gdskills", "contracts", contract.fileName));
    }
    expect(await readFile(path.join(metaprojectRoot, "rules", "process", "git-rules.mdc"), "utf8")).toContain("Git");
    expect(await readFile(
      path.join(metaprojectRoot, "skills", "gdskills", "orchestration", "flow-orchestrator", "SKILL.md"),
      "utf8",
    )).toContain("Task Manager-aware implementation orchestrator");

    // The skipped skill is not counted as installed, but every other one is.
    expect(result.installedSkills).toBeGreaterThan(20);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a regular file at a skill directory's name is skipped with a warning instead of aborting the install", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdskills-notdir-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const relativeSkillDir = path.join("skills", "gdskills", "orchestration", "job-orchestrator");
    const skillDir = path.join(metaprojectRoot, relativeSkillDir);

    await mkdir(path.dirname(skillDir), { recursive: true });
    await writeFile(skillDir, "not a directory\n", "utf8");

    const result = await installGdskills(metaprojectRoot, "recommended");

    // Left exactly as found — the old code aborted here on `mkdir` (EEXIST)
    // before it ever reached the copy.
    expect((await lstat(skillDir)).isFile()).toBe(true);
    expect(await readFile(skillDir, "utf8")).toBe("not a directory\n");
    expect(result.warnings).toContain(
      `${relativeSkillDir} was not updated because it is not a directory (a regular file, FIFO, or `
      + `similar); keryx will not overwrite it — delete or rename it, then re-run the install`,
    );

    await access(result.catalogPath);
    await access(result.manifestPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlinked rules/core is skipped, its target untouched, and retired-rule cleanup does not run through it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdskills-rules-symlink-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const relativeRulesCore = path.join("rules", "core");
    const rulesCore = path.join(metaprojectRoot, relativeRulesCore);

    const retiredEntry = RETIRED_RULES[0];
    if (!retiredEntry) {
      throw new Error("RETIRED_RULES is empty; this test needs at least one entry to exercise.");
    }

    // The linked directory holds an unmodified retired rule: if cleanup ran
    // through the link it would delete a file outside `.metaproject`.
    const elsewhere = path.join(root, "elsewhere-rules");
    await mkdir(elsewhere, { recursive: true });
    const unmodifiedContent = await readFile(path.join(retiredFixturesRoot, retiredEntry.fileName));
    await writeFile(path.join(elsewhere, retiredEntry.fileName), unmodifiedContent);

    await mkdir(path.dirname(rulesCore), { recursive: true });
    await symlink(elsewhere, rulesCore);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect((await lstat(rulesCore)).isSymbolicLink()).toBe(true);
    // Neither written to nor cleaned up through.
    expect(await readdir(elsewhere)).toEqual([retiredEntry.fileName]);
    expect(await readFile(path.join(elsewhere, retiredEntry.fileName))).toEqual(unmodifiedContent);

    expect(result.warnings).toContain(
      `${relativeRulesCore} was not updated because it is a symlink (-> ${elsewhere}); keryx will not write `
      + `through it — replace it with a real directory to let keryx manage it, or update whatever `
      + `the link points at yourself`,
    );

    // Skills, catalog and manifest still installed.
    await access(result.catalogPath);
    await access(result.manifestPath);
    expect(result.installedSkills).toBeGreaterThan(20);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlinked shared-skills directory is skipped with a warning and the rest of the install completes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-gdskills-shared-symlink-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const relativeShared = path.join("skills", "gdskills", "shared");
    const sharedDir = path.join(metaprojectRoot, relativeShared);

    const elsewhere = path.join(root, "elsewhere-shared");
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, "git-merge-base.md"), "my own copy\n", "utf8");

    await mkdir(path.dirname(sharedDir), { recursive: true });
    await symlink(elsewhere, sharedDir);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect((await lstat(sharedDir)).isSymbolicLink()).toBe(true);
    expect(await readFile(path.join(elsewhere, "git-merge-base.md"), "utf8")).toBe("my own copy\n");
    expect(result.warnings).toContain(
      `${relativeShared} was not updated because it is a symlink (-> ${elsewhere}); keryx will not write `
      + `through it — replace it with a real directory to let keryx manage it, or update whatever `
      + `the link points at yourself`,
    );

    await access(result.catalogPath);
    await access(result.manifestPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// `checkInstallDestination` is the single rule the three cases above share.
// Driving it directly pins the decisions that the end-to-end tests only
// observe through their side effects.
test("checkInstallDestination allows a missing or directory destination and rejects everything else", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-destination-check-"));
  try {
    expect(await checkInstallDestination(path.join(root, "missing"), "missing")).toEqual({ usable: true });

    const realDir = path.join(root, "real");
    await mkdir(realDir);
    expect(await checkInstallDestination(realDir, "real")).toEqual({ usable: true });

    const filePath = path.join(root, "a-file");
    await writeFile(filePath, "x", "utf8");
    const fileCheck = await checkInstallDestination(filePath, "a-file");
    expect(fileCheck.usable).toBe(false);

    // A link to a directory and a *dangling* link are both refused. The
    // dangling one matters on its own: `existsSync`/`stat` report it as
    // missing, so any check that followed links would have created a
    // directory at the link's target instead of reporting the link.
    const dirLink = path.join(root, "dir-link");
    await symlink(realDir, dirLink);
    const dirLinkCheck = await checkInstallDestination(dirLink, "dir-link");
    expect(dirLinkCheck.usable).toBe(false);
    expect(dirLinkCheck.usable === false && dirLinkCheck.warning).toContain("is a symlink");

    const danglingLink = path.join(root, "dangling-link");
    await symlink(path.join(root, "nothing-here"), danglingLink);
    const danglingCheck = await checkInstallDestination(danglingLink, "dangling-link");
    expect(danglingCheck.usable).toBe(false);
    expect(danglingCheck.usable === false && danglingCheck.warning).toContain("is a symlink");
    // Refusing it must not have created anything at the link's target.
    expect(existsSync(path.join(root, "nothing-here"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// `installContracts` used a bare `copyFile`, which FOLLOWS a symlinked
// destination and overwrites whatever it points at. That is the same hazard
// `checkInstallDestination` closes for the directory copies, but with a much
// quieter failure mode: no EISDIR, no error at all — just a file somewhere
// outside `.metaproject` silently replaced with a bundled contract, on every
// platform rather than only one.

test("a symlinked contract is skipped with a warning and its target is left untouched", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-contract-symlink-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const contract = CONTRACTS[0];
    if (contract === undefined) {
      throw new Error("CONTRACTS is empty; this test needs at least one entry to exercise.");
    }
    const relativeContract = path.join("core", "gdskills", "contracts", contract.fileName);
    const contractDestination = path.join(metaprojectRoot, relativeContract);

    // Someone keeps this contract under version control elsewhere and links it in.
    const elsewhere = path.join(root, "my-contract.json");
    await writeFile(elsewhere, "{\"mine\":true}\n", "utf8");
    await mkdir(path.dirname(contractDestination), { recursive: true });
    await symlink(elsewhere, contractDestination);

    const result = await installGdskills(metaprojectRoot, "recommended");

    // Still a link, and the file it points at is byte-for-byte what it was.
    expect((await lstat(contractDestination)).isSymbolicLink()).toBe(true);
    expect(await readFile(elsewhere, "utf8")).toBe("{\"mine\":true}\n");
    expect(result.warnings).toContain(
      `${relativeContract} was not written because it is a symlink (-> ${elsewhere}); keryx will not write `
      + `through it — replace it with a regular file to let keryx manage it, or update whatever the `
      + `link points at yourself`,
    );

    // The rest of the install still completed, including the OTHER contracts.
    await access(result.catalogPath);
    await access(result.manifestPath);
    for (const other of CONTRACTS.slice(1)) {
      await access(path.join(metaprojectRoot, "core", "gdskills", "contracts", other.fileName));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a symlinked contracts directory is skipped whole, with one warning for the tree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-contracts-dir-symlink-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const relativeContracts = path.join("core", "gdskills", "contracts");
    const contractsRoot = path.join(metaprojectRoot, relativeContracts);

    const elsewhere = path.join(root, "elsewhere-contracts");
    await mkdir(elsewhere, { recursive: true });
    await mkdir(path.dirname(contractsRoot), { recursive: true });
    await symlink(elsewhere, contractsRoot);

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect((await lstat(contractsRoot)).isSymbolicLink()).toBe(true);
    // Not one contract was written through the link.
    expect(await readdir(elsewhere)).toEqual([]);
    expect(result.warnings).toContain(
      `${relativeContracts} was not updated because it is a symlink (-> ${elsewhere}); keryx will not write `
      + `through it — replace it with a real directory to let keryx manage it, or update whatever `
      + `the link points at yourself`,
    );
    await access(result.catalogPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checkInstallFile accepts a missing path or a regular file and refuses everything else", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-file-check-"));
  try {
    expect(await checkInstallFile(path.join(root, "missing.json"), "missing.json")).toEqual({ usable: true });

    // The steady state of a re-install: overwriting keryx's own earlier copy.
    const regular = path.join(root, "regular.json");
    await writeFile(regular, "{}", "utf8");
    expect(await checkInstallFile(regular, "regular.json")).toEqual({ usable: true });

    const dir = path.join(root, "a-dir");
    await mkdir(dir);
    const dirCheck = await checkInstallFile(dir, "a-dir");
    expect(dirCheck.usable).toBe(false);
    expect(dirCheck.usable === false && dirCheck.warning).toContain("not a regular file");

    // A link to a file and a DANGLING link are both refused. The dangling one
    // matters on its own: `existsSync`/`stat` call it missing, so a check that
    // followed links would have created the contract at the link's target.
    const fileLink = path.join(root, "file-link");
    await symlink(regular, fileLink);
    const linkCheck = await checkInstallFile(fileLink, "file-link");
    expect(linkCheck.usable).toBe(false);
    expect(linkCheck.usable === false && linkCheck.warning).toContain("is a symlink");

    const dangling = path.join(root, "dangling");
    await symlink(path.join(root, "nothing-here"), dangling);
    const danglingCheck = await checkInstallFile(dangling, "dangling");
    expect(danglingCheck.usable).toBe(false);
    expect(existsSync(path.join(root, "nothing-here"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

// ADR-0001 P2: every rule layer installs beside core, and a rule that moved
// out of core leaves no stale copy behind unless the project edited it.

test("installGdskills installs the process layer beside core, and nothing of it into core", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-layers-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await installGdskills(metaprojectRoot, "recommended");
    const bundled = await readFile(path.join(bundledRulesSourcePath("process"), "agent-conduct.mdc"), "utf8");
    expect(await readFile(path.join(metaprojectRoot, "rules", "process", "agent-conduct.mdc"), "utf8")).toBe(bundled);
    expect(existsSync(path.join(metaprojectRoot, "rules", "core", "agent-conduct.mdc"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** A bundle with one rule per layer: `core/keep.mdc`, `process/moved.mdc`, and optionally `activity/review.mdc`. */
async function layeredBundle(root: string, withActivity: boolean): Promise<(layer: KeryxRuleLayer) => string> {
  const bundle = path.join(root, "bundle");
  await mkdir(path.join(bundle, "core"), { recursive: true });
  await mkdir(path.join(bundle, "process"), { recursive: true });
  await writeFile(path.join(bundle, "core", "keep.mdc"), "core rule\n");
  await writeFile(path.join(bundle, "process", "moved.mdc"), "moved rule, new home\n");
  if (withActivity) {
    await mkdir(path.join(bundle, "activity"), { recursive: true });
    await writeFile(path.join(bundle, "activity", "review.mdc"), "review discipline\n");
  }
  return (layer) => path.join(bundle, layer);
}

const MOVED_V1 = "moved rule, version 1\n";
const MOVED_V2 = "moved rule, version 2 (last shipped under core)\n";
const sha = (text: string): string =>
  createHash("sha256").update(normalizeRetiredRuleContent(Buffer.from(text))).digest("hex");
const FIXTURE_MOVE: MovedRuleEntry = {
  fileName: "moved.mdc",
  movedTo: "process/moved.mdc",
  shippedSha256: [sha(MOVED_V1), sha(MOVED_V2)],
  largestShippedBytes: Buffer.byteLength(MOVED_V2),
  reason: "fixture: a procedure that moved to the process layer",
};

test("installBundledRules installs an activity layer when the bundle ships one, and skips it silently when not", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-layers-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const without = await installBundledRules(metaprojectRoot, {
      sourcePathFor: await layeredBundle(path.join(root, "a"), false),
      cleanupEntries: [],
    });
    expect(without).toEqual({ outcomes: [], overrideOutcomes: [], registryMoves: [], stackPacks: [], warning: null });
    expect(existsSync(path.join(metaprojectRoot, "rules", "activity"))).toBe(false);
    expect(existsSync(path.join(metaprojectRoot, "rules", "core", "keep.mdc"))).toBe(true);
    expect(existsSync(path.join(metaprojectRoot, "rules", "process", "moved.mdc"))).toBe(true);

    const withActivity = await installBundledRules(metaprojectRoot, {
      sourcePathFor: await layeredBundle(path.join(root, "b"), true),
      cleanupEntries: [],
    });
    expect(withActivity.warning).toBeNull();
    expect(await readFile(path.join(metaprojectRoot, "rules", "activity", "review.mdc"), "utf8")).toBe("review discipline\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved rule: every shipped version of the stale core copy is removed and the new path installed", async () => {
  for (const shipped of [MOVED_V1, MOVED_V2, MOVED_V2.replace(/\n/g, "\r\n")]) {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
    try {
      const metaprojectRoot = path.join(root, ".metaproject");
      const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
      await mkdir(path.dirname(stale), { recursive: true });
      await writeFile(stale, shipped);

      const result = await installBundledRules(metaprojectRoot, {
        sourcePathFor: await layeredBundle(root, false),
        cleanupEntries: [FIXTURE_MOVE],
      });

      expect(result.warning).toBeNull();
      expect(result.outcomes).toEqual([{ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "removed" }]);
      expect(existsSync(stale)).toBe(false);
      expect(await readFile(path.join(metaprojectRoot, "rules", "process", "moved.mdc"), "utf8")).toBe("moved rule, new home\n");
      expect(result.outcomes.map(movedRuleNotice)).toEqual([
        "rules/core/moved.mdc moved to rules/process/moved.mdc; removed the unmodified old copy — "
          + "update any citation of rules/core/moved.mdc in your own files (CLAUDE.md, AGENTS.md, project skills, wiki)",
      ]);
      expect(result.outcomes.map((outcome) => retiredRuleWarning(outcome, [FIXTURE_MOVE]))).toEqual([null]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("a moved rule the project edited is kept in core, reported, and the new path is still installed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, `${MOVED_V2}our own addition\n`);

    const result = await installBundledRules(metaprojectRoot, {
      sourcePathFor: await layeredBundle(root, false),
      cleanupEntries: [FIXTURE_MOVE],
    });

    expect(result.outcomes).toEqual([{ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-modified" }]);
    expect(await readFile(stale, "utf8")).toBe(`${MOVED_V2}our own addition\n`);
    expect(existsSync(path.join(metaprojectRoot, "rules", "process", "moved.mdc"))).toBe(true);
    const [warning] = result.outcomes.map((outcome) => retiredRuleWarning(outcome, [FIXTURE_MOVE]));
    expect(warning).toStartWith(
      "rules/core/moved.mdc moved to rules/process/moved.mdc (fixture: a procedure that moved to the process layer)",
    );
    expect(warning).toContain("carry your edits into rules/project/process/moved.mdc, then delete rules/core/moved.mdc");
    expect(result.outcomes.map(movedRuleNotice)).toEqual([null]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved rule's read is capped by its own largest shipped size", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const rulesCore = path.join(root, "core");
    await mkdir(rulesCore, { recursive: true });
    const oversized = FIXTURE_MOVE.largestShippedBytes * 4 + 1;
    await writeFile(path.join(rulesCore, "moved.mdc"), "x".repeat(oversized));
    expect(await removeUnmodifiedRetiredRules(rulesCore, undefined, [FIXTURE_MOVE])).toEqual([
      { fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-oversized", sizeBytes: oversized },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Shape problems of a moved-rule entry, so the check runs on the fixture too while `MOVED_RULES` is empty. */
function movedEntryShapeProblems(entry: MovedRuleEntry): string[] {
  const problems: string[] = [];
  if (path.posix.basename(entry.fileName) !== entry.fileName) problems.push(`fileName ${entry.fileName} is not a bare name`);
  if (!/^((process|activity)|stacks\/[a-z0-9-]+)\/[a-z0-9._-]+\.mdc?$/.test(entry.movedTo)) {
    problems.push(`movedTo ${entry.movedTo} is not <layer>/<name>.md(c) or stacks/<pack>/<name>.md(c)`);
  }
  if (path.posix.basename(entry.movedTo) !== entry.fileName) problems.push(`movedTo ${entry.movedTo} renames ${entry.fileName}`);
  if (!(entry.largestShippedBytes > 0)) problems.push("largestShippedBytes is not positive");
  if (entry.shippedSha256.length === 0) problems.push("no shipped hashes");
  for (const hash of entry.shippedSha256) if (!/^[0-9a-f]{64}$/.test(hash)) problems.push(`bad hash ${hash}`);
  return problems;
}

test("moved-rule entries are well-formed: bare old name, <layer>/<name>.mdc or stacks/<pack>/<name>.mdc target, size and hashes", () => {
  for (const entry of [FIXTURE_MOVE, ...MOVED_RULES]) {
    expect(movedEntryShapeProblems(entry)).toEqual([]);
  }
  // The checker itself rejects the shapes it is for.
  expect(movedEntryShapeProblems({ ...FIXTURE_MOVE, fileName: "../core/moved.mdc", movedTo: "core/moved.mdc" })).toHaveLength(3);
  expect(movedEntryShapeProblems({ ...FIXTURE_MOVE, movedTo: "stacks/react/moved.mdc" })).toEqual([]);
  expect(movedEntryShapeProblems({ ...FIXTURE_MOVE, movedTo: "stacks/react/rules/moved.mdc" })).toHaveLength(1);
});

test("MOVED_RULES entries name a shipped layer or pack path, are gone from core, and are not also retired", () => {
  const coreBundle = bundledRulesSourcePath("core");
  for (const entry of MOVED_RULES) {
    expect(existsSync(path.join(coreBundle, entry.fileName))).toBe(false);
    const pack = movedToPackId(entry.movedTo);
    if (pack !== undefined) {
      expect({ entry: entry.movedTo, shipped: existsSync(path.join(bundledPackRulesPath(bundledStacksSourcePath(), pack), entry.fileName)) })
        .toEqual({ entry: entry.movedTo, shipped: true });
      continue;
    }
    const slash = entry.movedTo.indexOf("/");
    const layer = entry.movedTo.slice(0, slash);
    expect(isKeryxRuleLayer(layer) && layer !== "core").toBe(true);
    expect(existsSync(path.join(bundledRulesSourcePath(layer as KeryxRuleLayer), entry.movedTo.slice(slash + 1)))).toBe(true);
    expect(existsSync(path.join(coreBundle, entry.fileName))).toBe(false);
  }
  const retiredNames = new Set(RETIRED_RULES.map((entry) => entry.fileName));
  expect(MOVED_RULES.filter((entry) => retiredNames.has(entry.fileName))).toEqual([]);
});

test("a moved rule is not removed from core when its layer is a symlink keryx refuses to write through", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, MOVED_V2);
    // rules/process points elsewhere, and even holds a file of the right name.
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, "moved.mdc"), "someone else's file\n");
    await symlink(elsewhere, path.join(metaprojectRoot, "rules", "process"));

    const result = await installBundledRules(metaprojectRoot, {
      sourcePathFor: await layeredBundle(root, false),
      cleanupEntries: [FIXTURE_MOVE],
    });

    expect(result.warning).toContain("rules/process was not updated because it is a symlink");
    expect(result.outcomes).toEqual([{ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-destination-missing", cause: "layer-unusable" }]);
    expect(await readFile(stale, "utf8")).toBe(MOVED_V2);
    expect(await readFile(path.join(elsewhere, "moved.mdc"), "utf8")).toBe("someone else's file\n");
    expect(result.outcomes.map(movedRuleNotice)).toEqual([null]);
    const [warning] = result.outcomes.map((outcome) => retiredRuleWarning(outcome, [FIXTURE_MOVE]));
    expect(warning).toContain("the old copy was kept because rules/process/ is not a plain directory");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved rule is not removed from core when the bundle does not ship its new layer", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, MOVED_V1);
    const bundleFor = await layeredBundle(root, false);

    const result = await installBundledRules(metaprojectRoot, {
      sourcePathFor: (layer) => (layer === "process" ? path.join(root, "no-such-layer") : bundleFor(layer)),
      cleanupEntries: [FIXTURE_MOVE],
    });

    expect(result.outcomes).toEqual([{ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-destination-missing", cause: "not-shipped" }]);
    expect(existsSync(stale)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a move is idempotent: the second run finds nothing to do and keeps the new path", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, MOVED_V1);
    const seams = { sourcePathFor: await layeredBundle(root, false), cleanupEntries: [FIXTURE_MOVE] };

    expect((await installBundledRules(metaprojectRoot, seams)).outcomes.map((o) => o.action)).toEqual(["removed"]);
    expect(await installBundledRules(metaprojectRoot, seams)).toEqual({ outcomes: [], overrideOutcomes: [], registryMoves: [], stackPacks: [], warning: null });
    expect(existsSync(stale)).toBe(false);
    expect(await readFile(path.join(metaprojectRoot, "rules", "process", "moved.mdc"), "utf8")).toBe("moved rule, new home\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("installGdskills reports a completed move as a notice, not a warning", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    // A fixture move onto the real bundled conduct rule, whose new path the
    // real bundle installs.
    const oldText = "conduct, as it once shipped under core\n";
    const entry: MovedRuleEntry = {
      fileName: "agent-conduct.mdc",
      movedTo: "process/agent-conduct.mdc",
      shippedSha256: [sha(oldText)],
      largestShippedBytes: Buffer.byteLength(oldText),
      reason: "fixture",
    };
    const stale = path.join(metaprojectRoot, "rules", "core", "agent-conduct.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, oldText);

    const result = await installGdskills(metaprojectRoot, "recommended", { ruleSeams: { cleanupEntries: [entry] } });

    expect(existsSync(stale)).toBe(false);
    expect(result.notices).toContain(
      "rules/core/agent-conduct.mdc moved to rules/process/agent-conduct.mdc; removed the unmodified old copy — "
        + "update any citation of rules/core/agent-conduct.mdc in your own files (CLAUDE.md, AGENTS.md, project skills, wiki)",
    );
    expect(result.warnings.filter((warning) => warning.includes("agent-conduct"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved rule is not removed from core when its layer folder is real but the new file is not in it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, MOVED_V2);
    const otherProcess = path.join(root, "other-process");
    await mkdir(otherProcess, { recursive: true });
    await writeFile(path.join(otherProcess, "unrelated.mdc"), "unrelated\n");
    const bundleFor = await layeredBundle(root, false);

    const result = await installBundledRules(metaprojectRoot, {
      sourcePathFor: (layer) => (layer === "process" ? otherProcess : bundleFor(layer)),
      cleanupEntries: [FIXTURE_MOVE],
    });

    expect(existsSync(path.join(metaprojectRoot, "rules", "process", "unrelated.mdc"))).toBe(true);
    expect(result.outcomes).toEqual([{ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-destination-missing", cause: "not-shipped" }]);
    expect(await readFile(stale, "utf8")).toBe(MOVED_V2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a plain retired removal is not reported as a move", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const rulesCore = path.join(root, "core");
    await mkdir(rulesCore, { recursive: true });
    await writeFile(path.join(rulesCore, "gone.mdc"), MOVED_V1);
    const retired = { fileName: "gone.mdc", shippedSha256: [sha(MOVED_V1)], reason: "fixture" };
    const outcomes = await removeUnmodifiedRetiredRules(rulesCore, undefined, [retired]);
    expect(outcomes).toEqual([{ fileName: "gone.mdc", action: "removed" }]);
    expect(outcomes.map(movedRuleNotice)).toEqual([null]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an edited moved copy is kept on every run, never removed by a later one", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const stale = path.join(metaprojectRoot, "rules", "core", "moved.mdc");
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, `${MOVED_V1}edited\n`);
    const seams = { sourcePathFor: await layeredBundle(root, false), cleanupEntries: [FIXTURE_MOVE] };

    for (let run = 0; run < 2; run += 1) {
      const result = await installBundledRules(metaprojectRoot, seams);
      expect(result.outcomes.map((o) => o.action)).toEqual(["kept-modified"]);
      expect(await readFile(stale, "utf8")).toBe(`${MOVED_V1}edited\n`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a moved rule is not removed from core when its new path is a directory or a symlink, not a file", async () => {
  for (const shape of ["directory", "symlink"] as const) {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-rule-move-"));
    try {
      const rulesCore = path.join(root, "core");
      await mkdir(rulesCore, { recursive: true });
      await writeFile(path.join(rulesCore, "moved.mdc"), MOVED_V2);
      await mkdir(path.join(root, "process"), { recursive: true });
      const newPath = path.join(root, "process", "moved.mdc");
      if (shape === "directory") {
        await mkdir(newPath);
      } else {
        await writeFile(path.join(root, "elsewhere.mdc"), "moved rule, new home\n");
        await symlink(path.join(root, "elsewhere.mdc"), newPath);
      }

      expect(await removeUnmodifiedRetiredRules(rulesCore, undefined, [FIXTURE_MOVE])).toEqual([
        { fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-destination-missing", cause: "missing" },
      ]);
      expect(existsSync(path.join(rulesCore, "moved.mdc"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("kept-destination-missing names the real cause: an incomplete package, an unusable layer, or a missing file", () => {
  const warn = (cause: "not-shipped" | "layer-unusable" | "missing"): string =>
    retiredRuleWarning({ fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-destination-missing", cause }, [FIXTURE_MOVE]) ?? "";
  expect(warn("not-shipped")).toContain("this keryx installation does not ship rules/process/moved.mdc");
  expect(warn("not-shipped")).toContain("reinstall keryx");
  expect(warn("not-shipped")).not.toContain("symlink");
  expect(warn("layer-unusable")).toContain("rules/process/ is not a plain directory");
  expect(warn("missing")).toContain("rules/process/moved.mdc was not installed — re-run `keryx update`");
});

// ADR-0001 P3: the real moves, end to end through installGdskills.

/** What a project installed from the last release that shipped these rules under core/ holds: the same bytes, at core/. */
async function seedPreMoveCore(metaprojectRoot: string, entries: readonly MovedRuleEntry[] = P3_MOVES): Promise<void> {
  const core = path.join(metaprojectRoot, "rules", "core");
  await mkdir(core, { recursive: true });
  for (const entry of entries) {
    await writeFile(path.join(core, entry.fileName), await preMoveText(entry.fileName));
  }
}

/**
 * The last text a moved rule shipped under core/: the blob at 9f45c6eb0 (the
 * commit before ADR-0001 P3 moved anything) for a procedure, at 3f0d5f538 (the
 * commit before P4) for a rule that moved to a stack pack — pinned as a fixture
 * so a later edit of the moved file cannot change what these tests call
 * "shipped" (review F4).
 */
async function preMoveText(fileName: string): Promise<string> {
  const dot = fileName.lastIndexOf(".");
  const atCommit = P4_MOVES.some((entry) => entry.fileName === fileName) ? "3f0d5f53" : "9f45c6eb";
  const fixture = `${fileName.slice(0, dot)}.${atCommit}${fileName.slice(dot)}`;
  return readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "moved-rules", fixture), "utf8");
}

const P3_MOVES = MOVED_RULES.filter((entry) => entry.movedTo.startsWith("process/"));
const P4_MOVES = MOVED_RULES.filter((entry) => movedToPackId(entry.movedTo) !== undefined);

test("P3: every moved procedure records the last version it shipped under core/", async () => {
  expect(P3_MOVES.length + P4_MOVES.length).toBe(MOVED_RULES.length);
  expect(P3_MOVES.map((entry) => entry.fileName).sort()).toEqual([
    "commit-message-formatting.mdc",
    "documentation-management.mdc",
    "execution-metrics.md",
    "git-concurrency.mdc",
    "git-rules.mdc",
    "implementation-doc-mandate.mdc",
    "implementation-plans.mdc",
    "jobs-documentation.mdc",
    "model-selection.mdc",
    "opus-5-5-prompting.mdc",
    "requirements-management.mdc",
    "requirements-package-standard.mdc",
    "rule-management-workflow.mdc",
    "session-plan-bridge.mdc",
    "skill-authoring.mdc",
    "skill-lifecycle.mdc",
    "skills-storage-workflow.mdc",
    "subagent-context-construction.md",
    "subagent-status-protocol.md",
  ]);
  // Kept in core on purpose: coding and CLI-contract guidance, not procedures.
  expect(MOVED_RULES.map((entry) => entry.fileName)).not.toContain("shared-definitions.mdc");
  expect(MOVED_RULES.map((entry) => entry.fileName)).not.toContain("cli-interface-design.mdc");
  for (const entry of P3_MOVES) {
    const text = await preMoveText(entry.fileName);
    expect({ file: entry.fileName, recorded: entry.shippedSha256.includes(sha(text)) })
      .toEqual({ file: entry.fileName, recorded: true });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(entry.largestShippedBytes);
  }
});

test("P3: updating a project installed before the move removes every unmodified core copy and installs process/", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-move-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    await seedPreMoveCore(metaprojectRoot);
    const edited = path.join(metaprojectRoot, "rules", "core", "git-rules.mdc");
    await writeFile(edited, `${await readFile(edited, "utf8")}\nOur own git addition.\n`);

    const result = await installGdskills(metaprojectRoot, "recommended");

    for (const entry of P3_MOVES) {
      expect(existsSync(path.join(metaprojectRoot, "rules", entry.movedTo))).toBe(true);
      if (entry.fileName === "git-rules.mdc") continue;
      expect({ file: entry.fileName, stale: existsSync(path.join(metaprojectRoot, "rules", "core", entry.fileName)) })
        .toEqual({ file: entry.fileName, stale: false });
      expect(result.notices).toContain(
        `rules/core/${entry.fileName} moved to rules/${entry.movedTo}; removed the unmodified old copy — `
          + `update any citation of rules/core/${entry.fileName} in your own files (CLAUDE.md, AGENTS.md, project skills, wiki)`,
      );
    }
    // The edited copy stays, and the warning says where the edits belong now.
    expect(await readFile(edited, "utf8")).toContain("Our own git addition.");
    const gitWarnings = result.warnings.filter((warning) => warning.startsWith("rules/core/git-rules.mdc moved"));
    expect(gitWarnings).toHaveLength(1);
    expect(gitWarnings[0]).toContain("carry your edits into rules/project/process/git-rules.mdc");

    // A second update finds only the edited copy.
    const again = await installGdskills(metaprojectRoot, "recommended");
    expect(again.notices.filter((notice) => notice.includes("moved to rules/process/"))).toEqual([]);
    expect(again.warnings.filter((warning) => warning.includes("moved to rules/process/"))).toEqual(gitWarnings);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P3: a project's own override of a moved rule follows it from rules/project/core/ to rules/project/process/", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-override-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const projectCore = path.join(metaprojectRoot, "rules", "project", "core");
    await mkdir(projectCore, { recursive: true });
    await writeFile(path.join(projectCore, "git-rules.mdc"), "# our git rules\n");
    // A project override of a rule that did not move stays where it is.
    await writeFile(path.join(projectCore, "error-handling.mdc"), "# our errors\n");

    const result = await installGdskills(metaprojectRoot, "recommended");

    expect(existsSync(path.join(projectCore, "git-rules.mdc"))).toBe(false);
    expect(await readFile(path.join(metaprojectRoot, "rules", "project", "process", "git-rules.mdc"), "utf8")).toBe("# our git rules\n");
    expect(await readFile(path.join(projectCore, "error-handling.mdc"), "utf8")).toBe("# our errors\n");
    expect(result.notices).toContain(
      "rules/project/core/git-rules.mdc is this project's version of a rule keryx moved to rules/process/git-rules.mdc; "
        + "moved it to rules/project/process/git-rules.mdc, where it is read now",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P3: an override is never overwritten or dropped — both slots taken, a symlink, or a non-directory layer is kept and reported", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-override-"));
  try {
    const rulesRoot = path.join(root, "rules");
    const projectCore = path.join(rulesRoot, "project", "core");
    await mkdir(projectCore, { recursive: true });
    await mkdir(path.join(rulesRoot, "project", "process"), { recursive: true });
    await writeFile(path.join(projectCore, "moved.mdc"), "# old slot\n");
    await writeFile(path.join(rulesRoot, "project", "process", "moved.mdc"), "# new slot\n");
    await writeFile(path.join(root, "target.mdc"), "# linked\n");
    await symlink(path.join(root, "target.mdc"), path.join(projectCore, "linked.mdc"));
    const linked: MovedRuleEntry = { ...FIXTURE_MOVE, fileName: "linked.mdc", movedTo: "process/linked.mdc" };
    const activity: MovedRuleEntry = { ...FIXTURE_MOVE, fileName: "act.mdc", movedTo: "activity/act.mdc" };
    await writeFile(path.join(projectCore, "act.mdc"), "# activity override\n");
    await writeFile(path.join(rulesRoot, "project", "activity"), "not a directory\n");

    const outcomes = await migrateMovedRuleOverrides(rulesRoot, [FIXTURE_MOVE, linked, activity]);

    expect(outcomes).toEqual([
      { fileName: "moved.mdc", movedTo: "process/moved.mdc", action: "kept-both" },
      { fileName: "linked.mdc", movedTo: "process/linked.mdc", action: "kept-not-regular-file" },
      { fileName: "act.mdc", movedTo: "activity/act.mdc", action: "kept-error", errorCode: "ENOTDIR" },
    ]);
    expect(await readFile(path.join(projectCore, "moved.mdc"), "utf8")).toBe("# old slot\n");
    expect(await readFile(path.join(rulesRoot, "project", "process", "moved.mdc"), "utf8")).toBe("# new slot\n");
    expect((await lstat(path.join(projectCore, "linked.mdc"))).isSymbolicLink()).toBe(true);
    expect(outcomes.map((outcome) => movedRuleOverrideMessage(outcome).kind)).toEqual(["warning", "warning", "warning"]);
    expect(movedRuleOverrideMessage(outcomes[0]!).text).toContain("merge it into rules/project/process/moved.mdc, then delete it");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P3: a symlinked rules/project/core is not read through", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-override-"));
  try {
    const rulesRoot = path.join(root, "rules");
    await mkdir(path.join(rulesRoot, "project"), { recursive: true });
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, "moved.mdc"), "# elsewhere\n");
    await symlink(elsewhere, path.join(rulesRoot, "project", "core"));

    expect(await migrateMovedRuleOverrides(rulesRoot, [FIXTURE_MOVE])).toEqual([]);
    expect(await readFile(path.join(elsewhere, "moved.mdc"), "utf8")).toBe("# elsewhere\n");
    expect(existsSync(path.join(rulesRoot, "project", "process"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("LS-2: an imported project rule follows its move in the skills import --rules registry, and skills update --rules writes the new slot", async () => {
  const { readProjectRuleRegistry, sha256Hex, updateProjectRuleRegistry } = await import("./project-rules");
  const { updateProjectRules } = await import("./update-rules");
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-registry-"));
  try {
    const metaprojectRoot = path.join(root, ".metaproject");
    const origin = path.join(root, "house-rules", "git-rules.mdc");
    await mkdir(path.dirname(origin), { recursive: true });
    await writeFile(origin, "# house git v1\n");
    const oldSlot = ".metaproject/rules/project/core/git-rules.mdc";
    await mkdir(path.dirname(path.join(root, oldSlot)), { recursive: true });
    await writeFile(path.join(root, oldSlot), "# house git v1\n");
    const hash = sha256Hex("# house git v1\n");
    await updateProjectRuleRegistry(root, {
      upsert: [{
        kind: "rule", ref: "core/git-rules.mdc", path: oldSlot, mode: "copy", origin: "house-rules/git-rules.mdc",
        sha256: hash, originSha256: hash, description: "house git", globs: [], alwaysApply: false, updatedAt: new Date(0).toISOString(),
      }],
    });

    const result = await installGdskills(metaprojectRoot, "recommended");

    const [entry] = await readProjectRuleRegistry(root);
    expect(entry).toMatchObject({ ref: "process/git-rules.mdc", path: ".metaproject/rules/project/process/git-rules.mdc" });
    expect(result.notices).toContain(
      "the imported rule core/git-rules.mdc follows its move: `skills update --rules` now writes rules/project/process/git-rules.mdc",
    );
    // A second update has nothing left to warn about.
    const again = await installGdskills(metaprojectRoot, "recommended");
    expect(again.warnings.filter((warning) => warning.includes("project/core/git-rules.mdc"))).toEqual([]);

    await writeFile(origin, "# house git v2\n");
    await updateProjectRules({ projectRoot: root });
    expect(await readFile(path.join(root, ".metaproject", "rules", "project", "process", "git-rules.mdc"), "utf8")).toBe("# house git v2\n");
    expect(existsSync(path.join(root, oldSlot))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("LS-4: a symlinked .metaproject/rules is not written through by the override migration", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p3-override-"));
  try {
    const outside = path.join(root, "outside-rules");
    await mkdir(path.join(outside, "project", "core"), { recursive: true });
    await writeFile(path.join(outside, "project", "core", "moved.mdc"), "# outside\n");
    const metaprojectRoot = path.join(root, ".metaproject");
    await mkdir(metaprojectRoot, { recursive: true });
    await symlink(outside, path.join(metaprojectRoot, "rules"));

    expect(await migrateMovedRuleOverrides(path.join(metaprojectRoot, "rules"), [FIXTURE_MOVE])).toEqual([]);
    expect(await readFile(path.join(outside, "project", "core", "moved.mdc"), "utf8")).toBe("# outside\n");
    expect(existsSync(path.join(outside, "project", "process"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ADR-0001 P4: stack content moved out of core into the stack packs. Detection is
// load-bearing now: a project whose stack selects a pack still receives the moved
// rows, from `keryx init`/`update` alone; a project whose stack detection misses
// keeps its old core copies, reported with the command that installs the pack.

type StackCase = { label: string; manifest: Record<string, string>; gets: string[]; lacks: string[]; rows: Record<string, RegExp[]> };

const pkg = (dependencies: Record<string, string>): Record<string, string> => ({
  "package.json": JSON.stringify({ name: "fixture", dependencies }),
});
const ALL_P4_DESTINATIONS = [
  "stacks/mobx/mobx-store-template.mdc",
  "stacks/nestjs/nestjs-dto.mdc",
  "stacks/playwright/playwright-testing.mdc",
  "stacks/storybook/storybook-guidelines.mdc",
  "stacks/react/code-style-patterns.mdc",
  "stacks/ts-js-node/coding-style.mdc",
  "stacks/ts-js-node/patterns.mdc",
];
const TS_ROWS = {
  "stacks/ts-js-node/coding-style.mdc": [/^\| `!` on a value the types allow to be missing/m, /^\| `any` in new code/m],
  "stacks/ts-js-node/patterns.mdc": [/`Promise\.allSettled`/, /`AbortSignal\.timeout\(ms\)`/, /^\| Timeout built from `AbortController` \+ `setTimeout`/m],
};
const STACK_CASES: StackCase[] = [
  {
    label: "React + MobX",
    manifest: pkg({ react: "^18.3.1", "react-dom": "^18.3.1", mobx: "^6.13.0", "mobx-react-lite": "^4.0.7", typescript: "^5.6.0" }),
    gets: ["stacks/mobx/mobx-store-template.mdc", "stacks/react/code-style-patterns.mdc", "stacks/ts-js-node/coding-style.mdc", "stacks/ts-js-node/patterns.mdc"],
    lacks: ["stacks/nestjs/nestjs-dto.mdc", "stacks/playwright/playwright-testing.mdc", "stacks/storybook/storybook-guidelines.mdc"],
    rows: {
      "stacks/react/code-style-patterns.mdc": [/^\| Component reads observables without `observer` \(Rule 1\)/m, /^\| Missing `key` \(Rule 6\)/m],
      "stacks/mobx/mobx-store-template.mdc": [/^\| Component calls `store\.loadX\(\)`/m],
      ...TS_ROWS,
    },
  },
  {
    label: "NestJS",
    manifest: pkg({ "@nestjs/core": "^10.4.0", "@nestjs/common": "^10.4.0", typescript: "^5.6.0" }),
    gets: ["stacks/nestjs/nestjs-dto.mdc", "stacks/ts-js-node/coding-style.mdc"],
    lacks: ["stacks/react/code-style-patterns.mdc", "stacks/mobx/mobx-store-template.mdc", "stacks/storybook/storybook-guidelines.mdc"],
    rows: { "stacks/nestjs/nestjs-dto.mdc": [/^\| Controller input with no DTO class \(Rule 1\)/m] },
  },
  {
    label: "Playwright",
    manifest: pkg({ "@playwright/test": "^1.48.0" }),
    gets: ["stacks/playwright/playwright-testing.mdc"],
    lacks: ["stacks/react/code-style-patterns.mdc", "stacks/storybook/storybook-guidelines.mdc"],
    rows: { "stacks/playwright/playwright-testing.mdc": [/^\| `waitForTimeout` or a fixed delay as the wait \(Rule 1\)/m] },
  },
  {
    label: "Storybook",
    manifest: pkg({ react: "^18.3.1", "react-dom": "^18.3.1", storybook: "^8.4.0", "@storybook/react": "^8.4.0" }),
    gets: ["stacks/storybook/storybook-guidelines.mdc", "stacks/react/code-style-patterns.mdc"],
    lacks: ["stacks/mobx/mobx-store-template.mdc", "stacks/playwright/playwright-testing.mdc"],
    rows: { "stacks/storybook/storybook-guidelines.mdc": [/^\| Missing loading or error story \(Rule 2\)/m] },
  },
  {
    label: "Node/TypeScript",
    manifest: pkg({ typescript: "^5.6.0" }),
    gets: ["stacks/ts-js-node/coding-style.mdc", "stacks/ts-js-node/patterns.mdc"],
    lacks: ALL_P4_DESTINATIONS.filter((destination) => !destination.startsWith("stacks/ts-js-node/")),
    rows: TS_ROWS,
  },
];

async function projectWithStack(files: Record<string, string>): Promise<{ root: string; metaprojectRoot: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p4-stack-"));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  const metaprojectRoot = path.join(root, ".metaproject");
  await seedPreMoveCore(metaprojectRoot, P4_MOVES);
  return { root, metaprojectRoot };
}

test("P4: every rule moved to a pack records the last version it shipped under core/", async () => {
  expect(P4_MOVES.map((entry) => entry.movedTo).sort()).toEqual([
    "stacks/mobx/mobx-store-template.mdc",
    "stacks/nestjs/nestjs-dto.mdc",
    "stacks/playwright/playwright-testing.mdc",
    "stacks/react/code-style-patterns.mdc",
    "stacks/storybook/storybook-guidelines.mdc",
  ]);
  for (const entry of P4_MOVES) {
    const text = await preMoveText(entry.fileName);
    expect({ file: entry.fileName, recorded: entry.shippedSha256.includes(sha(text)) }).toEqual({ file: entry.fileName, recorded: true });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(entry.largestShippedBytes);
  }
});

/**
 * An unmodified pre-move core copy is removed once its pack is installed. While
 * the pack is not, the copy stays when a missed detection is plausible (a JS
 * project, or a package.json one level down: review M1) and one aggregated
 * warning lists every kept copy with the command that installs its pack
 * (RT2-3); with no JS miss plausible it is removed like any unmodified copy.
 */
function expectPreMoveCopies(
  rules: string,
  result: { warnings: readonly string[]; notices: readonly string[] },
  missPlausible = true,
): void {
  const kept: string[] = [];
  for (const entry of P4_MOVES) {
    const installed = existsSync(path.join(rules, entry.movedTo!));
    const keep = !installed && missPlausible;
    expect({ file: entry.fileName, stale: existsSync(path.join(rules, "core", entry.fileName)) }).toEqual({ file: entry.fileName, stale: keep });
    if (keep) kept.push(entry.fileName);
    else {
      // Removed because the pack is installed, or (R3-9) because no JS stack is plausible and the pack never will be.
      const expected = installed
        ? `rules/core/${entry.fileName} moved to rules/${entry.movedTo}`
        : `rules/core/${entry.fileName} is keryx's ${movedToPackId(entry.movedTo!)} rule, now shipped in the`;
      expect({ file: entry.fileName, notice: result.notices.some((n) => n.startsWith(expected)) }).toEqual({ file: entry.fileName, notice: true });
    }
  }
  expect(result.warnings.filter((warning) => warning.includes("moved to rules/stacks/"))).toEqual([]);
  const aggregated = result.warnings.filter((warning) => warning.startsWith("rules/core/ keeps "));
  if (kept.length === 0) {
    expect(aggregated).toEqual([]);
    return;
  }
  expect(aggregated).toHaveLength(1);
  for (const entry of P4_MOVES.filter((move) => kept.includes(move.fileName))) {
    const pack = movedToPackId(entry.movedTo!)!;
    expect(aggregated[0]).toContain(`${entry.fileName} (${pack})`);
    expect(aggregated[0]).toContain(`\`${stackPackInstallCommand(pack)}\``);
  }
}

for (const stackCase of STACK_CASES) {
  test(`P4 detection: a ${stackCase.label} project still receives its moved rows, and only its packs`, async () => {
    const { root, metaprojectRoot } = await projectWithStack(stackCase.manifest);
    try {
      const result = await installGdskills(metaprojectRoot, "recommended");
      const rules = path.join(metaprojectRoot, "rules");
      for (const destination of stackCase.gets) {
        expect({ destination, installed: existsSync(path.join(rules, destination)) }).toEqual({ destination, installed: true });
      }
      for (const destination of stackCase.lacks) {
        expect({ destination, installed: existsSync(path.join(rules, destination)) }).toEqual({ destination, installed: false });
      }
      for (const [destination, patterns] of Object.entries(stackCase.rows)) {
        const text = await readFile(path.join(rules, destination), "utf8");
        for (const pattern of patterns) expect({ destination, row: pattern.source, present: pattern.test(text) }).toEqual({ destination, row: pattern.source, present: true });
      }
      expectPreMoveCopies(rules, result);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("P4 detection: a Python project gets none of the moved stack rows, and core keeps only the neutral principle", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "pyproject.toml": '[project]\nname = "fixture"\ndependencies = ["fastapi>=0.110"]\n',
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    const rules = path.join(metaprojectRoot, "rules");
    for (const destination of ALL_P4_DESTINATIONS) {
      expect({ destination, installed: existsSync(path.join(rules, destination)) }).toEqual({ destination, installed: false });
    }
    expect(existsSync(path.join(rules, "stacks", "python"))).toBe(true);
    // No JS pack and no package.json anywhere one level down: a missed JS
    // detection is not plausible, so every unmodified pre-move copy is removed (RT2-3).
    expectPreMoveCopies(rules, result, false);
    // D4: a core row applies without knowing the language.
    for (const name of ["async-patterns.mdc", "concurrency-patterns.mdc"]) {
      const core = await readFile(path.join(rules, "core", name), "utf8");
      for (const nodeValue of ["Promise.all", "AbortSignal", "AbortController", "event loop", "`wx`"]) {
        expect({ name, nodeValue, present: core.includes(nodeValue) }).toEqual({ name, nodeValue, present: false });
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4: an edited pre-move copy in a project whose stack selects the pack is kept and pointed at the pack path", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ "@nestjs/core": "^10.4.0" }));
  try {
    const edited = path.join(metaprojectRoot, "rules", "core", "nestjs-dto.mdc");
    await writeFile(edited, `${await readFile(edited, "utf8")}\nOur own DTO addition.\n`);
    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(await readFile(edited, "utf8")).toContain("Our own DTO addition.");
    const warnings = result.warnings.filter((warning) => warning.startsWith("rules/core/nestjs-dto.mdc moved"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("carry your edits into rules/project/stacks/nestjs/nestjs-dto.mdc");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4: a project's own override of a rule moved to a pack follows it to rules/project/stacks/<pack>/", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ typescript: "^5.6.0" }));
  try {
    const projectCore = path.join(metaprojectRoot, "rules", "project", "core");
    await mkdir(projectCore, { recursive: true });
    await writeFile(path.join(projectCore, "nestjs-dto.mdc"), "# our DTO rules\n");
    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(existsSync(path.join(projectCore, "nestjs-dto.mdc"))).toBe(false);
    expect(await readFile(path.join(metaprojectRoot, "rules", "project", "stacks", "nestjs", "nestjs-dto.mdc"), "utf8")).toBe("# our DTO rules\n");
    expect(result.notices).toContain(
      "rules/project/core/nestjs-dto.mdc is this project's version of a rule keryx moved to rules/stacks/nestjs/nestjs-dto.mdc; "
        + "moved it to rules/project/stacks/nestjs/nestjs-dto.mdc, where it is read now",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Review round 1 (M1): detection reads the repository root only. A miss must not
// delete a moved rule the project used.

const MARKER_TEXT: Record<string, string> = {
  "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
  "lerna.json": JSON.stringify({ packages: ["apps/*"] }),
  "nx.json": "{}\n",
  "turbo.json": "{}\n",
  "rush.json": JSON.stringify({ projects: [{ packageName: "web", projectFolder: "apps/web" }] }),
};

for (const [marker, text] of Object.entries(MARKER_TEXT)) {
  test(`P4 M1/N-1: a ${marker} workspace root with root devDependencies only selects the packs its sub-packages use`, async () => {
    const { root, metaprojectRoot } = await projectWithStack({
      "package.json": JSON.stringify({ name: "monorepo", private: true, devDependencies: { typescript: "^5.6.0", turbo: "^2.0.0" } }),
      [marker]: text,
      "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { react: "^18.3.1", mobx: "^6.13.0" } }),
    });
    try {
      const result = await installGdskills(metaprojectRoot, "recommended");
      const stacks = path.join(metaprojectRoot, "rules", "stacks");
      const installed = (await readdir(stacks)).filter((name) => !name.startsWith("."));
      expect({ marker, installed: installed.sort() }).toEqual({ marker, installed: ["mobx", "react", "ts-js-node"] });
      expectPreMoveCopies(path.join(metaprojectRoot, "rules"), result);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("P4 N-1: a turbo React+NestJS monorepo installs react, mobx, nestjs and ts-js-node — no Angular, Vue or Next.js rules", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "package.json": JSON.stringify({ name: "monorepo", private: true, devDependencies: { turbo: "^2.0.0" } }),
    "turbo.json": "{}\n",
    "apps/web/package.json": JSON.stringify({ dependencies: { react: "^18.3.1", mobx: "^6.13.0" } }),
    "apps/api/package.json": JSON.stringify({ dependencies: { "@nestjs/core": "^10.4.0" } }),
  });
  try {
    await installGdskills(metaprojectRoot, "recommended");
    const installed = (await readdir(path.join(metaprojectRoot, "rules", "stacks"))).filter((name) => !name.startsWith(".")).sort();
    expect(installed).toEqual(["mobx", "nestjs", "react", "ts-js-node"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 R3-1: a pnpm workspace whose root package.json declares nothing installs only the packs its packages use", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "package.json": JSON.stringify({ name: "monorepo", private: true, scripts: { build: "pnpm -r build" } }),
    "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
    "apps/web/package.json": JSON.stringify({ dependencies: { react: "^18.3.1", mobx: "^6.13.0" } }),
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    const installed = (await readdir(path.join(metaprojectRoot, "rules", "stacks"))).filter((name) => !name.startsWith(".")).sort();
    expect(installed).toEqual(["mobx", "react", "ts-js-node"]);
    expectPreMoveCopies(path.join(metaprojectRoot, "rules"), result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 R3-5: a Go project with a React app two levels down keeps the unmodified moved copies", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "go.mod": "module example.com/app\n\ngo 1.22\n",
    "web/app/package.json": JSON.stringify({ name: "app", dependencies: { react: "^18.3.1" } }),
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    const rules = path.join(metaprojectRoot, "rules");
    expect(existsSync(path.join(rules, "stacks", "react"))).toBe(false);
    for (const entry of P4_MOVES) {
      expect({ file: entry.fileName, kept: existsSync(path.join(rules, "core", entry.fileName)) }).toEqual({ file: entry.fileName, kept: true });
    }
    expectPreMoveCopies(rules, result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 M1: a project with no root package.json (frontend/ + backend/) keeps every unmodified moved copy and is told how to install each pack", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "frontend/package.json": JSON.stringify({ name: "frontend", dependencies: { react: "^18.3.1", mobx: "^6.13.0" } }),
    "backend/package.json": JSON.stringify({ name: "backend", dependencies: { "@nestjs/core": "^10.4.0" } }),
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    const rules = path.join(metaprojectRoot, "rules");
    expect(existsSync(path.join(rules, "stacks", "react"))).toBe(false);
    for (const entry of P4_MOVES) {
      expect(await readFile(path.join(rules, "core", entry.fileName), "utf8")).toBe(await preMoveText(entry.fileName));
    }
    expectPreMoveCopies(rules, result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 M1: once the pack is installed by hand (as --with does), the next update removes the kept core copy", async () => {
  // A NestJS app in a subfolder: root detection misses it, so the copies are kept first.
  const { root, metaprojectRoot } = await projectWithStack({
    "backend/package.json": JSON.stringify({ name: "backend", dependencies: { "@nestjs/core": "^10.4.0" } }),
  });
  try {
    await installGdskills(metaprojectRoot, "recommended");
    const rules = path.join(metaprojectRoot, "rules");
    expect(existsSync(path.join(rules, "core", "nestjs-dto.mdc"))).toBe(true);
    // What `keryx skills install --target keryx-shell --with framework:nestjs` writes.
    await mkdir(path.join(rules, "stacks", "nestjs"), { recursive: true });
    await writeFile(
      path.join(rules, "stacks", "nestjs", "nestjs-dto.mdc"),
      await readFile(path.join(bundledPackRulesPath(bundledStacksSourcePath(), "nestjs"), "nestjs-dto.mdc")),
    );
    const again = await installGdskills(metaprojectRoot, "recommended");
    expect(existsSync(path.join(rules, "core", "nestjs-dto.mdc"))).toBe(false);
    expect(again.notices.some((notice) => notice.startsWith("rules/core/nestjs-dto.mdc moved to rules/stacks/nestjs/nestjs-dto.mdc"))).toBe(true);
    // The other packs are still not installed: their copies stay.
    expect(existsSync(path.join(rules, "core", "code-style-patterns.mdc"))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 T-1: an edited core copy of a rule moved to a pack the stack does not select is kept, and the remedy names a slot that loads", async () => {
  const { root, metaprojectRoot } = await projectWithStack({ "pyproject.toml": '[project]\nname = "fixture"\n' });
  try {
    const edited = path.join(metaprojectRoot, "rules", "core", "code-style-patterns.mdc");
    await writeFile(edited, `${await readFile(edited, "utf8")}\nOur own component rule.\n`);
    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(await readFile(edited, "utf8")).toContain("Our own component rule.");
    const warning = result.warnings.find((text) => text.startsWith("rules/core/code-style-patterns.mdc moved"));
    expect(warning).toContain("differs from every shipped version");
    expect(warning).toContain("carry your edits into rules/project/stacks/react/code-style-patterns.mdc");
    expect(warning).toContain(`\`${stackPackInstallCommand("react")}\``);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 T-4: a MobX-only manifest installs mobx and, through extends, react and ts-js-node", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ mobx: "^6.13.0" }));
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    const stacks = path.join(metaprojectRoot, "rules", "stacks");
    for (const pack of ["mobx", "react", "ts-js-node"]) {
      expect({ pack, installed: existsSync(path.join(stacks, pack)) }).toEqual({ pack, installed: true });
    }
    expect(existsSync(path.join(stacks, "nestjs"))).toBe(false);
    expect(existsSync(path.join(metaprojectRoot, "rules", "core", "code-style-patterns.mdc"))).toBe(false);
    expect(existsSync(path.join(metaprojectRoot, "rules", "core", "mobx-store-template.mdc"))).toBe(false);
    expectPreMoveCopies(path.join(metaprojectRoot, "rules"), result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 T-5: keryx update saves a hand-edited stack rule before replacing it and says where; an unedited older version is replaced silently", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ typescript: "^5.6.0" }));
  try {
    await installGdskills(metaprojectRoot, "recommended");
    const installed = path.join(metaprojectRoot, "rules", "stacks", "ts-js-node", "coding-style.mdc");
    const patterns = path.join(metaprojectRoot, "rules", "stacks", "ts-js-node", "patterns.mdc");
    const bundled = await readFile(path.join(bundledPackRulesPath(bundledStacksSourcePath(), "ts-js-node"), "coding-style.mdc"), "utf8");
    await writeFile(installed, `${bundled}\nOur own team rule.\n`);
    // An older keryx version of patterns.mdc that keryx recorded writing: not an edit.
    const older = "# an older keryx version\n";
    const recordPath = path.join(root, ".metaproject", "data", "gdskills", "stack-rules-installed.json");
    const record = JSON.parse(await readFile(recordPath, "utf8")) as Record<string, string>;
    record[".metaproject/rules/stacks/ts-js-node/patterns.mdc"] = createHash("sha256").update(older).digest("hex");
    await writeFile(recordPath, JSON.stringify(record));
    await writeFile(patterns, older);

    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(await readFile(installed, "utf8")).toBe(bundled);
    const backup = path.join(root, ".metaproject", "data", "gdskills", "stack-rule-backups", "ts-js-node", "coding-style.mdc");
    expect(await readFile(backup, "utf8")).toContain("Our own team rule.");
    const stackWarnings = result.warnings.filter((warning) => warning.startsWith("rules/stacks/"));
    expect(stackWarnings).toEqual([
      "rules/stacks/ts-js-node/coding-style.mdc differed from every version keryx installed there and was replaced by keryx's copy; "
        + "your version is saved at .metaproject/data/gdskills/stack-rule-backups/ts-js-node/coding-style.mdc — carry your edits into "
        + "rules/project/stacks/ts-js-node/coding-style.mdc, which keryx reads in place of the pack's copy",
    ]);
    expect(existsSync(path.join(root, ".metaproject", "data", "gdskills", "stack-rule-backups", "ts-js-node", "patterns.mdc"))).toBe(false);
    // A third run is quiet: everything matches what keryx recorded.
    const third = await installGdskills(metaprojectRoot, "recommended");
    expect(third.warnings.filter((warning) => warning.startsWith("rules/stacks/"))).toEqual([]);

    // A second hand edit never overwrites the first backup (RT2-4).
    await writeFile(installed, `${bundled}\nA later team rule.\n`);
    const fourth = await installGdskills(metaprojectRoot, "recommended");
    expect(await readFile(backup, "utf8")).toContain("Our own team rule.");
    expect(await readFile(`${backup}.1`, "utf8")).toContain("A later team rule.");
    expect(fourth.warnings.filter((warning) => warning.startsWith("rules/stacks/"))[0]).toContain(
      "saved at .metaproject/data/gdskills/stack-rule-backups/ts-js-node/coding-style.mdc.1",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a hand-edited stack rule that cannot be saved is left as it is, with a warning, and the next update tries again", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ typescript: "^5.6.0" }));
  try {
    await installGdskills(metaprojectRoot, "recommended");
    const rules = path.join(metaprojectRoot, "rules", "stacks", "ts-js-node");
    const data = path.join(metaprojectRoot, "data", "gdskills");
    const installed = path.join(rules, "coding-style.mdc");
    const bundled = await readFile(installed, "utf8");
    const patterns = await readFile(path.join(rules, "patterns.mdc"), "utf8");
    const key = ".metaproject/rules/stacks/ts-js-node/coding-style.mdc";
    const recordPath = path.join(data, "stack-rules-installed.json");
    // As an earlier version recorded it, so a wrong new entry would show.
    const record = { ...(JSON.parse(await readFile(recordPath, "utf8")) as Record<string, string>), [key]: "0".repeat(64) };
    await writeFile(recordPath, JSON.stringify(record));
    await writeFile(installed, "our own team rule\n");
    await rm(path.join(rules, "patterns.mdc"));
    await writeFile(path.join(data, "stack-rule-backups"), "in the way");

    const stackWarnings = async (): Promise<string[]> =>
      (await installGdskills(metaprojectRoot, "recommended")).warnings.filter((warning) => warning.startsWith("rules/stacks/"));
    const [warning, ...others] = await stackWarnings();
    expect(others).toEqual([]);
    expect(warning).toStartWith("rules/stacks/ts-js-node/coding-style.mdc was not updated: it differs from every version");
    expect(warning).toContain("it is left as it is, and the next `keryx update` tries again");
    expect(await readFile(installed, "utf8")).toBe("our own team rule\n");
    // The pack's other rules are installed.
    expect(await readFile(path.join(rules, "patterns.mdc"), "utf8")).toBe(patterns);
    expect((JSON.parse(await readFile(recordPath, "utf8")) as Record<string, string>)[key]).toBe("0".repeat(64));

    await rm(path.join(data, "stack-rule-backups"));
    expect((await stackWarnings())[0]).toContain("your version is saved at");
    expect(await readFile(installed, "utf8")).toBe(bundled);
    expect(await readFile(path.join(data, "stack-rule-backups", "ts-js-node", "coding-style.mdc"), "utf8")).toBe("our own team rule\n");

    // Line ends and a BOM alone are no edit.
    await writeFile(installed, `\ufeff${bundled.replaceAll("\n", "\r\n")}`);
    expect(await stackWarnings()).toEqual([]);

    if (process.getuid?.() !== 0) {
      await writeFile(installed, "unreadable\n");
      await chmod(installed, 0o000);
      const [unreadable] = await stackWarnings();
      await chmod(installed, 0o644);
      expect(unreadable).toContain("coding-style.mdc was not updated: it could not be read to be saved (EACCES)");
      expect(await readFile(installed, "utf8")).toBe("unreadable\n");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 LS-3: an unreadable bundled stacks/ tree is reported, and no unmodified moved copy is removed", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ react: "^18.3.1", typescript: "^5.6.0" }));
  try {
    const result = await installBundledRules(metaprojectRoot, { stacksSourceRoot: path.join(root, "no-such-stacks") });
    expect(result.warning).toContain("the bundled stack packs at");
    expect(result.warning).toContain("could not be read (ENOENT)");
    for (const entry of P4_MOVES) {
      expect({ file: entry.fileName, kept: existsSync(path.join(metaprojectRoot, "rules", "core", entry.fileName)) }).toEqual({ file: entry.fileName, kept: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 LS-7: a pre-P4 flat .claude/rules copy of a moved rule is reported, not deleted", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    ...pkg({ react: "^18.3.1", typescript: "^5.6.0" }),
    ".claude/rules/code-style-patterns.mdc": await preMoveText("code-style-patterns.mdc"),
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(existsSync(path.join(root, ".claude", "rules", "code-style-patterns.mdc"))).toBe(true);
    expect(result.warnings).toContain(
      ".claude/rules/code-style-patterns.mdc is a copy of a core rule from before keryx moved it to the react stack pack; Claude still "
        + "loads it, with rows keryx has since moved — delete it, and if the project uses react run "
        + "`keryx skills install --profile core --target claude --with framework:react` to get .claude/rules/react-code-style-patterns.mdc",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 N-5: a project's own .claude/rules file that shares a moved rule's name is not reported", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    ...pkg({ react: "^18.3.1", typescript: "^5.6.0" }),
    ".claude/rules/code-style-patterns.mdc": "# our own component style\n",
  });
  try {
    const result = await installGdskills(metaprojectRoot, "recommended");
    expect(result.warnings.filter((warning) => warning.startsWith(".claude/rules/"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P4 RT2-2: in a project whose pack was not detected, a ui_component task still loads the kept core copy, and a flat override replaces it", async () => {
  const { root, metaprojectRoot } = await projectWithStack({
    "frontend/package.json": JSON.stringify({ name: "frontend", dependencies: { react: "^18.3.1", mobx: "^6.13.0" } }),
    "frontend/src/Button.tsx": "export const Button = () => null;\n",
  });
  try {
    await installGdskills(metaprojectRoot, "recommended");
    const kept = ".metaproject/rules/core/code-style-patterns.mdc";
    const input = { projectRoot: root, for: "implement" as const, files: ["frontend/src/Button.tsx"], taskType: "ui_component" };
    const before = await resolveProjectContext(input);
    expect(before.entries.find((entry) => entry.path === kept)).toMatchObject({ reason: "bundled-default", tier: "must_read" });
    // A store task loads the kept MobX template too.
    const store = await resolveProjectContext({ ...input, taskType: "store_logic" });
    expect(store.entries.some((entry) => entry.path === ".metaproject/rules/core/mobx-store-template.mdc")).toBe(true);

    await mkdir(path.join(metaprojectRoot, "rules", "project"), { recursive: true });
    await writeFile(path.join(metaprojectRoot, "rules", "project", "code-style-patterns.mdc"), "# our component rules\n");
    const after = await resolveProjectContext(input);
    expect(after.entries.find((entry) => entry.path === ".metaproject/rules/project/code-style-patterns.mdc")?.shadows).toBe(kept);
    expect(after.entries.some((entry) => entry.path === kept)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Review round 1 (M2, M3): the resolver on a real install, real pack frontmatter.

test("P4 M3: a .tsx task reaches the ts-js-node `!`/`any` rows, by glob and by the ui_component task type", async () => {
  const { root, metaprojectRoot } = await projectWithStack(pkg({ react: "^18.3.1", mobx: "^6.13.0", typescript: "^5.6.0" }));
  try {
    await installGdskills(metaprojectRoot, "recommended");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "Button.tsx"), "export const Button = () => null;\n");
    for (const input of [{ files: ["src/Button.tsx"] }, { files: [], taskType: "ui_component" }]) {
      const resolved = await resolveProjectContext({ projectRoot: root, for: "implement", ...input });
      const coding = resolved.entries.find((entry) => entry.path === ".metaproject/rules/stacks/ts-js-node/coding-style.mdc");
      expect({ input, tier: coding?.tier }).toEqual({ input, tier: "must_read" });
      expect(await readFile(path.join(root, coding!.path), "utf8")).toMatch(/^\| `!` on a value the types allow to be missing/m);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const slot of ["code-style-patterns.mdc", "core/code-style-patterns.mdc", "stacks/react/code-style-patterns.mdc"]) {
  test(`P4 M2: a project override at rules/project/${slot} replaces the react pack's copy, as a flat override replaced the core copy before the move`, async () => {
    const { root, metaprojectRoot } = await projectWithStack(pkg({ react: "^18.3.1", typescript: "^5.6.0" }));
    try {
      await installGdskills(metaprojectRoot, "recommended");
      const override = path.join(metaprojectRoot, "rules", "project", slot);
      await mkdir(path.dirname(override), { recursive: true });
      await writeFile(override, "# our component rules\n");
      const packCopy = ".metaproject/rules/stacks/react/code-style-patterns.mdc";
      for (const input of [{ files: [], taskType: "ui_component" }, { files: ["src/Card.tsx"] }]) {
        const resolved = await resolveProjectContext({ projectRoot: root, for: "implement", ...input });
        const ours = resolved.entries.find((entry) => entry.path === `.metaproject/rules/project/${slot}`);
        expect({ input, shadows: ours?.shadows }).toEqual({ input, shadows: packCopy });
        expect({ input, packListed: resolved.entries.some((entry) => entry.path === packCopy) }).toEqual({ input, packListed: false });
      }
      // A task that selects no react rule does not pull the override in either.
      const backend = await resolveProjectContext({ projectRoot: root, for: "implement", files: ["src/server.ts"] });
      expect(backend.entries.some((entry) => entry.path === `.metaproject/rules/project/${slot}`)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("P4: an override whose pack slot is blocked by a file is kept and reported, not dropped", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-p4-override-"));
  try {
    const rulesRoot = path.join(root, "rules");
    await mkdir(path.join(rulesRoot, "project", "core"), { recursive: true });
    await writeFile(path.join(rulesRoot, "project", "core", "nestjs-dto.mdc"), "# ours\n");
    await writeFile(path.join(rulesRoot, "project", "stacks"), "not a directory\n");
    const entry = MOVED_RULES.find((candidate) => candidate.fileName === "nestjs-dto.mdc")!;
    expect(await migrateMovedRuleOverrides(rulesRoot, [entry])).toEqual([
      { fileName: "nestjs-dto.mdc", movedTo: "stacks/nestjs/nestjs-dto.mdc", action: "kept-error", errorCode: "ENOTDIR" },
    ]);
    expect(await readFile(path.join(rulesRoot, "project", "core", "nestjs-dto.mdc"), "utf8")).toBe("# ours\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
