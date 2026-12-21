// Flow 550, review round 7 (root F): the queue panel lets the operator clear every item the Hub lets them clear. The Hub
// removes a queued item, and a suspended one only of kind `config`; it edits only a queued message (session-operations.ts
// `queueMutation`). The request it accepts is not yet a removal: the operation says whether the machine did it.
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
const receipt = (status: Control['SessionOperationReceipt']['status']): Control['SessionOperationReceipt'] =>
  ({ receiptId: 'r', operationId: 'removal', sessionId: 's', kind: 'remove-queue', status, observedSessionVersion: 3, session: sessionFixture, reason: 'none' });
let listed: Item; let operation: () => Response; let client: QueryClient;
const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];

function View() { const control = useController(sessionFixture); return <><button onClick={control.claim}>claim</button><QueueControls record={sessionFixture} control={control} /></>; }
beforeEach(async () => {
  resetClient(); useDraftStore.getState().clearAll(); calls.length = 0; await i18n.changeLanguage('en');
  operation = () => Response.json(receipt('pending'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    if (method !== 'GET') calls.push({ method, path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path.endsWith('/controller/claim')) return Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller });
    if (path.includes('/controller-claims/')) return Response.json({ applied: true });
    if (path.endsWith('/flows')) return Response.json({ flows: [] });
    if (path.endsWith('/queue')) return Response.json({ items: [listed], queueVersion: 7, cursor: 1, hasMore: false } satisfies Control['QueuePage']);
    if (path.endsWith('/operations/removal')) return operation();
    if (method === 'DELETE') return Response.json(receipt('pending'));
    return Response.json({});
  });
});
const removals = () => calls.filter((call) => call.method === 'DELETE');
const remove = () => screen.getByRole('button', { name: 'Remove' });
const hubEvent = () => act(() => client.invalidateQueries());
async function open(kind: Item['kind'], state: Item['state']) {
  listed = item(kind, state);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><HubContext.Provider value={context}><View /></HubContext.Provider></QueryClientProvider>);
  await screen.findByRole('button', { name: 'Remove' });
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

test('a removal a machine of an older release refuses is shown as a failure, and can be asked for again', async () => {
  await open('config', 'suspended');
  await waitFor(() => expect(remove()).toBeEnabled());
  fireEvent.click(remove());
  expect(await screen.findByText('Recorded; waiting for local application')).toBeVisible();
  // The session's slot is taken until the machine answers: a second press would only meet session-busy.
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(remove()).toBeDisabled();
  operation = () => Response.json({ error: { code: 'recovery-required', message: 'refused' } }, { status: 409 });
  await hubEvent();
  expect(await screen.findByRole('alert')).toHaveTextContent('(recovery-required)');
  expect(screen.queryByText('Recorded; waiting for local application')).toBeNull();
  expect(remove()).toBeEnabled();
});

test('a removal the machine applied is reported as applied', async () => {
  await open('config', 'suspended');
  await waitFor(() => expect(remove()).toBeEnabled());
  fireEvent.click(remove());
  expect(await screen.findByText('Recorded; waiting for local application')).toBeVisible();
  operation = () => Response.json(receipt('applied'));
  await hubEvent();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
});
