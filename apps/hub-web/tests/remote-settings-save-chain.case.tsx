// Flow 550, review round 5. The operator's level reaches the session whenever the configuration change it rides on
// applies: the save chain ends only on a signal that proves that change dead, and names it. The panel names the real reason
// a draft or a level step is refused, and admits a level by the host's own rule (src/remote-control/level-admission.ts).
// The mock Hub (remote-settings-hub.tsx) answers a card as the real Hub does: an accepted answer leaves the change carded
// until the machine's receipt, and a refused one leaves the card answerable.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Control } from '../src/api/remote';
import { ANSWER_GRACE_MS, LEVEL_RETRY_MS } from '../src/features/remote/settings';
import { READ_ANSWER_MS } from '../src/features/remote/reasoning-in-force';
import i18n from '../src/i18n';
import { useDraftStore } from '../src/state/drafts';
import { sessionFixture } from './remote-fixtures';
import {
  advance, advanced, answeredElsewhere, answerEnds, availability, baseline, candidate, catalogueWith, chainedSave, claimReady, client, confirms, deadlinePasses, fakeClock, fallback, gets, held, hub, hubConfirm,
  hubEvent, idle, installHub, invokes, levelCarded, levelConfirms, machineApplies, machineQueues, options, outcome, pickLevel, puts, queueItemBecomes, record,
  refusal, renderPanel, restoreClock, routingAvailability, save, selectCandidates, selector, show, switched, whenBusy, withController, type Body,
} from './remote-settings-hub';

beforeEach(installHub);
// A case that times out never reaches its own `finally`: the real clock comes back here too.
afterEach(restoreClock);

const WAITING = 'Sent once the configuration change applies.';
const NO_SHARED = 'The selected models share no reasoning level. Change the baseline model or the routing candidates to save.';
const CONFIG_FAULT_HINT = 'Levels are offered once the configuration can be saved.';
const BUSY_REFUSAL = 'The session did not take the level: a turn is running or an item is waiting in its queue. Request it again once the turn has ended and the queue is clear.';
const BUSY_AFTER_CONFIG = 'The configuration change applied, the level change did not: a turn is running or an item is waiting in the queue. Once the turn has ended and the queue is clear, use current versions, pick the level again and request it.';
const AWAITING = 'Your answer was sent. Waiting for the session to act on it.';
const allowOnce = () => fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
/** The Hub refuses the first answer with `response`, then answers as the real Hub does. */
const refuseFirst = (response: Response) => { let refused = false; return (body: Body) => { if (refused) return hubConfirm(body); refused = true; return response; }; };
/** A chained save whose card this panel answered Allow once, and the Hub accepted. */
async function answeredSave() {
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await idle();
}
/** A chained save made with "Apply at idle", allowed, and queued by the host at idle. */
async function queuedSave() {
  whenBusy('queue-at-idle');
  await answeredSave();
  await machineQueues();
  await waitFor(() => expect(screen.queryByText('Change the session model')).toBeNull());
  expect(screen.getByText(WAITING)).toBeVisible();
}

// ---- Root A1: a refused card answer ends the wait only when it proves the card can never be answered ----

for (const [status, code] of [[409, 'stale-version'], [409, 'session-busy'], [413, 'quota-exceeded'], [409, 'candidate-unavailable'], [429, 'rate-limited'], [500, 'internal']] as const) {
  test(`a card answer refused ${status} ${code} keeps the wait, and the level follows once a second answer applies the change`, async () => {
    hub.confirm = refuseFirst(refusal(status, code));
    renderPanel();
    await claimReady();
    await chainedSave();
    allowOnce();
    await waitFor(() => expect(confirms()).toHaveLength(1));
    await idle();
    // The card is still answerable: the wait goes on, Save stays held, and the refusal shows under the card.
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    expect(screen.getByText(WAITING)).toBeVisible();
    expect(save()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
    allowOnce();
    await waitFor(() => expect(confirms()).toHaveLength(2));
    await machineApplies();
    show(switched());
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
    expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'high' }, expectedConfigVersion: 2, expectedSessionVersion: 4 });
    expect(screen.queryByText(/^Not sent/)).toBeNull();
  });
}

test('a card another tab has just answered (409 session-busy) keeps the wait, and the level follows the change', async () => {
  // The other tab's answer holds the session's slot, so the Hub refuses this one before it looks at the card.
  let first = true;
  hub.confirm = (body) => { if (first) { first = false; hubConfirm(body); } return hubConfirm(body); };
  renderPanel();
  await claimReady();
  await answeredSave();
  expect(screen.getByText(/\(session-busy\)/)).toBeVisible();
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

for (const [status, code] of [[409, 'approval-expired'], [409, 'stale-reference'], [409, 'session-closed'], [409, 'controller-conflict'], [409, 'controller-expired'],
  [403, 'forbidden'], [403, 'human-operator-required'], [404, 'not-found']] as const) {
  test(`a card answer refused ${status} ${code} proves the card dead: the wait ends, named, and Save is free`, async () => {
    hub.confirm = () => refusal(status, code);
    renderPanel();
    await claimReady();
    await chainedSave();
    allowOnce();
    expect(await screen.findByText('Not sent: the Hub refused the answer to the configuration card.')).toBeVisible();
    expect(save()).toBeEnabled();
    await idle();
    expect(invokes()).toEqual([]);
  });
}

// ---- Root A2: the card's deadline ends only a wait whose card nobody answered ----

test('an answer accepted just before the deadline keeps the wait past it, and the level follows the change applied after it', async () => {
  fakeClock();
  try {
    hub.cardExpiresAt = () => new Date(Date.now() + 5_000).toISOString();
    renderPanel();
    await claimReady();
    await answeredSave();
    // The Hub keeps the change carded after the accepted answer, until the machine's receipt.
    expect(screen.getByText('Change the session model')).toBeVisible();
    await advance(6_000);
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    expect(screen.getByText(WAITING)).toBeVisible();
    await machineApplies();
    show(switched());
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
    expect(screen.queryByText(/^Not sent/)).toBeNull();
  } finally { restoreClock(); }
});

test('an answered change still carded a grace period past its deadline ends the wait as lapsed', async () => {
  fakeClock();
  try {
    hub.cardExpiresAt = () => new Date(Date.now() + 5_000).toISOString();
    renderPanel();
    await claimReady();
    await answeredSave();
    await advance(5_000 + ANSWER_GRACE_MS - 1_000);
    expect(screen.getByText(WAITING)).toBeVisible();
    await advance(2_000);
    expect(await screen.findByText('Not sent: the configuration card was answered, but the change did not apply before the card expired.')).toBeVisible();
    await idle();
    // The machine may still act on the answer it was given: the Hub keeps the slot, and Save with it, until the answer ends.
    expect(save()).toBeDisabled();
    await answerEnds();
    await waitFor(() => expect(save()).toBeEnabled());
    expect(invokes()).toEqual([]);
  } finally { restoreClock(); }
});

test('a change that applied by the end of the grace period, before its record arrived, is not called lapsed', async () => {
  fakeClock();
  try {
    hub.cardExpiresAt = () => new Date(Date.now() + 5_000).toISOString();
    renderPanel();
    await claimReady();
    await answeredSave();
    // The machine applied the change; no Hub event has reached this panel yet.
    held.configOp!.state = 'applied';
    await advance(5_000 + ANSWER_GRACE_MS + 1_000);
    await idle();
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    show(switched());
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  } finally { restoreClock(); }
});

test('a card the Hub says was answered before (payload-conflict) is not offered again and waits out the grace period, not just the deadline', async () => {
  fakeClock();
  try {
    hub.cardExpiresAt = () => new Date(Date.now() + 5_000).toISOString();
    // An earlier answer, from another tab, no longer holds the slot, and the change is still carded.
    hub.confirm = (body) => { answeredElsewhere(); return hubConfirm(body); };
    renderPanel();
    await claimReady();
    await answeredSave();
    expect(screen.getByText(/\(payload-conflict\)/)).toBeVisible();
    expect(screen.getByText(AWAITING)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
    await advance(6_000);
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    expect(screen.getByText(WAITING)).toBeVisible();
    await advance(ANSWER_GRACE_MS);
    expect(await screen.findByText('Not sent: the configuration card was answered, but the change did not apply before the card expired.')).toBeVisible();
  } finally { restoreClock(); }
});

test('a card whose deadline is beyond what a browser timer holds does not end the wait at once', async () => {
  fakeClock();
  try {
    hub.cardExpiresAt = () => '2099-01-01T00:00:00Z';
    renderPanel();
    await claimReady();
    await chainedSave();
    expect(await screen.findByText('Change the session model')).toBeVisible();
    await advance(1_000);
    expect(screen.getByText(WAITING)).toBeVisible();
    expect(screen.queryByText(/^Not sent/)).toBeNull();
  } finally { restoreClock(); }
});

// ---- Root C: a suspension or removal the session's queue shows, with no config version moving ----

for (const [state, copy] of [['suspended', 'Not sent: the configuration change was suspended in the queue. Reauthorize it there, then pick the level again.'],
  ['removed', 'Not sent: the configuration change was removed from the queue.']] as const) {
  test(`a queued change the host ${state} without moving the config version ends the wait, named`, async () => {
    renderPanel();
    await claimReady();
    await queuedSave();
    expect(puts()[0]!.body).toMatchObject({ busyPolicy: 'queue-at-idle' });
    await queueItemBecomes(state);
    expect(await screen.findByText(copy)).toBeVisible();
    expect(screen.queryByText(WAITING)).toBeNull();
    // Queuing the change moved the session's version, so the draft is out of date; nothing else holds Save.
    fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
    expect(save()).toBeEnabled();
    await idle();
    expect(invokes()).toEqual([]);
  });
}

test('a queued change the host applies at idle sends the level', async () => {
  renderPanel();
  await claimReady();
  await queuedSave();
  await queueItemBecomes('applied');
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

test('a record move whose operation can no longer be read is named as a failed read, not as another change', async () => {
  renderPanel();
  await claimReady();
  await queuedSave();
  hub.operation = () => refusal(500, 'internal');
  show(advanced(record));
  expect(await screen.findByText('Not sent: the state of the configuration change could not be read.')).toBeVisible();
  expect(screen.queryByText('Not sent: another configuration change applied first, so this one will not apply.')).toBeNull();
});

test('a record that moves while the change is still being sent ends nothing, and no operation is read without its id', async () => {
  let answer: (response: Response) => void = () => undefined;
  hub.put = () => new Promise<Response>((resolve) => { answer = resolve; });
  renderPanel();
  await claimReady();
  await chainedSave();
  show(advanced(record));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
  expect(gets.filter((path) => path.endsWith('/operations/'))).toEqual([]);
  await act(async () => { answer(refusal(409, 'stale-version')); });
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
});

test('a failed read after the change applied does not drop the level: it follows once the applied record arrives', async () => {
  renderPanel();
  await claimReady();
  await answeredSave();
  await machineApplies();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  hub.operation = () => refusal(500, 'internal');
  await hubEvent();
  await idle();
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
});

// Review r6 (frontend FE6-003): a late refusal of an earlier save's answer cannot reach the save that replaced it. The
// replacing save resets the configuration action, the earlier card unmounts with it, and TanStack Query drops the per-call
// callbacks of an unmounted observer, so the refusal reaches nothing. A case for that could not fail; the guard that matters
// (a refusal after the wait ended) is the case below.

test('a late refusal of the answer to a card whose wait already ended does not rename how it ended', async () => {
  let refuse: (response: Response) => void = () => undefined;
  hub.confirm = () => new Promise<Response>((resolve) => { refuse = resolve; });
  renderPanel();
  await claimReady();
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  show(advanced(record));
  const superseded = 'Not sent: another configuration change applied first, so this one will not apply.';
  expect(await screen.findByText(superseded)).toBeVisible();
  // The card is still on screen with its answer in flight; the Hub refuses it only now.
  expect(screen.getByText('Change the session model')).toBeVisible();
  await act(async () => { refuse(refusal(409, 'approval-expired')); });
  await idle();
  expect(screen.getByText(superseded)).toBeVisible();
  expect(screen.queryByText('Not sent: the Hub refused the answer to the configuration card.')).toBeNull();
});

test('a switch whose new catalogue has no reasoning command ends the wait as not sent', async () => {
  renderPanel();
  await claimReady();
  await answeredSave();
  hub.catalogue = () => Response.json(catalogueWith('d'.repeat(64), { reasoning: false }));
  await machineApplies();
  show(switched());
  expect(await screen.findByText('Not sent: the panel could not send the reasoning command.')).toBeVisible();
  await idle();
  expect(invokes('reasoning')).toEqual([]);
});

// ---- Control: lease liveness comes from the controller hook (architecture F-003) ----

test('a panel inactive under its own held lease keeps the level waiting, and sends it once active again', async () => {
  renderPanel();
  await claimReady();
  await answeredSave();
  await machineApplies();
  // The session shows this panel's lease, held and unexpired, under a controller version this tab has not taken.
  show({ ...switched(), controller: { ...sessionFixture.controller!, version: 2 } });
  await idle();
  expect(screen.getByText(WAITING)).toBeVisible();
  expect(invokes('reasoning')).toEqual([]);
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
});

test('a record that still shows this panel\'s lease at an expiry its renewal replaced keeps the level waiting', async () => {
  renderPanel();
  await claimReady();
  await answeredSave();
  // The tab holds the lease, renewed; the session's record has not caught up and shows the same lease and version with
  // its earlier expiry, now passed.
  show(withController(record, { expiresAt: '2020-01-01T00:00:00Z' }));
  await idle();
  expect(screen.queryByText('Not sent: this panel lost control of the session.')).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
});

for (const [name, controller] of [['released', { state: 'released', version: 2 }], ['expired', { expiresAt: '2020-01-01T00:00:00Z', version: 2 }]] as const) {
  test(`a lease the session shows ${name} ends the wait as lost control`, async () => {
    renderPanel();
    await claimReady();
    await answeredSave();
    show(withController(record, controller));
    expect(await screen.findByText('Not sent: this panel lost control of the session.')).toBeVisible();
    await idle();
    expect(invokes()).toEqual([]);
  });
}

test('a renewal the Hub refuses ends the wait as lost control', async () => {
  fakeClock();
  try {
    hub.renew = () => refusal(409, 'controller-conflict');
    renderPanel();
    await claimReady();
    // An unanswered card holds no slot, so the renewal gets past the fence to the lease.
    await chainedSave();
    expect(screen.getByText(WAITING)).toBeVisible();
    await advance(21_000);
    expect(await screen.findByText('Not sent: this panel lost control of the session.')).toBeVisible();
  } finally { restoreClock(); }
});

// ---- The level step after the change applied ----

test('a level refused session-busy the moment its change applied is sent once more when the record moves', async () => {
  let refused = false;
  hub.level = (body) => { if (refused) return outcome('level-op', 'reasoning', 'applied', 'reasoning ' + String((body.arguments as { effort: string }).effort)); refused = true; return refusal(409, 'session-busy'); };
  renderPanel();
  await claimReady();
  await answeredSave();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  await idle();
  expect(screen.queryByText(/the level change did not/)).toBeNull();
  // The slot frees and the session's record moves (this panel's lease renewal applied).
  show(withController(switched(), {}));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(2));
  expect(invokes('reasoning')[1]!.body).toMatchObject({ arguments: { effort: 'high' }, expectedSessionVersion: 5, expectedConfigVersion: 2 });
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(screen.queryByText(/the level change did not/)).toBeNull();
});

test('a level refused twice for a transient reason is reported with no cause guessed', async () => {
  fakeClock();
  try {
    hub.level = () => refusal(409, 'stale-version');
    renderPanel();
    await claimReady();
    await answeredSave();
    await machineApplies();
    show(switched());
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
    // The record does not move: the level goes once more after a short wait, and the second refusal is final.
    await advance(LEVEL_RETRY_MS + 100);
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(2));
    expect(await screen.findByText('The configuration change applied, the level change did not. Use current versions, pick the level again and request it.')).toBeVisible();
    expect(screen.queryByText(BUSY_AFTER_CONFIG)).toBeNull();
  } finally { restoreClock(); }
});

test('after a level-only save the Hub queued, Save waits until the machine answers the level', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'queued');
  renderPanel();
  await claimReady();
  pickLevel('low');
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  await idle();
  // The queued invoke holds the session's single pending slot on the Hub.
  expect(save()).toBeDisabled();
  fireEvent.click(save());
  await idle();
  expect(invokes('reasoning')).toHaveLength(1);
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning low');
  await hubEvent();
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(save()).toBeEnabled();
});

test('a level card answered Allow is followed until the level applies, and the pick then clears', async () => {
  hub.level = () => levelCarded('2099-01-01T00:00:00Z');
  renderPanel();
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  allowOnce();
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await idle();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(selector()).toHaveValue(''));
});

test('a level card that can no longer be answered is not read again on later Hub events', async () => {
  fakeClock();
  try {
    hub.level = () => levelCarded(new Date(Date.now() + 5_000).toISOString());
    renderPanel();
    await claimReady();
    pickLevel('high');
    fireEvent.click(save());
    expect(await screen.findByText('Raise the metered level')).toBeVisible();
    await idle();
    await advance(6_000);
    await hubEvent();
    await idle();
    const reads = gets.filter((path) => path.endsWith('/operations/level-op')).length;
    await hubEvent();
    await hubEvent();
    await idle();
    expect(gets.filter((path) => path.endsWith('/operations/level-op'))).toHaveLength(reads);
  } finally { restoreClock(); }
});

test('the operator\'s own Deny of the level card is named as such, not blamed on a running turn', async () => {
  hub.level = () => levelCarded('2099-01-01T00:00:00Z');
  renderPanel({ ...record, state: 'busy' });
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await idle();
  held.levelNow = outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  await hubEvent();
  expect(await screen.findByText('Not changed: you denied the level change.')).toBeVisible();
  expect(screen.queryByText(BUSY_REFUSAL)).toBeNull();
});

test('a level refused on an idle session gives no cause', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  renderPanel();
  await claimReady();
  pickLevel('low');
  fireEvent.click(save());
  expect(await screen.findByText('The session did not take the level.')).toBeVisible();
  expect(screen.queryByText(BUSY_REFUSAL)).toBeNull();
});

// ---- Root D: a draft refused for a reason other than its level names that reason ----

test('a fallback outside the routing set is named, and the levels are not blamed', async () => {
  renderPanel();
  await claimReady();
  fallback('other');
  expect(screen.getByText('The fallback candidate local/other is not one of the allowed routing candidates. Pick one of them as the fallback to save.')).toBeVisible();
  expect(screen.queryByText(NO_SHARED)).toBeNull();
  expect(screen.queryByText(/do not offer the session level/)).toBeNull();
  expect(options()).toEqual(['']);
  expect(selector()).toHaveAccessibleDescription(CONFIG_FAULT_HINT);
  expect(save()).toBeDisabled();
  // Pointing the fallback back into the set offers the shared levels again.
  fallback('local');
  expect(options()).toEqual(['', 'none', 'low', 'high']);
  expect(save()).toBeEnabled();
});

test('deselecting the fallback from the routing set is named as the fallback, not as the levels', async () => {
  renderPanel();
  await claimReady();
  selectCandidates(['other']);
  expect(screen.getByText('The fallback candidate local/local is not one of the allowed routing candidates. Pick one of them as the fallback to save.')).toBeVisible();
  expect(screen.queryByText(NO_SHARED)).toBeNull();
  expect(save()).toBeDisabled();
});

test('a pick held while the draft has a fault is shown plainly, not as a level the models refuse', async () => {
  renderPanel();
  await claimReady();
  pickLevel('low');
  fallback('other');
  expect(screen.getByRole('option', { name: 'low' })).toBeDisabled();
  expect(screen.queryByText(/do not all accept the level/)).toBeNull();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

const routedRecord = (routing: Partial<Control['SessionConfig']['routing']>): Control['SessionRecord'] =>
  ({ ...record, config: { ...record.config, routing: { ...record.config.routing, enabled: true, candidateIds: ['local', 'other'], fallbackCandidateId: 'local', ...routing } } });
const faults: [string, () => Control['RoutingAvailability'], Control['SessionRecord'], string][] = [
  ['a routing candidate with a reason against it', () => availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high'], { reason: 'budget' })]),
    routedRecord({}), 'The model local/other cannot be used now (over budget). Choose available models to save.'],
  ['a routing candidate that is not available', () => availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high'], { available: false })]),
    routedRecord({}), 'The model local/other cannot be used now (unavailable). Choose available models to save.'],
  ['a policy digest the models were published under that differs', () => ({ ...routingAvailability, policyDigest: 'b'.repeat(64) }), record,
    'The session\'s model list does not match its configuration: its policy or capabilities changed. Wait until the session publishes its models again.'],
  ['a capability digest that differs', () => ({ ...routingAvailability, capabilityDigest: 'b'.repeat(64) }), record,
    'The session\'s model list does not match its configuration: its policy or capabilities changed. Wait until the session publishes its models again.'],
  ['a routing profile the session does not offer', () => routingAvailability, routedRecord({ profileId: 'fast' }),
    'The session does not offer the routing profile fast. Pick a listed profile to save.'],
];
for (const [name, published, session, copy] of faults) {
  test(`with no edit, ${name} leaves only "Keep current" and the panel says why`, async () => {
    hub.routing = published;
    renderPanel(session);
    fireEvent.click(screen.getByRole('button', { name: 'claim' }));
    expect(await screen.findByText(copy)).toBeVisible();
    expect(options()).toEqual(['']);
    expect(screen.getByRole('option', { name: 'Keep current' })).toBeInTheDocument();
    expect(selector()).toHaveAccessibleDescription(CONFIG_FAULT_HINT);
    expect(screen.queryByText(NO_SHARED)).toBeNull();
    expect(save()).toBeDisabled();
  });
}

test('a pick kept in the draft is not called unavailable while the models are still loading', async () => {
  useDraftStore.getState().put('remote-settings:1:p:s', { sessionVersion: 3, configVersion: 1, baselineCandidateId: 'local', reasoningEffort: 'low', routing: record.config.routing, busyPolicy: 'reject' });
  hub.routingAnswer = () => new Promise<Response>(() => undefined);
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(selector()).toHaveValue('low');
  expect(screen.queryByText(/do not all accept the level/)).toBeNull();
  expect(screen.queryByRole('option', { name: 'low · not accepted' })).toBeNull();
});

// ---- The forced state ----

// A session on `other` at `medium`, which `local` does not offer. Switching the baseline to `local` keeps `other` in the
// routing set, so the levels both offer are `none` and `high`.
const onOther: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, baselineCandidateId: 'other', reasoningEffort: 'medium',
  routing: { ...sessionFixture.config.routing, candidateIds: ['other'], fallbackCandidateId: 'other' } } };

test('a pick the forced state does not accept shows one alert, naming the empty option as it is labelled there', async () => {
  renderPanel(onOther);
  await claimReady();
  pickLevel('medium');
  baseline('local');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('The selected models do not all accept the level medium, and they do not offer the session level medium. Pick a level they offer to save.');
  expect(screen.queryByText(/Keep current/)).toBeNull();
  expect(screen.getByRole('option', { name: 'Choose a level' })).toBeInTheDocument();
  expect(save()).toBeDisabled();
});

test('on a session without a reasoning command the forced pick stays selectable and travels in the change alone', async () => {
  hub.catalogue = () => Response.json(catalogueWith('c'.repeat(64), { reasoning: false }));
  hub.machine = () => 'card';
  renderPanel(onOther);
  await claimReady();
  expect(selector()).toBeDisabled();
  expect(selector()).toHaveAccessibleDescription('This session takes no reasoning level change from the Hub.');
  baseline('local');
  // Owner «Чинить в раунде 6»: the selected models do not offer the stored level, so the operator picks one they offer.
  expect(selector()).toBeEnabled();
  expect(selector()).toHaveAccessibleDescription('Pick a level the selected models offer.');
  expect(save()).toBeDisabled();
  pickLevel('high');
  expect(selector()).toHaveAccessibleDescription('Stored with the configuration change. This session takes no reasoning command, so the level does not become its choice.');
  expect(save()).toBeEnabled();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'local', reasoningEffort: 'high' });
  expect(screen.queryByText(WAITING)).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await machineApplies();
  show(advanced(onOther, { baselineCandidateId: 'local', reasoningEffort: 'high' }));
  await idle();
  expect(invokes('reasoning')).toEqual([]);
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

// ---- The read the machine never answers (FE4-004) ----

test('a read the machine never answers reads as unanswered from the Hub\'s delivery deadline on, and holds the panel while the Hub holds the slot for it', async () => {
  fakeClock();
  try {
    hub.show = () => Response.json(outcome('show', 'reasoning.show', 'queued'));
    renderPanel();
    await claimReady();
    fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
    expect(await screen.findByText('Reading the level in force…')).toBeVisible();
    expect(save()).toBeDisabled();
    await advance(READ_ANSWER_MS - 1_000);
    expect(screen.getByText('Reading the level in force…')).toBeVisible();
    await advance(2_000);
    expect(await screen.findByText('The session has not answered the read. You can read again, or save, once the Hub no longer holds the session for it.')).toBeVisible();
    // The Hub delivered the read, so its deadline does not free the session's slot.
    await idle();
    expect(screen.getByRole('button', { name: 'Read again' })).toBeDisabled();
    expect(save()).toBeDisabled();
    // The machine answers late: the level shows, and the slot is free.
    held.showNow = outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 });
    await hubEvent();
    expect(await screen.findByText('Level in force: high.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled();
    expect(save()).toBeEnabled();
  } finally { restoreClock(); }
});

// ---- Review r6, root E: a card this panel sent an answer for stays live until the machine reports, bounded by a grace ----
// The Hub keeps an answered operation carded until the machine's receipt (config.ts, session-operations.ts), so a deadline
// that passes while this panel's answer is sent, accepted or being refetched is not the end of the change.

const cardAt = (ms: number) => () => new Date(Date.now() + ms).toISOString();
const levelReads = () => gets.filter((path) => path.endsWith('/operations/level-op')).length;
const NOT_CONFIRMED = 'Not sent: the configuration change was not confirmed before its card expired.';
/** A level-only save whose card (5 s) this panel answered Allow once, accepted by the Hub. */
async function answeredLevelCard() {
  hub.level = () => levelCarded(new Date(Date.now() + 5_000).toISOString());
  renderPanel();
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  allowOnce();
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await idle();
}

test('site a: a level card answered Allow once is followed past its deadline, and the pick clears when the level applies', async () => {
  fakeClock();
  await answeredLevelCard();
  await advance(6_000);
  await hubEvent();
  await idle();
  const reads = levelReads();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(levelReads()).toBeGreaterThan(reads);
  expect(save()).toBeEnabled();
});

test('site a: the answered card says it waits for the session, offers no second answer, and does not claim to have expired', async () => {
  fakeClock();
  await answeredLevelCard();
  expect(screen.getByText(AWAITING)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
  await advance(6_000);
  show({ ...held.current });
  await idle();
  expect(screen.queryByText('Expired')).toBeNull();
  expect(screen.getByText(AWAITING)).toBeVisible();
});

test('site a: an answered card the machine never reports stops being followed a grace period past its deadline, and then says Expired', async () => {
  fakeClock();
  await answeredLevelCard();
  await advance(5_000 + ANSWER_GRACE_MS - 1_000);
  const before = levelReads();
  await hubEvent();
  await idle();
  expect(levelReads()).toBeGreaterThan(before);
  await advance(2_000);
  await hubEvent();
  await idle();
  const reads = levelReads();
  await hubEvent();
  await hubEvent();
  await idle();
  expect(levelReads()).toBe(reads);
  show({ ...held.current });
  expect(await screen.findByText('Expired')).toBeVisible();
  expect(screen.queryByText(AWAITING)).toBeNull();
});

test('site a: a level card answered with a refusal that leaves it answerable is a card nobody answered: it stops being followed at its deadline', async () => {
  fakeClock();
  hub.levelConfirm = () => refusal(409, 'session-busy');
  hub.level = () => levelCarded(new Date(Date.now() + 5_000).toISOString());
  renderPanel();
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  allowOnce();
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await idle();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  await advance(6_000);
  await hubEvent();
  await idle();
  const reads = levelReads();
  await hubEvent();
  await idle();
  expect(levelReads()).toBe(reads);
});

test('an unanswered level card pinned to an older config version is not followed', async () => {
  hub.level = () => levelCarded('2099-01-01T00:00:00Z');
  renderPanel(advanced(record));
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  await hubEvent();
  await idle();
  expect(levelReads()).toBe(0);
});

test('an answered level card is followed after the config version moves, and the pick clears when the level applies', async () => {
  hub.level = () => levelCarded('2099-01-01T00:00:00Z');
  renderPanel();
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  allowOnce();
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await idle();
  // The session's record, moved by the applied level, arrives before the operation's outcome.
  show(advanced(record, { reasoningEffort: 'high' }));
  await idle();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(selector()).toHaveValue(''));
});

test('site b: a card answer in flight at the deadline does not end the wait, and the level follows the change applied after it', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  let release: () => void = () => undefined;
  hub.confirm = (body) => { const answer = hubConfirm(body); return new Promise<Response>((resolve) => { release = () => resolve(answer); }); };
  renderPanel();
  await claimReady();
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await advance(6_000);
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
  expect(save()).toBeDisabled();
  await act(async () => { release(); });
  await idle();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

test('site b: an accepted answer whose refetch is still awaited at the deadline does not end the wait', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  let release: () => void = () => undefined; let holdNext = false;
  const original = hub.operation;
  hub.confirm = (body) => { holdNext = true; return hubConfirm(body); };
  hub.operation = (operation) => {
    if (!holdNext) return original(operation);
    holdNext = false;
    const answer = original(operation);
    return new Promise<Response>((resolve) => { release = () => resolve(answer); }) as unknown as Response;
  };
  renderPanel();
  await claimReady();
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0));
  await advance(6_000);
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  await act(async () => { release(); });
  await idle();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

test('site b: an answer in flight at the deadline that the Hub then refuses falls back to the refusal rules: the wait ends as expired', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  let release: () => void = () => undefined;
  hub.confirm = () => new Promise<Response>((resolve) => { release = () => resolve(refusal(409, 'session-busy')); });
  renderPanel();
  await claimReady();
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await advance(6_000);
  expect(screen.getByText(WAITING)).toBeVisible();
  await act(async () => { release(); });
  expect(await screen.findByText(NOT_CONFIRMED)).toBeVisible();
  expect(save()).toBeEnabled();
});

test('the answered card of an earlier save does not keep a later save\'s unanswered card past its deadline', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  renderPanel();
  await claimReady();
  await answeredSave();
  show(advanced(record));
  expect(await screen.findByText('Not sent: another configuration change applied first, so this one will not apply.')).toBeVisible();
  // The machine refuses the answer: its card is pinned to the older config version. The change stays carded.
  await answerEnds();
  fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
  baseline('other');
  pickLevel('high');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(2));
  expect(await screen.findByText(WAITING)).toBeVisible();
  await advance(6_000);
  expect(await screen.findByText(NOT_CONFIRMED)).toBeVisible();
});

test('an accepted answer whose grace ends while the change cannot be read names the failed read, not a lapsed card', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  renderPanel();
  await claimReady();
  await answeredSave();
  hub.operation = () => refusal(500, 'internal');
  await advance(5_000 + ANSWER_GRACE_MS + 1_000);
  expect(await screen.findByText('Not sent: the state of the configuration change could not be read.')).toBeVisible();
  expect(screen.queryByText(/^Not sent: the configuration card was answered/)).toBeNull();
});

test('the card of a configuration change answered Allow once is not offered again, says what it waits for, and keeps no Expired alert', async () => {
  fakeClock();
  hub.cardExpiresAt = cardAt(5_000);
  renderPanel();
  await claimReady();
  await answeredSave();
  expect(screen.getByText(AWAITING)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
  await advance(6_000);
  show({ ...held.current });
  await idle();
  expect(screen.queryByText('Expired')).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
});

test('a refused answer that leaves the card answerable offers the card again', async () => {
  hub.confirm = refuseFirst(refusal(409, 'session-busy'));
  renderPanel();
  await claimReady();
  await chainedSave();
  allowOnce();
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await idle();
  expect(screen.queryByText(AWAITING)).toBeNull();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
});

// ---- Root C and the queue, killed mutants ----

test('the session\'s queue is not read while the change waits on its card', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  expect(await screen.findByText('Change the session model')).toBeVisible();
  await idle();
  const reads = gets.filter((path) => path.endsWith('/queue')).length;
  await hubEvent();
  await hubEvent();
  await idle();
  expect(gets.filter((path) => path.endsWith('/queue'))).toHaveLength(reads);
});

test('a queued change whose item the host rejected ends the wait as not applied', async () => {
  renderPanel();
  await claimReady();
  await queuedSave();
  await queueItemBecomes('rejected');
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
  expect(save()).toBeEnabled();
});

test('another operation\'s queue item does not end this change\'s wait', async () => {
  renderPanel();
  await claimReady();
  await queuedSave();
  held.queue = [{ ...held.queue[0]!, queueItemId: 'other', operationId: 'other-op', state: 'removed' }, ...held.queue];
  await hubEvent();
  await idle();
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
});

test('a level-only save refused session-busy is reported at once and not sent again', async () => {
  fakeClock();
  hub.level = () => refusal(409, 'session-busy');
  renderPanel();
  await claimReady();
  pickLevel('low');
  fireEvent.click(save());
  expect(await screen.findByText('The session did not take the level.')).toBeVisible();
  await advance(LEVEL_RETRY_MS + 500);
  await idle();
  expect(invokes('reasoning')).toHaveLength(1);
});

test('a claim being verified is not a lost lease: the level keeps waiting', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  hub.claim = () => Response.json({ receiptId: 'claim-2', sessionVersion: 4, lease: { ...sessionFixture.controller!, controllerLeaseId: 'lease-2' } });
  hub.claimVerified = () => Response.json({ applied: false });
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await waitFor(() => expect(gets.some((path) => path.includes('/controller-claims/'))).toBe(true));
  expect(screen.queryByText('Not sent: this panel lost control of the session.')).toBeNull();
  expect(screen.getByText(WAITING)).toBeVisible();
});

// ---- Review r6, the selector, the read and the copy ----

test('a pick on a session without a reasoning command, once the forced state lifts, is named and Keep current frees Save (UX-302)', async () => {
  hub.catalogue = () => Response.json(catalogueWith('c'.repeat(64), { reasoning: false }));
  hub.machine = () => 'card';
  const onOther: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, baselineCandidateId: 'other', reasoningEffort: 'medium',
    routing: { ...sessionFixture.config.routing, candidateIds: ['other'], fallbackCandidateId: 'other' } } };
  renderPanel(onOther);
  await claimReady();
  baseline('local');
  pickLevel('high');
  expect(save()).toBeEnabled();
  baseline('other');
  expect(save()).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('This session takes no reasoning command, so the level cannot be sent with this change. Choose Keep current to save.');
  pickLevel('');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(save()).toBeEnabled();
});

test('beside a configuration fault, a pick on a session without a reasoning command is not told that Keep current frees Save', async () => {
  hub.catalogue = () => Response.json(catalogueWith('c'.repeat(64), { reasoning: false }));
  renderPanel(onOther);
  await claimReady();
  baseline('local');
  pickLevel('high');
  expect(save()).toBeEnabled();
  // `other` is the only routing candidate: `local` as the fallback is a fault.
  fallback('local');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('The fallback candidate local/local is not one of the allowed routing candidates. Pick one of them as the fallback to save.');
  expect(save()).toBeDisabled();
  // With the fault gone the pick travels in the change again.
  fallback('other');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(save()).toBeEnabled();
});

test('a model the session cannot use is named in words in both locales, and an unknown reason has a neutral text', async () => {
  hub.routing = () => availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high'], { available: false, reason: 'surprise' as never })]);
  renderPanel({ ...record, config: { ...record.config, routing: { ...record.config.routing, enabled: true, candidateIds: ['local', 'other'], fallbackCandidateId: 'local' } } });
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The model local/other cannot be used now (unavailable for another reason).');
  expect(screen.getByRole('option', { name: 'local/other · unavailable for another reason' })).toBeDisabled();
  await act(() => i18n.changeLanguage('ru'));
  expect(screen.getByRole('alert')).toHaveTextContent('Модель local/other сейчас недоступна (недоступна по другой причине).');
});

test('a second read after the first went unanswered is on its way, not unanswered', async () => {
  fakeClock();
  hub.show = () => Response.json(outcome('show', 'reasoning.show', 'queued'));
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Reading the level in force…')).toBeVisible();
  await advance(READ_ANSWER_MS + 1_000);
  expect(await screen.findByText(/has not answered the read/)).toBeVisible();
  // The Hub fails the read it never delivered and frees the slot.
  await deadlinePasses('show', false);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
  expect(await screen.findByText('Reading the level in force…')).toBeVisible();
  expect(screen.queryByText(/has not answered the read/)).toBeNull();
});
