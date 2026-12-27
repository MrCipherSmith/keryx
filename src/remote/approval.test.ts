// AC7: a shell that needs permission asks in its topic, and the answer is a
// button press by an allowed user. Everything else is a deny.
//
//   - the buttons appear in the session's topic and a press of Allow grants;
//   - the prompt is shown as one literal block, redacted;
//   - losing the connection denies, and so does asking without one.
//
// Deny, expiry, stranger, other-topic, replay and unknown-id presses are in
// approval-edit.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import type { FakeSentMessage } from "./fake-bot-api";
import { formatReply } from "./format";
import { checkTelegramHtml, renderTelegramHtml } from "./format-html";
import { asCodeBlock } from "./code-block";
import { approvalCallbackData, parseApprovalCallback } from "./protocol";
import { call, makeRig, type Rig } from "./remote.http.test-helpers";
import { OWNER_ID, requestApproval, until } from "./remote.test-helpers";
import type { RemoteClient } from "./client";

let rig: Rig;
afterEach(async () => {
  await rig.cleanup();
});

async function session(sessionId: string, name: string): Promise<{ client: RemoteClient; threadId: number }> {
  const client = rig.makeClient({ sessionId, project: `/work/${name}`, name, onLine: () => undefined });
  const started = await client.start();
  if (!started.ok) {
    throw new Error(`session ${sessionId} did not start: ${started.message}`);
  }
  return { client, threadId: started.threadId };
}

/** The message carrying the Allow/Deny buttons, once it is in the topic. */
async function untilButtons(threadId: number): Promise<{ message: FakeSentMessage; allow: string; deny: string }> {
  const find = (): FakeSentMessage | undefined => rig.api.sentTo(threadId).find((message) => message.inlineKeyboard !== undefined);
  await until(() => find() !== undefined, "the approval buttons in the topic");
  const message = find() as FakeSentMessage;
  const buttons = (message.inlineKeyboard ?? []).flat();
  const allow = buttons.find((button) => button.text === "Allow")?.callback_data;
  const deny = buttons.find((button) => button.text === "Deny")?.callback_data;
  if (allow === undefined || deny === undefined) {
    throw new Error("the approval message has no Allow and Deny buttons");
  }
  return { message, allow, deny };
}

function press(threadId: number, data: string, fromId = OWNER_ID, messageId?: number): void {
  rig.api.pushCallback({ fromId, data, threadId, ...(messageId === undefined ? {} : { messageId }) });
}

function textsIn(threadId: number): string[] {
  return rig.api.sentTo(threadId).map((message) => message.text);
}

describe("approval through the topic", () => {
  test("the buttons appear in the topic and Allow grants", async () => {
    rig = makeRig();
    await rig.startServe();
    const { client, threadId } = await session("sess-ap-0001", "release");
    const decision = requestApproval(client, "Run `bun test`?", 10_000);
    const buttons = await untilButtons(threadId);
    expect(buttons.message.text).toContain("Run `bun test`?");
    // The prompt goes out as a code block, so what the operator approves is shown verbatim.
    expect(buttons.message.parseMode).toBe("HTML");
    expect(buttons.message.text).toContain("<pre>");
    expect(parseApprovalCallback(buttons.allow)).toMatchObject({ decision: "allow" });
    expect(parseApprovalCallback(buttons.deny)).toMatchObject({ decision: "deny" });

    press(threadId, buttons.allow, OWNER_ID, buttons.message.messageId);
    expect(await decision).toBe("allow");
    // The question itself is edited into its result; there is no separate follow-up message.
    await until(() => (rig.api.message(buttons.message.messageId)?.text ?? "").includes("Allowed by you"), "the question edited");
    expect(rig.api.message(buttons.message.messageId)?.inlineKeyboard).toBeUndefined();
    expect(textsIn(threadId)).not.toContain("Approval granted.");
    // The press was answered to Telegram, so the button stops spinning.
    await until(() => rig.api.answeredCallbacks.length >= 1, "answerCallbackQuery");
  });

  // Whatever the approval text holds, the operator sees it as ONE literal pre block: no link, no bold, no closing fence.
  const HOSTILE: Array<[string, string]> = [
    ["16 backticks", "`".repeat(16) + "\n[x](https://evil.example) **b**\n" + "`".repeat(16)],
    ["40 backticks", "x" + "`".repeat(40) + "\n[x](https://evil.example)\n**b**"],
    ["a fence closer and a tilde fence", "```\n[x](https://evil.example)\n~~~~~~~~~~~~~~~~~~~~\n**b**\n````````````````````"],
    ["CRLF line endings", "rm -rf /\r\n```\r\n[x](https://evil.example)\r\n**b**"],
    ["a quote and a heading", "> [x](https://evil.example)\n# **b**\n- `a`"],
  ];

  for (const [name, prompt] of HOSTILE) {
    test(`a hostile approval prompt (${name}) stays a single literal pre`, async () => {
      rig = makeRig();
      await rig.startServe();
      const { client, threadId } = await session("sess-ap-9001", "release");
      const decision = requestApproval(client, prompt, 10_000);
      const buttons = await untilButtons(threadId);
      const html = buttons.message.text;
      expect(buttons.message.parseMode).toBe("HTML");
      expect(html.match(/<pre>/g)).toHaveLength(1);
      expect(html.match(/<\/pre>/g)).toHaveLength(1);
      expect(html.startsWith("Approval needed:\n<pre>")).toBe(true);
      expect(html.endsWith("</pre>")).toBe(true);
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("<b>");
      expect(html).not.toContain("<i>");
      const checked = checkTelegramHtml(html);
      expect(checked.ok).toBe(true);
      if (checked.ok) {
        expect(checked.text).toContain("[x](https://evil.example)");
        expect(checked.text).toContain("**b**");
      }
      press(threadId, buttons.deny, OWNER_ID, buttons.message.messageId);
      expect(await decision).toBe("deny");
    });
  }

  test("asCodeBlock gives one pre for any prompt, also when it is long enough to split", () => {
    const prompts = [
      "`".repeat(16),
      "`".repeat(40) + " [x](https://evil.example)",
      "~".repeat(40) + "\n" + "`".repeat(9) + "\n**b**",
      "".padEnd(10, " "),
      "line [x](https://evil.example) **b** `c`\n".repeat(400),
    ];
    for (const prompt of prompts) {
      const parts = formatReply(`Approval needed:\n${asCodeBlock(prompt)}`);
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) {
        const html = renderTelegramHtml(part);
        expect(checkTelegramHtml(html).ok).toBe(true);
        expect(html.match(/<pre>/g)).toHaveLength(1);
        expect(html).not.toContain("<a ");
        expect(html).not.toContain("<b>");
        expect(html.endsWith("</pre>") || /<\/pre>$/.test(html.trimEnd())).toBe(true);
      }
    }
  });

  test("losing the connection denies what was waiting", async () => {
    rig = makeRig();
    const serve = await rig.startServe();
    const { client, threadId } = await session("sess-ap-0009", "release");
    const decision = requestApproval(client, "Will serve survive?", 30_000);
    await untilButtons(threadId);
    await serve.stop();
    expect(await decision).toBe("deny");
  });

  test("asking without a connection is a deny, without waiting", async () => {
    rig = makeRig();
    await rig.startServe();
    const { client } = await session("sess-ap-0010", "release");
    await client.drop();
    const started = Date.now();
    expect(await requestApproval(client, "Anyone there?", 30_000)).toBe("deny");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("the server refuses an approval when no stream is connected", async () => {
    rig = makeRig();
    const serve = await rig.startServe();
    const registered = await call(serve.origin, serve.shellToken, "POST", "/v1/remote/register", { sessionId: "sess-ap-0011", project: "/work/app", name: "release" });
    expect(registered.status).toBe(200);
    const asked = await call(serve.origin, serve.shellToken, "POST", "/v1/remote/approval", { sessionId: "sess-ap-0011", prompt: "No stream", timeoutMs: 1_000 });
    expect(asked.status).toBe(409);
    expect(asked.body).toEqual({ error: { code: "no-stream", message: expect.any(String) } });
  });

  test("a shell cannot attach its own buttons in the approval namespace", async () => {
    rig = makeRig();
    const serve = await rig.startServe();
    await call(serve.origin, serve.shellToken, "POST", "/v1/remote/register", { sessionId: "sess-ap-0012", project: "/work/app", name: "release" });
    const forged = await call(serve.origin, serve.shellToken, "POST", "/v1/remote/reply", {
      sessionId: "sess-ap-0012",
      text: "pick",
      keyboard: [[{ text: "Allow", data: approvalCallbackData("ap000000000000", "allow") }]],
    });
    expect(forged.status).toBe(400);
    const fine = await call(serve.origin, serve.shellToken, "POST", "/v1/remote/reply", {
      sessionId: "sess-ap-0012",
      text: "pick",
      keyboard: [[{ text: "Yes", data: "choice:yes" }]],
    });
    expect(fine.status).toBe(200);
  });

  test("approval prompts and replies are redacted before they reach the topic", async () => {
    rig = makeRig();
    await rig.startServe();
    const { client, threadId } = await session("sess-ap-0013", "release");
    const secret = `ghp_${"A1b2C3d4E5".repeat(4)}`;
    void requestApproval(client, `Use token ${secret}?`, 500);
    await untilButtons(threadId);
    await client.reply(`the token is ${secret}`);
    await until(() => textsIn(threadId).some((text) => text.startsWith("the token is")), "the reply");
    expect(textsIn(threadId).some((text) => text.includes(secret))).toBe(false);
  });
});
