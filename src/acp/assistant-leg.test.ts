// The assistant leg of the ACP races (flow 540, task T6, A1.1). Without opt-in the race is the one that
// was there before; with it, the operator's answer through the assistant is one more way to settle it.

import { assistantMayAnswer } from "../assistant/request-answer";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, requestStatus, resolveRequest, submitRequest } from "../assistant/broker";
import { createCallbackHandler } from "../assistant/callbacks";
import { escalatePending, readEscalation, type CallbackVerb } from "../assistant/escalation";
import { listDecisions } from "../assistant/journal";
import { assistantDirPath } from "../assistant/paths";
import { readResolution } from "../assistant/store";
import { CLOSED_UNANSWERED_REASON } from "../assistant/types";
import { press, stubProvider, TELEGRAM } from "../assistant/telegram.test-helpers";
import { ASK_USER_CANCEL, type AskUserRequest } from "../lib/ask-user-contract";
import { FakeBotApi } from "../remote/fake-bot-api";
import { OWNER_ID } from "../remote/remote.test-helpers";
import type { AcpClientRequestOutcome } from "./client-requests";
import { assistantOptedIn, createAssistantSeam, permissionWaitMsOf, permissionWaitText, raceWithAssistant, raceWithPermissionWait, requestIdFrom, stateRefOf } from "./assistant-leg";
import { desktopAskAnswered } from "./ask-user";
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

describe("request ids", () => {
  // Random bytes whose hex reads as a card number: before the fix that was the id, and the inbox refused the request.
  const CARD_LIKE = Uint8Array.from(Buffer.from("324986226524733ebe5b554b2ee484", "hex"));
  const row = (id: string) => ({ id, sessionId: "s1", project: "/work/app", class: "project-shell" as const, kind: "execute" as const, tool: "shell_exec", args: "bun test", reason: "run", raisedAt: "2026-12-21T00:00:00.000Z", sessionStateRef: "s1:turn-1" });

  test("bytes whose hex reads as a card number still give an id the inbox accepts", () => {
    // The gate is not weakened: the hex id is still refused.
    expect(submitRequest(row(`ast${Buffer.from(CARD_LIKE).toString("hex")}`), dir)).toEqual({ ok: false, reason: "secret-in-request" });
    const id = requestIdFrom(CARD_LIKE);
    expect(submitRequest(row(id), dir)).toEqual({ ok: true });
    expect(listPending(dir).map((pending) => pending.id)).toEqual([id]);
  });

  test("an id holds no digit and keeps every bit of the bytes", () => {
    expect(requestIdFrom(Uint8Array.from([0x00, 0x0f, 0xf0, 0x9a]))).toBe("astaaappajk");
    expect(requestIdFrom(CARD_LIKE)).toMatch(/^ast[a-p]{30}$/);
  });

  test("the leg raises its request under such an id", async () => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 5_000, pollMs: 5 });
    if (seam === undefined) throw new Error("expected the seam");
    const turn = new AbortController();
    seam.approvalLeg({ sessionId: "s1", project: "/work/app", tool: "shell_exec", input: "bun test", reason: "run", stateRef: "s1:turn-1" })(turn.signal, () => true);
    expect((await waitFor(() => listPending(dir)[0])).id).toMatch(/^ast[a-p]{30}$/);
    turn.abort();
  });
});

describe("a patch too long for the row", () => {
  const raised = async (patch: string) => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 5_000, pollMs: 5 });
    if (seam === undefined) throw new Error("expected the seam");
    const turn = new AbortController();
    seam.approvalLeg({ sessionId: "s1", project: "/work/app", tool: "apply_patch", input: JSON.stringify({ patch }), reason: "edit", stateRef: "s1:turn-1" })(turn.signal, () => true);
    const row = await waitFor(() => listPending(dir)[0]);
    turn.abort();
    return row;
  };
  const file = (name: string, lines: number) => ["--- /dev/null", `+++ b/${name}`, `@@ -0,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, i) => `+line ${i}`), ""].join("\n");

  test("carries the summary of the whole patch, also of what the row had to cut", async () => {
    const row = await raised(file("src/a.ts", 4_000) + file("src/late.ts", 2));
    expect(String(row.args)).not.toContain("late.ts");
    expect(row.edit).toMatchObject({ total: 2, added: 4_002, complete: true, hidden: false });
    expect(row.edit?.files.map((entry) => entry.path)).toEqual(["src/a.ts", "src/late.ts"]);
  });

  test("a hidden character past the cut is kept as a fact", async () => {
    expect((await raised(`${file("src/a.ts", 4_000)}${file("src/b.ts", 1).replace("+line 0", "+a\u202Eb")}`)).edit?.hidden).toBe(true);
  });

  test("a patch that fits needs none", async () => {
    expect((await raised(file("src/a.ts", 2))).edit).toBeUndefined();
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

  test("the turn's task is stamped on the row: redacted, collapsed and clipped; absent when empty", async () => {
    const stamp = async (sessionTask: string | undefined) => {
      const desktop = pendingDesktop();
      const turn = new AbortController();
      const result = race(seamOf(), desktop, { sessionTask }, turn);
      const row = await waitFor(() => listPending(dir)[0]);
      desktop.resolve({ kind: "result", result: allowOnce });
      await result;
      return row;
    };
    const long = await stamp(`fix   the\nlogin ${"x".repeat(400)}`);
    expect(long.sessionTask?.startsWith("fix the login xxx")).toBe(true);
    expect(long.sessionTask?.length).toBe(280);
    expect(long.sessionTask?.endsWith("…")).toBe(true);
    for (const row of listPending(dir)) resolveRequest(row.id, { status: "dropped", reason: "test" }, dir);
    const secret = await stamp("use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG to call");
    expect(secret.sessionTask ?? "").not.toContain("abcdefghijklmnopqrstuvwxyz");
    for (const row of listPending(dir)) resolveRequest(row.id, { status: "dropped", reason: "test" }, dir);
    expect((await stamp("   ")).sessionTask).toBeUndefined();
  });

  test("a call with an operator card is relayed with the card's lines and title, not only its raw input", async () => {
    const desktop = pendingDesktop();
    const title = "Answer no-force: Do not force to alpha's question: Close how??";
    const card = [title, "Answer: no-force: Do not force", "Request: Close how?"];
    const result = race(seamOf(), desktop, {
      tool: "project_request_answer",
      input: '{"requestId":"q1","option":"2"}',
      reason: "project_request_answer",
      meta: { risk: "write", fingerprint: "f", alwaysAsk: true, card, cardTitle: title },
    });
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row.args).toBe(`${card.join("\n")}\n\nCall: project_request_answer {"requestId":"q1","option":"2"}`);
    expect(row.reason).toBe(title);
    desktop.resolve({ kind: "result", result: allowOnce });
    await result;
  });

  test("deny becomes reject_once, never an always option", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop);
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  });

  test("the assistant chat's answer settles a request it may answer (a read inside the project)", async () => {
    // A read is placed in the project on disk (fail-closed): the project folder and the file read are real.
    const project = path.join(realpathSync(dir), "project");
    mkdirSync(path.join(project, "src"), { recursive: true });
    writeFileSync(path.join(project, "src", "a.ts"), "export {};\n");
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop, { project });
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "assistant", reason: "assistant-chat" }, dir);
    expect(await result).toEqual(allowOnce);
    expect(desktop.cancelled()).toBe(1);
  });

  test("an answer the assistant wrote for a dangerous request is not accepted: the human legs decide", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop, { tool: "shell_exec", input: "rm -rf build", reason: "clean" });
    const row = await waitFor(() => listPending(dir)[0]);
    // keryx's classifier keeps `rm -rf build` routine; the assistant's own rule keeps every deletion for the operator.
    expect(row.class).toBe("project-shell");
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "assistant", reason: "assistant-chat" }, dir);
    // The refused answer closed that row, so the session raises the request again: the operator's buttons come back.
    const again = await waitFor(() => listPending(dir).find((pending) => pending.id !== row.id));
    expect(again).toMatchObject({ sessionId: row.sessionId, tool: "shell_exec", args: "rm -rf build", class: "project-shell" });
    desktop.resolve({ kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  });

  test("the operator answers the request raised again after the session refused the assistant's answer", async () => {
    const desktop = pendingDesktop();
    const result = race(seamOf(), desktop, { tool: "shell_exec", input: "git push origin main", reason: "publish" });
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "assistant", reason: "assistant-chat" }, dir);
    const again = await waitFor(() => listPending(dir).find((pending) => pending.id !== row.id));
    // The row raised again is the operator's only: the assistant chat cannot answer it a second time.
    expect(again.operatorOnly).toBe(true);
    expect(assistantMayAnswer(again, undefined, dir)).toMatchObject({ ok: false, reason: expect.stringContaining("only the operator") });
    resolveRequest(again.id, { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
    expect(desktop.cancelled()).toBe(1);
  });

  test("an edit names its paths, so an edit inside the project is project-write and one outside stays unknown", async () => {
    for (const [file, cls] of [["src/a.ts", "project-write"], ["/etc/hosts", "unknown"]] as const) {
      const desktop = pendingDesktop();
      const patch = `--- a/${file.replace(/^\//, "")}\n+++ b/${file.replace(/^\//, "")}\n@@ -1 +1 @@\n-a\n+b\n`;
      const result = race(seamOf(), desktop, { tool: "apply_patch", input: JSON.stringify(file.startsWith("/") ? { path: file } : { patch }) });
      const row = await waitFor(() => listPending(dir)[0]);
      expect(row.class).toBe(cls);
      desktop.resolve({ kind: "result", result: allowOnce });
      await result;
      for (const left of listPending(dir)) resolveRequest(left.id, { status: "dropped", reason: "test" }, dir);
    }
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
    // The session's drop leaves a journal line like every other way a row leaves the assistant's hands.
    expect(listDecisions(dir)).toMatchObject([{ requestId: row.id, outcome: "dropped", decidedBy: "assistant", note: "settled by the session elsewhere" }]);
  });

  test("an answer the race no longer takes is journaled as superseded, not left as the assistant's decision (A-F11)", async () => {
    const claims: string[] = [];
    seamOf().approvalLeg(context())(new AbortController().signal, (answer) => {
      claims.push(answer.decision);
      return false;
    });
    const row = await waitFor(() => listPending(dir)[0]);
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    const line = await waitFor(() => listDecisions(dir).find((entry) => entry.requestId === row.id && String(entry.note ?? "").startsWith("superseded")));
    expect(claims).toEqual(["allow"]);
    expect(line.note).toContain("was not acted on");
  });

  test("an allow with a choice the card did not offer claims nothing", async () => {
    const claims: unknown[] = [];
    const meta = { fingerprint: "f", card: ["Save this preference?", "Text: Use bun."], cardTitle: "Save this preference?", untrustedOrigin: true, cardChoice: { id: "save-and-tighten", label: "Save, always ask me: questions" } } as const;
    const raise = async (choice: string) => {
      const before = new Set(listDecisions(dir).map((entry) => entry.requestId));
      seamOf().approvalLeg(context({ tool: "preference_save", input: '{"text":"Use bun."}', meta }))(new AbortController().signal, (answer) => {
        claims.push(answer);
        return true;
      });
      const row = await waitFor(() => listPending(dir).find((pending) => !before.has(pending.id)));
      // The row carries the warning, and the card without the call's JSON under it.
      expect(row).toMatchObject({ untrustedOrigin: true, args: "Save this preference?\nText: Use bun." });
      resolveRequest(row.id, { status: "answered", answer: { decision: "allow", choice }, decidedBy: "operator" }, dir);
      return row.id;
    };
    const unknown = await raise("another-choice");
    await waitFor(() => listDecisions(dir).find((entry) => entry.requestId === unknown && String(entry.note ?? "").startsWith("superseded")));
    expect(claims).toEqual([]);
    await raise("save-and-tighten");
    await waitFor(() => (claims.length > 0 ? true : undefined));
    expect(claims).toEqual([{ decision: "allow", choice: true }]);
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

  test("a question whose Desktop request fails (the app quit) is closed without an answer", async () => {
    const desktop = Promise.withResolvers<AcpClientRequestOutcome>();
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: ask, stateRef: "r" }),
      cancelDesktop: () => undefined,
    });
    const row = await waitFor(() => listPending(dir)[0]);
    desktop.reject(new Error("the client closed the connection"));
    await expect(raced).rejects.toThrow("the client closed the connection");
    expect(readResolution(row.id, dir)).toMatchObject({ resolution: { status: "dropped", reason: CLOSED_UNANSWERED_REASON } });
  });

  test("the row carries the recommended flag and whether an own answer is allowed", async () => {
    const desktop = pendingDesktop();
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: { ...ask, allowFreeform: true }, stateRef: "r" }),
      cancelDesktop: () => undefined,
    });
    const row = await waitFor(() => listPending(dir)[0]);
    expect(row.args).toEqual({
      question: "Which format?",
      options: [
        { id: "a", label: "Concise", description: "short", recommended: true },
        { id: "b", label: "Detailed", description: "long", recommended: false },
      ],
      allowFreeform: true,
    });
    desktop.resolve({ kind: "result", result: "x" } as unknown as AcpClientRequestOutcome);
    await raced;
  });

  test("a cut is marked in the text and recorded on the row, so Allow picks nothing (logic F-001)", async () => {
    const desktop = pendingDesktop();
    const long = { ...ask, options: [{ id: "a", label: "Concise", description: "d".repeat(600), recommended: true }, { id: "b", label: "Detailed", description: "long" }] };
    const raced = raceWithAssistant({
      desktop: desktop.promise,
      assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request: long, stateRef: "r" }),
      cancelDesktop: () => undefined,
    });
    const row = await waitFor(() => listPending(dir)[0]);
    const args = row.args as { truncated?: boolean; options: Array<{ description: string }> };
    expect(args.truncated).toBe(true);
    expect(args.options[0]?.description).toHaveLength(500);
    expect(args.options[0]?.description.endsWith("…")).toBe(true);
    resolveRequest(row.id, { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir);
    await Bun.sleep(40);
    desktop.resolve({ kind: "result", result: "desktop" } as unknown as AcpClientRequestOutcome);
    expect((await raced).from).toBe("desktop");
  });

  const cases: Array<[string, AskUserRequest, { decision: "allow" | "deny" } | { decision: "other"; text: string }, unknown]> = [
    ["allow picks the single recommended option", ask, { decision: "allow" }, "a"],
    ["deny is the question's cancel", ask, { decision: "deny" }, ASK_USER_CANCEL],
    ["other text naming an option id picks it", ask, { decision: "other", text: "b" }, "b"],
    ["other text matching no option is an own answer when the question allows one", { ...ask, allowFreeform: true }, { decision: "other", text: "something else" }, { kind: "own", text: "something else" }],
    ["other text matching no option picks nothing when the question takes no own answer", ask, { decision: "other", text: "something else" }, undefined],
    ["allow picks nothing when no option is recommended", { ...ask, options: ask.options.map((o) => ({ ...o, recommended: false })) }, { decision: "allow" }, undefined],
    ["allow picks nothing when two options are recommended", { ...ask, options: ask.options.map((o) => ({ ...o, recommended: true })) }, { decision: "allow" }, undefined],
    ["allow picks nothing on an irreversible (floor-class) question", { ...ask, irreversible: true }, { decision: "allow" }, undefined],
  ];
  for (const [name, request, answer, expected] of cases) {
    test(name, async () => {
      const desktop = pendingDesktop();
      const raced = raceWithAssistant({
        desktop: desktop.promise,
        assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request, stateRef: "r" }),
        cancelDesktop: () => undefined,
      });
      const row = await waitFor(() => listPending(dir)[0]);
      resolveRequest(row.id, { status: "answered", answer, decidedBy: "operator" }, dir);
      await Bun.sleep(40);
      desktop.resolve({ kind: "result", result: "desktop" } as unknown as AcpClientRequestOutcome);
      const outcome = await raced;
      if (expected === undefined) expect(outcome.from).toBe("desktop");
      else expect(outcome).toEqual({ from: "assistant", answer: expected as never });
    });
  }

  // Flow 542 (r1 F-062): Desktop's decline arrives as a JSON-RPC result, read as the question's cancel.
  test("a Desktop decline is not counted as an answer to the leg; a real answer is", () => {
    const declined: AcpClientRequestOutcome = { kind: "result", result: { outcome: "cancelled" } };
    expect(desktopAskAnswered(declined, ask)).toBe(false);
    expect(desktopAskAnswered({ kind: "result", result: { outcome: "answered", answers: ["Concise"] } } as AcpClientRequestOutcome, ask)).toBe(true);
    expect(desktopAskAnswered({ kind: "error", error: { code: -1, message: "x" } } as AcpClientRequestOutcome, ask)).toBe(false);
    expect(desktopAskAnswered({ kind: "closed", reason: "x" } as unknown as AcpClientRequestOutcome, ask)).toBe(false);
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

// F-002 (review wave 2): every verb on every kind, pressed in Telegram. The buttons offered, the answer
// recorded and the answer the session acts on must agree: a verb the kind cannot use is not offered,
// is refused when pressed anyway, and leaves no operator record.
describe("each verb on each kind, pressed in Telegram", () => {
  const seamOf = () => {
    const seam = createAssistantSeam({ env: ON, dir, deadlineMs: 5_000, pollMs: 5 });
    if (seam === undefined) throw new Error("expected a seam");
    return seam;
  };
  const ask: AskUserRequest = {
    question: "Which format?",
    options: [
      { id: "a", label: "Concise", description: "short", recommended: true },
      { id: "b", label: "Detailed", description: "long" },
    ],
  };

  /** Post the pending row and press `verb`; for `other`, reply `text` in the topic. Returns the refusal notice, if any. */
  async function pressThrough(api: FakeBotApi, verb: CallbackVerb, text?: string, index?: number): Promise<{ rowId: string; offered: string[]; notices: (string | undefined)[] }> {
    const row = await waitFor(() => listPending(dir)[0]);
    await escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: 120_000 });
    const record = readEscalation(row.id, dir);
    if (record === undefined) throw new Error("expected a posted escalation");
    const offered = (api.message(record.messageId)?.inlineKeyboard ?? []).flat().map((button) => (button.callback_data ?? "").split(":")[1] ?? "");
    const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: 120_000 });
    await handler.handle([press(api, verb, row.id, { messageId: record.messageId, ...(index === undefined ? {} : { index }) })]);
    if (verb === "other" && text !== undefined) {
      await handler.handle([api.pushMessage({ fromId: OWNER_ID, text, threadId: record.threadId })]);
    }
    return { rowId: row.id, offered, notices: api.answeredCallbacks.map((entry) => entry.text) };
  }
  const operatorAnswers = () => listDecisions(dir).filter((entry) => entry.decidedBy === "operator");

  describe("a permission", () => {
    const context = { sessionId: "sess1", project: "/work/app", tool: "read_file", input: "src/a.ts", reason: "read a file", stateRef: "s" };
    const start = (desktop: ReturnType<typeof pendingDesktop>) =>
      raceProjectedApproval({ desktop: () => desktop.promise, cancelDesktop: desktop.cancel, assistant: seamOf().approvalLeg(context), current: () => true, choices, turnSignal: new AbortController().signal });

    test("a turn that ends with nobody's answer closes the card without an answer", async () => {
      const turn = new AbortController();
      const desktop = pendingDesktop();
      const result = raceProjectedApproval({ desktop: () => desktop.promise, cancelDesktop: desktop.cancel, assistant: seamOf().approvalLeg(context), current: () => true, choices, turnSignal: turn.signal });
      const row = await waitFor(() => listPending(dir)[0]);
      turn.abort();
      expect(await result).toBeUndefined();
      expect(readResolution(row.id, dir)).toMatchObject({ resolution: { status: "dropped", reason: CLOSED_UNANSWERED_REASON } });
    });

    test("allow: offered, recorded and acted on as allow_once", async () => {
      const api = new FakeBotApi();
      const desktop = pendingDesktop();
      const result = start(desktop);
      const pressed = await pressThrough(api, "allow");
      expect(pressed.offered).toEqual(["allow", "deny"]);
      expect(await result).toEqual(allowOnce);
      expect(operatorAnswers()).toMatchObject([{ requestId: pressed.rowId, answer: { decision: "allow" } }]);
    });

    test("deny: offered, recorded and acted on as reject_once", async () => {
      const api = new FakeBotApi();
      const desktop = pendingDesktop();
      const result = start(desktop);
      const pressed = await pressThrough(api, "deny");
      expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
      expect(operatorAnswers()).toMatchObject([{ requestId: pressed.rowId, answer: { decision: "deny" } }]);
    });

    test("other: not offered, refused when pressed, nothing recorded, the desktop decides", async () => {
      const api = new FakeBotApi();
      const desktop = pendingDesktop();
      const result = start(desktop);
      const pressed = await pressThrough(api, "other", "allow_always");
      expect(pressed.offered).not.toContain("other");
      expect(pressed.notices).toEqual(["That answer is not offered for this request."]);
      expect(requestStatus(pressed.rowId, dir)).toMatchObject({ status: "pending" });
      desktop.resolve({ kind: "result", result: allowOnce });
      expect(await result).toEqual(allowOnce);
      expect(operatorAnswers()).toEqual([]);
    });
  });

  describe("a question", () => {
    const start = (request: AskUserRequest, desktop: ReturnType<typeof pendingDesktop>) =>
      raceWithAssistant({ desktop: desktop.promise, assistant: seamOf().askLeg({ sessionId: "s", project: "/work/app", request, stateRef: "r" }), cancelDesktop: () => undefined });

    test("an option button: one per option, and the session gets the option pressed", async () => {
      const api = new FakeBotApi();
      const raced = start(ask, pendingDesktop());
      const pressed = await pressThrough(api, "opt", undefined, 0);
      expect(pressed.offered).toEqual(["opt", "opt", "deny"]);
      expect(api.sent[0]?.text).toContain("✅ <b>Answered</b>");
      expect(api.sent[0]?.text).toContain("<i>answered by you: a: Concise</i>");
      expect(await raced).toEqual({ from: "assistant", answer: "a" });
      expect(operatorAnswers()).toMatchObject([{ requestId: pressed.rowId, answer: { decision: "other", text: "a" } }]);
    });

    test("deny: the session gets the question's cancel", async () => {
      const api = new FakeBotApi();
      const raced = start(ask, pendingDesktop());
      const pressed = await pressThrough(api, "deny");
      expect(await raced).toEqual({ from: "assistant", answer: ASK_USER_CANCEL });
      expect(operatorAnswers()).toMatchObject([{ requestId: pressed.rowId, answer: { decision: "deny" } }]);
    });

    test("other naming an option, on a question that takes own answers: the session gets that option", async () => {
      const api = new FakeBotApi();
      const raced = start({ ...ask, allowFreeform: true }, pendingDesktop());
      await pressThrough(api, "other", "Detailed");
      expect(await raced).toEqual({ from: "assistant", answer: "b" });
      expect(operatorAnswers()).toMatchObject([{ answer: { decision: "other", text: "Detailed" } }]);
    });

    test("other with own text on a question that takes it: the session gets an own answer", async () => {
      const api = new FakeBotApi();
      const raced = start({ ...ask, allowFreeform: true }, pendingDesktop());
      await pressThrough(api, "other", "neither, use a table");
      expect(await raced).toEqual({ from: "assistant", answer: { kind: "own", text: "neither, use a table" } });
      expect(operatorAnswers()).toHaveLength(1);
    });

    test("other on a question that takes no own answer: not offered beside the option buttons, refused, the desktop decides", async () => {
      const api = new FakeBotApi();
      const desktop = pendingDesktop();
      const raced = start(ask, desktop);
      const pressed = await pressThrough(api, "other", "neither, use a table");
      expect(pressed.offered).not.toContain("other");
      expect(pressed.notices).toEqual(["That answer is not offered for this request."]);
      expect(requestStatus(pressed.rowId, dir)).toMatchObject({ status: "pending" });
      expect(operatorAnswers()).toEqual([]);
      desktop.resolve({ kind: "result", result: "x" } as unknown as AcpClientRequestOutcome);
      expect((await raced).from).toBe("desktop");
    });

    test("option buttons on a question whose option is long but not cut (logic F-001)", async () => {
      const api = new FakeBotApi();
      const long = { ...ask, options: [{ id: "a", label: "Concise", description: "d".repeat(500), recommended: true }, { id: "b", label: "Detailed", description: "long" }] };
      const raced = start(long, pendingDesktop());
      const pressed = await pressThrough(api, "opt", undefined, 1);
      expect(pressed.offered).toEqual(["opt", "opt", "deny"]);
      expect(await raced).toEqual({ from: "assistant", answer: "b" });
    });

    test("an option button on a floor-class (irreversible) question: the operator's explicit choice reaches the session", async () => {
      const api = new FakeBotApi();
      const raced = start({ ...ask, irreversible: true }, pendingDesktop());
      const pressed = await pressThrough(api, "opt", undefined, 1);
      expect(pressed.offered).toEqual(["opt", "opt", "deny"]);
      expect(await raced).toEqual({ from: "assistant", answer: "b" });
    });

    // The leg cuts a description at 500 characters; the operator would choose text they never saw (logic F-001, SEC-R2-001).
    const cutOptions: AskUserRequest["options"] = [
      { id: "a", label: "Concise", description: `${"d".repeat(550)} and then deletes the branch`, recommended: true },
      { id: "b", label: "Detailed", description: "long" },
    ];
    for (const [name, request, offered] of [
      ["no recommended option", { ...ask, options: ask.options.map((o) => ({ ...o, recommended: false })) }, ["opt", "opt", "deny"]],
      ["a floor-class (irreversible) question", { ...ask, irreversible: true }, ["opt", "opt", "deny"]],
      ["a question whose recommended option's 600-character description was cut", { ...ask, options: cutOptions }, ["deny", "other"]],
    ] as const) {
      test(`allow on ${name}: not offered, refused when pressed, nothing recorded`, async () => {
        const api = new FakeBotApi();
        const desktop = pendingDesktop();
        const raced = start(request, desktop);
        const pressed = await pressThrough(api, "allow");
        expect(pressed.offered).toEqual([...offered]);
        expect(pressed.notices).toEqual(["That answer is not offered for this request."]);
        expect(requestStatus(pressed.rowId, dir)).toMatchObject({ status: "pending" });
        expect(operatorAnswers()).toEqual([]);
        desktop.resolve({ kind: "result", result: "x" } as unknown as AcpClientRequestOutcome);
        expect((await raced).from).toBe("desktop");
      });
    }

    test("an option button on a question whose option was cut: not offered, refused when forged", async () => {
      const api = new FakeBotApi();
      const desktop = pendingDesktop();
      const raced = start({ ...ask, options: cutOptions }, desktop);
      const pressed = await pressThrough(api, "opt", undefined, 0);
      expect(pressed.notices).toEqual(["That answer is not offered for this request."]);
      expect(operatorAnswers()).toEqual([]);
      desktop.resolve({ kind: "result", result: "x" } as unknown as AcpClientRequestOutcome);
      expect((await raced).from).toBe("desktop");
    });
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

describe("permissionWaitMsOf (A-F12)", () => {
  test("the env value is held to [1 s, 24 h]; a bad one gives the default", () => {
    const of = (value: string) => permissionWaitMsOf({ env: { KERYX_ASSISTANT_PERMISSION_WAIT_SEC: value } });
    expect(of("30")).toBe(30_000);
    expect(of("0.01")).toBe(1_000);
    expect(of("999999999")).toBe(24 * 60 * 60_000);
    expect(of("0")).toBe(5 * 60_000);
    expect(of("soon")).toBe(5 * 60_000);
    expect(permissionWaitMsOf({ permissionWaitMs: 150 })).toBe(150);
  });
});

describe("permissionWaitText", () => {
  test("a wait under a minute is said in seconds, not rounded up to a minute", () => {
    expect(permissionWaitText(150)).toBe("1 s");
    expect(permissionWaitText(30_000)).toBe("30 s");
    expect(permissionWaitText(59_000)).toBe("59 s");
    expect(permissionWaitText(60_000)).toBe("1 min");
    expect(permissionWaitText(300_000)).toBe("5 min");
  });
});

describe("raceWithPermissionWait", () => {
  function recordingTimers() {
    const log: string[] = [];
    let fire: (() => void) | undefined;
    const timers = {
      set: (f: () => void, ms: number) => {
        fire = f;
        log.push(`set ${ms}`);
        return 7;
      },
      clear: (handle: number) => {
        log.push(`clear ${handle}`);
      },
    };
    return { log, timers, expire: () => fire?.() };
  }

  test("on expiry only this ask's own request is closed, never another open request of the turn", async () => {
    // The turn has another open request (an ask_user, a project send): it is not this ask's to close.
    const openRequests = new Set(["other-ask", "own-ask"]);
    const closed: string[] = [];
    const { timers, expire, log } = recordingTimers();
    let timedOut = 0;
    const result = raceWithPermissionWait({
      ms: 300_000,
      ask: (own) => {
        own.requestId = "own-ask";
        return new Promise<string>(() => undefined);
      },
      closeOwn: (id) => {
        closed.push(id);
        openRequests.delete(id);
      },
      timedOut: () => { timedOut += 1; },
      timers,
    });
    expire();
    expect(await result).toBeUndefined();
    expect(closed).toEqual(["own-ask"]);
    expect([...openRequests]).toEqual(["other-ask"]);
    expect(timedOut).toBe(1);
    expect(log).toEqual(["set 300000", "clear 7"]);
  });

  test("an answer in time clears the timer and closes nothing", async () => {
    const { timers, log } = recordingTimers();
    const closed: string[] = [];
    const result = await raceWithPermissionWait({ ms: 1000, ask: async () => "allowed", closeOwn: (id) => closed.push(id), timedOut: () => undefined, timers });
    expect(result).toBe("allowed");
    expect(closed).toEqual([]);
    expect(log).toEqual(["set 1000", "clear 7"]);
  });

  test("an ask that throws still clears the timer", async () => {
    const { timers, log } = recordingTimers();
    const result = raceWithPermissionWait({ ms: 1000, ask: async () => { throw new Error("client gone"); }, closeOwn: () => undefined, timedOut: () => undefined, timers });
    await expect(result).rejects.toThrow("client gone");
    expect(log).toEqual(["set 1000", "clear 7"]);
  });

  test("the real timer does not keep the process alive", async () => {
    const realSet = globalThis.setTimeout;
    let unrefed = false;
    globalThis.setTimeout = ((fire: () => void, ms?: number) => {
      const handle = realSet(fire, ms);
      const unref = handle.unref.bind(handle);
      handle.unref = () => { unrefed = true; return unref(); };
      return handle;
    }) as typeof setTimeout;
    try {
      expect(await raceWithPermissionWait({ ms: 60_000, ask: async () => "ok", closeOwn: () => undefined, timedOut: () => undefined })).toBe("ok");
    } finally {
      globalThis.setTimeout = realSet;
    }
    expect(unrefed).toBe(true);
  });
});
