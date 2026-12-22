// Flow 550, review round 7. What the settings panel says and offers while its own operation is with the machine:
// - an answer to a card whose outcome the Hub never told keeps the card answered, and the operator may send it again;
// - Save is held while the Hub says that the session's one pending slot is held, by whatever operation, and no longer;
// - the operator's own Deny is named as such however fast the machine reports it.
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ApiError, resetClient } from '../src/api/client';
import type { Control } from '../src/api/remote';
import { useCardAnswers } from '../src/features/remote/card-answers';
import { ANSWER_GRACE_MS } from '../src/features/remote/settings';
import { sessionFixture } from './remote-fixtures';
import {
  advance, advanced, answerEnds, baseline, calls, catalogueWith, chainedSave, claimReady, client, confirms, deadlinePasses, elsewhere, fakeClock, held, hub, hubConfirm, hubEvent, hubLevelConfirm, hubPut, idle,
  installHub, invokes, levelCard, levelCarded, levelConfirms, machineApplies, machineQueues, outcome, pickLevel, puts, record, refusal, renderPanel, restoreClock, save, selector, show,
  switched, whenBusy, withController,
} from './remote-settings-hub';

beforeEach(async () => { resetClient(); await installHub(); });
afterEach(restoreClock);

const FAR = '2099-01-01T00:00:00Z';
const WAITING = 'Sent once the configuration change applies.';
const AWAITING = 'Your answer was sent. Waiting for the session to act on it.';
const UNKNOWN = 'It is not known whether the Hub recorded your answer. You can answer again until the card expires.';
const LAPSED = 'Not sent: the configuration card was answered, but the change did not apply before the card expired.';
const DENIED = 'Not changed: you denied the level change.';
const NOT_TAKEN = 'The session did not take the level.';
const inFiveSeconds = () => new Date(Date.now() + 5_000).toISOString();
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
/** A level-only save whose card is on screen. */
async function cardedLevel(expiresAt: () => string = () => FAR) {
  hub.level = () => levelCarded(expiresAt());
  renderPanel();
  await claimReady();
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
}
/** A configuration change with no level to follow, whose card is on screen. */
async function cardedConfig() {
  renderPanel();
  await claimReady();
  baseline('other');
  fireEvent.click(save());
  expect(await screen.findByText('Change the session model')).toBeVisible();
}
async function answer(decision: 'Allow once' | 'Deny', sent: () => unknown[], count = 1) {
  press(decision);
  await waitFor(() => expect(sent()).toHaveLength(count));
  await idle();
}
/** Save is held: it is disabled, and a press sends nothing. */
async function expectHeld() {
  const before = calls.length;
  expect(save()).toBeDisabled();
  fireEvent.click(save());
  await idle();
  expect(calls).toHaveLength(before);
}

// ---- An answer the Hub recorded, whose reply says nothing of it ----

const lost: [string, () => Response | Promise<Response>][] = [
  ['the connection drops', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['the client\'s own timeout passes', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
  ['a gateway answers 504 with a page', () => new Response('<html>504</html>', { status: 504, headers: { 'content-type': 'text/html' } })],
  ['a gateway answers 502 with its own JSON', () => Response.json({ message: 'bad gateway' }, { status: 502 })],
  ['a proxy answers 403 with its own JSON', () => Response.json({ message: 'blocked' }, { status: 403 })],
  ['the Hub answers 500', () => refusal(500, 'internal')],
];
for (const [name, reply] of lost) {
  test(`an answer the Hub recorded while ${name}: the level follows the change that applies past the card's deadline`, async () => {
    fakeClock();
    hub.cardExpiresAt = inFiveSeconds;
    hub.confirm = (body) => { hubConfirm(body); return reply(); };
    renderPanel();
    await claimReady();
    await chainedSave();
    await answer('Allow once', confirms);
    expect(screen.getByText(UNKNOWN)).toBeVisible();
    expect(button('Allow once')).toBeEnabled();
    await advance(6_000);
    await idle();
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    expect(screen.getByText(WAITING)).toBeVisible();
    await machineApplies();
    show(switched());
    await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  });
}

test('an answer the Hub never got ends the wait a grace period past the deadline, not at it', async () => {
  fakeClock();
  hub.cardExpiresAt = inFiveSeconds;
  hub.confirm = () => refusal(500, 'internal');
  renderPanel();
  await claimReady();
  await chainedSave();
  await answer('Allow once', confirms);
  await advance(5_000 + ANSWER_GRACE_MS - 1_000);
  await idle();
  expect(screen.getByText(WAITING)).toBeVisible();
  await advance(2_000);
  expect(await screen.findByText(LAPSED)).toBeVisible();
  await waitFor(() => expect(save()).toBeEnabled());
});

test('an answer sent again after its reply was lost goes under the same key, and the accepted one is not offered again', async () => {
  let reply: Response | undefined;
  hub.confirm = (body) => { if (reply) return reply; reply = hubConfirm(body); return Promise.reject(new TypeError('Failed to fetch')); };
  renderPanel();
  await claimReady();
  await chainedSave();
  await answer('Allow once', confirms);
  await answer('Allow once', confirms, 2);
  expect(confirms()[1]!.key).toBe(confirms()[0]!.key);
  expect(confirms()[1]!.body).toEqual(confirms()[0]!.body);
  expect(screen.getByText(AWAITING)).toBeVisible();
  expect(button('Allow once')).toBeDisabled();
});

test('a second answer the Hub refuses does not undo the first, whose reply was lost', async () => {
  fakeClock();
  hub.cardExpiresAt = inFiveSeconds;
  let first = true;
  hub.confirm = (body) => { const reply = hubConfirm(body); if (!first) return reply; first = false; return Promise.reject(new TypeError('Failed to fetch')); };
  renderPanel();
  await claimReady();
  await chainedSave();
  await answer('Allow once', confirms);
  // The first answer holds the session's slot; the other decision is another request.
  await answer('Deny', confirms, 2);
  expect(screen.getByText(/\(session-busy\)/)).toBeVisible();
  expect(screen.getByText(UNKNOWN)).toBeVisible();
  await advance(6_000);
  await idle();
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  await machineApplies();
  show(switched());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
});

test('a level card whose answer\'s reply was lost waits for the session past its deadline, and the pick clears when the level applies', async () => {
  fakeClock();
  hub.levelConfirm = () => { hubLevelConfirm(); return Promise.reject(new TypeError('Failed to fetch')); };
  await cardedLevel(inFiveSeconds);
  await answer('Allow once', levelConfirms);
  expect(screen.getByText(UNKNOWN)).toBeVisible();
  await advance(6_000);
  show({ ...held.current });
  await idle();
  expect(screen.getByText(AWAITING)).toBeVisible();
  expect(screen.queryByText('Expired')).toBeNull();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(selector()).toHaveValue(''));
});

for (const [name, error, state] of [
  ['the Hub\'s refusal', new ApiError(409, 'session-busy', '', { code: 'session-busy' }), undefined],
  ['a request this client never sent', new ApiError(429, 'pending-operation-limit', ''), undefined],
  ['a conflict over an answer given before', new ApiError(409, 'payload-conflict', '', { code: 'payload-conflict' }), 'given'],
  ['a lost connection', new ApiError(0, 'network-error', ''), 'unknown'],
  ['an unreadable reply', new ApiError(502, 'invalid-response', ''), 'unknown'],
  ['a refusal with no body of the Hub\'s', new ApiError(403, 'request-failed', ''), 'unknown'],
  ['a 5xx with the Hub\'s body', new ApiError(500, 'internal', '', { code: 'internal' }), 'unknown'],
] as const) {
  test(`an answer that ended with ${name} reads ${state ?? 'as not given'}`, () => {
    const card = levelCard(FAR);
    const { result } = renderHook(() => useCardAnswers());
    act(() => result.current.given(card, 'deny'));
    expect([result.current.of(card), result.current.denied(card.operationId)]).toEqual(['given', true]);
    act(() => result.current.failed(card, error));
    expect([result.current.of(card), result.current.denied(card.operationId)]).toEqual([state, state === 'unknown']);
  });
}

test('an answer sent after one whose outcome is unknown is the one that counts, until the Hub refuses it', () => {
  const card = levelCard(FAR);
  const { result } = renderHook(() => useCardAnswers());
  act(() => result.current.given(card, 'deny'));
  act(() => result.current.failed(card, new ApiError(0, 'network-error', '')));
  act(() => result.current.given(card, 'allow-once'));
  expect([result.current.of(card), result.current.denied(card.operationId)]).toEqual(['given', false]);
  act(() => result.current.failed(card, new ApiError(409, 'session-busy', '', { code: 'session-busy' })));
  expect([result.current.of(card), result.current.denied(card.operationId)]).toEqual(['unknown', true]);
});

test('a refused answer keeps the operator\'s earlier Deny whose outcome is unknown, also when the card was answered before (mutant M8-WEB-8)', () => {
  const card = levelCard(FAR);
  const { result } = renderHook(() => useCardAnswers());
  act(() => result.current.given(card, 'deny'));
  act(() => result.current.failed(card, new ApiError(0, 'network-error', '')));
  act(() => result.current.given(card, 'allow-once'));
  // The Hub holds an answer already, the lost Deny for all this panel knows: the conflict names no decision, and the Deny still counts.
  act(() => result.current.failed(card, new ApiError(409, 'payload-conflict', '', { code: 'payload-conflict' })));
  expect([result.current.of(card), result.current.denied(card.operationId)]).toEqual(['given', true]);
});

// ---- Save is held while the Hub holds the session's slot ----

test('a configuration change with no level to follow holds Save until the machine answers it, and its card then shows', async () => {
  hub.machine = () => 'queued';
  renderPanel();
  await claimReady();
  baseline('other');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  await expectHeld();
  held.configOp!.state = 'card';
  await hubEvent();
  expect(await screen.findByText('Change the session model')).toBeVisible();
  // A card nobody answered holds no slot.
  expect(save()).toBeEnabled();
});

test('a forced pick on a session without a reasoning command holds Save the same way', async () => {
  hub.machine = () => 'queued';
  hub.catalogue = () => Response.json(catalogueWith('c'.repeat(64), { reasoning: false }));
  const onOther: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, baselineCandidateId: 'other', reasoningEffort: 'medium',
    routing: { ...sessionFixture.config.routing, candidateIds: ['other'], fallbackCandidateId: 'other' } } };
  renderPanel(onOther);
  await claimReady();
  baseline('local');
  pickLevel('high');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  await expectHeld();
});

test('an answered configuration card holds Save until the change applies, and the panel reports it applied', async () => {
  await cardedConfig();
  expect(save()).toBeEnabled();
  await answer('Allow once', confirms);
  await expectHeld();
  await machineApplies();
  show(switched());
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  press('Use current versions');
  expect(save()).toBeEnabled();
});

test('an answered level card holds Save and the level read until the level applies', async () => {
  await cardedLevel();
  expect(save()).toBeEnabled();
  await answer('Allow once', levelConfirms);
  await expectHeld();
  // The operator drops the pick meanwhile: the read would meet the same slot.
  pickLevel('');
  expect(button('Show level in force')).toBeDisabled();
  held.levelNow = outcome('level-op', 'reasoning', 'applied', 'reasoning high');
  await hubEvent();
  await waitFor(() => expect(save()).toBeEnabled());
  expect(button('Show level in force')).toBeEnabled();
  expect(screen.queryByText(NOT_TAKEN)).toBeNull();
});

test('a change the machine queued for the idle boundary holds nothing: current versions free Save while it still waits', async () => {
  hub.machine = () => 'queued';
  renderPanel({ ...record, state: 'busy' });
  await claimReady();
  whenBusy('queue-at-idle');
  baseline('other');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  await expectHeld();
  await machineQueues();
  await idle();
  expect(screen.getByText('Queued for a safe idle boundary')).toBeVisible();
  press('Use current versions');
  expect(save()).toBeEnabled();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(2));
  expect(puts()[1]!.body).toMatchObject({ expectedSessionVersion: 4 });
});

for (const [name, delivered, code] of [['was never delivered frees Save', false, 'command-expired'], ['was delivered and never answered holds Save on', true, 'recovery-required']] as const) {
  test(`at its delivery deadline a change that ${name}, and the panel says why`, async () => {
    hub.machine = () => 'queued';
    renderPanel();
    await claimReady();
    baseline('other');
    fireEvent.click(save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    await idle();
    expect(save()).toBeDisabled();
    await deadlinePasses('config-op', delivered);
    expect(await screen.findByRole('alert')).toHaveTextContent(`(${code})`);
    await idle();
    // Delivered, it may still have an effect: the Hub refuses every other request of the session until it is resolved.
    if (delivered) await expectHeld(); else expect(save()).toBeEnabled();
  });
}

for (const [name, reply] of [['accepted', undefined], ['whose reply was lost', () => Promise.reject(new TypeError('Failed to fetch'))]] as const) {
  test(`an answer ${name} that the machine does not act on holds Save until the Hub frees the slot, whatever the card's clock says`, async () => {
    fakeClock();
    if (reply) hub.levelConfirm = () => { hubLevelConfirm(); return reply(); };
    await cardedLevel(inFiveSeconds);
    await answer('Allow once', levelConfirms);
    expect(save()).toBeDisabled();
    await advance(5_000 + ANSWER_GRACE_MS + 1_000);
    show({ ...held.current });
    await idle();
    expect(screen.getByText('Expired')).toBeVisible();
    await expectHeld();
    await answerEnds();
    await waitFor(() => expect(save()).toBeEnabled());
  });
}

test('an answer the Hub never recorded holds nothing, though the panel cannot know that it was lost', async () => {
  hub.confirm = () => Promise.reject(new TypeError('Failed to fetch'));
  await cardedConfig();
  await answer('Allow once', confirms);
  expect(screen.getByText(UNKNOWN)).toBeVisible();
  expect(save()).toBeEnabled();
});

test('an answer the machine refused, with no version moved, frees Save and the level read while the card stays on the Hub', async () => {
  await cardedLevel();
  await answer('Allow once', levelConfirms);
  await expectHeld();
  await answerEnds();
  await waitFor(() => expect(save()).toBeEnabled());
  // The operation still reads as carded, and the panel's own answer is still an answer: only the hold is gone.
  expect(screen.getByText(AWAITING)).toBeVisible();
  pickLevel('');
  expect(button('Show level in force')).toBeEnabled();
});

test('an answered card whose config version moved without it holds nothing', async () => {
  await cardedConfig();
  await answer('Allow once', confirms);
  // Another change applied first: the machine refuses the answer, and the operation stays carded on the Hub.
  show(advanced(record));
  await answerEnds();
  await idle();
  press('Use current versions');
  expect(save()).toBeEnabled();
});

test('a session version that moves says nothing of the slot: Save is held while the Hub still holds it, and free once the answer ended', async () => {
  await cardedConfig();
  await answer('Allow once', confirms);
  // The session's own event arrives before the machine's receipt for the answer.
  show(withController(record, {}));
  await hubEvent();
  await idle();
  press('Use current versions');
  await expectHeld();
  // The receipt: the machine refused the answer. The session and config versions stay where they are.
  await answerEnds();
  await waitFor(() => expect(save()).toBeEnabled());
});

test('an operation of somebody else that holds the session\'s slot holds Save too', async () => {
  renderPanel();
  await claimReady();
  await elsewhere({ operationId: 'other-op', kind: 'edit-queue' });
  await waitFor(() => expect(save()).toBeDisabled());
  await expectHeld();
  await elsewhere(null);
  await waitFor(() => expect(save()).toBeEnabled());
});

test('a change whose reply was lost holds Save when the Hub recorded it, with no operation for the panel to follow', async () => {
  hub.machine = () => 'queued';
  hub.put = (body) => { hubPut(body); return Promise.reject(new TypeError('Failed to fetch')); };
  renderPanel();
  await claimReady();
  baseline('other');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  await expectHeld();
  held.configOp!.state = 'applied';
  await hubEvent();
  await waitFor(() => expect(save()).toBeEnabled());
});

test('the panel\'s own lease renewal takes the slot and holds nothing: Save does not flicker with it', async () => {
  fakeClock();
  renderPanel();
  await claimReady();
  const seen: boolean[] = [];
  const watcher = new MutationObserver(() => seen.push((save() as HTMLButtonElement).disabled));
  watcher.observe(save(), { attributes: true, attributeFilter: ['disabled'] });
  await advance(21_000);
  await waitFor(() => expect(calls.some((call) => call.path.endsWith('/controller/renew'))).toBe(true));
  await hubEvent();
  await idle();
  // The renewal holds the slot on the Hub: the panel read it so, and offers Save all the same.
  expect(await client.getQueryData([1, 'p', 'remote', 'session', 's', 'slot'])).toEqual({ slot: { operationId: 'claim', kind: 'claim-controller' } });
  expect(save()).toBeEnabled();
  watcher.disconnect();
  expect(seen).toEqual([]);
});

test('while the slot cannot be read nothing is held, and the Hub\'s refusal is shown', async () => {
  hub.machine = () => 'queued';
  renderPanel();
  await claimReady();
  baseline('other');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  await expectHeld();
  // The last answer said held; it is not trusted once a newer one cannot be had.
  hub.slot = () => refusal(500, 'internal');
  await hubEvent();
  await waitFor(() => expect(save()).toBeEnabled());
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(2));
  expect(await screen.findByText(/\(session-busy\)/)).toBeVisible();
});

// ---- The operator's own Deny ----

test('a Deny the machine reports before the panel\'s own refetch ends is named as the operator\'s', async () => {
  let release: () => void = () => undefined;
  hub.levelConfirm = () => {
    const reply = hubLevelConfirm();
    held.levelNow = outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
    // Another read of the same refetch answers later, so the card is gone before the request counts as finished.
    let once = true;
    hub.catalogue = () => {
      const catalogue = Response.json(catalogueWith('c'.repeat(64)));
      if (!once) return catalogue;
      once = false;
      return new Promise<Response>((resolve) => { release = () => resolve(catalogue); });
    };
    return reply;
  };
  await cardedLevel();
  press('Deny');
  await waitFor(() => expect(levelConfirms()).toHaveLength(1));
  await waitFor(() => expect(screen.queryByText('Raise the metered level')).toBeNull());
  await waitFor(() => expect(client.isFetching()).toBe(1));
  await act(async () => { release(); });
  await idle();
  expect(screen.getAllByRole('alert').map((node) => node.textContent)).toEqual([DENIED]);
});

test('a Deny the Hub refused is taken back: a level the session then refuses is not blamed on the operator', async () => {
  let refused = false;
  hub.levelConfirm = () => { if (refused) return hubLevelConfirm(); refused = true; return refusal(409, 'stale-version'); };
  await cardedLevel();
  await answer('Deny', levelConfirms);
  await answer('Allow once', levelConfirms, 2);
  held.levelNow = outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  await hubEvent();
  expect(await screen.findByText(NOT_TAKEN)).toBeVisible();
  expect(screen.queryByText(DENIED)).toBeNull();
});

test('a Deny the Hub refused, with no other answer, leaves no denial behind', async () => {
  hub.levelConfirm = () => refusal(409, 'stale-version');
  await cardedLevel();
  await answer('Deny', levelConfirms);
  held.levelNow = outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  await hubEvent();
  expect(await screen.findByText(NOT_TAKEN)).toBeVisible();
  expect(screen.queryByText(DENIED)).toBeNull();
});

test('a Deny whose reply was lost is still the operator\'s own once the session reports the refusal', async () => {
  hub.levelConfirm = () => { hubLevelConfirm(); return Promise.reject(new TypeError('Failed to fetch')); };
  await cardedLevel();
  await answer('Deny', levelConfirms);
  held.levelNow = outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  await hubEvent();
  expect(await screen.findByText(DENIED)).toBeVisible();
});

// ---- The held clock of these cases ----

test('on the held clock a wait for a state that never arrives fails with its own error, in real time', async () => {
  fakeClock();
  const now = Date.now();
  await expect(waitFor(() => { throw new Error('never arrives'); }, { timeout: 100 })).rejects.toThrow('never arrives');
  expect(Date.now()).toBe(now);
  // The page's own timers are still held.
  let ran = false;
  setTimeout(() => { ran = true; }, 1);
  await advance(0);
  expect(ran).toBe(false);
  await advance(1);
  expect(ran).toBe(true);
});
