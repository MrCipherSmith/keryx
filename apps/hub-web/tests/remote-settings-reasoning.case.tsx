// Flow 550, review round 3 (owner decision «Командой reasoning»): the settings panel tells the host exactly what the operator did.
// - A configuration change always carries the stored level, so a save that leaves the level alone changes nothing.
// - A level the operator picked travels as the session's `reasoning` command, after the configuration change when both are sent.
// - The level in force is read only when the operator asks (`reasoning.show` takes the session's single pending slot on the Hub),
//   and Save never waits on it.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
/** The record the machine publishes once a configuration change applied: one session version and one config version further. */
const advanced = (from: Control['SessionRecord'], config: Partial<Control['SessionConfig']> = {}): Control['SessionRecord'] =>
  ({ ...from, version: from.version + 1, config: { ...from.config, ...config, configVersion: from.config.configVersion + 1 } });
const empty = { type: 'object', additionalProperties: false, properties: {}, required: [] } as const;
const catalogue = { catalogueDigest: 'c'.repeat(64), entries: [
  { commandName: 'reasoning.show', summary: 'Read', handlerId: 'native.reasoning.show', inputSchema: empty, resultSchema: { type: 'object' }, mutationClass: 'read',
    states: ['idle', 'busy', 'paused'], busyPolicy: 'read-only', confirmation: 'none', availability: 'available', reason: 'shared-reasoning-operation' },
  { commandName: 'reasoning', summary: 'Set', handlerId: 'native.reasoning', inputSchema: { type: 'object', additionalProperties: false, properties: { effort: { type: 'string', maxLength: 16 } }, required: ['effort'] },
    resultSchema: { type: 'string', maxLength: 32768 }, mutationClass: 'session', states: ['idle', 'busy', 'paused'], busyPolicy: 'reject', confirmation: 'none', availability: 'available', reason: 'shared-native-handler' },
] };
const routingAvailability = { version: 1, policyDigest: 'a'.repeat(64), capabilityDigest: 'a'.repeat(64), profileIds: ['default'], candidates: [
  { candidateId: 'local', providerId: 'local', modelId: 'local', reasoningEfforts: ['none', 'low', 'high'], available: true, reason: 'none', privacyClass: 'local', costClass: 'local' },
  { candidateId: 'other', providerId: 'local', modelId: 'other', reasoningEfforts: ['none', 'medium', 'high'], available: true, reason: 'none', privacyClass: 'local', costClass: 'local' },
] };
const outcome = (operationId: string, commandName: string, status: Control['CommandOutcome']['status'], result: Control['CommandOutcome']['result'] = null,
  errorCode: Control['CommandOutcome']['errorCode'] = null): Control['CommandOutcome'] =>
  ({ operationId, sessionId: 's', commandName, status, sessionVersion: 3, result, confirmationId: null, errorCode, confirmation: null, runId: null, turnId: null });
const configReceipt = (status: Control['ConfigReceipt']['status'], configVersion: number | null = null): Control['ConfigReceipt'] =>
  ({ receiptId: 'receipt', operationId: 'config-op', sessionId: 's', sessionVersion: 4, status, configVersion, effectiveFromTurnOrdinal: configVersion === null ? null : 2,
    reason: status === 'rejected' ? 'candidate-unavailable' : 'none', confirmation: null });
type Body = Record<string, unknown>;
const calls: { path: string; method: string; body: Body }[] = [];
/** What the Hub answers. Each test replaces the parts it drives; the GET of an operation answers what the operation holds now. */
let hub: { show: (body: Body) => Response | Promise<Response>; level: (body: Body) => Control['CommandOutcome']; config: Control['ConfigReceipt'] };
let levelNow: Control['CommandOutcome'] | undefined;
const invokes = (name?: string) => calls.filter((call) => call.path.endsWith('/commands/invoke') && (name === undefined || call.body.commandName === name));
const puts = () => calls.filter((call) => call.method === 'PUT');

function Probe({ session }: { session: Control['SessionRecord'] }) { const control = useController(session); return <><button onClick={control.claim}>claim</button><Settings record={session} control={control} /></>; }
let show: (session: Control['SessionRecord']) => void = () => undefined;
let client = new QueryClient();
/** What the Hub's event socket does when an operation moves on: the panel's queries are invalidated and fetched again. */
const hubEvent = () => act(() => client.invalidateQueries());
function renderPanel(session: Control['SessionRecord'] = record) {
  client = new QueryClient();
  const tree = (current: Control['SessionRecord']) => <QueryClientProvider client={client}><HubContext.Provider value={context}><Probe session={current} /></HubContext.Provider></QueryClientProvider>;
  const view = render(tree(session));
  show = (next) => view.rerender(tree(next));
}
const save = () => screen.getByRole('button', { name: 'Request configuration change' });
const selector = () => screen.getByLabelText('Reasoning effort');
/** Claim control and wait for a positive sign that the panel is ready: the candidates are listed and Save is enabled. */
async function claimReady() {
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await screen.findByRole('option', { name: 'high' });
  await waitFor(() => expect(save()).toBeEnabled());
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

beforeEach(async () => {
  calls.length = 0; levelNow = undefined; useDraftStore.getState().clearAll(); await i18n.changeLanguage('en');
  hub = { show: (body) => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: Number(body.expectedConfigVersion) })),
    level: () => outcome('level-op', 'reasoning', 'applied', 'reasoning high'), config: configReceipt('applied', 2) };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    const body = method === 'GET' ? {} : JSON.parse(String(init?.body)) as Body;
    if (method !== 'GET') calls.push({ path, method, body });
    if (path.endsWith('/controller/claim')) return Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller });
    if (path.endsWith('/routing')) return Response.json(routingAvailability);
    if (path.endsWith('/commands')) return Response.json(catalogue);
    if (path.endsWith('/commands/invoke') && body.commandName === 'reasoning.show') return hub.show(body);
    if (path.endsWith('/commands/invoke')) { levelNow = hub.level(body); return Response.json(levelNow); }
    if (path.endsWith('/operations/level-op')) return Response.json(levelNow);
    if (path.endsWith('/operations/show')) return Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 }));
    if (path.endsWith('/config') || path.endsWith('/operations/config-op')) return Response.json(hub.config);
    return Response.json({});
  });
});

test('mounting the panel, claiming control and a config-version bump send no session command', async () => {
  renderPanel();
  await claimReady();
  await settle();
  expect(invokes()).toEqual([]);
  expect(screen.getByText('The level in force is not read yet.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Show level in force' })).toBeEnabled();
  show(advanced(record));
  await settle();
  expect(invokes()).toEqual([]);
  // The panel did see the bump: its next save is pinned to the new config version.
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ expectedConfigVersion: 2, expectedSessionVersion: 4, reasoningEffort: 'none' });
  expect(invokes()).toEqual([]);
});

test('an untouched save sends the stored level and no reasoning command, also when it switches the model', async () => {
  renderPanel();
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'other' } });
  expect(screen.getByText('The level in force is resolved after the model switch.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Show level in force' })).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'other', reasoningEffort: 'none', expectedConfigVersion: 1 });
  await screen.findByText('Applied by the local executor');
  await settle();
  expect(invokes()).toEqual([]);
});

test('a touched level with a model switch: the configuration change keeps the stored level, then the level goes as the reasoning command', async () => {
  hub.config = { ...configReceipt('queued'), sessionVersion: 3 };
  renderPanel();
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'other' } });
  fireEvent.change(selector(), { target: { value: 'medium' } });
  expect(screen.getByText('Sent as a separate reasoning command; the session keeps it as its choice.')).toBeVisible();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'other', reasoningEffort: 'none' });
  // The configuration change is queued on the Hub: the session's slot is taken, so the level waits.
  expect(await screen.findByText('Sent once the configuration change applies.')).toBeVisible();
  expect(save()).toBeDisabled();
  await settle();
  expect(invokes()).toEqual([]);
  // The machine applies it and publishes the new record; only then does the level go, pinned to the new versions.
  hub.config = configReceipt('applied', 2);
  await hubEvent();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  // Applied, but this panel still holds the old record: an invoke pinned to it would be refused as stale, so the level waits.
  await settle();
  expect(invokes()).toEqual([]);
  show(advanced(record, { baselineCandidateId: 'other' }));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ commandName: 'reasoning', arguments: { effort: 'medium' }, expectedConfigVersion: 2, expectedSessionVersion: 4, catalogueDigest: 'c'.repeat(64) });
  expect(await screen.findAllByText('Applied by the local executor')).toHaveLength(2);
  // An applied level ends the edit: the selector follows the session again.
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(invokes('reasoning.show')).toEqual([]);
});

test('a touched level alone goes as the reasoning command, with no configuration change', async () => {
  renderPanel();
  await claimReady();
  fireEvent.change(selector(), { target: { value: 'low' } });
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'low' }, expectedConfigVersion: 1, expectedSessionVersion: 3, busyPolicy: 'reject' });
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(puts()).toEqual([]);
});

test('picking the stored level over a different level in force still sends it as the session\'s choice', async () => {
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Level in force: high.')).toBeVisible();
  fireEvent.change(selector(), { target: { value: 'none' } });
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'none' } });
  expect(puts()).toEqual([]);
});

test('a configuration change that does not apply leaves the level unsent and says so', async () => {
  hub.config = configReceipt('rejected');
  renderPanel();
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'other' } });
  fireEvent.change(selector(), { target: { value: 'medium' } });
  fireEvent.click(save());
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
  expect(screen.getByText('Rejected; no application confirmed')).toBeVisible();
  await settle();
  expect(invokes()).toEqual([]);
  expect(screen.getByLabelText('Reasoning effort')).toHaveValue('medium');
});

test('a configuration change that applies with a refused level names both outcomes', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'rejected', null, 'busy');
  renderPanel();
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'other' } });
  fireEvent.change(selector(), { target: { value: 'high' } });
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  show(advanced(record, { baselineCandidateId: 'other' }));
  expect(await screen.findByText(/The configuration change applied, the level change did not/)).toBeVisible();
  expect(screen.getByText('Applied by the local executor')).toBeVisible();
  expect(screen.getByText('Rejected; no application confirmed')).toBeVisible();
  // The pick survives the refusal until the operator rebases the draft, and a rebase does not carry it across.
  expect(selector()).toHaveValue('high');
  fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
  expect(selector()).toHaveValue('');
});

test('a level change that needs confirmation shows the card and answers it as the commands panel does', async () => {
  const card: Control['CommandConfirmationRequest'] = { confirmationId: 'card', sessionId: 's', operationId: 'level-op', operationDigest: 'a'.repeat(64), policyDigest: 'a'.repeat(64),
    expectedConfigVersion: 1, proposedConfigDigest: 'b'.repeat(64), controller: { controllerLeaseId: 'lease', expectedControllerVersion: 1 }, actorId: 'human:test',
    expiresAt: '2099-01-01T00:00:00Z', summary: 'Raise the metered level', costEffect: 'Metered provider cost', privacyEffect: 'No change' };
  hub.level = () => ({ ...outcome('level-op', 'reasoning', 'confirmation-required'), confirmationId: 'card', confirmation: card });
  renderPanel();
  await claimReady();
  fireEvent.change(selector(), { target: { value: 'high' } });
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(calls.some((call) => call.path.endsWith('/commands/confirm'))).toBe(true));
  expect(calls.find((call) => call.path.endsWith('/commands/confirm'))?.body).toMatchObject({ confirmationId: 'card', decision: 'allow-once' });
});

// Flow 550 («Вынужденная смена»): a session on `other` at `medium`, which `local` does not offer. Switching the baseline to
// `local` keeps `other` in the routing set, so the levels both offer are `none` and `high`.
const onOther: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, baselineCandidateId: 'other', reasoningEffort: 'medium',
  routing: { ...sessionFixture.config.routing, candidateIds: ['other'], fallbackCandidateId: 'other' } } };

test('a level the selected models offer, picked when they do not offer the session level, travels in the configuration change and then as the reasoning command', async () => {
  renderPanel(onOther);
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'local' } });
  fireEvent.change(selector(), { target: { value: 'high' } });
  expect(save()).toBeEnabled();
  expect(screen.queryByText(/do not offer the session level/)).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  // The Hub admits the change only with a level every candidate publishes: the pick, which the host stores without making it a choice.
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'local', reasoningEffort: 'high', expectedConfigVersion: 1, expectedSessionVersion: 3,
    routing: { candidateIds: ['other'], fallbackCandidateId: 'other' } });
  await settle();
  expect(invokes()).toEqual([]);
  // Once the change applied and the panel holds its record, the pick goes as the reasoning command and becomes the session's choice.
  show(advanced(onOther, { baselineCandidateId: 'local', reasoningEffort: 'high' }));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ commandName: 'reasoning', arguments: { effort: 'high' }, expectedConfigVersion: 2, expectedSessionVersion: 4 });
});

test('when the selected models do not offer the session level and nothing is picked, Save is disabled and the hint asks for a level they offer', async () => {
  renderPanel(onOther);
  await claimReady();
  fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'local' } });
  expect(save()).toBeDisabled();
  expect(selector()).toHaveAccessibleDescription('Pick a level the selected models offer.');
  expect(screen.getByText('The selected models do not offer the session level medium. Pick a level they offer to save.')).toBeVisible();
  // The selector offers only the levels every selected model publishes.
  expect(Array.from(selector().querySelectorAll('option'), (option) => option.value)).toEqual(['', 'none', 'high']);
  fireEvent.click(save());
  await settle();
  expect(puts()).toEqual([]);
  expect(invokes()).toEqual([]);
  // Picking an offered level enables Save.
  fireEvent.change(selector(), { target: { value: 'none' } });
  expect(save()).toBeEnabled();
});

for (const status of [409, 500] as const) {
  test(`a read answered ${status} shows the error, Save still works, and "Read again" recovers (RR-102)`, async () => {
    hub.show = () => Response.json({ error: { code: status === 409 ? 'session-busy' : 'internal', message: 'refused' } }, { status });
    renderPanel();
    await claimReady();
    fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
    expect(await screen.findByText('The level in force could not be read.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled();
    // Save does not wait on the read: a baseline-only change goes with the stored level.
    fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value: 'other' } });
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'other', reasoningEffort: 'none' });
    show(advanced(record, { baselineCandidateId: 'other' }));
    hub.show = (body) => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'medium', configVersion: Number(body.expectedConfigVersion) }));
    fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Read again' }));
    expect(await screen.findByText('Level in force: medium.')).toBeVisible();
    expect(invokes('reasoning.show')).toHaveLength(2);
    expect(invokes('reasoning.show')[1]!.body).toMatchObject({ expectedConfigVersion: 2 });
  });
}

test('a read refused by the session is a failure with its code, not a level', async () => {
  hub.show = () => Response.json(outcome('show', 'reasoning.show', 'rejected', null, 'busy'));
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('The session refused the read (busy).')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled();
});

test('while the read is on its way the panel says so, and Save stays enabled', async () => {
  let answer: (response: Response) => void = () => undefined;
  hub.show = () => new Promise<Response>((resolve) => { answer = resolve; });
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Reading the level in force…')).toBeVisible();
  expect(invokes('reasoning.show')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Show level in force' })).toBeDisabled();
  expect(save()).toBeEnabled();
  answer(Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 })));
  expect(await screen.findByText('Level in force: high.')).toBeVisible();
});

test('a read answered for an older config version is not shown as the level in force', async () => {
  const later = advanced(record);
  hub.show = () => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: later.config.configVersion - 1 }));
  renderPanel(later);
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('The level read earlier belongs to an older configuration.')).toBeVisible();
  expect(screen.queryByText('Level in force: high.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled();
});

test('without control the panel says a read needs control and offers no read', async () => {
  renderPanel();
  await screen.findByRole('option', { name: 'high' });
  expect(await screen.findByText('Take control of the session to read the level in force.')).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Show level in force' })).toBeDisabled();
});

test('the copy has a short option and the sentence in the hint, in both languages', async () => {
  renderPanel();
  await claimReady();
  expect(screen.getByRole('option', { name: 'Keep current' })).toBeInTheDocument();
  expect(selector()).toHaveAccessibleDescription('The level in force is not read yet.');
  await act(() => i18n.changeLanguage('ru'));
  expect(screen.getByRole('option', { name: 'Не менять' })).toBeInTheDocument();
  expect(screen.getByLabelText('Уровень рассуждений')).toHaveAccessibleDescription('Действующий уровень ещё не прочитан.');
});
