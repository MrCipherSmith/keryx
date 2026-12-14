import { describe, expect, test } from "bun:test";
import path from "node:path";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { withInteractiveKeryxShellPromotion, type TerminalChildLaunch } from "./terminal-child-shell";

const ROOT = path.resolve("/proj");

function baseTool(calls: string[]): InteractiveTool {
  return {
    definition: { name: "shell_exec", description: "t", inputSchema: { type: "object" }, risk: "shell" },
    invoke: async (input) => {
      calls.push(String(input.command ?? ""));
      return { output: "local\n", isError: false };
    },
  };
}

describe("withInteractiveKeryxShellPromotion", () => {
  test("promotes interactive keryx shell and does not run it locally", async () => {
    const calls: string[] = [];
    const opened: TerminalChildLaunch[] = [];
    const tool = withInteractiveKeryxShellPromotion(baseTool(calls), ROOT, {
      idSeq: () => "term:1",
      openTerminal: (launch) => void opened.push(launch),
    });
    const result = await tool.invoke({ command: "cd .keryx-flow-025 && keryx shell" });
    expect(calls).toEqual([]);
    expect(result.isError).toBe(false);
    expect(result.output).toContain("opened in the terminal");
    expect(opened).toEqual([
      {
        runId: "term:1",
        agentId: "keryx-shell",
        title: "keryx shell · .keryx-flow-025",
        argv: ["keryx", "shell"],
        cwd: path.join(ROOT, ".keryx-flow-025"),
        runtime: "terminal",
        task: "nested keryx shell in .keryx-flow-025",
      },
    ]);
  });

  test("ordinary commands still run through the local tool", async () => {
    const calls: string[] = [];
    const opened: TerminalChildLaunch[] = [];
    const tool = withInteractiveKeryxShellPromotion(baseTool(calls), ROOT, {
      openTerminal: (launch) => void opened.push(launch),
    });
    const result = await tool.invoke({ command: "git status" });
    expect(calls).toEqual(["git status"]);
    expect(result.output).toBe("local\n");
    expect(opened).toEqual([]);
  });
});
