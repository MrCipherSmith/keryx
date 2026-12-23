import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";
registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");

const LINK = "https://t.me/c/1234567890/1";
const healthy = { health: "ok", botUsername: "example_bot", groupTitle: "Team forum", groupLink: true, allowedUsers: 1, permissionMode: "trust" };
let telegram: Record<string, unknown> = { state: "connected", sessions: 0, connection: healthy };
const pairing = { operationId: "op-1", revision: 3, pairing: { state: "waiting-for-user", expiresAt: Date.now() + 600_000, botUsername: "example_bot", code: "ABCDEFGH", problems: [] } };
let testAnswer: unknown = { ok: true, value: { delivered: true, machine: "test" } };
let link: unknown = LINK;
const actions: Array<Record<string, unknown>> = [];
const opened: string[] = [];
let statusCalls = 0;
let statusAnswered = 0;
/** The service answers late: a test that waits for the request, not for the shown result, fails. */
const STATUS_DELAY_MS = 20;
mockIPC(async (command, args) => {
  if (command === "plugin:opener|open_url") { opened.push((args as { url: string }).url); return; }
  if (command === "telegram_channel_status") { statusCalls += 1; const value = { ok: true, value: { capabilities: { desktopTelegram: 1 }, revision: telegram.state === "not-connected" ? null : 3, telegram } }; await new Promise((resolve) => setTimeout(resolve, STATUS_DELAY_MS)); statusAnswered += 1; return value; }
  if (command === "telegram_channel_action") {
    const { request } = args as { request: Record<string, unknown> };
    actions.push(request);
    if (request.action === "test") return testAnswer;
    if (request.action === "group-link") return { ok: true, value: { link } };
    if (request.action === "begin") return { ok: true, value: pairing };
    if (request.action === "disconnect") { telegram = { state: "not-connected", sessions: 0 }; return { ok: true, value: { deleted: 0, remaining: 0, revision: 4 } }; }
  }
  throw new Error("Unexpected command");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { TelegramBotSettings } = await import("../project/TelegramBotSettings");
const host = document.body.appendChild(document.createElement("div"));
const root = createRoot(host);
const { act } = React;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
const tokenField = () => host.querySelector<HTMLInputElement>('input[type="password"]');
const badge = () => host.querySelector(".badge")?.textContent;
const text = () => host.textContent ?? "";
const tick5 = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
/** A pause, and then until every status request has been answered and shown. */
async function settle() {
  await tick5();
  for (let waited = 0; statusCalls !== statusAnswered && waited < 5000; waited += 5) await tick5();
  if (statusCalls !== statusAnswered) throw new Error("a status answer never arrived");
  await tick5();
}
/** The status answer arrives late through an asynchronous call: wait for it, and for what it shows, not for a fixed time. */
async function untilAnswered(before: number, shown: () => unknown = () => true) {
  for (let waited = 0; (statusAnswered === before || !shown()) && waited < 5000; waited += 5) await settle();
  await settle();
}
async function show(next: Record<string, unknown>) {
  telegram = next;
  await act(() => root.render(null));
  const before = statusAnswered;
  await act(() => root.render(<TelegramBotSettings />));
  await untilAnswered(before, () => host.querySelector(".badge") ?? tokenField());
}
/** Every repeating timer of the component, run by hand. */
const intervals = new Map<number, () => void>();
let intervalId = 0;
window.setInterval = ((fn: () => void) => { intervals.set(++intervalId, fn); return intervalId; }) as typeof window.setInterval;
window.clearInterval = ((id: number) => { intervals.delete(id); }) as typeof window.clearInterval;
async function tick() {
  const before = statusAnswered;
  await act(() => { for (const fn of [...intervals.values()]) fn(); });
  await untilAnswered(before);
}
async function click(label: string) {
  const target = button(label);
  assert.ok(target, `no button "${label}"`);
  await act(() => target.click());
  await settle();
}
const connected = (connection: unknown) => ({ state: "connected", sessions: 0, connection });

try {
  // 1, 2: which bot, which group, who may write, and the mode.
  await show(connected(healthy));
  assert.equal(badge(), "Connected");
  assert.ok(host.querySelector(".badge-ok"));
  assert.match(text(), /@example_bot/);
  assert.match(text(), /Group: Team forum/);
  assert.match(text(), /1 Telegram account can write/);
  assert.match(text(), /ordinary commands in the project run without a question\. Dangerous ones still ask/);
  const scope = /default for Telegram messages to terminal sessions, until \/mode changes it there\. Telegram messages to Desktop sessions always ask\./;
  assert.match(text(), scope);
  await click("Open group");
  assert.deepEqual(opened, [LINK]);
  assert.deepEqual(actions.at(-1), { action: "group-link", expectedRevision: 3 });
  link = "https://example.com/c/1/1";
  await click("Open group");
  assert.deepEqual(opened, [LINK], "only a Telegram group link is opened");
  assert.match(text(), /Could not open the group/);
  await show(connected({ ...healthy, groupLink: false, allowedUsers: 3, permissionMode: "ask" }));
  assert.equal(button("Open group"), undefined);
  assert.match(text(), /3 Telegram accounts can write/);
  assert.match(text(), /Ask mode/);
  assert.match(text(), scope);
  // A title is text, never markup.
  await show(connected({ ...healthy, groupTitle: "<img src=x onerror=alert(1)>" + "x".repeat(500) }));
  assert.equal(host.querySelector("img"), null);
  assert.ok(!text().includes("x".repeat(129)));

  // 3: the test's result stands beside its button.
  await show(connected(healthy));
  await click("Test connection");
  const actionsRow = () => button("Test connection")?.parentElement?.textContent ?? "";
  assert.match(actionsRow(), /Test message sent to Team forum/);
  for (const [code, words] of [["unreachable", /Telegram does not answer/], ["bot-removed", /not in the group/], ["token-rejected", /no longer accepts/], ["unavailable", /did not accept/], ["send-failed", /did not accept/], ["rate-limited", /asks to wait/], ["not-running", /not running/]] as const) {
    testAnswer = { ok: false, code };
    await click("Test connection");
    assert.match(actionsRow(), words);
    assert.doesNotMatch(actionsRow(), /Test message sent/);
  }
  // The last result goes when the next test starts, and when the token form opens.
  let finish: (value: unknown) => void = () => undefined;
  testAnswer = new Promise((resolve) => { finish = resolve; });
  await click("Test connection");
  assert.equal(host.querySelector(".telegram-test-result"), null);
  finish({ ok: true, value: { delivered: true } });
  await settle();
  assert.match(actionsRow(), /Test message sent/);
  await click("Change bot token");
  await click("Cancel");
  assert.equal(host.querySelector(".telegram-test-result"), null);

  // 4: the token field appears on request and can be cancelled.
  assert.equal(tokenField(), null);
  await click("Change bot token");
  const field = tokenField();
  assert.ok(field);
  field.value = "123456:typed-and-dropped";
  await click("Cancel");
  assert.equal(tokenField(), null);
  await click("Change bot token");
  assert.equal(tokenField()?.value, "");
  assert.ok(button("Check new token"));
  // A token that was accepted closes the form: it is not open again once the pairing is over (this status holds none).
  const again = tokenField();
  assert.ok(again);
  again.value = "123456:accepted";
  await click("Check new token");
  assert.equal(actions.at(-1)?.action, "begin");
  assert.ok(button("Test connection"));
  assert.equal(tokenField(), null);

  // 5: Disconnect is apart from the other actions and still asks.
  assert.notEqual(button("Disconnect")?.parentElement, button("Test connection")?.parentElement);
  const asked = actions.length;
  await click("Disconnect");
  assert.equal(actions.length, asked);
  assert.ok(button("Disconnect bot"));
  await act(() => root.render(null));

  // 6: nothing broken is shown as Connected.
  const broken: Array<[string, string, RegExp]> = [
    ["connected", "unreachable", /Telegram does not answer/],
    ["connected", "bot-removed", /not in the group/],
    ["connected", "no-manage-topics", /no Manage Topics right/],
    ["connected", "topics-off", /Topics are off/],
    ["connected", "token-rejected", /no longer accepts/],
    ["off", "conflict", /Another program uses this bot token/],
    ["off", "bot-in-use", /The assistant on this machine uses this bot\. Create a second bot/],
    ["off", "not-running", /The bot is not running/],
    ["connected", "invented-later", /Update Desktop/],
  ];
  for (const [state, health, words] of broken) {
    await show({ state, sessions: 0, connection: { ...healthy, health } });
    assert.equal(badge(), "Not working", health);
    assert.match(text(), words);
    assert.match(text(), /@example_bot/);
  }
  await show(connected({ ...healthy, health: "checking" }));
  assert.equal(badge(), "Checking…");
  // A service that is starting: checking until it runs, then connected, without a refresh by hand.
  await show({ state: "off", reason: "remote control has not started yet", sessions: 0, connection: { ...healthy, health: "checking" } });
  assert.equal(badge(), "Checking…");
  assert.doesNotMatch(text(), /has not started yet|Restart the local service/);
  await tick();
  assert.equal(badge(), "Checking…");
  telegram = connected(healthy);
  await tick();
  assert.equal(badge(), "Connected");
  assert.equal(intervals.size, 0);

  // An older service: its state is repeated, and the card says what it does not know.
  await show({ state: "connected", sessions: 0 });
  assert.equal(badge(), "Connected");
  assert.equal(host.querySelector(".badge-ok"), null);
  assert.match(text(), /Bot name unknown/);
  assert.match(text(), /does not report the bot/);
  assert.equal(button("Open group"), undefined);
  assert.equal(tokenField(), null);
  testAnswer = { ok: true, value: { delivered: true } };
  await click("Test connection");
  assert.match(actionsRow(), /Test message sent to the General topic/);
  await show({ state: "off", reason: "another getUpdates poller already owns this bot token", sessions: 0 });
  assert.equal(badge(), "Not working");
  assert.match(text(), /another getUpdates poller/);
  // A paired bot whose title is not known yet.
  await show(connected({ health: "checking", botUsername: "example_bot", groupLink: true, allowedUsers: 1, permissionMode: "trust" }));
  assert.match(text(), /Group: name unknown/);

  // Not connected: the field as before, and no card.
  await show({ state: "not-connected", sessions: 0 });
  assert.ok(tokenField());
  assert.ok(button("Connect bot"));
  assert.equal(badge(), undefined);
  assert.equal(button("Cancel"), undefined);
} finally {
  await act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
