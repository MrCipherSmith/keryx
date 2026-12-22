import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  applyInheritedShellPermissionMode,
  launchesInteractiveKeryx,
  parseInteractiveKeryxShellCommand,
} from "./interactive-keryx-shell";

const ROOT = path.resolve("/proj");

describe("launchesInteractiveKeryx", () => {
  test("interactive forms", () => {
    expect(launchesInteractiveKeryx(["keryx", "shell"])).toBe(true);
    expect(launchesInteractiveKeryx(["keryx"])).toBe(true);
    expect(launchesInteractiveKeryx(["/usr/local/bin/keryx", "shell", "--guard"])).toBe(true);
    expect(launchesInteractiveKeryx(["bun", "src/cli.ts", "shell"])).toBe(true);
  });

  test("headless or other subcommands are not interactive", () => {
    expect(launchesInteractiveKeryx(["keryx", "shell", "-p", "hi"])).toBe(false);
    expect(launchesInteractiveKeryx(["keryx", "shell", "--print=hi"])).toBe(false);
    expect(launchesInteractiveKeryx(["keryx", "sessions", "list"])).toBe(false);
    expect(launchesInteractiveKeryx(["keryx", "--help"])).toBe(false);
  });
});

describe("parseInteractiveKeryxShellCommand", () => {
  test("bare keryx shell in the project root", () => {
    expect(parseInteractiveKeryxShellCommand("keryx shell", ROOT)).toEqual({
      cwd: ROOT,
      argv: ["keryx", "shell"],
      title: "keryx shell",
      task: "nested keryx shell",
    });
  });

  test("cd into a flow worktree then keryx shell", () => {
    const plan = parseInteractiveKeryxShellCommand("cd .keryx-flow-025 && keryx shell", ROOT);
    expect(plan).toEqual({
      cwd: path.join(ROOT, ".keryx-flow-025"),
      argv: ["keryx", "shell"],
      title: "keryx shell · .keryx-flow-025",
      task: "nested keryx shell in .keryx-flow-025",
    });
  });

  test("bun entry script and a peeled env wrapper", () => {
    expect(parseInteractiveKeryxShellCommand("env -u FOO bun src/cli.ts shell", ROOT)?.argv).toEqual([
      "bun",
      "src/cli.ts",
      "shell",
    ]);
  });

  test("refuses headless print, extra commands, and shell wrappers", () => {
    expect(parseInteractiveKeryxShellCommand("keryx shell -p hi", ROOT)).toBeNull();
    expect(parseInteractiveKeryxShellCommand("keryx shell && sleep 1", ROOT)).toBeNull();
    expect(parseInteractiveKeryxShellCommand("bash -c 'keryx shell'", ROOT)).toBeNull();
    expect(parseInteractiveKeryxShellCommand("cd ../outside && keryx shell", ROOT)).toBeNull();
    expect(parseInteractiveKeryxShellCommand("cd $HOME && keryx shell", ROOT)).toBeNull();
  });
});

describe("applyInheritedShellPermissionMode", () => {
  test("injects the parent mode when the model passed none", () => {
    expect(applyInheritedShellPermissionMode(["keryx", "shell"], "trust")).toEqual([
      "keryx",
      "shell",
      "--trust",
    ]);
    expect(applyInheritedShellPermissionMode(["keryx", "shell", "--name", "flow"], "auto")).toEqual([
      "keryx",
      "shell",
      "--auto",
      "--name",
      "flow",
    ]);
  });

  test("parent mode wins over a model-supplied --ask (session 25b193e8 shape)", () => {
    expect(
      applyInheritedShellPermissionMode(
        ["keryx", "shell", "--ask", "--name", "flow-025", "--provider", "openai-codex", "continue the flow"],
        "trust",
      ),
    ).toEqual([
      "keryx",
      "shell",
      "--trust",
      "--name",
      "flow-025",
      "--provider",
      "openai-codex",
      "continue the flow",
    ]);
  });

  test("strips --permission-mode and expands a bare interactive keryx", () => {
    expect(applyInheritedShellPermissionMode(["keryx", "shell", "--permission-mode", "ask"], "auto")).toEqual([
      "keryx",
      "shell",
      "--auto",
    ]);
    expect(applyInheritedShellPermissionMode(["keryx"], "trust")).toEqual(["keryx", "shell", "--trust"]);
    expect(applyInheritedShellPermissionMode(["bun", "src/cli.ts", "shell", "--ask"], "ask")).toEqual([
      "bun",
      "src/cli.ts",
      "shell",
      "--ask",
    ]);
  });
});
