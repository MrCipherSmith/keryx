// AC8: a suggest-only request posts ONE Telegram message in the machine's topic with the request,
// project and session, the reason for escalation, the suggested answer and buttons, and no answer
// reaches the session until a button is pressed.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { FakeBotApi } from "../remote/fake-bot-api";
import { awaitResolution, requestStatus, submitRequest } from "./broker";
import { callbackData, escalatePending, parseCallbackData, readEscalation, renderEscalation } from "./escalation";
import { listDecisions } from "./journal";
import { DEADLINE_MS, makeDir, post, request, stubProvider, SUGGEST_ALLOW, T0, TELEGRAM } from "./telegram.test-helpers";
import { listRequestIds, readRequest } from "./store";

let dir: string;
let api: FakeBotApi;

beforeEach(() => {
  dir = makeDir("escalation");
  api = new FakeBotApi();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function deps(provider = stubProvider(), now = T0 + 30_000) {
  return { bot: api, telegram: TELEGRAM, provider, dir, deadlineMs: DEADLINE_MS, now: () => now, rightsVersion: () => 7 };
}

describe("the escalation message", () => {
  test("posts one message in the machine topic with the parts in order and three buttons", async () => {
    submitRequest(request("r1", { tool: "shell_exec", args: "bun test src/a.test.ts", project: "/work/app", sessionName: "refactor" }), dir);
    const report = await escalatePending(deps());
    expect(report.sent).toEqual(["r1"]);

    expect(api.sent).toHaveLength(1);
    const message = api.sent[0];
    expect(message?.parseMode).toBe("HTML");
    const topic = api.topics()[0];
    expect(topic?.name).toBe("testhost assistant");
    expect(message?.messageThreadId).toBe(topic?.messageThreadId);

    const text = message?.text ?? "";
    const positions = ["Request", "Project", "Why you are asked", "Suggested answer"].map((label) => text.indexOf(`<b>${label}</b>`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain("shell_exec: bun test src/a.test.ts");
    expect(text).toContain("/work/app");
    expect(text).toContain("refactor");
    expect(text).toContain("The assistant only suggests answers; you decide.");
    expect(text).toContain("allow. reads one file in the project");

    expect(message?.inlineKeyboard).toEqual([
      [
        { text: "Allow", callback_data: "ast:allow:r1" },
        { text: "Deny", callback_data: "ast:deny:r1" },
      ],
      [{ text: "Other answer", callback_data: "ast:other:r1" }],
    ]);
  });

  test("no answer reaches the session before a button is pressed", async () => {
    submitRequest(request("r1"), dir);
    await escalatePending(deps());
    expect(requestStatus("r1", dir)).toMatchObject({ ok: true, status: "pending" });
    expect(await awaitResolution("r1", { deadlineMs: 30, pollMs: 5, dir })).toEqual({ kind: "deadline" });
  });

  test("the provider's answer arm is ignored: this phase only suggests", async () => {
    submitRequest(request("r1"), dir);
    const provider = stubProvider({ kind: "answer", answer: { decision: "allow" }, ruleMatched: "read-only-tool" });
    const report = await escalatePending(deps(provider));
    expect(report.sent).toEqual(["r1"]);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
    expect(api.sent[0]?.text).toContain("none.");
  });

  test("a request with no suggestion says so, and says why the operator is asked", async () => {
    submitRequest(request("r1", { class: "destructive" }), dir);
    await escalatePending(deps(stubProvider({ kind: "escalate", reason: "floor-class" })));
    const text = api.sent[0]?.text ?? "";
    expect(text).toContain("This kind of request is never answered by the assistant.");
    expect(text).toContain("<b>Suggested answer</b>: none.");
  });

  test("a provider that throws still gets the request to the operator", async () => {
    submitRequest(request("r1"), dir);
    const provider = {
      async consider(): Promise<never> {
        throw new Error("boom");
      },
    };
    const report = await escalatePending(deps(provider));
    expect(report.sent).toEqual(["r1"]);
    expect(api.sent[0]?.text).toContain("provider-error");
  });

  test("a credential in the suggestion is redacted, and markup in the request is escaped", async () => {
    const secret = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD";
    submitRequest(request("r1", { args: { command: "echo '<b>x</b> & y'" } }), dir);
    const provider = stubProvider({
      kind: "escalate",
      reason: "suggest-only",
      suggestion: { verdict: "deny", reason: `the command sends Authorization: Bearer ${secret}` },
    });
    const report = await escalatePending(deps(provider));
    // The fake checks Telegram HTML strictly: unescaped markup would have made the send fail.
    expect(report.sent).toEqual(["r1"]);
    const text = api.sent[0]?.text ?? "";
    expect(text).not.toContain(secret);
    expect(text).toContain("&lt;b&gt;x&lt;/b&gt; &amp; y");
  });

  test("callback data stays within 64 bytes for the longest request id", () => {
    const id = "a".repeat(40);
    for (const verb of ["allow", "deny", "other"] as const) {
      expect(Buffer.byteLength(callbackData(verb, id), "utf8")).toBeLessThanOrEqual(64);
      expect(parseCallbackData(callbackData(verb, id))).toEqual({ verb, requestId: id });
    }
    const rendered = renderEscalation(request(id), { reason: "suggest-only" });
    for (const button of rendered.inlineKeyboard.flat()) {
      expect(Buffer.byteLength(button.callback_data, "utf8")).toBeLessThanOrEqual(64);
    }
  });

  test("callback data that is not the assistant's is not parsed", () => {
    expect(parseCallbackData(undefined)).toBeUndefined();
    expect(parseCallbackData("ast:allow:")).toBeUndefined();
    expect(parseCallbackData("ast:maybe:r1")).toBeUndefined();
    expect(parseCallbackData("rc:allow:r1")).toBeUndefined();
    expect(parseCallbackData(`ast:allow:${"a".repeat(41)}`)).toBeUndefined();
  });
});

describe("the message id kept with the row", () => {
  test("is stored beside the row without changing the request or the readers", async () => {
    const original = request("r1");
    submitRequest(original, dir);
    await escalatePending(deps());
    const record = readEscalation("r1", dir);
    expect(record).toMatchObject({ requestId: "r1", messageId: api.sent[0]?.messageId, threadId: api.sent[0]?.messageThreadId, chatId: TELEGRAM.chatId });
    expect(record?.rightsVersion).toBe(7);
    expect(readRequest("r1", dir)).toEqual({ ok: true, request: original });
    // The extra file is not mistaken for a request.
    expect(listRequestIds(dir)).toEqual(["r1"]);
  });

  test("a row is posted once, however many times the step runs", async () => {
    const asked: string[] = [];
    submitRequest(request("r1"), dir);
    const provider = stubProvider(SUGGEST_ALLOW, asked);
    await escalatePending(deps(provider));
    const again = await escalatePending(deps(provider));
    expect(again.sent).toEqual([]);
    expect(again.alreadyPosted).toBe(1);
    expect(api.sent).toHaveLength(1);
    expect(asked).toEqual(["r1"]);
  });
});

describe("the journal and the deadline", () => {
  test("an escalation writes one `escalated` record, decided by the assistant, never by the operator", async () => {
    submitRequest(request("r1"), dir);
    await escalatePending(deps());
    expect(listDecisions(dir)).toMatchObject([
      { requestId: "r1", sessionId: "s1", project: "/work/app", class: "read-only-tool", outcome: "escalated", decidedBy: "assistant", ruleMatched: "suggest-only", rightsVersion: 7, model: "p/m", answer: null },
    ]);
  });

  test("a request already past its deadline is not posted: it is dropped and the humans keep it", async () => {
    submitRequest(request("r1"), dir);
    const report = await escalatePending(deps(stubProvider(), T0 + DEADLINE_MS + 1));
    expect(report.expired).toEqual(["r1"]);
    expect(api.sent).toHaveLength(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "dropped", resolution: { reason: "deadline-passed-before-send" } });
  });

  test("a stopped assistant posts nothing", async () => {
    submitRequest(request("r1"), dir);
    const report = await escalatePending({ ...deps(), isStopped: () => true });
    expect(report.sent).toEqual([]);
    expect(api.sent).toHaveLength(0);
    expect(requestStatus("r1", dir)).toMatchObject({ status: "pending" });
  });

  test("post() helper agrees with the step", async () => {
    const posted = await post(api, dir, "r2");
    expect(posted.messageId).toBe(api.sent[0]?.messageId ?? -1);
  });
});
