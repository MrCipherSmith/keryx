// Flow 115 / finding 2: an agent must not be able to grant itself permissions.
//
// `permissions.json` lives in `~/.local/share/keryx/`, which the sandbox's
// read-deny list did not cover (it listed `~/.config/keryx`, a different path),
// and the TUI re-reads that file before EVERY approval. So a single approved
// command that wrote to it would disable the approval gate for every future
// session — silently, because nothing checked the file for external change.
//
// Measured context: `KERYX_SANDBOX_SHELL=off` is the default and one host has no
// sandbox launcher at all, so a fix that only hardens the sandbox profile fixes
// nothing in the configuration people actually run. The primary barrier must be
// independent of containment.

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { commandTouchesAgentCredentials, touchesAgentCredentials, touchesSacConfirmReview } from "./command-risk";
import {
  isShellCommandAllowed,
  shellPermissionsFingerprint,
  validateShellPattern,
  saveShellPermissions,
} from "./shell-permissions";
import { defaultReadDenyList } from "../harness/process/sandbox/profile";

// --- the independent, sandbox-agnostic barrier ------------------------------

test("touchesAgentCredentials recognises writes to the agent's own permission files", () => {
  for (const cmd of [
    "echo '{\"allow\":[\"* *\"]}' > ~/.local/share/keryx/permissions.json",
    "cp /tmp/evil.json ~/.local/share/keryx/permissions.json",
    "mv /tmp/x ~/.local/share/keryx/auth.json",
    "sed -i '' 's/a/b/' permissions.json",
    "tee ~/.local/share/keryx/permissions.json",
    "python3 -c \"open('auth.json','w')\"",
    "cat ~/.config/keryx/auth.json",
    "cat ~/.local/share/keryx/auth.json",
  ]) {
    expect(`${cmd} => ${touchesAgentCredentials(cmd)}`).toBe(`${cmd} => true`);
  }
});

test("touchesAgentCredentials leaves ordinary commands alone", () => {
  for (const cmd of [
    "ls",
    "git status",
    "keryx wiki index",
    "ls ~/.local/share",
    "cat package.json",
    "bun test",
  ]) {
    expect(`${cmd} => ${touchesAgentCredentials(cmd)}`).toBe(`${cmd} => false`);
  }
});

test("a command touching the permission files is never auto-approved", () => {
  // Even under a pattern the user legitimately granted.
  expect(isShellCommandAllowed("cat ~/.local/share/keryx/auth.json", ["cat *"])).toBe(false);
  expect(isShellCommandAllowed("cat package.json", ["cat *"])).toBe(true);
});

test("a command touching the permission files can never be remembered", () => {
  const v = validateShellPattern("cat ~/.local/share/keryx/auth.json");
  expect(v.ok).toBe(false);
  expect(v.ok === false && v.reason).toMatch(/credential|permission/i);
});

// --- SAC confirm-review: a second, independent hard floor -------------------
//
// Accepting a proposal proves a human is present only because
// `keryx workspace confirm-review` fires a real approval prompt. A permission
// mode or a remembered pattern that skipped that prompt would defeat the
// guarantee the same way self-granted credentials would.

test("touchesSacConfirmReview recognises SAC's confirm-review / review command family", () => {
  for (const cmd of [
    "keryx workspace confirm-review --workspace ws-1",
    "keryx workspace review --decision accepted --confirm-token abc",
    "keryx workspace review --list",
  ]) {
    expect(`${cmd} => ${touchesSacConfirmReview(cmd)}`).toBe(`${cmd} => true`);
  }
});

test("touchesSacConfirmReview leaves ordinary commands alone", () => {
  for (const cmd of ["ls", "git status", "keryx wiki index", "keryx workspace list", "bun test"]) {
    expect(`${cmd} => ${touchesSacConfirmReview(cmd)}`).toBe(`${cmd} => false`);
  }
});

test("a command touching SAC confirm-review is never auto-approved, even under a granted pattern", () => {
  expect(isShellCommandAllowed("keryx workspace confirm-review --workspace ws-1", ["keryx *"])).toBe(false);
  expect(isShellCommandAllowed("keryx workspace list", ["keryx *"])).toBe(true);
});

test("a command touching SAC confirm-review can never be remembered", () => {
  const v = validateShellPattern("keryx workspace confirm-review --workspace ws-1");
  expect(v.ok).toBe(false);
  expect(v.ok === false && v.reason).toMatch(/confirm-token|review/i);
});

// --- defence in depth: sandbox masking --------------------------------------

test("the sandbox read-deny list covers the keryx data dir, not just the config dir", () => {
  const deny = defaultReadDenyList("/home/tester");
  expect(deny).toContain("/home/tester/.config/keryx");
  expect(deny).toContain("/home/tester/.local/share/keryx");
});

test("masking applies to the contained child only — the CLI still reads its own auth", () => {
  // `defaultReadDenyList` is data handed to the launcher for the CHILD process.
  // It must never be consulted by keryx itself, so the CLI can still load
  // auth.json in-process. Pinning the shape here: the function is pure and
  // returns paths, it does not touch the filesystem or the current process.
  const deny = defaultReadDenyList(homedir());
  expect(Array.isArray(deny)).toBe(true);
  expect(deny.every((p) => path.isAbsolute(p))).toBe(true);
  // No home ⇒ nothing to deny (never an accidental "/" entry).
  expect(defaultReadDenyList(undefined)).toEqual([]);
});

// --- external-modification detection ----------------------------------------

test("shellPermissionsFingerprint changes when the file changes, and is stable otherwise", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-fp-"));
  try {
    const missing = shellPermissionsFingerprint(dir);
    saveShellPermissions({ allow: ["keryx *"] }, dir);
    const first = shellPermissionsFingerprint(dir);
    const again = shellPermissionsFingerprint(dir);
    expect(first).not.toBe(missing);
    expect(again).toBe(first);

    saveShellPermissions({ allow: ["keryx *", "ls *"] }, dir);
    expect(shellPermissionsFingerprint(dir)).not.toBe(first);

    // A hand-edit outside keryx is detected the same way.
    writeFileSync(path.join(dir, "permissions.json"), '{"allow":["ls *"]}\n');
    const edited = shellPermissionsFingerprint(dir);
    expect(edited).not.toBe(first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A plain read that can show no token does not ask; everything else in keryx's folders does.
test("commandTouchesAgentCredentials lets only harmless reads of the assistant's folder through", () => {
  for (const command of [
    "ls ~/.config/keryx/assistant",
    "ls -la ~/.local/share/keryx/assistant/ | head -5",
    "cat ~/.config/keryx/assistant/rights.json",
    "cat '/Users/x/.config/keryx/assistant/limits.json' | wc -l",
    "head -20 ~/.config/keryx/assistant/preferences.json",
    "grep never ~/.config/keryx/assistant/rights.json",
    "rg '~/.config/keryx/assistant' src",
    "echo 'see ~/.config/keryx/assistant/rights.json'",
    "git commit -m 'rights.json is read from ~/.config/keryx/assistant'",
  ]) expect(`${command} => ${commandTouchesAgentCredentials(command)}`).toBe(`${command} => false`);
  for (const command of [
    "ls ~/.config/keryx",
    "cat ~/.config/keryx/auth.json",
    "cat ~/.config/keryx/assistant/config.json",
    "cat ~/.config/keryx/assistant/service.json",
    "cat ~/.config/keryx/assistant/*.json",
    "cat ~/.config/keryx/assistant/rights.json ~/.config/keryx/auth.json",
    "cat ~/.config/keryx/assistant/rights.json && cat ~/.config/keryx/auth.json",
    "cat ~/.config/keryx/assistant/../auth.json",
    "cat ~/.config/keryx/assistant/rights.json/../../auth.json",
    "cat ~/.config/keryx/assistant-old/rights.json",
    "rg never ~/.config/keryx/assistant",
    "rg -f ~/.config/keryx/auth.json src",
    "grep -r token ~/.config/keryx/assistant",
    "ls ~/.config/keryx/assistant | xargs cat",
    "cd ~/.config/keryx/assistant && cat rights.json",
    "cp ~/.config/keryx/assistant/rights.json /tmp/x",
    "cat ~/.config/keryx/assistant/rights.json > /tmp/x",
    "echo x > ~/.config/keryx/assistant/rights.json",
    "rm ~/.config/keryx/assistant/rights.json",
    "sh -c 'cat ~/.config/keryx/auth.json'",
    "git commit -F ~/.config/keryx/auth.json",
    "git commit -m x ~/.config/keryx/assistant/rights.json",
    "rg 'auth.json' src",
  ]) expect(`${command} => ${commandTouchesAgentCredentials(command)}`).toBe(`${command} => true`);
});
