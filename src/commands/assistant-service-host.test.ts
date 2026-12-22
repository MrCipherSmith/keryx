import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunAssistantOptions } from "../assistant/process";
import { assistantCommand, assistantServiceHost } from "./assistant";

test("with the flag off, `keryx assistant run` hosts no chat: the options are what they were", async () => {
  const seen: RunAssistantOptions[] = [];
  const target = { once: () => undefined, off: () => undefined } as unknown as NodeJS.Process;
  await assistantCommand(["run"], { env: { KERYX_ASSISTANT_SERVICE: "0" }, signalTarget: target, run: async (options) => (seen.push(options), { ok: true, ticks: 0 }) });
  expect(seen).toHaveLength(1);
  expect(Object.keys(seen[0] ?? {}).sort()).toEqual(["signal"]);
});

test("with KERYX_ASSISTANT_SERVICE=1, `keryx assistant run` hands the daemon a chat host", async () => {
  const seen: RunAssistantOptions[] = [];
  const target = { once: () => undefined, off: () => undefined } as unknown as NodeJS.Process;
  await assistantCommand(["run"], { env: { KERYX_ASSISTANT_SERVICE: "1" }, signalTarget: target, run: async (options) => (seen.push(options), { ok: true, ticks: 0 }) });
  expect(typeof seen[0]?.chatHost).toBe("function");
});

test("a --dir the chat process cannot be pointed at keeps the chat Desktop's, and says why", () => {
  const base = mkdtempSync(path.join(tmpdir(), "keryx-service-host-"));
  try {
    const lines: string[] = [];
    expect(assistantServiceHost(path.join(base, "elsewhere"), { KERYX_ASSISTANT_SERVICE: "1" }, (line) => lines.push(line))).toBeUndefined();
    expect(lines.join("\n")).toContain('needs a --dir named "keryx"');
    expect(typeof assistantServiceHost(path.join(base, "keryx"), { KERYX_ASSISTANT_SERVICE: "1" }, () => undefined)).toBe("function");
    expect(assistantServiceHost(path.join(base, "keryx"), { KERYX_ASSISTANT_SERVICE: "0" }, () => undefined)).toBeUndefined();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
