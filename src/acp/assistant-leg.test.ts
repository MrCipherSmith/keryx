// The assistant leg of the ACP races (flow 540, task T6, A1.1). Without opt-in the race is the one that
// was there before; with it, the operator's answer through the assistant is one more way to settle it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, requestStatus, resolveRequest } from "../assistant/broker";
import { assistantDirPath } from "../assistant/paths";
import type { AcpClientRequestOutcome } from "./client-requests";
import { assistantOptedIn, createAssistantSeam, raceWithAssistant, stateRefOf } from "./assistant-leg";
import { raceProjectedApproval } from "./telegram-approval";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-acp-assistant-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const choices = [
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" as const },
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
];
const ON = { KERYX_ASSISTANT: "1" };
const allowOnce = { outcome: { outcome: "selected", optionId: "allow_once" } } as const;

function pendingDesktop() {
  let resolve!: (outcome: AcpClientRequestOutcome) => void;
  const promise = new Promise<AcpClientRequestOutcome>((r) => { resolve = r; });
  let cancelled = 0;
  return { promise, resolve, cancelled: () => cancelled, cancel: () => { cancelled += 1; } };
}

async function waitFor<T>(read: () => T | undefined, ms = 2_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(5);
  }
}

describe("opt-in", () => {
  test("only an explicit flag opts in", () => {
    expect(assistantOptedIn({})).toBe(false);
    expect(assistantOptedIn({ KERYX_ASSISTANT: "" })).toBe(false);
    expect(assistantOptedIn({ KERYX_ASSISTANT: "0" })).toBe(false);
    expect(assistantOptedIn({ KERYX_ASSISTANT: "yes please" })).toBe(false);
    expect(assistantOptedIn({ KERYX_ASSISTANT: "1" })).toBe(true);
  });

  test("a session that did not opt in gets no seam and touches nothing of the assistant", async () => {
    const seam = createAssistantSeam({ env: {}, dir });
    expect(seam).toBeUndefined();
    expect(existsSync(assistantDirPath(dir))).toBe(false);
  });
});

describe("without the assistant leg the race is unchanged", () => {
  test("the desktop answers and the result is the desktop's, with no assistant involved", async () => {
    const desktop = pendingDesktop();
    const result = raceProjectedApproval({ desktop: () => desktop.promise, cancelDesktop: desktop.cancel, current: () => true, choices, turnSignal: new AbortController().signal });
    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
    expect(desktop.cancelled()).toBe(0);
    expect(existsSync(assistantDirPath(dir))).toBe(false);
  });

  test("a turn abort still settles it as before", async () => {
    const desktop = pendingDesktop();
    const turn = new AbortController();
    const result = raceProjectedApproval({ desktop: () => desktop.promise, cancelDesktop: desktop.cancel, current: () => true, choices, turnSignal: turn.signal });
    turn.abort();
    expect(await result).toBeUndefined();
    expect(desktop.cancelled()).toBe(1);
  });
});

describe("the permission leg", () => {
  const context = (over: object = {}) => ({ sessionId: "sess1", project: "/work/app", tool: "read_file", input: "src/a.ts", reason: "read a file", stateRef: stateRefOf("sess1", undefined), ...over });

  function race(seam: NonNullable<ReturnType<typeof createAssistantSeam>>, desktop: ReturnType<typeof pendingDesktop>, ctx: object = {}, turn = new AbortController()) {
    return raceProjectedApproval({
      desktop: () => desktop.promise,
      cancelDesktop: desktop.cancel,
      assistant: seam.approvalLeg(context(ctx)),
      current: () => true,
      choices,
      turnSignal: turn.signal,
    });
  }
  const seamOf = () => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 5_000, pollMs: 5 });
    if (seam === undefined) throw new Error("expected a seam");
    return seam;
  };

  test("the operator's allow through the assistant settles the race as allow_once and closes the desktop", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row).toMatchObject({ sessionId: "sess1", project: "/work/app", tool: "read_file", class: "read-only-tool" });
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    expect(await result).toEqual(allowOnce);
    expect(desktop.cancelled()).toBe(1);
    expect(requestStatus(row.id, dir)).toMatchObject({ status: "answered" });
  });

  test("deny becomes reject_once, never an always option", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  });

  test("an answer the assistant wrote itself is not accepted in this phase", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "assistant" }, dir);
    await Bun.sleep(50);
    desktop.resolve({ kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  });

  test("an own-text answer is not a permission answer", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "other", text: "allow_always" }, decidedBy: "operator" }, dir);
    await Bun.sleep(50);
    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
  });

  test("the desktop winning closes the row so the operator cannot answer it afterwards", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
    await waitFor(() => (requestStatus(row.id, dir).ok && (requestStatus(row.id, dir) as { status: string }).status === "dropped" ? true : undefined));
    expect(resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir)).toMatchObject({ ok: false, reason: "already-resolved" });
  });

  test("a deadline leaves the human legs to decide", async () => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 30, pollMs: 5 });
    if (seam === undefined) throw new Error("expected a seam");
    const desktop = pendingDesktop();
    const result = race(seam, desktop);
    await Bun.sleep(100);
    desktop.resolve({ kind: "result", result: allowOnce });
    expect(await result).toEqual(allowOnce);
    expect(desktop.cancelled()).toBe(0);
  });

  test("a publish command is classified as a floor class in the row", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop, { tool: "shell_exec", input: "git push origin main" });
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row.class).toBe("publish");
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
  });
});

describe("the question leg", () => {
  const ask = {
    question: "Which format?",
    options: [
      { id: "a", label: "Concise", description: "short", recommended: true },
      { id: "b", label: "Detailed", description: "long" },
    ],
  };
  const seamOf = () => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 5_000, pollMs: 5 });
    if (seam === undefined) throw new Error("expected a seam");
    return seam;
  };

  test("the operator naming an option settles the question and closes the desktop", async () => {
    const desktop = pendingDesktop();
    let cancelled = 0;
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: ask, stateRef: "r" }),
      cancelDesktop: () => { cancelled += 1; },
    });
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row).toMatchObject({ tool: "_keryx/ask_user", class: "question-clarify" });
    resolveRequest(row.id, { status: "answered", answer: { decision: "other", text: "Detailed" }, decidedBy: "operator" }, dir);
    expect(await raced).toEqual({ from: "assistant", answer: "b" });
    expect(cancelled).toBe(1);
  });

  test("allow picks the recommended option; deny and unmatched text pick nothing", async () => {
    for (const [answer, expected] of [[{ decision: "allow" as const }, "a"], [{ decision: "deny" as const }, undefined], [{ decision: "other" as const, text: "something else" }, undefined]] as const) {
      const desktop = pendingDesktop();
      const raced = raceWithAssistant({
        desktop: desktop.promise,
        assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: ask, stateRef: "r" }),
        cancelDesktop: () => undefined,
      });
      const row = await waitFor(() => listPending(dir)[0]);
      resolveRequest(row.id, { status: "answered", answer, decidedBy: "operator" }, dir);
      await Bun.sleep(40);
      desktop.resolve({ kind: "result", result: "desktop" } as unknown as AcpClientRequestOutcome);
      const outcome = await raced;
      if (expected === undefined) expect(outcome.from).toBe("desktop");
      else expect(outcome).toEqual({ from: "assistant", answer: expected });
    }
  });

  test("the desktop answering first wins and the leg stops waiting", async () => {
    const desktop = pendingDesktop();
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: ask, stateRef: "r" }),
      cancelDesktop: () => { throw new Error("must not cancel the desktop"); },
    });
    await waitFor(() => listPending(dir)[0]);
    desktop.resolve({ kind: "result", result: "x" } as unknown as AcpClientRequestOutcome);
    expect((await raced).from).toBe("desktop");
  });
});

describe("stateRefOf", () => {
  test("is stable for one turn and different between turns", () => {
    const a = {};
    const b = {};
    expect(stateRefOf("s", a)).toBe(stateRefOf("s", a));
    expect(stateRefOf("s", a)).not.toBe(stateRefOf("s", b));
    expect(stateRefOf("s", undefined)).toBe("s:idle");
  });
});
