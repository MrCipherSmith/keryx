// Flow 550, review rounds 7 and 8. The chat's model picker sends the same configuration change to the same one pending slot of the
// session as the settings panel does, and the commands panel sends commands to it. Each holds its own control while the Hub says the
// slot is held (remote-hooks.ts `useSessionSlot`) and follows its own answer to a card by the record of answers (card-answers.ts).
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { resetClient } from '../src/api/client';
import type { Control } from '../src/api/remote';
import { SessionWorkspace } from '../src/features/remote/session-workspace';
import { ANSWER_GRACE_MS, Commands, Settings } from '../src/features/remote/settings';
import type { Controller } from '../src/features/remote/shared';
import {
  advance, answerEnds, baseline, calls, catalogueWith, client, confirms, deadlinePasses, fakeClock, held, hub, hubConfirm, hubEvent, hubLevelConfirm, idle, installHub, invokes, levelCarded,
  levelConfirms, machineApplies, machineQueues, machineRuns, outcome, puts, record, refusal, renderPanel, restoreClock, save, show, switched,
} from './remote-settings-hub';

beforeEach(async () => { resetClient(); await installHub(); });
afterEach(restoreClock);

const FAR = '2099-01-01T00:00:00Z';
const AWAITING = 'Your answer was sent. Waiting for the session to act on it.';
const UNKNOWN = 'It is not known whether the Hub recorded your answer. You can answer again until the card expires.';
const inFiveSeconds = () => new Date(Date.now() + 5_000).toISOString();
const lostReply = () => Promise.reject(new TypeError('Failed to fetch'));
const button = (name: string) => screen.getByRole('button', { name });
async function answer(decision: 'Allow once' | 'Deny', sent: () => unknown[]) {
  await waitFor(() => expect(button(decision)).toBeEnabled());
  fireEvent.click(button(decision));
  await waitFor(() => expect(sent()).toHaveLength(1));
  await idle();
}

// ---- The chat's model picker ----

const Chat = ({ record: session, control }: { record: Control['SessionRecord']; control: Controller }) => (
  <SessionWorkspace record={session} control={control} history={null} composer={(slots) => slots.model} queue={null} settings={null} operations={null} />
);
const picker = () => screen.getByLabelText('Model');
const choose = (candidateId: string) => fireEvent.change(picker(), { target: { value: candidateId } });
/** The operator chose `other` in the chat, and the Hub accepted the change. */
async function chosen() {
  renderPanel(record, Chat);
  fireEvent.click(button('claim'));
  await screen.findByRole('option', { name: 'local / other' });
  await waitFor(() => expect(picker()).toBeEnabled());
  choose('other');
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
}
/** The picker is held: it is disabled, and a choice sends nothing. */
async function expectPickerHeld() {
  const before = calls.length;
  expect(picker()).toBeDisabled();
  choose('other');
  await idle();
  expect(calls).toHaveLength(before);
}

test('the picker waits for the machine to answer its change, and a card nobody answered frees it', async () => {
  hub.machine = () => 'queued';
  await chosen();
  await expectPickerHeld();
  held.configOp!.state = 'card';
  await hubEvent();
  expect(await screen.findByText('Change the session model')).toBeVisible();
  expect(picker()).toBeEnabled();
});

test('the picker is held while its answered card waits for the machine, and freed when the change applies', async () => {
  await chosen();
  await answer('Allow once', confirms);
  expect(screen.getByText(AWAITING)).toBeVisible();
  await expectPickerHeld();
  await machineApplies();
  show(switched());
  await idle();
  expect(picker()).toBeEnabled();
  expect(picker()).toHaveValue('other');
});

test('the picker is freed when the machine rejects its change', async () => {
  await chosen();
  await answer('Deny', confirms);
  expect(await screen.findByText('Rejected; no application confirmed')).toBeVisible();
  expect(picker()).toBeEnabled();
});

for (const [name, delivered, code] of [['was never delivered frees the picker', false, 'command-expired'], ['was delivered and never answered holds the picker on', true, 'recovery-required']] as const) {
  test(`at its delivery deadline a change that ${name}, and the chat says why`, async () => {
    hub.machine = () => 'queued';
    await chosen();
    expect(picker()).toBeDisabled();
    await deadlinePasses('config-op', delivered);
    expect(await screen.findByRole('alert')).toHaveTextContent(`(${code})`);
    await idle();
    if (delivered) await expectPickerHeld(); else expect(picker()).toBeEnabled();
  });
}

test('an answer to the picker\'s card whose reply was lost stays an answer: the card does not read Expired, and the picker is held until the Hub frees the slot', async () => {
  fakeClock();
  hub.cardExpiresAt = inFiveSeconds;
  hub.confirm = (body) => { hubConfirm(body); return lostReply(); };
  await chosen();
  await answer('Allow once', confirms);
  expect(button('Allow once')).toBeEnabled();
  expect(screen.getByText(UNKNOWN)).toBeVisible();
  await expectPickerHeld();
  await advance(6_000);
  show({ ...held.current });
  expect(screen.queryByText('Expired')).toBeNull();
  expect(screen.getByText(AWAITING)).toBeVisible();
  await advance(ANSWER_GRACE_MS);
  show({ ...held.current });
  // The card's clock ends the card, not the hold.
  expect(screen.getByText('Expired')).toBeVisible();
  await expectPickerHeld();
  await answerEnds();
  await waitFor(() => expect(picker()).toBeEnabled());
});

test('an answer the machine refused frees the picker while the card stays on the Hub', async () => {
  await chosen();
  await answer('Allow once', confirms);
  await expectPickerHeld();
  await answerEnds();
  await waitFor(() => expect(picker()).toBeEnabled());
  expect(screen.getByText(AWAITING)).toBeVisible();
});

test('an answer to the picker\'s card that the Hub refused is no answer: the card is offered again and nothing is held', async () => {
  hub.confirm = () => refusal(409, 'stale-version');
  await chosen();
  await answer('Allow once', confirms);
  expect(screen.getByText(/\(stale-version\)/)).toBeVisible();
  expect(button('Allow once')).toBeEnabled();
  expect(picker()).toBeEnabled();
});

// ---- The commands panel ----

const invokeButton = () => button('Invoke command');
/** The operator invoked `name` from the commands panel. */
async function invoked(name = 'reasoning', args = '{"effort":"high"}') {
  renderPanel(record, Commands);
  fireEvent.click(button('claim'));
  await screen.findByRole('option', { name: `${name} · available` });
  fireEvent.change(screen.getByLabelText('Command'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Structured arguments'), { target: { value: args } });
  await waitFor(() => expect(invokeButton()).toBeEnabled());
  fireEvent.click(invokeButton());
  await waitFor(() => expect(invokes()).toHaveLength(1));
  await idle();
}
async function expectInvokeHeld() {
  const before = calls.length;
  expect(invokeButton()).toBeDisabled();
  fireEvent.click(invokeButton());
  await idle();
  expect(calls).toHaveLength(before);
}

test('the commands panel offers no second command while the machine has not answered the first', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'queued');
  await invoked();
  await expectInvokeHeld();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
});

test('a command the machine queued for the idle boundary, whose outcome is still to come, holds nothing', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'queued');
  await invoked();
  expect(invokeButton()).toBeDisabled();
  await machineQueues('command');
  await idle();
  fireEvent.click(button('Use current versions'));
  expect(screen.getByText('Queued for a safe idle boundary')).toBeVisible();
  expect(invokeButton()).toBeEnabled();
});

/** A command that asks for a card and, once allowed, runs as a turn of the session. */
const longCommand = { commandName: 'long.run', summary: 'Run', handlerId: 'native.long', inputSchema: { type: 'object' }, resultSchema: { type: 'string' }, mutationClass: 'session',
  states: ['idle'], busyPolicy: 'reject', confirmation: 'none', availability: 'available', reason: 'shared-native-handler' };
for (const [name, carded] of [['allowed on its card', true], ['taken without a card', false]] as const) {
  test(`while a command ${name} runs, the commands panel takes the next one: the slot is free from the run's start`, async () => {
    hub.catalogue = () => { const published = catalogueWith('c'.repeat(64)); return Response.json({ ...published, entries: [...published.entries, longCommand] }); };
    hub.level = () => carded ? levelCarded(FAR) : outcome('level-op', 'long.run', 'queued');
    await invoked('long.run', '{}');
    if (carded) await answer('Allow once', levelConfirms);
    await expectInvokeHeld();
    await machineRuns();
    await idle();
    // The run is on: its operation is not over, and a read is what the session takes meanwhile.
    expect(held.levelNow?.status).toBe(carded ? 'confirmation-required' : 'queued');
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'reasoning.show' } });
    if (screen.queryByRole('button', { name: 'Use current versions' })) fireEvent.click(button('Use current versions'));
    await waitFor(() => expect(invokeButton()).toBeEnabled());
    fireEvent.click(invokeButton());
    await waitFor(() => expect(invokes('reasoning.show')).toHaveLength(1));
    await idle();
    expect(screen.queryByText(/\(session-busy\)/)).toBeNull();
  });
}

test('a command that opens another session holds the slot of this one until the machine answers it', async () => {
  // `new`, `clear`, `sessions.fork` and `sessions.resume` are answered by a session operation, not a command outcome (lifecycle.ts).
  const operation = (status: Control['SessionOperationReceipt']['status']): Control['SessionOperationReceipt'] =>
    ({ receiptId: 'r', operationId: 'level-op', sessionId: 'fork', kind: 'fork-session', status, observedSessionVersion: 0, session: null, reason: 'none' });
  const now = (status: Control['SessionOperationReceipt']['status']) => { held.levelNow = operation(status) as unknown as Control['CommandOutcome']; };
  hub.level = () => { now('pending'); return Response.json(operation('pending')); };
  await invoked();
  await expectInvokeHeld();
  now('applied');
  await hubEvent();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
});

for (const [name, delivered, code] of [['was never delivered frees the commands panel', false, 'command-expired'], ['was delivered and never answered holds the commands panel on', true, 'recovery-required']] as const) {
  test(`at its delivery deadline a command that ${name}, and the panel says why`, async () => {
    hub.level = () => outcome('level-op', 'reasoning', 'queued');
    await invoked();
    expect(invokeButton()).toBeDisabled();
    await deadlinePasses('level-op', delivered);
    expect(await screen.findByRole('alert')).toHaveTextContent(`(${code})`);
    await idle();
    if (delivered) await expectInvokeHeld(); else expect(invokeButton()).toBeEnabled();
  });
}

test('the commands panel does not offer a card again once the Hub accepted its answer, and is held until the outcome', async () => {
  hub.level = () => levelCarded(FAR);
  await invoked();
  // A card nobody answered holds no slot.
  expect(invokeButton()).toBeEnabled();
  await answer('Allow once', levelConfirms);
  expect(screen.getByText(AWAITING)).toBeVisible();
  expect(button('Allow once')).toBeDisabled();
  expect(button('Deny')).toBeDisabled();
  await expectInvokeHeld();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
});

test('an answer to a command\'s card whose reply was lost stays an answer past the deadline', async () => {
  fakeClock();
  hub.level = () => levelCarded(inFiveSeconds());
  hub.levelConfirm = () => { hubLevelConfirm(); return lostReply(); };
  await invoked();
  await answer('Allow once', levelConfirms);
  expect(button('Allow once')).toBeEnabled();
  expect(screen.getByText(UNKNOWN)).toBeVisible();
  await expectInvokeHeld();
  await advance(6_000);
  show({ ...held.current });
  expect(screen.queryByText('Expired')).toBeNull();
  expect(screen.getByText(AWAITING)).toBeVisible();
  await advance(ANSWER_GRACE_MS);
  show({ ...held.current });
  expect(screen.getByText('Expired')).toBeVisible();
  await expectInvokeHeld();
  await answerEnds();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
});

for (const [name, recorded] of [['the Hub never recorded', false], ['the machine refused', true]] as const) {
  test(`an answer to a command's card that ${name} holds the commands panel no longer than the Hub does`, async () => {
    if (!recorded) hub.levelConfirm = lostReply;
    hub.level = () => levelCarded(FAR);
    await invoked();
    await answer('Allow once', levelConfirms);
    if (recorded) { await expectInvokeHeld(); await answerEnds(); }
    await waitFor(() => expect(invokeButton()).toBeEnabled());
    expect(screen.getByText('Raise the metered level')).toBeVisible();
  });
}

// ---- One slot, several panels ----

const Both = ({ record: session, control }: { record: Control['SessionRecord']; control: Controller }) => <><Settings record={session} control={control} /><Commands record={session} control={control} /></>;

test('a change saved in the settings holds the commands panel from the click on, with no moment free before the slot is read again', async () => {
  hub.machine = () => 'queued';
  renderPanel(record, Both);
  fireEvent.click(button('claim'));
  await screen.findByRole('option', { name: 'reasoning · available' });
  fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'reasoning' } });
  fireEvent.change(screen.getByLabelText('Structured arguments'), { target: { value: '{"effort":"high"}' } });
  await waitFor(() => expect(invokeButton()).toBeEnabled());
  await screen.findByRole('option', { name: 'high' });
  baseline('other');
  const seen: boolean[] = [];
  const watcher = new MutationObserver(() => seen.push((invokeButton() as HTMLButtonElement).disabled));
  watcher.observe(invokeButton(), { attributes: true, attributeFilter: ['disabled'] });
  // The slot read that follows the accepted change is slow; everything else is answered at once.
  const slot = hub.slot; let release: () => void = () => undefined;
  hub.slot = () => { const now = slot(); return new Promise<Response>((resolve) => { release = () => resolve(now); }); };
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(invokeButton()).toBeDisabled();
  expect(save()).toBeDisabled();
  hub.slot = slot;
  await act(async () => { release(); });
  await idle();
  expect(invokeButton()).toBeDisabled();
  held.configOp!.state = 'applied';
  await hubEvent();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
  watcher.disconnect();
  expect(seen).toEqual([true, false]);
});
