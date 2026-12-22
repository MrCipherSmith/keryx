// A shell command or patch that reaches the owner's memory or the assistant's config folder asks in every mode, however
// the path is spelled (PR #1743 review, major 3).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { touchesAgentCredentials } from "./command-risk";
import { commandTouchesOwnerFiles, pathsTouchOwnerFiles, type OwnerFilesDeps } from "./owner-files";
import { classifyPatchRisk } from "./patch-risk";

let base: string;
let workspace: string;
let project: string;
let deps: OwnerFilesDeps;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-owner-files-")));
  workspace = path.join(base, "home", ".keryx", "assistant");
  project = path.join(base, "home", "work", "app");
  for (const dir of [workspace, project, path.join(base, "home", ".keryx", "memory", "decisions"), path.join(base, "data", "keryx", "assistant")]) mkdirSync(dir, { recursive: true });
  deps = { env: { HOME: path.join(base, "home"), KERYX_HOME: path.join(base, "home") }, configDir: path.join(base, "data", "keryx") };
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("a shell command", () => {
  test("that reaches either folder is seen in every relative spelling", () => {
    for (const command of [
      "rm ../memory/decisions/assistant-preference-pref-abcdefgh.md",
      "cd ../memory/decisions && rm *.md",
      "cd .. && cp /tmp/x.md memory/decisions/",
      "cp -r /tmp/keryx-tree ..",
      "rm ../m*/decisions/x.md",
      "rm ../mem''ory/decisions/x.md",
      "echo x > ../memory/decisions/x.md",
      "tee ~/.keryx/memory/decisions/x.md",
      'tee "$HOME/.keryx/memory/decisions/x.md"',
      "cp /tmp/p.json ../../../data/keryx/assistant/preferences.json",
      "cd ../../../data && cp /tmp/p.json keryx/assistant/preferences.json",
      "cp /tmp/rights.json ../../../data/keryx/assistant",
      "sh -c 'rm ../memory/decisions/x.md'",
    ]) {
      expect({ command, asks: commandTouchesOwnerFiles(command, workspace, deps) }).toEqual({ command, asks: true });
    }
  });

  test("through a link that is already there is seen too", () => {
    symlinkSync(path.join(base, "home", ".keryx", "memory"), path.join(workspace, "m"));
    expect(commandTouchesOwnerFiles("rm m/decisions/x.md", workspace, deps)).toBe(true);
  });

  test("of ordinary project work is not", () => {
    for (const command of ["bun test src/memory/write.test.ts", "git status && git diff", "rm -r memory/decisions", "ls ..", "cat src/assistant/preferences.ts", "echo a/b/c", "cd src && ls"]) {
      expect({ command, asks: commandTouchesOwnerFiles(command, project, deps) }).toEqual({ command, asks: false });
    }
    expect(commandTouchesOwnerFiles("ls . && cat notes.txt", workspace, deps)).toBe(false);
  });
});

test("the absolute names ask from any folder, whatever the config dir is", () => {
  for (const command of ["rm ~/.keryx/memory/decisions/x.md", "cp a keryx/assistant/preferences.json", "cat x > keryx/assistant/rights.json"]) expect(touchesAgentCredentials(command)).toBe(true);
});

test("a patch into either folder is flagged; one inside the project is not", () => {
  const patchOf = (target: string) => `--- /dev/null\n+++ b/${target}\n@@ -0,0 +1 @@\n+x\n`;
  // Applied in the folder above, so the target needs no `..`.
  expect(classifyPatchRisk(patchOf("memory/decisions/x.md"), path.join(base, "home", ".keryx"), deps).credentials).toBe(true);
  expect(classifyPatchRisk(patchOf("assistant/preferences.json"), path.join(base, "data", "keryx"), deps).credentials).toBe(true);
  expect(classifyPatchRisk(patchOf("memory/decisions/x.md"), project, deps).credentials).toBe(false);
  symlinkSync(path.join(base, "home", ".keryx", "memory"), path.join(workspace, "m"));
  expect(pathsTouchOwnerFiles(["m/decisions/x.md"], workspace, deps)).toBe(true);
});
