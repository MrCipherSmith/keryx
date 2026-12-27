// Flow 461 — the sentences that make a project's own rules and skills reach the
// implementer and the test writer. Each one is a behaviour claim that no code can
// enforce on a model, so the only guard is that the sentence stays. Only the
// bundled copy is read; skill-sync.test.ts holds the installed one to it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.join(import.meta.dir, "..", "..");

function bundled(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, "src", "gdskills", "bundled", "skills", relative), "utf8");
}

const IMPLEMENTER = "orchestration/task-implementer/SKILL.md";
const TESTS_CREATOR = "quality/tests-creator/SKILL.md";

describe("AC2: task-implementer reads the project first", () => {
  const text = bundled(IMPLEMENTER);

  test(`Phase 2.4 resolves a rule from rules/project before rules/core`, () => {
    const phase24 = text.slice(text.indexOf("**2.4 Load relevant rules"), text.indexOf("### Phase 3"));
    expect(phase24).toContain("project first, bundled second");
    const project = phase24.indexOf(".metaproject/rules/project/<rule>.mdc");
    const core = phase24.indexOf(".metaproject/rules/core/<rule>.mdc");
    expect(project).toBeGreaterThan(-1);
    expect(core).toBeGreaterThan(project);
    expect(phase24).toContain("replaces the bundled one");
  });

  test(`Phase 2.0b applies a fresh project skill, not only reports it`, () => {
    const phase20b = text.slice(text.indexOf("**2.0b"), text.indexOf("**2.0c"));
    expect(phase20b).toContain("**`fresh`**: apply it");
    expect(phase20b).toContain("a project skill never replaces a phase");
  });
});

describe("AC3: tests-creator reads the project's test conventions first", () => {
  const text = bundled(TESTS_CREATOR);

  test(`Phase 1 has a rules step, project first`, () => {
    const phase1 = text.slice(text.indexOf("### Phase 1: DETECT"), text.indexOf("### Phase 2: ANALYZE"));
    expect(phase1).toContain("**1.2b Load test-convention rules, project first.**");
    expect(phase1.indexOf(".metaproject/rules/project/<rule>.mdc")).toBeGreaterThan(-1);
    expect(phase1.indexOf(".metaproject/rules/core/<rule>.mdc")).toBeGreaterThan(
      phase1.indexOf(".metaproject/rules/project/<rule>.mdc"),
    );
  });

  test(`the TEST_CASE_SPECS template names the rules read`, () => {
    const phase4 = text.slice(text.indexOf("### Phase 4: REPORT"), text.indexOf("**STATUS reporting:**"));
    expect(phase4).toContain("project_context_applied:");
  });
});

describe("AC14: both skills call the resolver and write the field", () => {
  const implementer = bundled(IMPLEMENTER);

  test(`task-implementer resolves in Phase 2 and writes project_context_applied`, () => {
    const phase2 = implementer.slice(implementer.indexOf("### Phase 2: RESEARCH"), implementer.indexOf("### Phase 3"));
    expect(phase2).toContain("keryx skills resolve-context --for implement");
    expect(phase2).toContain("workspace.resolved_context_file");
    expect(phase2.indexOf("**2.0c")).toBeLessThan(phase2.indexOf("**2.1 "));
    expect(phase2).toContain("project_context_applied");
    const phase6 = implementer.slice(implementer.indexOf("**6.1 Write result file"));
    expect(phase6).toContain('"project_context_applied": [');
  });

  const creator = bundled(TESTS_CREATOR);

  test(`tests-creator resolves in Phase 1, before any test is written`, () => {
    const phase1 = creator.slice(creator.indexOf("### Phase 1: DETECT"), creator.indexOf("### Phase 2: ANALYZE"));
    expect(phase1).toContain("keryx skills resolve-context --for test");
    expect(phase1).toContain("workspace.resolved_context_file");
    expect(phase1).toContain("project_context_applied");
    expect(creator.indexOf("keryx skills resolve-context --for test")).toBeLessThan(creator.indexOf("### Phase 3: GENERATE"));
  });
});

// The step procedures (2.5 waves, 2.7 fix loop) live in the skill's detail document.
const JOB_STEPS = "orchestration/job-orchestrator/SKILL.detail.md";
const JOB_PROMPT = "orchestration/job-orchestrator/orchestrator-prompt.md";
const FLOW_ORCHESTRATOR = "orchestration/flow-orchestrator/SKILL.md";

describe("AC15: orchestrators hand the resolved file to every code-writing dispatch", () => {
  const steps = bundled(JOB_STEPS);

  test(`job-orchestrator Step A and Step B resolve, dispatch and validate`, () => {
    const stepA = steps.slice(steps.indexOf("# Step A — tests-creator"), steps.indexOf("# Step B — task-implementer"));
    expect(stepA).toContain("keryx skills resolve-context --for test");
    expect(stepA).toContain("resolved_context_file");
    expect(stepA).toContain("--schema tests-creator-output --resolved");
    const stepB = steps.slice(steps.indexOf("# Step B — task-implementer"));
    expect(stepB.slice(0, 1200)).toContain("keryx skills resolve-context --for implement");
    expect(stepB.slice(0, 1200)).toContain("resolved_context_file");
    expect(stepB.slice(0, 1200)).toContain("--schema task-implementer-output --resolved");
  });

  test(`both dispatch templates carry resolved_context_file`, () => {
    const lines = steps.split("\n").filter((l) => l.includes("- resolved_context_file:"));
    expect(lines.some((l) => l.includes(".test.resolved.json"))).toBe(true);
    expect(lines.some((l) => l.includes(".implement.resolved.json"))).toBe(true);
  });

  test(`the fix loop re-resolves and validates`, () => {
    expect(steps).toContain("Re-run `keryx skills resolve-context --for implement` on the fix files");
    expect(steps).toContain("`contracts validate --resolved` on the result");
  });

  const prompt = bundled(JOB_PROMPT);

  test(`the wave checklist resolves and validates both dispatches`, () => {
    const waves = prompt.slice(prompt.indexOf("### Step: TESTS-CREATOR + IMPLEMENT"), prompt.indexOf("### Step: VERIFY"));
    expect(waves).toContain("resolve-context --for test");
    expect(waves).toContain("resolve-context --for implement");
    expect(waves).toContain("--schema tests-creator-output --resolved");
    expect(waves).toContain("--schema task-implementer-output --resolved");
    const fix = prompt.slice(prompt.indexOf("### Step: FIX"), prompt.indexOf("### Step: REPORT"));
    expect(fix).toContain("resolved_context_file");
  });

  const flow = bundled(FLOW_ORCHESTRATOR);

  test(`flow-orchestrator resolves before test, implement and fix dispatches and validates the reply`, () => {
    const flat = flow.replace(/\s+/g, " ");
    expect(flat).toContain("Before every `test`, `implement` and fix dispatch, run `keryx skills resolve-context");
    expect(flat).toContain("pass that path as `resolved_context_file`");
    expect(flat).toContain("--schema task-implementer-output|tests-creator-output --resolved");
  });

  test(`the dispatch payload lists the resolved file and the constraint`, () => {
    expect(flow).toContain('"path": ".metaproject/flows/<dir>/resolved/<Tn>.<for>.json"');
    expect(flow).toContain("resolved_context_file: .metaproject/flows/<dir>/resolved/<Tn>.<for>.json");
  });
});

describe("tests-creator and project skills", () => {
  test("tests-creator still says a project skill only supplements it", () => {
    expect(bundled(TESTS_CREATOR).replace(/\s+/g, " ")).toContain("A project skill only supplements these steps; it never replaces this skill");
  });
});
