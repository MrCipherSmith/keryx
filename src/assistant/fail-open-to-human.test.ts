// R6, AC4: every failure of the assistant leaves the request with the human. Nothing is allowed,
// nothing is denied, nothing is recorded as an answer.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askViaAssistant, createAssistantProvider, type AssistantProviderDeps } from "./answer-provider";
import { requestStatus, submitRequest } from "./broker";
import { listDecisions } from "./journal";
import { assistantInboxDir, assistantRightsPath, ensureAssistantDir } from "./paths";
import type { AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-failopen-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const request: AssistantRequest = {
  id: "req1",
  sessionId: "s1",
  project: "/work/app",
  class: "read-only-tool",
  kind: "read",
  tool: "read_file",
  args: { path: "a.ts" },
  reason: "read",
  raisedAt: "2026-12-14T10:00:00.000Z",
  sessionStateRef: "state-1",
};

async function expectHumanKeepsIt(deps: AssistantProviderDeps, reasonPart?: string): Promise<void> {
  submitRequest(request, dir);
  const outcome = await createAssistantProvider({ dir, ...deps }).consider(request);
  expect(outcome.kind).toBe("escalate");
  expect(outcome).not.toHaveProperty("answer");
  if (outcome.kind === "escalate") {
    expect(outcome.reason.length).toBeGreaterThan(0);
    if (reasonPart !== undefined) expect(outcome.reason).toContain(reasonPart);
  }
  expect(requestStatus("req1", dir)).toMatchObject({ ok: true, status: "pending" });
  expect(readdirSync(assistantInboxDir(dir)).filter((n) => n.includes("resolution"))).toEqual([]);
}

describe("the provider fails open to the human", () => {
  test("a throwing model call", async () => {
    await expectHumanKeepsIt({ propose: async () => { throw new Error("boom"); } }, "provider-error");
  });
  test("a missing credential", async () => {
    await expectHumanKeepsIt({ propose: async () => ({ ok: false, reason: "no-credential" }) }, "no-credential");
  });
  test("a model call that never returns is cut at the timeout", async () => {
    const started = Date.now();
    await expectHumanKeepsIt({ timeoutMs: 40, propose: () => new Promise(() => undefined) }, "timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
  test("a stopped assistant", async () => {
    let called = 0;
    await expectHumanKeepsIt({ isStopped: () => true, propose: async () => { called += 1; return { ok: false, reason: "x" }; } }, "stopped");
    expect(called).toBe(0);
  });
  test("an assistant that stops while the model works", async () => {
    let stopped = false;
    await expectHumanKeepsIt({
      isStopped: () => stopped,
      propose: async (input) => {
        stopped = true;
        return { ok: true, text: '{"answer":"allow","reason":"ok","confidence":1}', model: { providerId: "p", modelId: "m" }, tier: input.tier };
      },
    }, "stopped");
  });
  test("a reached cap", async () => {
    let called = 0;
    await expectHumanKeepsIt({ capReached: () => true, propose: async () => { called += 1; return { ok: false, reason: "x" }; } }, "cap");
    expect(called).toBe(0);
  });
  test("a model answer nobody can read still escalates, without a suggestion", async () => {
    submitRequest(request, dir);
    const outcome = await createAssistantProvider({ dir, propose: async (i) => ({ ok: true, text: "sure, go ahead", model: { providerId: "p", modelId: "m" }, tier: i.tier }) }).consider(request);
    expect(outcome.kind).toBe("escalate");
    if (outcome.kind === "escalate") expect(outcome.suggestion).toBeUndefined();
  });
  test("a rights file that is writable", async () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantRightsPath(dir), JSON.stringify({ version: 1 }), { mode: 0o666 });
    chmodSync(assistantRightsPath(dir), 0o666);
    await expectHumanKeepsIt({ propose: async () => ({ ok: false, reason: "x" }) }, "rights");
  });
  test("a rights file that does not validate", async () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantRightsPath(dir), JSON.stringify({ version: 1, default: "answer" }), { mode: 0o600 });
    chmodSync(assistantRightsPath(dir), 0o444);
    await expectHumanKeepsIt({ propose: async () => ({ ok: false, reason: "x" }) }, "rights");
  });
  test("a request that changed state while the model worked is dropped and re-asked", async () => {
    submitRequest(request, dir);
    const asked: string[] = [];
    const outcome = await createAssistantProvider({
      dir,
      currentStateRef: () => "state-2",
      reask: (r) => asked.push(r.id),
      propose: async (i) => ({ ok: true, text: '{"answer":"allow","reason":"ok","confidence":1}', model: { providerId: "p", modelId: "m" }, tier: i.tier }),
    }).consider(request);
    expect(outcome).toMatchObject({ kind: "escalate", reason: "stale-state" });
    expect(asked).toEqual(["req1"]);
    expect(requestStatus("req1", dir)).toMatchObject({ status: "dropped" });
  });
});

describe("the session side falls back to the human", () => {
  const deps = { optedIn: true, dir: undefined as string | undefined, deadlineMs: 40, pollMs: 5 };

  test("no resolution before the deadline", async () => {
    expect(await askViaAssistant(request, { ...deps, dir })).toEqual({ kind: "fall-back-to-human", reason: "deadline" });
    expect(requestStatus("req1", dir)).toMatchObject({ status: "pending" });
  });
  test("an aborted wait", async () => {
    const controller = new AbortController();
    const pending = askViaAssistant(request, { ...deps, dir, deadlineMs: 5_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    expect(await pending).toMatchObject({ kind: "fall-back-to-human" });
    expect(requestStatus("req1", dir)).toMatchObject({ status: "pending" });
  });
  test("a request that carries a credential is refused at the door and stays with the human", async () => {
    const leaky = { ...request, id: "leaky", args: { command: "curl -H 'Authorization: Bearer sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' x" } };
    expect(await askViaAssistant(leaky, { ...deps, dir })).toMatchObject({ kind: "fall-back-to-human", reason: "secret-in-request" });
  });
  test("a digit-only folder in the project path is not a secret", async () => {
    const project = "/private/tmp/claude-502/s/906515792823/scratchpad/qa/tg-project";
    const ordinary = { ...request, id: "digits", project, args: { command: `ls ${project}/src /private/tmp/claude-502/s/906515792823/other` } };
    expect(await askViaAssistant(ordinary, { ...deps, dir })).toEqual({ kind: "fall-back-to-human", reason: "deadline" });
    expect(requestStatus("digits", dir)).toMatchObject({ status: "pending" });
    expect(listDecisions(dir)).toEqual([]);
  });
  test("the same number outside the project path, and a secret or card inside it, are still refused", async () => {
    const cases = [
      { ...request, id: "number", project: "/work/906515792823/app", args: { note: "call 906515792823" } },
      { ...request, id: "otherpath", project: "/work/906515792823/app", args: { path: "/elsewhere/906515792823" } },
      { ...request, id: "key", project: "/work/sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/app" },
      { ...request, id: "card", project: "/work/4111111111111111/app" },
    ];
    for (const leaky of cases) expect(await askViaAssistant(leaky, { ...deps, dir })).toEqual({ kind: "fall-back-to-human", reason: "secret-in-request" });
  });
  test("a refused request leaves a journal line with the reason and without the secret", async () => {
    const secret = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const leaky = { ...request, id: "leaky", project: `/work/${secret}`, args: { command: `echo ${secret}` } };
    await askViaAssistant(leaky, { ...deps, dir });
    const decisions = listDecisions(dir);
    expect(decisions).toMatchObject([{ requestId: "leaky", sessionId: "s1", outcome: "undelivered", decidedBy: "assistant", note: "not relayed: the assistant inbox refused the request (secret-in-request)" }]);
    expect(JSON.stringify(decisions)).not.toContain(secret);
  });
  test("a broken inbox falls back instead of throwing", async () => {
    const result = await askViaAssistant({ ...request, id: "bad id!" }, { ...deps, dir });
    expect(result).toMatchObject({ kind: "fall-back-to-human" });
  });
});
