// Flow 530: the Team Hub share's switch and state through the real `useAcpSession` hook, with keryx faked over
// Tauri's IPC mocks. Run as its own process (HubShareControl.dom.test.tsx); the first argument picks the scenario:
//   (none)        the switch and the four states keryx reports, `hub on` / `hub off` through `_keryx/command`,
//                 the not-enrolled answer, a failed request, two sessions that keep their own state, a turn the
//                 Hub starts (busy, its message, an approval the Hub answers), a released session and a restart;
//   no-extension  a keryx that does not list `_keryx/hub_share`: nothing is drawn;
//   timeout       a command keryx never answers: the switch stays pending and takes no second command until keryx's
//                 state update, the hold's end, a release or a new connection frees it; a state that came before the
//                 lost answer holds nothing.
// Nothing waits on the wall clock but the timeout scenario's own shortened timeouts: `settle` yields to the event
// loop with no delay and every other wait is for a state.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { emit } = await import("@tauri-apps/api/event");
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");

type Json = Record<string, unknown>;
const SCENARIOS = ["share", "no-extension", "timeout"] as const;
type Scenario = (typeof SCENARIOS)[number];
const requested = process.argv[2];
const scenario: Scenario = requested === undefined ? "share" : (SCENARIOS.find((s) => s === requested) ?? assert.fail(`unknown scenario ${requested}`));
const cwd = "/fixture/share";
/** `_keryx/command` and `session/prompt` requests, answered by the script. */
const commands: Array<{ id: number; params: Json }> = [];
const prompts: Array<{ id: number; params: Json }> = [];
/** The window's answers to keryx's own requests (a permission ask), by request id. */
const answers = new Map<unknown, unknown>();
let nextSession = 1;
/** A line from keryx. `send` is for the IPC handler, which answers inside the window's own request; the script's go through `act`. */
const send = (message: object) => emit("acp://message", JSON.stringify({ jsonrpc: "2.0", ...message }));
const inbound = (message: object) => React.act(async () => { await send(message); });
const reply = (id: number, result: object) => inbound({ id, result });
const update = (sessionId: string, fields: Json) => inbound({ method: "session/update", params: { sessionId, update: fields } });
const shareState = (sessionId: string, state: string) => update(sessionId, { sessionUpdate: "_keryx/hub_share", hubShare: { state } });
const hubTurn = (sessionId: string, phase: string, turnId: string) => update(sessionId, { sessionUpdate: "_keryx/hub_share/turn", phase, turnId });

mockWindows("share");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Json;
    if (cmd === "acp_start") return { keryxPath: "/fixture/keryx" };
    if (cmd === "version_check") return { ok: true };
    if (cmd !== "acp_send") return null;
    const { method, params, id, result } = JSON.parse(String(a.message)) as { method?: string; params: Json; id?: number; result?: unknown };
    if (method === undefined) {
      if (id !== undefined) answers.set(id, result);
      return null;
    }
    if (id === undefined) return null;
    if (method === "_keryx/command") {
      commands.push({ id, params });
      return null;
    }
    if (method === "session/prompt") {
      prompts.push({ id, params });
      return null;
    }
    const answer =
      method === "initialize"
        ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true,
            extensions: scenario === "no-extension" ? ["_keryx/command"] : ["_keryx/command", "_keryx/hub_share"] } } }
        : method === "session/list" ? { sessions: [] }
        : method === "session/new" ? { sessionId: `s${nextSession++}` }
        : {};
    await send({ id, result: answer });
    return null;
  },
  { shouldMockEvents: true },
);

const { useAcpSession } = await import("../session/useAcpSession");
const { HubShareControl, HubShareNotice } = await import("../session/HubShareControl");
const { hubShareTimeouts } = await import("../session/hubShare");

let session!: ReturnType<typeof useAcpSession>;
function Workspace() {
  session = useAcpSession(cwd);
  // As SessionView mounts them: the switch in the title bar's session controls, the notice among the banners.
  return <><HubShareControl s={session} /><HubShareNotice s={session} /></>;
}

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const settle = () => React.act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 500 && !check(); i++) await settle();
  assert.ok(check(), `never reached: ${what}`);
}
const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-label="Share session to Team Hub"]');
const label = () => host.querySelector(".hub-share-state")?.textContent ?? null;
const pressed = () => toggle()?.getAttribute("aria-pressed");
const pending = () => toggle()?.getAttribute("aria-disabled") === "true";
const notice = () => host.querySelector(".inline-banner > span")?.textContent ?? null;
const click = (element: HTMLElement | null | undefined) => React.act(async () => { assert.ok(element, "the element to click"); element.click(); });
const show = async (sessionId: string) => {
  await React.act(async () => { await session.loadSession(sessionId); });
  await waitFor(() => session.state.sessionId === sessionId && session.state.held, `${sessionId} shown`);
};
/** The next `_keryx/command` the window sent. */
let seen = 0;
async function nextCommand(what: string): Promise<{ id: number; params: Json }> {
  await waitFor(() => commands.length > seen, what);
  return commands[seen++]!;
}
const noCommand = () => assert.equal(commands.length, seen, "no further _keryx/command");

const STARTING = "◇ Connecting to Team Hub and sharing this session's recent messages…";
const TURNED_OFF = "◇ Hub sharing is off. This session is still running.";
const NOT_ENROLLED = "Hub sharing requires exactly one enrolled working copy for this folder and valid machine credentials.";

async function share(): Promise<void> {
  // A real switch with a name and a state said in words; off until keryx says otherwise.
  assert.equal(toggle()?.tagName, "BUTTON");
  assert.equal(pressed(), "false");
  assert.equal(label(), "Off");
  assert.equal(host.querySelector(".hub-share")?.getAttribute("role"), "group");
  assert.equal(host.querySelector(".hub-share-state")?.getAttribute("role"), "status");
  assert.match(toggle()!.title, /visible there and can be answered from there\. Reasoning is never shared\./);

  // off + on: the command goes through `_keryx/command`; nothing is shown as on before keryx says so.
  await click(toggle());
  const on = await nextCommand("hub on");
  assert.deepEqual(on.params, { sessionId: "s1", name: "remote-control", args: "hub on" });
  assert.equal(pending(), true);
  assert.equal(label(), "Connecting…"); // the request in flight, in words; the switch is still not shown as on
  assert.equal(pressed(), "false");
  await click(toggle());
  await settle();
  noCommand();
  // keryx sends the state, then the answer.
  await shareState("s1", "connecting");
  // Between the state and the answer the command is still a turn-on: the label is not "Stopping…".
  assert.equal(pending(), true);
  assert.equal(label(), "Connecting…");
  await reply(on.id, { text: STARTING });
  await waitFor(() => label() === "Connecting…" && !pending(), "connecting");
  assert.equal(pressed(), "true");
  assert.equal(notice(), null);
  // connecting → shared; shared + a failed poll → lost; lost + success → shared.
  for (const [state, text] of [["shared", "Shared"], ["lost", "Connection lost"], ["shared", "Shared"]] as const) {
    await shareState("s1", state);
    await waitFor(() => label() === text, text);
    assert.equal(pressed(), "true");
    assert.equal(host.querySelector(".hub-share")?.classList.contains(`is-${state}`), true);
  }

  // Another session shows its own state. `hub on` in a folder that is not enrolled: the answer is shown, it stays off.
  await React.act(async () => { await session.newSession(); });
  await waitFor(() => session.state.sessionId === "s2", "s2 shown");
  assert.equal(label(), "Off");
  assert.equal(pressed(), "false");
  await click(toggle());
  const refused = await nextCommand("hub on in s2");
  assert.deepEqual(refused.params, { sessionId: "s2", name: "remote-control", args: "hub on" });
  await reply(refused.id, { text: `◇ ${NOT_ENROLLED}` });
  await waitFor(() => notice() === NOT_ENROLLED, "the not-enrolled answer");
  assert.equal(label(), "Off");
  assert.equal(pressed(), "false");
  assert.equal(pending(), false);

  // Neither the state nor the answer leaks between the two sessions.
  await show("s1");
  assert.equal(label(), "Shared");
  assert.equal(notice(), null);
  await show("s2");
  assert.equal(label(), "Off");
  assert.equal(notice(), NOT_ENROLLED);
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]'));
  assert.equal(notice(), null);

  // A request that fails says so and leaves the state alone; the next command clears it.
  await click(toggle());
  const failed = await nextCommand("hub on that fails");
  await inbound({ id: failed.id, error: { code: -32603, message: "keryx failed" } });
  await waitFor(() => notice() !== null, "the failure");
  assert.match(notice()!, /Could not turn Team Hub sharing on: .*keryx failed/);
  assert.equal(label(), "Off");

  // shared + off: `hub off`; the label follows keryx's `off`, not the click or the answer.
  await show("s1");
  await click(toggle());
  const off = await nextCommand("hub off");
  assert.deepEqual(off.params, { sessionId: "s1", name: "remote-control", args: "hub off" });
  assert.equal(pending(), true);
  assert.equal(label(), "Stopping…");
  // keryx sends the state, then the answer: between them the command is still a turn-off, not "Connecting…".
  await shareState("s1", "off");
  await waitFor(() => session.state.hubShare?.state === "off", "off reported");
  assert.equal(pending(), true);
  assert.equal(label(), "Stopping…");
  await reply(off.id, { text: TURNED_OFF });
  await waitFor(() => !pending(), "hub off answered");
  assert.equal(label(), "Off");
  assert.equal(notice(), null);
  assert.equal(pressed(), "false");

  // A `finished` with no `started` leaves the session idle.
  await shareState("s1", "shared");
  await hubTurn("s1", "finished", "t0");
  await settle();
  assert.equal(session.state.busy, false);

  // A turn the Hub starts: busy with no prompt of the window's, its message shown and marked, the slot taken.
  await hubTurn("s1", "started", "t1");
  await update("s1", { sessionUpdate: "user_message_chunk", content: { type: "text", text: "From the Hub" } });
  await waitFor(() => session.state.busy && session.state.items.length === 1, "the Hub's turn");
  assert.deepEqual(session.state.items.map((i) => [i.kind, "text" in i ? i.text : "", "source" in i ? i.source : undefined]), [["user", "From the Hub", "hub"]]);
  assert.equal(session.marks.s1?.busy, true);
  assert.equal(session.sendPrompt("Mine", "s1"), false);
  assert.equal(prompts.length, 0);
  // The switch works while the turn runs; here it is left on.
  assert.equal(pending(), false);

  // An approval the Hub answers: keryx cancels the request and says it closed; the card goes, another stays.
  const ask = (id: string) => inbound({ id, method: "session/request_permission", params: {
    sessionId: "s1", toolCall: { toolCallId: `call-${id}`, title: "shell_exec" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
  } });
  await ask("ask-1");
  await ask("ask-2");
  await waitFor(() => session.permissions.length === 2, "two approval cards");
  await update("s1", { sessionUpdate: "_keryx/telegram/decision", requestId: "ask-1", phase: "closed" });
  await waitFor(() => session.permissions.length === 1, "the answered card closed");
  assert.equal(session.permissions[0]?.requestId, "ask-2");
  await waitFor(() => answers.has("ask-1"), "the closed request's answer");
  assert.deepEqual(answers.get("ask-1"), { outcome: { outcome: "cancelled" } });
  assert.equal(answers.has("ask-2"), false);

  // The turn ends without a prompt reply: idle again, the cards of the turn gone, the window may send.
  await hubTurn("s1", "finished", "t1");
  await waitFor(() => !session.state.busy && session.permissions.length === 0, "idle after the Hub's turn");
  assert.equal(session.sendPrompt("Mine", "s1"), true);
  await waitFor(() => prompts.length === 1, "the window's own prompt");
  await reply(prompts[0]!.id, { stopReason: "end_turn" });
  await waitFor(() => !session.state.busy, "idle after the window's turn");
  assert.equal(label(), "Shared");

  // keryx released the session: nothing is shared, and a released session takes no command.
  await inbound({ method: "_keryx/session_released", params: { sessionId: "s1" } });
  await waitFor(() => !session.state.held, "s1 released");
  assert.equal(session.state.hubShare, undefined);
  assert.equal(label(), "Off");
  await React.act(async () => { await session.setHubShare("s1", true); });
  noCommand();

  // A new keryx process shares nothing, whatever the window showed before.
  await show("s2");
  await shareState("s2", "shared");
  await waitFor(() => label() === "Shared", "s2 shared");
  await React.act(async () => session.restart());
  await waitFor(() => session.state.phase === "ready" && session.state.held && session.state.sessionId === "s2", "s2 on the new keryx");
  assert.equal(label(), "Off");
  assert.equal(pressed(), "false");
  assert.equal(notice(), null);
  // keryx re-sends the state of a share that is alive after a load.
  await shareState("s2", "shared");
  await waitFor(() => label() === "Shared", "the re-sent state");
}

async function noExtension(): Promise<void> {
  assert.equal(toggle(), null);
  assert.equal(host.querySelector(".hub-share"), null);
  // A state update from such a keryx draws nothing either, and no command can be sent.
  await shareState("s1", "shared");
  await settle();
  assert.equal(host.querySelector(".hub-share"), null);
  await React.act(async () => { await session.setHubShare("s1", true); });
  assert.equal(commands.length, 0);
}

async function unanswered(): Promise<void> {
  // The timeouts are shortened for this process only; the hook reads them at each command.
  hubShareTimeouts.commandMs = 40;
  hubShareTimeouts.holdMs = 600;
  const TIMED_OUT = /keryx did not answer in time, so Team Hub sharing may still be turning on/;
  assert.equal(label(), "Off");

  // A command keryx never answers: the answer is said to be missing, not that the command failed, and the switch
  // stays pending (in words) and takes no second, contradictory command.
  await click(toggle());
  const first = await nextCommand("hub on that is never answered");
  assert.deepEqual(first.params, { sessionId: "s1", name: "remote-control", args: "hub on" });
  await waitFor(() => notice() !== null, "the timeout note");
  assert.match(notice()!, TIMED_OUT);
  assert.doesNotMatch(notice()!, /Could not/);
  assert.equal(pending(), true);
  assert.equal(label(), "Connecting…");
  assert.equal(pressed(), "false");
  await click(toggle());
  // The switch ignores the click while pending; the hook refuses the opposite command too (a caller other than the switch).
  await React.act(async () => { await session.setHubShare("s1", false); });
  noCommand();

  // keryx's own state update settles it: the switch is free, the note is gone, the state is keryx's.
  await shareState("s1", "connecting");
  await waitFor(() => !pending() && notice() === null, "settled by keryx's state update");
  assert.equal(pressed(), "true");
  await click(toggle());
  const off = await nextCommand("hub off after the update");
  assert.deepEqual(off.params, { sessionId: "s1", name: "remote-control", args: "hub off" });
  await shareState("s1", "off");
  await reply(off.id, { text: TURNED_OFF });
  await waitFor(() => label() === "Off" && !pending(), "off");

  // A state update that lands while the command waits is the outcome: when the answer is then lost, nothing is held
  // and no note is shown. A longer command timeout leaves room for the update to come first.
  hubShareTimeouts.commandMs = 200;
  await click(toggle());
  await nextCommand("hub on whose answer is lost after keryx's state");
  await shareState("s1", "connecting");
  assert.equal(label(), "Connecting…");
  await waitFor(() => !pending(), "freed at the timeout, not held");
  assert.equal(notice(), null);
  assert.equal(label(), "Connecting…");
  assert.equal(pressed(), "true");
  await click(toggle());
  await nextCommand("hub off at once, no hold");
  await shareState("s1", "off");
  assert.equal(label(), "Stopping…");
  await waitFor(() => !pending(), "hub off freed at the timeout, not held");
  assert.equal(notice(), null);
  assert.equal(label(), "Off");
  hubShareTimeouts.commandMs = 40;

  // With no update at all, the hold ends by itself: the switch is never left disabled for good, and says why it was.
  await click(toggle());
  await nextCommand("hub on, again never answered");
  await waitFor(() => notice() !== null && pending(), "the second timeout");
  await click(toggle());
  await React.act(async () => { await session.setHubShare("s1", false); });
  noCommand();
  // The hold is the one thing here that is the clock: sleep past it, then wait for the state.
  await React.act(async () => { await new Promise<void>((r) => setTimeout(r, hubShareTimeouts.holdMs + 200)); });
  await waitFor(() => !pending(), "the hold's end");
  assert.match(notice()!, TIMED_OUT);
  await click(toggle());
  await nextCommand("hub on once the hold ended");

  // A new connection frees it too: the old command went with the old keryx.
  await waitFor(() => notice() !== null && pending(), "the third timeout");

  // A release ends the hold: the session loaded again on the same connection is not held, its switch works, and the
  // old hold's timer leaves no note behind.
  await inbound({ method: "_keryx/session_released", params: { sessionId: "s1" } });
  await waitFor(() => !session.state.held, "s1 released");
  await show("s1");
  assert.equal(pending(), false);
  assert.equal(notice(), null);
  await click(toggle());
  await nextCommand("hub on after the session was released and loaded again");
  await waitFor(() => notice() !== null && pending(), "the fourth timeout");
  await React.act(async () => session.restart());
  await waitFor(() => session.state.phase === "ready" && session.state.held && session.state.sessionId === "s1", "s1 on the new keryx");
  assert.equal(pending(), false);
  assert.equal(notice(), null);
  await click(toggle());
  await nextCommand("hub on on the new keryx");
}

try {
  await React.act(async () => root.render(<Workspace />));
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId === "s1", "s1");
  if (scenario === "share") await share();
  else if (scenario === "timeout") await unanswered();
  else await noExtension();
} finally {
  await React.act(async () => root.unmount());
  clearMocks();
  await unregisterDom();
}
