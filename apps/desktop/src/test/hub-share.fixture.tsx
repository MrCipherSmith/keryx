// Flow 530: the Team Hub share's switch and state through the real `useAcpSession` hook, with keryx faked over
// Tauri's IPC mocks. Run as its own process (HubShareControl.dom.test.tsx); the first argument picks the scenario:
//   (none)        the switch and the four states keryx reports, `hub on` / `hub off` through `_keryx/command`,
//                 the not-enrolled answer, a failed request, two sessions that keep their own state, a turn the
//                 Hub starts (busy, its message, an approval the Hub answers), a released session and a restart;
//   no-extension  a keryx that does not list `_keryx/hub_share`: nothing is drawn;
//   timeout       a command whose answer is lost, in each ordering of the click, keryx's state updates, the request's
//                 timeout, the hold's backstop, a release, a reload, a new connection, a second session and the
//                 window's close: what settles a command, what holds the switch, and what frees it.
// Nothing waits on the wall clock: `settle` yields to the event loop with no delay, every other wait is for a state,
// and the timeout scenario runs the command timeout and the hold's backstop itself (`fire`), so each ordering is the
// script's, not the machine's.
import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();

// Timers of the delays in `manualMs` are kept here and run only by `fire`; every other timer is the real one.
const manualMs = new Set<number>();
const manual = new Map<number, { ms: number; run: () => void }>();
let manualHandle = 0;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (ms === undefined || !manualMs.has(ms)) return realSetTimeout(fn, ms, ...args);
  manualHandle -= 1;
  manual.set(manualHandle, { ms, run: () => fn(...args) });
  return manualHandle;
}) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((handle?: unknown) => {
  if (typeof handle === "number" && manual.delete(handle)) return;
  realClearTimeout(handle as Parameters<typeof clearTimeout>[0]);
}) as typeof clearTimeout;
/** How many timers of this delay are waiting. */
const waiting = (ms: number) => [...manual.values()].filter((timer) => timer.ms === ms).length;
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
/** `session/load` requests the script answers itself while `holdLoads`; otherwise they are answered at once. */
const loads: number[] = [];
let holdLoads = false;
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
    if (method === "session/load" && holdLoads) {
      loads.push(id);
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
const NOT_ENROLLED = "Hub sharing is not set up for this folder. Allow it with `keryx hub machine allow` on this machine, then try again.";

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

  // An approval the Hub answers: keryx's request registry says it was answered there; the card goes, another stays.
  const ask = (id: string) => inbound({ id, method: "session/request_permission", params: {
    sessionId: "s1", toolCall: { toolCallId: `call-${id}`, title: "shell_exec" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
  } });
  await ask("ask-1");
  await ask("ask-2");
  await waitFor(() => session.permissions.length === 2, "two approval cards");
  await update("s1", { sessionUpdate: "_keryx/request", requestId: "ask-1", request: { id: "reg-1", kind: "permission", state: "answered", settled: { to: "answered", by: "owner", where: "hub", at: "2026-12-22T10:00:00.000Z", decision: "allow" } } });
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
  // The switch of a session keryx does not hold says it takes no click, and the hook takes none.
  assert.equal(pending(), true);
  await click(toggle());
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

/** Run the oldest waiting timer of this delay, as the clock would. */
async function fire(ms: number, what: string): Promise<void> {
  const due = [...manual].find(([, timer]) => timer.ms === ms);
  assert.ok(due, `no ${what} is waiting`);
  manual.delete(due[0]);
  await React.act(async () => { due[1].run(); });
  await settle();
}

async function unanswered(): Promise<void> {
  // The script is the clock for these two delays; the hook reads them at each command.
  const COMMAND = 15_001;
  const HOLD = 60_001;
  hubShareTimeouts.commandMs = COMMAND;
  hubShareTimeouts.holdMs = HOLD;
  manualMs.add(COMMAND).add(HOLD);
  const ON_LOST = /keryx did not answer in time, so Team Hub sharing may still be turning on/;
  const OFF_LOST = /keryx did not answer in time, so Team Hub sharing may still be turning off/;
  /** keryx said `state` and the window shows it. */
  const says = async (state: string, sessionId = "s1") => {
    await shareState(sessionId, state);
    await waitFor(() => session.state.hubShare?.state === state, `${state} shown`);
  };
  /** The answer never comes: the request's own timeout, after everything the script sent before it. */
  const loseAnswer = () => fire(COMMAND, "command timeout");
  const backstop = () => fire(HOLD, "hold backstop");
  /** The switch is held: pending with the note, one backstop waiting, and it takes no command from anyone. */
  const held = async (note: RegExp, text: string) => {
    assert.equal(pending(), true);
    assert.match(notice() ?? "", note);
    assert.equal(label(), text);
    assert.equal(waiting(HOLD), 1);
    await click(toggle());
    await React.act(async () => { await session.setHubShare("s1", note === OFF_LOST); });
    noCommand();
  };
  /** The switch is free with no note, and nothing of a command is left: no hold, no backstop. */
  const free = (text: string) => {
    assert.equal(pending(), false);
    assert.equal(notice(), null);
    assert.equal(label(), text);
    assert.equal(waiting(HOLD), 0);
  };
  /** Rule 7: a switch that takes no click has something that will end it: a request's timeout, a backstop, or a load. */
  const notStuck = (loading = 0) => assert.ok(!pending() || waiting(COMMAND) + waiting(HOLD) + loading > 0, "the switch is disabled with nothing to end it");
  const release = async () => {
    await inbound({ method: "_keryx/session_released", params: { sessionId: "s1" } });
    await waitFor(() => !session.state.held, "s1 released");
  };
  /** `/compact` rewrites the transcript, so the window replays the held session; its `session/load` waits for the script. */
  const reload = async (): Promise<number> => {
    await update("s1", { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Compact the session" }] });
    await waitFor(() => session.state.commands.some((command) => command.name === "compact"), "/compact advertised");
    holdLoads = true;
    await React.act(async () => { void session.runCommand("/compact", {} as Parameters<typeof session.runCommand>[1]); });
    const compact = await nextCommand("/compact");
    assert.equal(compact.params.name, "compact");
    await reply(compact.id, { text: "Compacted.", _meta: { keryx: { effects: ["transcript"] } } });
    await waitFor(() => loads.length === 1 && session.state.loadingIds.includes("s1"), "the reload's session/load");
    return loads.pop()!;
  };
  const reloaded = async (load: number) => {
    holdLoads = false;
    await reply(load, {});
    await waitFor(() => !session.state.loadingIds.includes("s1") && session.state.held, "s1 replayed");
  };
  assert.equal(label(), "Off");

  // A command keryx never answers: the answer is said to be missing, not that the command failed, and the switch
  // stays pending (in words) and takes no second, contradictory command.
  await click(toggle());
  const first = await nextCommand("hub on that is never answered");
  assert.deepEqual(first.params, { sessionId: "s1", name: "remote-control", args: "hub on" });
  assert.equal(pending(), true);
  assert.equal(waiting(COMMAND), 1);
  assert.equal(waiting(HOLD), 0);
  await loseAnswer();
  assert.doesNotMatch(notice() ?? "", /Could not/);
  assert.equal(pressed(), "false");
  await held(ON_LOST, "Connecting…");
  // Rule 1: a state that is not a turn-on's outcome ends nothing: keryx's `lost`, and an `off`.
  await says("lost");
  await held(ON_LOST, "Connection lost");
  await says("off");
  await held(ON_LOST, "Connecting…");
  // The outcome does: the switch is free, the note is gone, the state is keryx's.
  await says("connecting");
  free("Connecting…");
  assert.equal(pressed(), "true");

  // Rule 1, an earlier command's update: the turn-on above goes on to `shared` while a turn-off is in flight. That
  // is not the turn-off's outcome, so its lost answer holds the switch.
  await click(toggle());
  const off = await nextCommand("hub off");
  assert.deepEqual(off.params, { sessionId: "s1", name: "remote-control", args: "hub off" });
  await says("shared");
  assert.equal(label(), "Stopping…");
  await loseAnswer();
  await held(OFF_LOST, "Stopping…");
  // Rule 1, a held turn-off: keryx's own `shared` / `lost` flips and a re-sent state end nothing and leave the note.
  await says("lost");
  await held(OFF_LOST, "Stopping…");
  await says("shared");
  await held(OFF_LOST, "Stopping…");
  await shareState("s1", "shared");
  await held(OFF_LOST, "Stopping…");
  notStuck();
  await says("off");
  free("Off");

  // Rule 1, a `lost` flip while a turn-off is in flight: `hub off` on `shared`, `lost` arrives, the answer is lost.
  await click(toggle());
  const on = await nextCommand("hub on");
  await says("connecting");
  await reply(on.id, { text: STARTING });
  await waitFor(() => !pending(), "hub on answered");
  await says("shared");
  free("Shared");
  await click(toggle());
  await nextCommand("hub off on a shared session");
  await says("lost");
  await loseAnswer();
  await held(OFF_LOST, "Stopping…");
  await says("off");
  free("Off");

  // Rule 2: the outcome came first, then the answer is lost: the command is settled. The script sends the state,
  // sees it shown, and only then lets the timeout fire; no hold and no note follow.
  await click(toggle());
  await nextCommand("hub on whose answer is lost after keryx's state");
  await says("connecting");
  assert.equal(pending(), true);
  await loseAnswer();
  free("Connecting…");
  assert.equal(pressed(), "true");
  await click(toggle());
  await nextCommand("hub off at once, no hold");
  await says("off");
  assert.equal(label(), "Stopping…");
  await loseAnswer();
  free("Off");

  // Rule 1, a re-sent state: keryx says `off` again (as after a load) while a turn-off from another caller is in
  // flight. The state did not change, so it is no outcome and the lost answer holds the switch.
  await React.act(async () => { void session.setHubShare("s1", false); });
  await nextCommand("hub off while the share is off");
  await shareState("s1", "off");
  await loseAnswer();
  await held(OFF_LOST, "Stopping…");
  // Rule 5: the note the user dismissed does not come back when the backstop ends the hold.
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]'));
  assert.equal(notice(), null);
  assert.equal(pending(), true);
  notStuck();
  await backstop();
  free("Off");

  // Rule 7: with no outcome at all the backstop ends the hold; a note still shown stays, to say why it was held.
  await click(toggle());
  await nextCommand("hub on, never answered, no state");
  await loseAnswer();
  await held(ON_LOST, "Connecting…");
  notStuck();
  await backstop();
  assert.equal(pending(), false);
  assert.match(notice() ?? "", ON_LOST);
  assert.equal(waiting(HOLD), 0);

  // Rule 3, a command in flight when its session is released: it ends there. The session loaded again is free, the
  // old request's timeout does nothing to it (no hold, no note), and a click sends a command.
  await click(toggle());
  await nextCommand("hub on once the hold ended");
  assert.equal(notice(), null);
  await release();
  await show("s1");
  free("Off");
  assert.equal(waiting(COMMAND), 1); // the released session's request, still waiting for its answer
  await loseAnswer();
  free("Off");
  await click(toggle());
  await nextCommand("hub on after the release");
  // The same with a command of the reloaded session in flight: the old request's timeout is not that command's.
  await release();
  await show("s1");
  await click(toggle());
  const current = await nextCommand("hub on of the session loaded again");
  assert.equal(waiting(COMMAND), 2);
  await loseAnswer(); // the oldest: the released session's
  assert.equal(pending(), true);
  assert.equal(notice(), null);
  assert.equal(waiting(HOLD), 0);
  assert.equal(waiting(COMMAND), 1);
  await says("connecting");
  await reply(current.id, { text: STARTING });
  await waitFor(() => !pending(), "the reloaded session's own answer");
  free("Connecting…");

  // Rule 3, a held command: the release ends the hold and its backstop at that moment, and the session loaded again
  // is free with no note.
  await click(toggle());
  await nextCommand("hub off, never answered");
  await loseAnswer();
  await held(OFF_LOST, "Stopping…");
  await release();
  assert.equal(waiting(HOLD), 0);
  await show("s1");
  free("Off");
  await click(toggle());
  const refused = await nextCommand("hub on after the held session was released");
  await reply(refused.id, { text: `◇ ${NOT_ENROLLED}` });
  await waitFor(() => notice() === NOT_ENROLLED, "the not-enrolled answer");
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]'));
  free("Off");

  // Rule 4, a reload is not a release: the held command stays held through it, and the switch says so. During the
  // replay and after it the switch takes no click, and the note is still there.
  await click(toggle());
  await nextCommand("hub on, never answered, before a reload");
  await loseAnswer();
  await held(ON_LOST, "Connecting…");
  let load = await reload();
  assert.equal(pending(), true);
  await reloaded(load);
  await held(ON_LOST, "Connecting…");
  notStuck();
  await says("connecting");
  free("Connecting…");
  // Rule 4, a session with no command while it is replayed: the hook takes no command for it, so the switch is not
  // shown free; once replayed (keryx re-sends the share's state in the load) a click sends one.
  load = await reload();
  assert.equal(pending(), true);
  notStuck(1);
  await click(toggle());
  await settle();
  noCommand();
  await shareState("s1", "connecting");
  await reloaded(load);
  free("Connecting…");
  await click(toggle());
  const stop = await nextCommand("hub off after the reload");
  assert.deepEqual(stop.params, { sessionId: "s1", name: "remote-control", args: "hub off" });
  await says("off");
  await reply(stop.id, { text: TURNED_OFF });
  await waitFor(() => !pending(), "hub off answered");
  free("Off");

  // A second session: s1's held command is its own. s2 is free, its command and its outcome settle nothing in s1.
  await click(toggle());
  await nextCommand("hub on in s1, never answered");
  await loseAnswer();
  await held(ON_LOST, "Connecting…");
  await React.act(async () => { await session.newSession(); });
  await waitFor(() => session.state.sessionId === "s2", "s2 shown");
  assert.equal(pending(), false);
  assert.equal(notice(), null);
  await click(toggle());
  const other = await nextCommand("hub on in s2");
  assert.deepEqual(other.params, { sessionId: "s2", name: "remote-control", args: "hub on" });
  await says("connecting", "s2");
  await reply(other.id, { text: STARTING });
  await waitFor(() => !pending(), "s2 answered");
  assert.equal(notice(), null);
  await show("s1");
  await held(ON_LOST, "Connecting…");

  // Rule 3, a new connection: the old command went with the old keryx, held or in flight.
  await React.act(async () => session.restart());
  await waitFor(() => session.state.phase === "ready" && session.state.held && session.state.sessionId === "s1", "s1 on the new keryx");
  free("Off");
  await click(toggle());
  await nextCommand("hub on on the new keryx");
  assert.equal(waiting(COMMAND), 1);
  await React.act(async () => session.restart());
  await waitFor(() => session.state.phase === "ready" && session.state.held && session.state.sessionId === "s1", "s1 on the third keryx");
  await settle();
  free("Off");
  assert.equal(waiting(COMMAND), 0);

  // Rule 6, the window closes with one command held and another in flight: both end with it, and nothing is
  // scheduled afterwards.
  await click(toggle());
  await nextCommand("hub on, held when the window closes");
  await loseAnswer();
  await held(ON_LOST, "Connecting…");
  await React.act(async () => { await session.newSession(); });
  await waitFor(() => session.state.sessionId !== "s1" && session.state.held, "a third session shown");
  await click(toggle());
  await nextCommand("hub on, in flight when the window closes");
  assert.equal(waiting(COMMAND), 1);
  assert.equal(waiting(HOLD), 1);
  await unmount();
  assert.equal(manual.size, 0);
  await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
  assert.equal(manual.size, 0);
}

let mounted = true;
async function unmount(): Promise<void> {
  if (!mounted) return;
  mounted = false;
  await React.act(async () => root.unmount());
}

try {
  await React.act(async () => root.render(<Workspace />));
  await waitFor(() => session.state.phase === "ready" && session.state.sessionId === "s1", "s1");
  if (scenario === "share") await share();
  else if (scenario === "timeout") await unanswered();
  else await noExtension();
} finally {
  await unmount();
  clearMocks();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  await unregisterDom();
}
