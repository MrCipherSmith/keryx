// Flow 550, review round 7 (root F): the queue panel lets the operator clear every item the Hub lets them clear. The Hub
// removes a queued item, and a suspended one only of kind `config`; it edits only a queued message (session-operations.ts
// `queueMutation`). The request it accepts is not yet a removal: the operation says whether the machine did it. Until the machine
// answers, the request holds the session's one pending slot, and with it every row of the panel (review round 8).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';
import { resetClient } from '../src/api/client';
import type { Control } from '../src/api/remote';
import { HubContext, type HubContextValue } from '../src/app/hub-context';
import { useController } from '../src/features/remote/shared';
import { QueueControls } from '../src/features/remote/work';
import i18n from '../src/i18n';
import { useDraftStore } from '../src/state/drafts';
import { sessionFixture } from './remote-fixtures';

type Item = Control['QueueItem'];
const context: HubContextValue = { projectId: 'p', principal: { id: 'human:test', kind: 'human', role: 'operator' }, scopeKey: 3, location: { projectId: 'p', tab: 'sessions' }, navigate: () => undefined, refresh: async () => undefined };
const item = (kind: Item['kind'], state: Item['state']): Item =>
  ({ queueItemId: 'q', version: 2, kind, operationId: 'old', state, position: 1, text: kind === 'message' ? 'hello' : null, commandName: null, expectedConfigVersion: 1, replacesOperationId: null });
const receipt = (status: Control['SessionOperationReceipt']['status'], reason: Control['SessionOperationReceipt']['reason'] = 'none'): Control['SessionOperationReceipt'] =>
  ({ receiptId: 'r', operationId: 'removal', sessionId: 's', kind: 'remove-queue', status, observedSessionVersion: 3, session: sessionFixture, reason });
/** The refusals the Hub gives for a removal the machine did not make (events.ts): its own code, or `machine-rejected` for any other. */
type Refusal = 'stale-version' | 'session-busy' | 'machine-rejected';
/**
 * The removal on the Hub. The operation's read and the slot's both come from it: the slot is the removal's until the machine answered,
 * whichever way it did, so the two cannot differ.
 */
let removal: 'none' | 'pending' | 'applied' | 'rejected' | Refusal;
const operation = () => removal === 'pending' || removal === 'applied' ? Response.json(receipt(removal))
  : removal === 'rejected' ? Response.json(receipt('rejected', 'stale-version')) : Response.json({ error: { code: removal, message: 'refused' } }, { status: 409 });
const slot = () => Response.json({ slot: removal === 'pending' ? { operationId: 'removal', kind: 'remove-queue' } : null });
let listed: Item[]; let client: QueryClient;
const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];

function View() { const control = useController(sessionFixture); return <><button onClick={control.claim}>claim</button><QueueControls record={sessionFixture} control={control} /></>; }
beforeEach(async () => {
  resetClient(); useDraftStore.getState().clearAll(); calls.length = 0; await i18n.changeLanguage('en');
  removal = 'none';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    if (method !== 'GET') calls.push({ method, path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path.endsWith('/controller/claim')) return Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller });
    if (path.includes('/controller-claims/')) return Response.json({ applied: true });
    if (path.endsWith('/flows')) return Response.json({ flows: [] });
    if (path.endsWith('/queue')) return Response.json({ items: listed, queueVersion: 7, cursor: listed.length, hasMore: false } satisfies Control['QueuePage']);
    if (path.endsWith('/operations/removal')) return operation();
    if (path.endsWith('/slot')) return slot();
    if (method === 'DELETE' || method === 'PATCH') {
      if (removal === 'pending') return Response.json({ error: { code: 'session-busy', message: 'busy' } }, { status: 409 });
      removal = 'pending'; return Response.json(receipt('pending'));
    }
    return Response.json({});
  });
});
const removals = () => calls.filter((call) => call.method === 'DELETE');
const remove = () => screen.getByRole('button', { name: 'Remove' });
const hubEvent = () => act(() => client.invalidateQueries());
async function open(kind: Item['kind'], state: Item['state'], ...others: Item[]) {
  listed = [item(kind, state), ...others];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><HubContext.Provider value={context}><View /></HubContext.Provider></QueryClientProvider>);
  await screen.findAllByRole('button', { name: 'Remove' });
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  // The claim is in force once it has been sent and its proof read.
  await waitFor(() => expect(calls.some((call) => call.path.endsWith('/controller/claim'))).toBe(true));
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
}

for (const [kind, state] of [['config', 'suspended'], ['config', 'queued'], ['message', 'queued'], ['command', 'queued']] as const) {
  test(`a ${state} ${kind} item can be removed`, async () => {
    await open(kind, state);
    await waitFor(() => expect(remove()).toBeEnabled());
    fireEvent.click(remove());
    await waitFor(() => expect(removals()).toHaveLength(1));
    expect(removals()[0]!.path).toMatch(/\/sessions\/s\/queue\/q$/);
    expect(removals()[0]!.body).toEqual({ expectedSessionVersion: 3, controller: { controllerLeaseId: 'lease', expectedControllerVersion: 1 }, expectedQueueVersion: 7, expectedItemVersion: 2, queueItemId: 'q' });
  });
}

for (const [kind, state] of [['message', 'suspended'], ['command', 'suspended'], ['config', 'applied'], ['config', 'removed'], ['config', 'rejected']] as const) {
  test(`a ${state} ${kind} item, which the Hub would not remove, offers no removal`, async () => {
    await open(kind, state);
    await screen.findByText(/· #1 · old/);
    expect(remove()).toBeDisabled();
    fireEvent.click(remove());
    expect(removals()).toEqual([]);
  });
}

test('a suspended message can be neither edited nor removed, and is offered for reauthorization', async () => {
  await open('message', 'suspended');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(remove()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reauthorize under current controller' })).toBeInTheDocument();
});

const PENDING = 'Recorded; waiting for local application';
for (const [name, outcome, shown] of [
  ['a removal the machine refuses with its recorded cause', 'stale-version', '(stale-version)'],
  ['a removal the machine refuses for a cause the Hub does not name', 'machine-rejected', '(machine-rejected)'],
  ['a removal the machine records as rejected', 'rejected', 'Rejected; no application confirmed'],
] as const) {
  test(`${name} is shown as a failure, and can be asked for again`, async () => {
    await open('config', 'suspended');
    await waitFor(() => expect(remove()).toBeEnabled());
    fireEvent.click(remove());
    expect(await screen.findByText(PENDING)).toBeVisible();
    // The session's slot is taken until the machine answers: a second press would only meet session-busy.
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(remove()).toBeDisabled();
    removal = outcome;
    await hubEvent();
    expect(await screen.findByText((text) => text.includes(shown))).toBeVisible();
    expect(screen.queryByText(PENDING)).toBeNull();
    await waitFor(() => expect(remove()).toBeEnabled());
  });
}

test('one removal holds the other rows too: a second Remove, or a Save, in a row waits until the machine answered the first', async () => {
  await open('config', 'suspended', { ...item('message', 'queued'), queueItemId: 'q2', operationId: 'second', position: 2 });
  const rows = () => screen.getAllByRole('button', { name: 'Remove' });
  const saveText = () => screen.getByRole('button', { name: 'Save' });
  await waitFor(() => { for (const row of rows()) expect(row).toBeEnabled(); });
  expect(saveText()).toBeEnabled();
  fireEvent.click(rows()[0]!);
  await waitFor(() => expect(removals()).toHaveLength(1));
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  expect(rows()[1]).toBeDisabled();
  expect(saveText()).toBeDisabled();
  fireEvent.click(rows()[1]!); fireEvent.click(saveText());
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  expect(calls.filter((call) => call.method !== 'POST')).toHaveLength(1);
  removal = 'applied';
  await hubEvent();
  await waitFor(() => expect(rows()[1]).toBeEnabled());
  fireEvent.click(rows()[1]!);
  await waitFor(() => expect(removals()).toHaveLength(2));
  expect(removals()[1]!.path).toMatch(/\/queue\/q2$/);
});

test('a removal the machine applied is reported as applied', async () => {
  await open('config', 'suspended');
  await waitFor(() => expect(remove()).toBeEnabled());
  fireEvent.click(remove());
  expect(await screen.findByText(PENDING)).toBeVisible();
  removal = 'applied';
  await hubEvent();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
});
