// The capability inventory against the tools the assistant chat is really offered (assistant v2 P4, AV-4.1,
// ADR-0004): a new operator tool, card or keryx card without a declared capability fails here.

import { describe, expect, test } from "bun:test";
import { CHAT_TOOL_CAPABILITIES } from "../assistant/capabilities";
import { KERYX_QUERY_LEFT_OUT } from "../assistant/keryx-allowlist";
import { operatorConfirmSpecs, operatorConfirmTool } from "../commands/operator-confirm-tools";
import { scheduleTools } from "../commands/schedule-tools";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { assistantKeryxCardSpecs, keryxQueryTool } from "./assistant-keryx";
import { errandTools } from "./assistant-errands";
import { preferenceTools } from "./assistant-preferences";
import { sessionControlTools } from "./assistant-session-control";
import { assistantTools } from "./assistant-tools";

const operatorTools: InteractiveTool[] = [
  ...assistantTools({ listProjects: () => [], listSessions: async () => ({ sessions: [], sources: [], sourcesCovered: [] }) }),
  ...sessionControlTools({ listProjects: () => [], listSessions: async () => ({ sessions: [], sources: [], sourcesCovered: [] }) }),
  ...preferenceTools({ dir: "/nonexistent", env: { KERYX_HOME: "/nonexistent" } }),
  ...errandTools({ store: { dir: "/nonexistent" } }, { listProjects: () => [] }),
  keryxQueryTool({ listProjects: () => [] }),
  ...scheduleTools({ projectRoot: "/work/demo", openEditor: async () => true }),
];
const cardSpecs = [...operatorConfirmSpecs(), ...assistantKeryxCardSpecs(async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, droppedBytes: 0 }) as never)];

describe("the chat's operator tools", () => {
  test("every one has a declared capability, and every declared one exists", () => {
    const names = operatorTools.map((tool) => tool.definition.name);
    for (const name of names) expect(Object.hasOwn(CHAT_TOOL_CAPABILITIES, name)).toBe(true);
    for (const name of Object.keys(CHAT_TOOL_CAPABILITIES)) expect(names).toContain(name);
  });

  test("a read tool is read-risk and runs unasked; a change-with-card tool is write-risk", () => {
    for (const tool of operatorTools) {
      const declared = CHAT_TOOL_CAPABILITIES[tool.definition.name];
      expect(declared?.capability).not.toBe("never");
      expect(tool.definition.risk).toBe(declared?.capability === "read" ? "read" : "write");
    }
  });
});

describe("operator cards", () => {
  test("every card is write-risk with a confirmation: change-with-card by construction", () => {
    expect(cardSpecs.length).toBeGreaterThan(10);
    for (const spec of cardSpecs) {
      const tool = operatorConfirmTool(spec, { projectRoot: "/work/demo", localVia: "desktop-card" });
      expect(tool.definition.risk).toBe("write");
      expect(tool.confirmation).toBeDefined();
    }
  });

  test("a keryx verb that a card runs names a card the chat really has", () => {
    const cards = new Set([...cardSpecs.map((spec) => spec.name), "schedule_create", "schedule_edit"]);
    for (const verb of KERYX_QUERY_LEFT_OUT) {
      if (verb.card !== undefined) expect(cards.has(verb.card)).toBe(true);
      expect(verb.capability).toBe(verb.card === undefined ? "never" : "change-with-card");
    }
  });
});
