import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ContextPort } from "../flow/draft/service";
import { flowDraftTool } from "./flow-draft-tool";

const port: ContextPort = {
  wikiAsk: async ({ question }) => ({ question, status: "ok", answer: "", citations: [{ path: "wiki/services/scheduler.md", title: "Scheduler", excerpt: "Runs the schedules.", score: 3, source: "wiki", startLine: 12 }] }),
  graphFind: async () => { throw new Error("the graph was never built"); },
  memorySearch: async () => ({ hits: [] }) as never,
  flowStatus: async () => ({
    flows: ["Run report in Desktop", "Run the review on a schedule", "Run the docs"].map((title, index) => ({ id: `00${index + 1}`, status: "implemented", title, tasksDone: 1, tasksTotal: 1, dir: "" })),
  }),
};

test("the tool saves a change, says what is missing and gives the draft back", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "keryx-flow-draft-tool-"));
  try {
    const tool = flowDraftTool(cwd, port, () => new Date("2026-12-29T10:00:00.000Z"));
    const blind = await tool.invoke({ draft: "runs", changes: [{ op: "title", text: "Runs" }] });
    expect(blind.isError).toBe(true);
    expect(blind.output).toContain("a new draft needs `look`");

    const saved = await tool.invoke({ draft: "runs", look: "scheduled runs", changes: [{ op: "title", text: "Runs" }, { op: "ask", text: "When?" }] });
    expect(saved.isError).toBe(false);
    expect(saved.output).toContain("Saved: title, Q1. Page: .keryx/folios/flow-runs.html");
    expect(saved.output).toContain("- Q1 is open: When?");
    expect(saved.output).toContain("- services/scheduler.md Scheduler: Runs the schedules.");
    expect(saved.output).toContain("Code graph: nothing found. the graph was never built");
    expect(saved.output).toContain("Memory: nothing found");
    // "schedule" is rarer than "run" in the titles, so the flow that has it comes first.
    expect(saved.output).toContain("Past flows:\n- 002 [implemented] Run the review on a schedule\n- 003");
    expect(await readFile(path.join(cwd, ".keryx/folios/flow-runs.html"), "utf8")).toContain("When?");

    const shown = await tool.invoke({ draft: "runs" });
    expect(shown.output).toContain("- Q1: When?");

    const refused = await tool.invoke({ draft: "runs", changes: [{ op: "remove", id: "D4" }] });
    expect(refused).toEqual({ output: "flow_draft: change 1: there is no D4. Nothing was changed.", isError: true });
    expect((await tool.invoke({ draft: "../x" })).isError).toBe(true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
