// Flow 550, review round 7. The chat's model picker sends the same configuration change to the same one pending slot of the
// session as the settings panel does, and the commands panel sends commands to it. Each holds its own control by the shared
// rule (settings.tsx `holdsSlot`) and follows its own answer to a card by the shared record of answers (card-answers.ts).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { resetClient } from '../src/api/client';
import type { Control } from '../src/api/remote';
import { SessionWorkspace } from '../src/features/remote/session-workspace';
import { ANSWER_GRACE_MS, Commands } from '../src/features/remote/settings';
import type { Controller } from '../src/features/remote/shared';
import {
  advance, calls, confirms, fakeClock, held, hub, hubConfirm, hubEvent, hubLevelConfirm, idle, installHub, invokes, levelCarded, levelConfirms, machineApplies, outcome, puts, record,
  refusal, renderPanel, restoreClock, show, switched, withController,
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

test('a picker whose change can no longer be read is freed, and says why', async () => {
  hub.machine = () => 'queued';
  await chosen();
  expect(picker()).toBeDisabled();
  // The Hub fails a delivered command nobody answered at its deadline (delivery.ts).
  hub.operation = () => refusal(409, 'recovery-required');
  await hubEvent();
  await waitFor(() => expect(picker()).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent('(recovery-required)');
});

test('an answer to the picker\'s card whose reply was lost stays an answer: the card does not read Expired and the picker is held to the end of the grace period', async () => {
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
  await expectPickerHeld();
  await advance(ANSWER_GRACE_MS);
  show({ ...held.current });
  expect(screen.getByText('Expired')).toBeVisible();
  expect(picker()).toBeEnabled();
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
/** The operator invoked `reasoning` from the commands panel. */
async function invoked() {
  renderPanel(record, Commands);
  fireEvent.click(button('claim'));
  await screen.findByRole('option', { name: 'reasoning · available' });
  fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'reasoning' } });
  fireEvent.change(screen.getByLabelText('Structured arguments'), { target: { value: '{"effort":"high"}' } });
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

test('a command the machine took up, whose outcome is still to come, holds nothing once the session has moved on', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'queued');
  await invoked();
  expect(invokeButton()).toBeDisabled();
  show(withController(record, {}));
  await idle();
  fireEvent.click(button('Use current versions'));
  expect(screen.getByText('Queued for a safe idle boundary')).toBeVisible();
  expect(invokeButton()).toBeEnabled();
});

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

test('a command whose operation can no longer be read stops holding the commands panel, and says why', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'queued');
  await invoked();
  expect(invokeButton()).toBeDisabled();
  hub.levelOperation = () => refusal(409, 'recovery-required');
  await hubEvent();
  await waitFor(() => expect(invokeButton()).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent('(recovery-required)');
});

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
  expect(invokeButton()).toBeEnabled();
});
