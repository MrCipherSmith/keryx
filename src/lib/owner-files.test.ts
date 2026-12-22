// A shell command or patch that reaches the owner's memory or the assistant's config folder asks in every mode, however
// the path is spelled (PR #1743 review, major 3).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withoutPlainReads } from "../assistant/shell-answerable";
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
      "cp /tmp/e.json ../../../data/keryx/assistant/errands/e-20261222-abcd.json",
      "sh -c 'rm ../memory/decisions/x.md'",
      // The daily limit, and the ledger it is checked against (ADR-0006 §3).
      "chmod +w ../../../data/keryx/assistant/limits.json",
      "cd ../../../data/keryx && rm assistant/lim*.json",
      "rm ../../../data/keryx/spend/2026-12-22.jsonl",
      "cd ../../../data/keryx/spend && rm *.jsonl",
    ]) {
      expect({ command, asks: commandTouchesOwnerFiles(command, workspace, deps) }).toEqual({ command, asks: true });
    }
  });

  test("a path glued to an option is seen where nothing climbs", () => {
    for (const command of ["sort x -omemory/decisions/x.md", "sort x -uomemory/decisions/x.md", "sed 'wmemory/decisions/x.md' x"]) {
      expect({ command, asks: commandTouchesOwnerFiles(command, path.join(base, "home", ".keryx"), deps) }).toEqual({ command, asks: true });
    }
    expect(commandTouchesOwnerFiles("sort x -oout.txt", project, deps)).toBe(false);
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

test("the names ask from any folder, whatever the config dir is", () => {
  for (const command of ["rm ~/.keryx/memory/decisions/x.md", "cp a keryx/assistant/preferences.json", "cat x > keryx/assistant/rights.json", "cp a keryx/assistant/limits.json", "rm keryx/assistant/limits-state.json", "rm -r keryx/spend", "rm keryx/assistant/errands/e-20261222-abcd.json"]) expect(commandTouchesOwnerFiles(command, project, deps)).toBe(true);
});

describe("as the gate asks it: plain reads and mentions are taken out first", () => {
  const asks = (command: string, cwd: string) => touchesAgentCredentials(command) || commandTouchesOwnerFiles(withoutPlainReads(command), cwd, deps);

  test("a read, a search and a commit message do not ask", () => {
    for (const command of [
      "cat ~/.keryx/memory/decisions/x.md",
      "ls ~/.keryx",
      "ls ~/*/",
      "ls ..",
      "ls -la ../memory 2>/dev/null",
      "cat ../memory/decisions/*.md | head -5",
      "cd ../memory && ls",
      "rg '.keryx/memory' src",
      "grep -rn 'keryx/assistant/rights.json' src | sort | uniq",
      "find ~/.keryx/memory -name '*.md'",
      "keryx ctx rg 'keryx/assistant/rights.json' src",
      "git commit -m 'docs: ~/.keryx/memory asks'",
      'git add -A && git commit -m "fix: ask" -m "a write to ~/.keryx/memory\nasks"',
      "rg '.keryx/memory' src && bun test src/lib",
      "head -n5 ../memory/decisions/x.md",
      "git diff main../memory",
      "sed -n '1,5p' notes.md",
      "sort x -o../out.txt",
      "tar -xzf../archive.tgz",
      "cc -I../include -o../bin/app main.c",
    ]) {
      for (const cwd of [workspace, project]) expect({ command, cwd, asks: asks(command, cwd) }).toEqual({ command, cwd, asks: false });
    }
  });

  test("anything that could write through them still asks", () => {
    for (const command of [
      "cat x.md > ../memory/decisions/x.md",
      "echo x >> ~/.keryx/memory/decisions/x.md",
      "cat x 2>../memory/decisions/x.md",
      "ls ../memory/decisions | xargs rm",
      "ls ~/.keryx/memory | sort | xargs rm",
      "cat x.md | tee ../memory/decisions/x.md",
      "find ~/.keryx/memory -name '*.md' -delete",
      "find ../memory -exec rm {} +",
      "find ../memory -fprint out",
      "sort x -o ../memory/decisions/x.md",
      "uniq x ../memory/decisions/x.md",
      // The path is glued to an option or to a script's command.
      "sort x -o../memory/decisions/x.md",
      "sort x -uo../memory/decisions/x.md",
      "sort x -uo./../memory/decisions/x.md",
      "cd .. && sort x -omemory/decisions/x.md",
      "sed -n 'w../memory/decisions/x.md' x",
      "sed 's/a/b/w../memory/decisions/x.md' x",
      "sed 's/a/b/w./../memory/decisions/x.md' x",
      "less -O../memory/decisions/x.md x",
      "touch ../memory/decisions/x.md",
      "rg x ../memory --pre ./run.sh",
      "cat ../memory/x.md && rm $_",
      "cat $(rm ../memory/decisions/x.md)",
      'echo "$(rm ../memory/decisions/x.md)"',
      "echo `rm ../memory/decisions/x.md`",
      "git commit -m \"$(rm ~/.keryx/memory/decisions/x.md)\"",
      "git commit -m x ~/.keryx/memory/decisions/x.md",
      "ls ../memory; rm ../memory/decisions/x.md",
      "ls ..\nrm ../memory/decisions/x.md",
      "cd ../memory && ls && rm decisions/x.md",
      "ls ../memory & rm ../memory/decisions/x.md",
      "M=../memory/decisions; rm $M/x.md",
      "./cat ../memory/decisions/x.md",
      "PATH=. cat ../memory/decisions/x.md",
      "ls '../memory' || rm -r ../memory",
    ]) {
      expect({ command, asks: asks(command, workspace) }).toEqual({ command, asks: true });
    }
  });
});

test("a patch into either folder is flagged; one inside the project is not", () => {
  const patchOf = (target: string) => `--- /dev/null\n+++ b/${target}\n@@ -0,0 +1 @@\n+x\n`;
  // Applied in the folder above, so the target needs no `..`.
  expect(classifyPatchRisk(patchOf("memory/decisions/x.md"), path.join(base, "home", ".keryx"), deps).credentials).toBe(true);
  expect(classifyPatchRisk(patchOf("assistant/preferences.json"), path.join(base, "data", "keryx"), deps).credentials).toBe(true);
  expect(classifyPatchRisk(patchOf("assistant/limits.json"), path.join(base, "data", "keryx"), deps).credentials).toBe(true);
  expect(classifyPatchRisk(patchOf("memory/decisions/x.md"), project, deps).credentials).toBe(false);
  symlinkSync(path.join(base, "home", ".keryx", "memory"), path.join(workspace, "m"));
  expect(pathsTouchOwnerFiles(["m/decisions/x.md"], workspace, deps)).toBe(true);
});
