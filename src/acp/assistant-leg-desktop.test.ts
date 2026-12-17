import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setAssistantConfigValue } from "../assistant/config-write";
import { listPending, resolveRequest } from "../assistant/broker";
import { assistantSeamOptionsFor, createAssistantSeam, type AcpAssistantOptions } from "./assistant-leg";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "assistant-desktop-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const desktop = (extra: AcpAssistantOptions = {}) =>
  createAssistantSeam(assistantSeamOptionsFor("shell", { env: {}, dir, deadlineMs: 5_000, pollMs: 5, relayAvailable: () => true, ...extra }));

/** Raise one approval through the seam and return how many rows it put in front of the assistant. */
async function raised(seam: ReturnType<typeof createAssistantSeam>): Promise<number> {
  const turn = new AbortController();
  seam?.approvalLeg({ sessionId: "s1", project: dir, tool: "shell_exec", input: "ls", reason: "why", stateRef: "s1:turn-1" })(turn.signal, () => false);
  await Bun.sleep(20);
  const rows = listPending(dir);
  turn.abort();
  for (const row of rows) resolveRequest(row.id, { status: "dropped", reason: "test" }, dir);
  return rows.length;
}

test("a desktop session is relayed by default, without KERYX_ASSISTANT", async () => {
  expect(await raised(desktop())).toBe(1);
});

test("nothing is sent while the relay cannot reach the operator", async () => {
  expect(await raised(desktop({ relayAvailable: () => false }))).toBe(0);
});

test("the setting turns the relay off and on again without a new seam", async () => {
  const seam = desktop();
  expect(setAssistantConfigValue("relayDesktopSessions", "off", dir).ok).toBe(true);
  expect(await raised(seam)).toBe(0);
  expect(setAssistantConfigValue("relayDesktopSessions", "on", dir).ok).toBe(true);
  expect(await raised(seam)).toBe(1);
});

test("KERYX_ASSISTANT=0 wins over the setting; KERYX_ASSISTANT=1 wins over a setting that is off", async () => {
  expect(desktop({ env: { KERYX_ASSISTANT: "0" } })).toBeUndefined();
  expect(setAssistantConfigValue("relayDesktopSessions", "false", dir).ok).toBe(true);
  expect(await raised(desktop({ env: { KERYX_ASSISTANT: "1" } }))).toBe(1);
});

test("other profiles are not relayed by the setting, and a value that is not a switch is refused", () => {
  expect(createAssistantSeam(assistantSeamOptionsFor("editor", { env: {}, dir }))).toBeUndefined();
  expect(setAssistantConfigValue("relayDesktopSessions", "maybe", dir).ok).toBe(false);
});
