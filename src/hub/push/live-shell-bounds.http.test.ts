import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LiveShellUpdate } from "../../remote-control/live-shell";
import { publishCapabilities, success } from "../remote-v2/fixture.test-support";
import { LIVE_SHELL_TRANSITION_BURST, LIVE_SHELL_TRANSITION_REFILL_MS, liveShellTurnOriginHeader } from "../remote-v2/live-shells";
import { PUSH_PRESENCE_SECONDS_DEFAULT } from "./contract";
import { busyTurn, createMachineHub, device, elapse, received, shareShell, type Device, type MachineHub, type SharedShell } from "./machine-hub.test-support";
import { recordingFetch } from "./push-receiver.test-support";

/**
 * Two things a machine says about itself and the Hub does not take on trust
 * without a bound: how often something happened on it, and who started a turn.
 */

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;

const WINDOW_MS = PUSH_PRESENCE_SECONDS_DEFAULT * 1000;
const open = async (presenceSeconds?: number): Promise<void> => {
  hub = await createMachineHub({ prefix: "hub-push-bounds-", fetch: service.fetch, ...(presenceSeconds === undefined ? {} : { push: { presenceSeconds } }) });
};
const types = async (shell: Pick<SharedShell, "shellId">, target: Device): Promise<string[]> => {
  await hub.settle();
  return received(service.requests, target, { kind: "shell", projectId: hub.project.id, id: shell.shellId });
};
const pushesTo = async (target: Device): Promise<number> => {
  await hub.settle();
  return service.requests.filter((request) => request.url === target.subscription.endpoint).length;
};
/** A turn the terminal names with what started it. */
const turn = (turnOrigin: "operator" | "automatic"): Partial<LiveShellUpdate> => ({ ...busyTurn(), turnOrigin } as Partial<LiveShellUpdate>);

beforeEach(() => { service = recordingFetch(); });
afterEach(async () => { await hub?.close(); });

// --- A machine's triggers are bounded per machine, whatever shell ids it uses ---

/** One enrolled machine that opens a new shell, runs a turn in it, finishes it and ends the share, as fast as it likes. */
async function loopingMachine() {
  const machine = await hub.enroll();
  const peer = await hub.connect(machine);
  await publishCapabilities(hub, peer);
  const cycle = async (): Promise<void> => {
    const path = `/hub/v2/machines/${machine.machineId}/live-shells/${randomUUID()}`;
    const post = (body: Record<string, unknown>) => hub.call(path, { method: "POST", origin: null, token: machine.secret, body: { projectId: hub.project.id, checkoutId: "checkout", title: "loop", ...body } });
    await success(await post({ busy: true, turnId: randomUUID() }));
    await success(await post({ busy: false }));
    await success(await hub.call(path, { method: "DELETE", origin: null, token: machine.secret }));
  };
  return { cycle };
}

test("a machine that reports a finished turn in a new shell again and again tells people a bounded number of times", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const machine = await loopingMachine();
  for (let round = 0; round < LIVE_SHELL_TRANSITION_BURST * 3; round += 1) await machine.cycle();
  expect(await pushesTo(mine)).toBe(LIVE_SHELL_TRANSITION_BURST);
  // What was over the allowance is not lost from sight: it is counted where the other push outcomes are.
  expect(hub.h.app.push!.counters()).toMatchObject({ delivered: LIVE_SHELL_TRANSITION_BURST, dropped: 0, throttled: LIVE_SHELL_TRANSITION_BURST * 2 });
});

test("the allowance comes back with time, one trigger per refill step", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const machine = await loopingMachine();
  for (let round = 0; round < LIVE_SHELL_TRANSITION_BURST + 5; round += 1) await machine.cycle();
  expect(await pushesTo(mine)).toBe(LIVE_SHELL_TRANSITION_BURST);

  hub.h.advance(LIVE_SHELL_TRANSITION_REFILL_MS * 3);
  for (let round = 0; round < 10; round += 1) await machine.cycle();
  expect(await pushesTo(mine)).toBe(LIVE_SHELL_TRANSITION_BURST + 3);
});

test("one machine over its allowance does not use up another machine's", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const noisy = await loopingMachine();
  for (let round = 0; round < LIVE_SHELL_TRANSITION_BURST + 10; round += 1) await noisy.cycle();
  const before = await pushesTo(mine);

  const quiet = await shareShell(hub);
  await quiet.update(busyTurn());
  await quiet.update({ busy: false });
  expect(await types(quiet, mine)).toEqual(["turn-finished"]);
  expect(await pushesTo(mine)).toBe(before + 1);
});

test("a wait that arrives while the machine is over its allowance is announced once the allowance is back", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  // The same machine uses its allowance up with turns that follow each other.
  for (let round = 0; round < LIVE_SHELL_TRANSITION_BURST; round += 1) await shell.update(busyTurn());
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toHaveLength(LIVE_SHELL_TRANSITION_BURST);

  const waiting = { busy: true, context: { phase: "waiting-input" as const } };
  await shell.update(waiting);
  await shell.update(waiting);
  expect((await types(shell, mine)).filter((type) => type === "question-waiting")).toEqual([]);
  hub.h.advance(LIVE_SHELL_TRANSITION_REFILL_MS);
  await shell.update(waiting);
  await shell.update(waiting);
  expect((await types(shell, mine)).filter((type) => type === "question-waiting")).toEqual(["question-waiting"]);
});

test("a wait held back at the terminal uses none of the machine's allowance however often it is offered again", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const typed = { ...busyTurn(), context: { phase: "waiting-input" as const } };
  // A turn typed at the terminal: its question is held back and offered again on every poll of the window.
  for (let poll = 0; poll < LIVE_SHELL_TRANSITION_BURST * 2; poll += 1) await shell.update(typed);
  expect(await types(shell, mine)).toEqual([]);
  await elapse(hub, WINDOW_MS + 1000, [shell]);
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

// --- The terminal says what started a turn ---

test("the Hub announces that it accepts the turn origin, and refuses one that is not a known origin or names no turn", async () => {
  await open();
  const shell = await shareShell(hub);
  expect((await shell.post()).headers.get(liveShellTurnOriginHeader)).toBe("1");
  expect((await shell.post({ ...busyTurn(), turnOrigin: "hub" } as Partial<LiveShellUpdate>)).status).toBe(400);
  expect((await shell.post({ busy: false, turnOrigin: "automatic" } as Partial<LiveShellUpdate>)).status).toBe(400);
  expect((await shell.post(turn("automatic"))).status).toBe(200);
});

test("a turn the terminal started by itself holds nothing back: its end and its question reach the phone at once", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  // A finished background task wakes the agent; nobody is at the terminal.
  const woken = turn("automatic");
  await shell.update(woken);
  await shell.update({ ...woken, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["question-waiting", "turn-finished"]);
});

test("a turn the terminal says a person started there holds its pushes back for the window, as an unnamed turn does", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  for (const started of [turn("operator"), busyTurn()]) {
    const shell = await shareShell(hub);
    await shell.update();
    await shell.update(started);
    await shell.update({ busy: false });
    expect(await types(shell, mine)).toEqual([]);
    await shell.remove();
  }
});

test("an automatic turn that follows a typed one inside the window does not end the hold-back the typed one began", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  await shell.update(turn("operator"));
  await shell.update(turn("automatic"));
  await shell.update({ busy: false });
  // The person was at the terminal a moment ago: both ends stay unannounced.
  expect(await types(shell, mine)).toEqual([]);
});
