// Flow 550 (review RR-003): the settings panel starts from the reasoning level the next turn sends (the session's
// `reasoning.show`), not from the config's starting level, so a save that leaves it alone changes nothing.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';
import { HubContext, type HubContextValue } from '../src/app/hub-context';
import { Settings } from '../src/features/remote/settings';
import { useController } from '../src/features/remote/shared';
import { sessionFixture } from './remote-fixtures';
import { useDraftStore } from '../src/state/drafts';
import i18n from '../src/i18n';
import type { Control } from '../src/api/remote';

const context: HubContextValue = { projectId: 'p', principal: { id: 'human:test', kind: 'human', role: 'operator' }, scopeKey: 1, location: { projectId: 'p', tab: 'sessions' }, navigate: () => undefined, refresh: async () => undefined };
// A session that starts with `none`, on a model whose own default (`high`) is what its turns send.
const record: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, reasoningEffort: 'none' } };
const shown: Control['CommandOutcome'] = { operationId: 'show', sessionId: 's', commandName: 'reasoning.show', status: 'applied', sessionVersion: 3,
  result: { effort: 'high', configVersion: record.config.configVersion }, confirmationId: null, errorCode: null, confirmation: null, runId: null, turnId: null };
const applied: Control['ConfigReceipt'] = { receiptId: 'receipt', operationId: 'config-op', sessionId: 's', sessionVersion: 4, status: 'applied', configVersion: 2, effectiveFromTurnOrdinal: 2, reason: 'none', confirmation: null };
const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
function Probe() { const control = useController(record); return <><button onClick={control.claim}>claim</button><Settings record={record} control={control} /></>; }
function renderPanel() { render(<QueryClientProvider client={new QueryClient()}><HubContext.Provider value={context}><Probe /></HubContext.Provider></QueryClientProvider>); }

beforeEach(async () => {
  calls.length = 0; useDraftStore.getState().clearAll(); await i18n.changeLanguage('en');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    if (method !== 'GET') calls.push({ path, method, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path.endsWith('/controller/claim')) return Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller });
    if (path.endsWith('/routing')) return Response.json({ version: 1, policyDigest: 'a'.repeat(64), capabilityDigest: 'a'.repeat(64), profileIds: ['default'],
      candidates: [{ candidateId: 'local', providerId: 'local', modelId: 'local', reasoningEfforts: ['none', 'low', 'high'], available: true, reason: 'none', privacyClass: 'local', costClass: 'local' }] });
    if (path.endsWith('/commands')) return Response.json({ catalogueDigest: 'c'.repeat(64), entries: [{ commandName: 'reasoning.show', summary: 'Read', handlerId: 'native.reasoning.show',
      inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] }, resultSchema: { type: 'object' }, mutationClass: 'read', states: ['idle', 'busy', 'paused'],
      busyPolicy: 'read-only', confirmation: 'none', availability: 'available', reason: 'shared-reasoning-operation' }] });
    if (path.endsWith('/commands/invoke') || path.endsWith('/operations/show')) return Response.json(shown);
    if (path.endsWith('/config') || path.endsWith('/operations/config-op')) return Response.json(applied);
    return Response.json({});
  });
});

test('the reasoning selector starts from the level in force, and an untouched save re-sends it', async () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await waitFor(() => expect(screen.getByLabelText('Reasoning effort')).toHaveValue('high'));
  expect(calls.find((call) => call.path.endsWith('/commands/invoke'))?.body).toMatchObject({ commandName: 'reasoning.show', arguments: {}, expectedConfigVersion: record.config.configVersion });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Request configuration change' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Request configuration change' }));
  await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
  expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ reasoningEffort: 'high' });
});

test('picking `none` over the level in force sends `none`, a change the session records as its choice', async () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await waitFor(() => expect(screen.getByLabelText('Reasoning effort')).toHaveValue('high'));
  fireEvent.change(screen.getByLabelText('Reasoning effort'), { target: { value: 'none' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Request configuration change' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Request configuration change' }));
  await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
  expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ reasoningEffort: 'none' });
});

test('until the level in force is read, the panel names none and cannot save', async () => {
  renderPanel();
  expect(screen.getByLabelText('Reasoning effort')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Request configuration change' })).toBeDisabled();
});
