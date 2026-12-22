// A1.1, AC3, AC4: the provider classifies, applies the rights policy, asks the model for a
// suggestion, and always escalates. The session side opts in explicitly and waits under a deadline.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askViaAssistant, createAssistantProvider, type AssistantProviderDeps } from "./answer-provider";
import { requestStatus, resolveRequest, submitRequest } from "./broker";
import { assistantInboxDir, assistantRightsPath, ensureAssistantDir } from "./paths";
import type { ProposeInput, ProposeResult } from "./model-tier";
import type { AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-provider-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const request = (over: Partial<AssistantRequest> = {}): AssistantRequest => ({
  id: "req1",
  sessionId: "s1",
  project: "/work/app",
  class: "read-only-tool",
  kind: "read",
  tool: "read_file",
  args: { path: "src/a.ts" },
  reason: "read a source file",
  raisedAt: "2026-12-14T10:00:00.000Z",
  sessionStateRef: "state-1",
  sessionName: "refactor",
  ...over,
});

const MODEL = { providerId: "p", modelId: "m" };
function proposing(text: string, seen: ProposeInput[] = []): NonNullable<AssistantProviderDeps["propose"]> {
  return async (input): Promise<ProposeResult> => {
    seen.push(input);
    return { ok: true, text, model: MODEL, tier: input.tier };
  };
}
const ALLOW = '{"answer":"allow","reason":"reads one file in the project","confidence":0.9}';

function writeRights(value: unknown): void {
  ensureAssistantDir(dir);
  const file = assistantRightsPath(dir);
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  chmodSync(file, 0o444);
}

describe("createAssistantProvider", () => {
  test("a read-only request under suggest-only escalates with the model's suggestion", async () => {
    const seen: ProposeInput[] = [];
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW, seen) });
    const outcome = await provider.consider(request());
    expect(outcome.kind).toBe("escalate");
    if (outcome.kind !== "escalate") return;
    expect(outcome.suggestion).toEqual({ verdict: "allow", reason: "reads one file in the project" });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.tier).toBe("light");
    expect(seen[0]?.user).toContain("src/a.ts");
  });

  test("even with rights set to answer, nothing is answered in this phase", async () => {
    writeRights({ version: 1, classes: { "read-only-tool": "answer" } });
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW) });
    const outcome = await provider.consider(request());
    expect(outcome.kind).toBe("escalate");
  });

  test("the model never sees fields outside the minimised set", async () => {
    const seen: ProposeInput[] = [];
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW, seen) });
    await provider.consider({ ...request(), agentReasoning: "AGENT-REASONING-MARKER" } as AssistantRequest);
    expect(`${seen[0]?.system}${seen[0]?.user}`).not.toContain("AGENT-REASONING-MARKER");
    expect(`${seen[0]?.system}${seen[0]?.user}`).not.toContain("state-1");
  });

  test("a floor class and a never right escalate without asking the model", async () => {
    writeRights({ version: 1, classes: { "project-shell": "never" } });
    const seen: ProposeInput[] = [];
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW, seen) });
    const floor = await provider.consider(request({ class: "publish", tool: "shell_exec", kind: "execute", args: { command: "git push" } }));
    expect(floor).toMatchObject({ kind: "escalate", reason: "floor-class" });
    const never = await provider.consider(request({ class: "project-shell", tool: "shell_exec", kind: "execute", args: { command: "ls" } }));
    expect(never).toMatchObject({ kind: "escalate", reason: "rights-never" });
    expect(seen).toHaveLength(0);
  });

  test("a request that the session called read-only but whose command publishes is treated as a floor class", async () => {
    const seen: ProposeInput[] = [];
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW, seen) });
    const outcome = await provider.consider(request({ class: "project-shell", tool: "shell_exec", kind: "execute", args: { command: "git push origin main" } }));
    expect(outcome).toMatchObject({ kind: "escalate", reason: "floor-class" });
    expect(seen).toHaveLength(0);
  });

  test("consider writes nothing: the row stays pending for the operator", async () => {
    submitRequest(request(), dir);
    const provider = createAssistantProvider({ dir, propose: proposing(ALLOW) });
    await provider.consider(request());
    expect(requestStatus("req1", dir)).toMatchObject({ ok: true, status: "pending" });
    expect(readdirSync(assistantInboxDir(dir)).filter((n) => n.includes("resolution"))).toEqual([]);
  });
});

describe("askViaAssistant (session side)", () => {
  const deps = (over: Record<string, unknown> = {}) => ({ optedIn: true, dir, deadlineMs: 2_000, pollMs: 5, ...over });

  test("a session that did not opt in gets not-opted-in and touches nothing", async () => {
    const result = await askViaAssistant(request(), deps({ optedIn: false }));
    expect(result).toEqual({ kind: "not-opted-in" });
    expect(existsSync(path.join(dir, "assistant"))).toBe(false);
  });

  test("an opted-in session submits the request and returns the operator's answer", async () => {
    const pending = askViaAssistant(request(), deps());
    await Bun.sleep(30);
    expect(requestStatus("req1", dir)).toMatchObject({ ok: true, status: "pending" });
    resolveRequest("req1", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    expect(await pending).toMatchObject({ kind: "answered", answer: { decision: "allow" }, decidedBy: "operator" });
  });

  test("a deadline falls back to the human legs and leaves the row pending", async () => {
    const result = await askViaAssistant(request(), deps({ deadlineMs: 30 }));
    expect(result).toEqual({ kind: "fall-back-to-human", reason: "deadline" });
    expect(requestStatus("req1", dir)).toMatchObject({ status: "pending" });
  });

  test("escalated, dropped and undelivered resolutions fall back to the human legs", async () => {
    for (const status of ["escalated", "dropped", "undelivered"] as const) {
      const id = `row-${status}`;
      const pending = askViaAssistant(request({ id }), deps());
      await Bun.sleep(20);
      resolveRequest(id, { status }, dir);
      expect(await pending).toMatchObject({ kind: "fall-back-to-human" });
    }
  });
});
