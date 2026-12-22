// The assistant chat and Settings → Assistant host calls (flow 541, T10) over a faked Tauri invoke.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
let next: unknown = null;
let refuse: string | null = null;
mockIPC((command, args) => {
  calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
  if (refuse !== null) {
    const message = refuse;
    refuse = null;
    throw message;
  }
  switch (command) {
    case "assistant_settings":
    case "assistant_acp_start":
    case "assistant_send_to_project":
    case "assistant_take_delivery":
    case "assistant_delivery_wanted":
    case "assistant_attention":
      return next;
    case "assistant_acp_send":
    case "assistant_acp_stop":
      return null;
    case "assistant_delivery_result":
      return true;
    default:
      throw new Error(`Unexpected command ${command}`);
  }
});

const platform = await import("../platform/assistant");
const { AssistantCliError } = platform;

async function rejection(promise: Promise<unknown>): Promise<InstanceType<typeof AssistantCliError>> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AssistantCliError, `expected an AssistantCliError, got ${String(error)}`);
    return error;
  }
  throw new Error("expected a rejection");
}

// A verb the CLI ran and refused: its exit code and its own stderr, for the inline error.
next = { ok: false, exitCode: 1, stdout: "", stderr: "Not saved: deadlineSeconds must be a positive whole number. config.json is unchanged.\n" };
const refused = await rejection(platform.assistantConfigSet("deadlineSeconds", "-3"));
assert.equal(refused.exitCode, 1);
assert.equal(refused.message, "Not saved: deadlineSeconds must be a positive whole number. config.json is unchanged.");
assert.deepEqual(calls.at(-1), { command: "assistant_settings", args: { action: { type: "configSet", key: "deadlineSeconds", value: "-3" } } });

// A verb that did not run (Desktop refused the input, no bundled keryx, a timeout): no exit code.
refuse = "The chat id must be a non-zero whole number.";
const notRun = await rejection(platform.assistantTelegramSetChat(0, [1], { chatId: null, userIds: [] }));
assert.equal(notRun.exitCode, null);
assert.equal(notRun.message, "The chat id must be a non-zero whole number.");

// Success resolves with the output; the token is only an action field, never anything else.
next = { ok: true, exitCode: 0, stdout: "Bot token saved (owner-only file). It is not shown again.\n", stderr: "" };
assert.equal((await platform.assistantTelegramSetToken("123:abc")).ok, true);
assert.deepEqual(calls.at(-1)?.args, { action: { type: "telegramSetToken", token: "123:abc" } });

// rights show: an unusable file still has a view (exit 1, JSON on stdout).
const invalid = { schemaVersion: 1, outcome: "invalid", path: "/x/rights.json", detail: "default is not a level" };
next = { ok: false, exitCode: 1, stdout: JSON.stringify(invalid), stderr: "" };
assert.deepEqual(await platform.assistantRightsShow(), invalid);
// A floor refusal names the class.
next = { ok: false, exitCode: 1, stdout: "", stderr: "Rights not saved: class \"assistant-chat\" is a floor class and cannot be \"answer\". Nothing was written." };
const floor = await rejection(platform.assistantRightsSet("{}"));
assert.match(floor.message, /assistant-chat/);
assert.deepEqual(calls.at(-1)?.args, { action: { type: "rightsSet", rights: "{}" } });

// Review r1 F-011: a rights save carries the revision it read; without one the action is as before.
next = { ok: true, exitCode: 0, stdout: "", stderr: "" };
await platform.assistantRightsSet("{}", 4);
assert.deepEqual(calls.at(-1)?.args, { action: { type: "rightsSet", rights: "{}", expectedRevision: 4 } });
await platform.assistantRightsSet("{}", 0);
assert.deepEqual(calls.at(-1)?.args, { action: { type: "rightsSet", rights: "{}", expectedRevision: 0 } });
// Review r2 F-018: the chat pair is one action, with the pair it was read as.
await platform.assistantConfigSetChatModel({ provider: "ollama", model: "qwen" }, { provider: "", model: "" });
assert.deepEqual(calls.at(-1)?.args, { action: { type: "configSetChatModel", provider: "ollama", model: "qwen", expectedProvider: "", expectedModel: "" } });
// Review r1 F-011 (Telegram half, Model and timing): each Telegram write and each `config set` carries what it read.
await platform.assistantTelegramSetChat(-100222, [11, 12], { chatId: -100111, userIds: [11, 12] });
assert.deepEqual(calls.at(-1)?.args, { action: { type: "telegramSetChat", chatId: -100222, userIds: [11, 12], expectedChatId: -100111, expectedUserIds: [11, 12] } });
await platform.assistantTelegramSetChat(-100222, [11], { chatId: null, userIds: [] });
assert.deepEqual(calls.at(-1)?.args, { action: { type: "telegramSetChat", chatId: -100222, userIds: [11], expectedChatId: null, expectedUserIds: [] } });
await platform.assistantTelegramSetUsers([11, 13], [11, 12]);
assert.deepEqual(calls.at(-1)?.args, { action: { type: "telegramSetUsers", userIds: [11, 13], expectedUserIds: [11, 12] } });
await platform.assistantTelegramSetTopic("Desk", "");
assert.deepEqual(calls.at(-1)?.args, { action: { type: "telegramSetTopic", name: "Desk", expectedTopic: "" } });
await platform.assistantConfigSet("deadlineSeconds", "300", "120");
assert.deepEqual(calls.at(-1)?.args, { action: { type: "configSet", key: "deadlineSeconds", value: "300", expected: "120" } });
next = { ok: false, exitCode: 1, stdout: "", stderr: "Not saved (stale): telegram.allowedUserIds is now 11, not 11,12 as expected: it changed since it was read. config.json is unchanged." };
assert.equal(platform.isStaleRefusal(await rejection(platform.assistantTelegramSetChat(-100222, [11, 12], { chatId: -100111, userIds: [11, 12] }))), true);
// A conditional write whose expected state moved is told apart from any other refusal by the CLI's "(stale)".
next = { ok: false, exitCode: 1, stdout: "", stderr: "Rights not saved (stale): rights.json is at revision 5, not revision 4 as expected: it changed since it was read. Nothing was written." };
assert.equal(platform.isStaleRefusal(await rejection(platform.assistantRightsSet("{}", 4))), true);
assert.equal(platform.isStaleRefusal(floor), false);
assert.equal(platform.isStaleRefusal(new Error("(stale)")), false);

// The chat channel and the send to a project.
next = { keryxPath: "/app/keryx", source: "bundled", note: null, logPath: "/l", minKeryxVersion: "0.5.0", canFallBack: false, attached: true, pendingRequests: ["{}"] };
assert.deepEqual((await platform.assistantChatStart()).pendingRequests, ["{}"]);
await platform.assistantChatTransport.send("{\"jsonrpc\":\"2.0\"}");
assert.deepEqual(calls.at(-1), { command: "assistant_acp_send", args: { message: "{\"jsonrpc\":\"2.0\"}" } });
// The send goes with keryx's request id: the host answers keryx itself and says whether this call ran it.
next = true;
assert.equal(await platform.assistantSendToProject("/work/app", "hi", true, "100"), true);
assert.deepEqual(calls.at(-1)?.args, { project: "/work/app", text: "hi", newSession: true, requestId: "100" });
next = { pending: 1, turn: true };
assert.deepEqual(await platform.assistantAttention(), { pending: 1, turn: true });
await platform.assistantDeliveryResult(4, { sessionId: "s-1" });
assert.deepEqual(calls.at(-1)?.args, { id: 4, sessionId: "s-1" });
await platform.assistantDeliveryResult(5, { error: "not-ready: no session" });
assert.deepEqual(calls.at(-1)?.args, { id: 5, error: "not-ready: no session" });
await platform.assistantDeliveryResult(6, { sessionId: "s-2", queued: true });
assert.deepEqual(calls.at(-1)?.args, { id: 6, sessionId: "s-2", queued: true });
// Review r2 F-028: a text queued into a paused queue says so.
await platform.assistantDeliveryResult(7, { sessionId: "s-2", queued: true, paused: true });
assert.deepEqual(calls.at(-1)?.args, { id: 7, sessionId: "s-2", queued: true, paused: true });
// Review r2 F-015: the view asks whether a delivery it took is still wanted before it submits it.
next = false;
assert.equal(await platform.assistantDeliveryWanted(8), false);
assert.deepEqual(calls.at(-1), { command: "assistant_delivery_wanted", args: { id: 8 } });
// Review r2 F-016: a take names the page that takes, so the host can settle what an earlier (reloaded) page took.
next = null;
assert.equal(await platform.assistantTakeDelivery("page-1"), null);
assert.deepEqual(calls.at(-1), { command: "assistant_take_delivery", args: { mount: "page-1" } });

clearMocks();
unregisterDom();
