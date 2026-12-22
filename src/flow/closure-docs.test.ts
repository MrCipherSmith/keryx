// Flow 565, AC7: the shipped agent guidance says when to offer `flow close`, how
// to pick a kind, and what an agent must never do around a flow package. The
// statements are checked in the bundled skill file, the `flow/complete`
// template and the installed copies, so a reworded or dropped line fails here.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderFlowCompleteSkill, renderFlowSkillRouter, renderTasksManifest } from "./templates";

const REPO = path.resolve(import.meta.dir, "..", "..");
const read = (relative: string): Promise<string> => readFile(path.join(REPO, relative), "utf8");

/** Collapse line wraps so a statement may be wrapped in the source file. */
const flat = (text: string): string => text.replace(/\s+/g, " ");

const BUNDLED_EXCEPTIONS = "src/gdskills/bundled/skills/orchestration/flow-orchestrator/completion-exceptions.md";
const INSTALLED_EXCEPTIONS = ".metaproject/skills/gdskills/orchestration/flow-orchestrator/completion-exceptions.md";

/** Each statement the guidance must carry, as a pattern over wrap-collapsed text. */
const STATEMENTS: ReadonlyArray<[string, RegExp]> = [
  ["offer flow close", /offer `flow close`/],
  ["the flow_close card in keryx shell", /`flow_close` card/],
  ["the exact terminal command elsewhere", /keryx flow close <id> --kind <landed\|abandoned\|superseded> --reason "<why>"/],
  ["run it once for the exact question", /[Rr]un .*once.* prints the failing gates and the exact question/],
  ["ask that text word for word", /ask the operator that text word for word/],
  ["never answer the prompt", /If it opens a prompt instead, never answer it: stop the command and ask the operator/],
  ["an answer works once", /An answer closes or reopens a flow once/],
  ["no question in an unattended run", /In an unattended run both are refused without a question/],
  ["what a closed flow refuses", /the task verbs, `flow ac confirm`, `flow ac update`, `flow ac reseal` and `flow base set` refuse it/],
  ["pass the answer back", /`--answered-by`, `--question-text` and `--answer-text`/],
  ["landed", /`landed` when the change reached the base branch outside this flow/],
  ["abandoned", /`abandoned` when the work was dropped/],
  ["superseded", /`superseded` when another flow or PR replaces it/],
  ["suggest local package storage to the operator", /suggest to the operator that (they )?set `flow\.package_storage` to `local`/],
  ["never commit the package to a side branch", /Never: commit the flow package to a side branch/],
  ["never edit flow.json", /edit `flow\.json`/],
  ["never git add -f", /`git add -f`/],
  ["never rewrite criteria to fit the result", /rewrite acceptance criteria to fit the result/],
  ["never change package_storage yourself", /change `flow\.package_storage` yourself/],
  ["never ask to commit the package in local mode", /ask to commit the package once `flow\.package_storage` is `local`/],
];

/** The workarounds that must be forbidden inside the "Never:" sentence itself. */
const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ["commit the package to a side branch", /commit the flow package to a side branch/],
  ["edit flow.json", /edit `flow\.json`/],
  ["git add -f", /`git add -f`/],
  ["rewrite criteria to fit the result", /rewrite acceptance criteria to fit the result/],
  ["change package_storage", /change `flow\.package_storage` yourself/],
  ["ask to commit in local mode", /ask to commit the package once `flow\.package_storage` is `local`/],
];

function expectAll(label: string, text: string): void {
  const collapsed = flat(text);
  // A sentence ends at a period before a space; `flow.json` does not end it.
  const never = /Never: .*?\.(?= |$)/.exec(collapsed)?.[0] ?? "";
  for (const [name, pattern] of FORBIDDEN) {
    expect({ label, name, inNever: pattern.test(never) }).toEqual({ label, name, inNever: true });
  }
  for (const [name, pattern] of STATEMENTS) {
    expect({ label, name, found: pattern.test(collapsed) }).toEqual({ label, name, found: true });
  }
}

test("AC7: the bundled completion-exceptions.md carries every statement", async () => {
  expectAll("bundled completion-exceptions.md", await read(BUNDLED_EXCEPTIONS));
});

test("AC7: the flow/complete template carries every statement", () => {
  expectAll("flow/complete template", renderFlowCompleteSkill());
});

test("AC7: flow/complete step 3 covers local storage beside its git add instruction", () => {
  const skill = flat(renderFlowCompleteSkill());
  const step = skill.slice(skill.indexOf("3. Verify that the PR"), skill.indexOf("4. Gates fail"));
  expect(step).toContain("`git add .metaproject/flows/<dir>");
  expect(step).toContain('With `flow.package_storage: "local"` there is nothing to commit');
  expect(step).toMatch(/if the folder is not ignored, `git add/);
  expect(step).toContain("never `git add -f`");
});

test("AC7: the installed copies match what ships", async () => {
  expect(await read(INSTALLED_EXCEPTIONS)).toBe(await read(BUNDLED_EXCEPTIONS));
  expect(await read(".metaproject/skills/flow/complete.md")).toBe(renderFlowCompleteSkill());
  expect(await read(".metaproject/skills/flow/SKILL.md")).toBe(renderFlowSkillRouter());
  expect(await read(".metaproject/modules/tasks.md")).toBe(renderTasksManifest());
});

test("AC7: the tasks module names flow close and flow reopen", () => {
  const manifest = flat(renderTasksManifest());
  expect(manifest).toContain("keryx flow close <id> --kind <landed|abandoned|superseded>");
  expect(manifest).toContain("keryx flow reopen <id> --reason");
  expect(manifest).toContain("`flow.package_storage");
});

test("AC9: the changelog and the flow guide warn that older builds read a closed package as active", async () => {
  const changelog = flat(await read("CHANGELOG.md"));
  const unreleased = changelog.slice(changelog.indexOf("## [Unreleased]"), changelog.indexOf("## [0."));
  expect(unreleased).toContain("`keryx flow close");
  expect(unreleased).toContain("`keryx flow reopen");
  expect(unreleased).toContain("`closed` status");
  expect(unreleased).toContain("`flow.package_storage`");
  expect(unreleased).toMatch(/Older keryx builds read a `closed` package as active and allow `flow block` on it/);

  const guide = flat(await read("docs/docs/complete-setup-and-agent-workflows.md"));
  expect(guide).toContain("`flow close --kind landed|abandoned|superseded`");
  expect(guide).toContain("`flow reopen`");
  expect(guide).toContain("`flow.package_storage`");
  expect(guide).toMatch(/Older keryx builds do not know `closed`: they read a closed package as active and allow `flow block` on it/);
});

test("the CLI reference and the flow guide name every command a closed flow refuses", async () => {
  const reference = flat(await read("docs/docs/cli-reference.md"));
  expect(reference).toContain(
    "`flow task add`, `task done`, `task attempt` and `task depends`, `flow ac confirm`, `ac update` and `ac reseal`, and `flow base set` refuse it",
  );
  const guide = flat(await read("docs/docs/complete-setup-and-agent-workflows.md"));
  expect(guide).toContain("`flow task add|done|attempt|depends`, `flow ac confirm|update|reseal` and `flow base set` refuse it");
});
