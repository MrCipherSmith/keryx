// Flow 540: `/assistant` prints the same status and pending list as `keryx assistant`, built from the
// same builders, and never throws.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { submitRequest } from "../assistant/broker";
import { buildPendingView, buildStatusView, renderPendingText, renderStatusText } from "../assistant/display";
import { ASSISTANT_COMMAND, isAssistantCommand, runAssistantCommand } from "./assistant-command";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-slash-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("recognises its own command word and nothing that merely starts with it", () => {
  expect(ASSISTANT_COMMAND).toBe("/assistant");
  expect(isAssistantCommand("/assistant")).toBe(true);
  expect(isAssistantCommand("  /assistant pending")).toBe(true);
  expect(isAssistantCommand("/assist")).toBe(false);
  expect(isAssistantCommand("/assistants")).toBe(false);
});

test("bare and `status` print the same text the CLI renders from the status view", async () => {
  submitRequest(
    {
      id: "r1",
      sessionId: "s1",
      project: "/work/demo",
      class: "read-only-tool",
      kind: "permission",
      tool: "read_file",
      args: {},
      reason: "read",
      raisedAt: "2026-12-14T10:00:00.000Z",
      sessionStateRef: "t1",
    },
    dir,
  );
  const expected = renderStatusText(await buildStatusView(dir));
  expect(await runAssistantCommand("", dir)).toBe(expected);
  expect(await runAssistantCommand("status", dir)).toBe(expected);
  expect(expected).toContain("Pending requests: 1");
});

test("`pending` prints the pending list the CLI prints", async () => {
  expect(await runAssistantCommand("pending", dir)).toBe("No pending requests.\n");
  expect(await runAssistantCommand("pending", dir)).toBe(renderPendingText(buildPendingView(dir)));
});

test("an unknown argument is answered with the usage line, not an error", async () => {
  expect(await runAssistantCommand("revoke r1", dir)).toContain("Usage: /assistant [pending]");
});
