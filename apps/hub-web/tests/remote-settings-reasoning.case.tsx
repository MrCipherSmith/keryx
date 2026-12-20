// Flow 550, review rounds 3 and 4 (owner decisions «Командой reasoning», «Вынужденная смена», «Отклонять»): the settings
// panel tells the host exactly what the operator did.
// - A configuration change carries the stored level, so a save that leaves the level alone changes nothing; it never
//   carries another level unless the changed models do not offer the stored one.
// - A level the operator touched always travels as the session's `reasoning` command, after the configuration change
//   when both are sent, and the selector offers only levels the host admits for the draft configuration.
// - Every way the configuration change can stop short of applying ends the wait for the level with a named outcome.
// - The level in force is read only when the operator asks (`reasoning.show` takes the session's single pending slot on
//   the Hub), and Save waits while that read holds the slot.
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
const advanced = (from: Control['SessionRecord'], config: Partial<Control['SessionConfig']> = {}, rest: Partial<Control['SessionRecord']> = {}): Control['SessionRecord'] =>
  ({ ...from, ...rest, version: from.version + 1, config: { ...from.config, ...config, configVersion: from.config.configVersion + 1 } });
const empty = { type: 'object', additionalProperties: false, properties: {}, required: [] } as const;
const catalogueWith = (digest: string) => ({ catalogueDigest: digest, entries: [
  { commandName: 'reasoning.show', summary: 'Read', handlerId: 'native.reasoning.show', inputSchema: empty, resultSchema: { type: 'object' }, mutationClass: 'read',
    states: ['idle', 'busy', 'paused'], busyPolicy: 'read-only', confirmation: 'none', availability: 'available', reason: 'shared-reasoning-operation' },
  { commandName: 'reasoning', summary: 'Set', handlerId: 'native.reasoning', inputSchema: { type: 'object', additionalProperties: false, properties: { effort: { type: 'string', maxLength: 16 } }, required: ['effort'] },
    resultSchema: { type: 'string', maxLength: 32768 }, mutationClass: 'session', states: ['idle', 'busy', 'paused'], busyPolicy: 'reject', confirmation: 'none', availability: 'available', reason: 'shared-native-handler' },
] });
type Candidate = Control['RoutingAvailability']['candidates'][number];
const candidate = (candidateId: string, reasoningEfforts: Candidate['reasoningEfforts']): Candidate =>
  ({ candidateId, providerId: 'local', modelId: candidateId, reasoningEfforts, available: true, reason: 'none', privacyClass: 'local', costClass: 'local' });
const availability = (candidates: Candidate[]): Control['RoutingAvailability'] => ({ version: 1, policyDigest: 'a'.repeat(64), capabilityDigest: 'a'.repeat(64), profileIds: ['default'], candidates });
const routingAvailability = availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high'])]);
const outcome = (operationId: string, commandName: string, status: Control['CommandOutcome']['status'], result: Control['CommandOutcome']['result'] = null,
  errorCode: Control['CommandOutcome']['errorCode'] = null): Control['CommandOutcome'] =>
  ({ operationId, sessionId: 's', commandName, status, sessionVersion: 3, result, confirmationId: null, errorCode, confirmation: null, runId: null, turnId: null });
const configReceipt = (status: Control['ConfigReceipt']['status'], configVersion: number | null = null): Control['ConfigReceipt'] =>
  ({ receiptId: 'receipt', operationId: 'config-op', sessionId: 's', sessionVersion: 4, status, configVersion, effectiveFromTurnOrdinal: configVersion === null ? null : 2,
    reason: status === 'rejected' ? 'candidate-unavailable' : 'none', confirmation: null });
const inAMinute = () => new Date(Date.now() + 60_000).toISOString();
const configCard = (expiresAt: string): Control['CommandConfirmationRequest'] => ({ confirmationId: 'cfg-card', sessionId: 's', operationId: 'config-op', operationDigest: 'a'.repeat(64),
  policyDigest: 'a'.repeat(64), expectedConfigVersion: 1, proposedConfigDigest: 'b'.repeat(64), controller: { controllerLeaseId: 'lease', expectedControllerVersion: 1 }, actorId: 'human:test',
  expiresAt, summary: 'Change the session model', costEffect: 'none', privacyEffect: 'none' });
type Body = Record<string, unknown>;
const calls: { path: string; method: string; body: Body }[] = [];
const gets: string[] = [];
/**
 * The configuration operation as the producer moves it. The Hub answers the PUT `queued`. The host answers a baseline or
 * routing switch `confirmation-required` until the card is allowed (host.ts `switchesModelOrRouting`), and any other change
 * `applied`. An allowed card goes back to `queued` (Hub config.ts) and applies only when the machine applies it.
 */
type ConfigOperation = { request: Body; state: 'queued' | 'card' | 'applied' | 'rejected'; expiresAt: string };
let configOp: ConfigOperation | undefined;
let current: Control['SessionRecord'] = record;
const switches = (request: Body) => request.baselineCandidateId !== current.config.baselineCandidateId || JSON.stringify(request.routing) !== JSON.stringify(current.config.routing);
const receiptOf = (operation: ConfigOperation): Control['ConfigReceipt'] => operation.state === 'card'
  ? { ...configReceipt('confirmation-required'), reason: 'confirmation-required', confirmation: configCard(operation.expiresAt) }
  : operation.state === 'applied' ? configReceipt('applied', Number(operation.request.expectedConfigVersion) + 1) : configReceipt(operation.state);
/** What the Hub answers. Each test replaces the parts it drives; the GET of an operation answers what the operation holds now. */
let hub: {
  show: (body: Body) => Response | Promise<Response>; showOperation: () => Response; level: (body: Body) => Control['CommandOutcome'];
  machine: (request: Body) => ConfigOperation['state']; cardExpiresAt: () => string; put: (body: Body) => Response; operation: (operation: ConfigOperation) => Response;
  confirm: (body: Body) => Response; catalogue: () => Response | Promise<Response>; routing: () => Control['RoutingAvailability'];
};
let levelNow: Control['CommandOutcome'] | undefined;
const invokes = (name?: string) => calls.filter((call) => call.path.endsWith('/commands/invoke') && (name === undefined || call.body.commandName === name));
const puts = () => calls.filter((call) => call.method === 'PUT');
const confirms = () => calls.filter((call) => call.path.endsWith('/config/confirm'));

function Probe({ session }: { session: Control['SessionRecord'] }) { const control = useController(session); return <><button onClick={control.claim}>claim</button><Settings record={session} control={control} /></>; }
let show: (session: Control['SessionRecord']) => void = () => undefined;
let client = new QueryClient();
/** What the Hub's event socket does when an operation moves on: the panel's queries are invalidated and fetched again. */
const hubEvent = () => act(() => client.invalidateQueries());
/** The machine applies the allowed configuration change; the Hub's event socket tells the panel. */
const machineApplies = async () => { configOp!.state = 'applied'; await hubEvent(); };
function renderPanel(session: Control['SessionRecord'] = record) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  current = session;
  const tree = (next: Control['SessionRecord']) => <QueryClientProvider client={client}><HubContext.Provider value={context}><Probe session={next} /></HubContext.Provider></QueryClientProvider>;
  const view = render(tree(session));
  show = (next) => { current = next; view.rerender(tree(next)); };
}
const save = () => screen.getByRole('button', { name: 'Request configuration change' });
const selector = () => screen.getByLabelText('Reasoning effort');
const options = () => Array.from(selector().querySelectorAll('option'), (option) => option.value);
const baseline = (value: string) => fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value } });
const pickLevel = (value: string) => fireEvent.change(selector(), { target: { value } });
/** Claim control and wait for a positive sign that the panel is ready: the candidates are listed and Save is enabled. */
async function claimReady() {
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await screen.findByRole('option', { name: 'high' });
  await waitFor(() => expect(save()).toBeEnabled());
}
/**
 * Nothing is left in flight: no query is fetching and no request is being sent. The second wait catches an effect that a
 * settled query triggered: a mutation counts as in flight from the moment it is started.
 */
async function idle() {
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
}
/** A save that switches the model and carries a picked level. `waits`: the level is seen waiting on the configuration change. */
async function chainedSave({ waits = true }: { waits?: boolean } = {}) {
  baseline('other');
  pickLevel('high');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  if (waits) expect(await screen.findByText('Sent once the configuration change applies.')).toBeVisible();
}

beforeEach(async () => {
  calls.length = 0; gets.length = 0; levelNow = undefined; configOp = undefined; useDraftStore.getState().clearAll(); await i18n.changeLanguage('en');
  hub = { show: (body) => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: Number(body.expectedConfigVersion) })),
    showOperation: () => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 })),
    level: () => outcome('level-op', 'reasoning', 'applied', 'reasoning high'),
    machine: (request) => switches(request) ? 'card' : 'applied', cardExpiresAt: inAMinute,
    put: () => Response.json(configReceipt('queued')), operation: (operation) => Response.json(receiptOf(operation)),
    confirm: (body) => { configOp!.state = body.decision === 'deny' ? 'rejected' : 'queued'; return Response.json(configReceipt('queued')); },
    catalogue: () => Response.json(catalogueWith('c'.repeat(64))), routing: () => routingAvailability };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    const body = method === 'GET' ? {} : JSON.parse(String(init?.body)) as Body;
    if (method === 'GET') gets.push(path); else calls.push({ path, method, body });
    if (path.endsWith('/controller/claim')) return Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller });
    if (path.endsWith('/routing')) return Response.json(hub.routing());
    if (path.endsWith('/commands')) return hub.catalogue();
    if (path.endsWith('/commands/invoke') && body.commandName === 'reasoning.show') return hub.show(body);
    if (path.endsWith('/commands/invoke')) { levelNow = hub.level(body); return Response.json(levelNow); }
    if (path.endsWith('/operations/level-op')) return Response.json(levelNow);
    if (path.endsWith('/operations/show')) return hub.showOperation();
    if (path.endsWith('/config/confirm')) return hub.confirm(body);
    if (path.endsWith('/config') && method === 'PUT') { configOp = { request: body, state: hub.machine(body), expiresAt: hub.cardExpiresAt() }; return hub.put(body); }
    if (path.endsWith('/operations/config-op')) return hub.operation(configOp!);
    return Response.json({});
  });
});

test('mounting the panel, claiming control and a config-version bump send no session command', async () => {
  renderPanel();
  await claimReady();
  await idle();
  expect(invokes()).toEqual([]);
  expect(screen.getByText('The level in force is not read yet.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Show level in force' })).toBeEnabled();
  show(advanced(record));
  await idle();
  expect(invokes()).toEqual([]);
  // The panel did see the bump: its next save is pinned to the new config version, and an untouched save with nothing
  // else changed carries the stored level, which the host keeps as it is.
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ expectedConfigVersion: 2, expectedSessionVersion: 4, reasoningEffort: 'none', baselineCandidateId: 'local', routing: record.config.routing });
  await idle();
  expect(invokes()).toEqual([]);
});

test('an untouched save sends the stored level and no reasoning command, also when it switches the model', async () => {
  renderPanel();
  await claimReady();
  baseline('other');
  expect(screen.getByText('The level in force is resolved after the model switch.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Show level in force' })).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'other', reasoningEffort: 'none', expectedConfigVersion: 1 });
  expect(await screen.findByText('Change the session model')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await machineApplies();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  await idle();
  expect(invokes()).toEqual([]);
});

test('a touched level with a model switch waits through the configuration card, then goes as the reasoning command', async () => {
  renderPanel();
  await claimReady();
  baseline('other');
  pickLevel('high');
  expect(screen.getByText('Sent as a separate reasoning command; the session keeps it as its choice. A session running a turn refuses it.')).toBeVisible();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'other', reasoningEffort: 'none' });
  // The Hub queued the change and the machine asks for the card: the session's slot is taken, so the level waits.
  expect(await screen.findByText('Sent once the configuration change applies.')).toBeVisible();
  expect(await screen.findByText('Change the session model')).toBeVisible();
  expect(save()).toBeDisabled();
  await idle();
  expect(invokes()).toEqual([]);
  // Allowed, the operation goes back to queued until the machine applies it.
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  expect(confirms()[0]!.body).toMatchObject({ confirmationId: 'cfg-card', decision: 'allow-once' });
  await idle();
  expect(screen.getByText('Sent once the configuration change applies.')).toBeVisible();
  expect(invokes()).toEqual([]);
  await machineApplies();
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  // Applied, but this panel still holds the old record: an invoke pinned to it would be refused as stale, so the level waits.
  await idle();
  expect(invokes()).toEqual([]);
  show(advanced(record, { baselineCandidateId: 'other' }));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ commandName: 'reasoning', arguments: { effort: 'high' }, expectedConfigVersion: 2, expectedSessionVersion: 4,
    catalogueDigest: 'c'.repeat(64), busyPolicy: 'reject' });
  expect(await screen.findAllByText('Applied by the local executor')).toHaveLength(2);
  // An applied level ends the edit: the selector follows the session again.
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(invokes('reasoning.show')).toEqual([]);
});

test('a denied configuration card leaves the level unsent, says so, and frees Save', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await hubEvent();
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
  await idle();
  expect(invokes()).toEqual([]);
  expect(save()).toBeEnabled();
});

test('a configuration card that expires unanswered ends the wait, names it, and frees Save and the read', async () => {
  hub.cardExpiresAt = () => new Date(Date.now() + 300).toISOString();
  renderPanel();
  await claimReady();
  await chainedSave();
  expect(await screen.findByText('Change the session model')).toBeVisible();
  expect(await screen.findByText('Not sent: the configuration change was not confirmed before its card expired.', {}, { timeout: 3000 })).toBeVisible();
  expect(screen.queryByText('Sent once the configuration change applies.')).toBeNull();
  expect(save()).toBeEnabled();
  // Back to the session's own model and level, the read is offered again.
  baseline('local');
  pickLevel('');
  expect(screen.getByRole('button', { name: 'Show level in force' })).toBeEnabled();
  await idle();
  expect(invokes()).toEqual([]);
});

test('a card answer the Hub refuses (409 approval-expired) ends the wait and frees Save', async () => {
  hub.confirm = () => Response.json({ error: { code: 'approval-expired', message: 'Native confirmation deadline expired' } }, { status: 409 });
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  expect(await screen.findByText('Not sent: the Hub refused the answer to the configuration card.')).toBeVisible();
  expect(save()).toBeEnabled();
  await idle();
  expect(invokes()).toEqual([]);
});

test('another configuration change applying first ends the wait, and "Use current versions" clears the step', async () => {
  // Queued at idle on a busy session: the operation stays queued, and the host suspends it once another change applies.
  hub.machine = () => 'queued';
  renderPanel();
  await claimReady();
  await chainedSave();
  show(advanced(record));
  expect(await screen.findByText('Not sent: another configuration change applied first, so this one will not apply.')).toBeVisible();
  await idle();
  expect(invokes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Use current versions' }));
  expect(screen.queryByText('Reasoning level high')).toBeNull();
  expect(screen.queryByText(/^Not sent/)).toBeNull();
  expect(save()).toBeEnabled();
});

test('the save\'s own change, whose record arrives before its receipt, is not taken for another one', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await idle();
  // The machine applies it, and the new record reaches the panel before any event about the operation.
  configOp!.state = 'applied';
  show(advanced(record, { baselineCandidateId: 'other' }));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'high' }, expectedConfigVersion: 2, expectedSessionVersion: 4 });
  expect(screen.queryByText(/^Not sent/)).toBeNull();
});

test('control lost by the time the change applies: the level is not marked sent, and the panel says why', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await machineApplies();
  // The applied record shows another controller: this panel can no longer send anything.
  show(advanced(record, { baselineCandidateId: 'other' }, { controller: { ...sessionFixture.controller!, controllerLeaseId: 'someone-else', version: 2 } }));
  expect(await screen.findByText('Not sent: this panel lost control of the session.')).toBeVisible();
  expect(screen.queryByText('Sent once the configuration change applies.')).toBeNull();
  await idle();
  expect(invokes()).toEqual([]);
});

test('a failed read of the configuration operation ends the wait, names it, and frees Save', async () => {
  hub.operation = () => Response.json({ error: { code: 'internal', message: 'lookup failed' } }, { status: 500 });
  renderPanel();
  await claimReady();
  await chainedSave({ waits: false });
  expect(await screen.findByText('Not sent: the state of the configuration change could not be read.')).toBeVisible();
  expect(save()).toBeEnabled();
  await idle();
  expect(invokes()).toEqual([]);
});

test('a configuration change the Hub refuses outright (409) leaves the level unsent and frees Save', async () => {
  hub.put = () => Response.json({ error: { code: 'session-busy', message: 'busy' } }, { status: 409 });
  renderPanel();
  await claimReady();
  baseline('other');
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
  await idle();
  expect(invokes()).toEqual([]);
  expect(save()).toBeEnabled();
});

test('the level follows with the catalogue the session publishes after the switch, not the one before it', async () => {
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await idle();
  // The switch changes the catalogue; its new answer is still on its way when the applied record arrives.
  let answer: (response: Response) => void = () => undefined;
  hub.catalogue = () => new Promise<Response>((resolve) => { answer = resolve; });
  configOp!.state = 'applied';
  act(() => { void client.invalidateQueries(); });
  show(advanced(record, { baselineCandidateId: 'other' }));
  expect(await screen.findByText('Applied by the local executor')).toBeVisible();
  await act(async () => { answer(Response.json(catalogueWith('d'.repeat(64)))); });
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'high' }, catalogueDigest: 'd'.repeat(64) });
});

test('a touched level alone goes as the reasoning command, with no configuration change', async () => {
  renderPanel();
  await claimReady();
  pickLevel('low');
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'low' }, expectedConfigVersion: 1, expectedSessionVersion: 3, busyPolicy: 'reject' });
  await waitFor(() => expect(selector()).toHaveValue(''));
  expect(puts()).toEqual([]);
});

test('the level goes with the reasoning command\'s own busy policy, never the draft\'s "Apply at idle", and a refusal says why', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'rejected', null, 'forbidden');
  renderPanel();
  await claimReady();
  fireEvent.change(screen.getByLabelText('When busy'), { target: { value: 'queue-at-idle' } });
  pickLevel('low');
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'low' }, busyPolicy: 'reject' });
  expect(await screen.findByText('The session did not take the level. A session running a turn refuses it; request it again once the session is idle.')).toBeVisible();
  expect(puts()).toEqual([]);
});

test('picking the stored level over a different level in force still sends it as the session\'s choice', async () => {
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Level in force: high.')).toBeVisible();
  pickLevel('none');
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'none' } });
  expect(puts()).toEqual([]);
});

test('picking the stored level that the read shows in force still sends it: the read cannot tell whether the session chose it', async () => {
  hub.show = (body) => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'none', configVersion: Number(body.expectedConfigVersion) }));
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Level in force: none.')).toBeVisible();
  pickLevel('none');
  expect(selector()).toHaveAccessibleDescription('Sent as a separate reasoning command; the session keeps it as its choice. A session running a turn refuses it.');
  fireEvent.click(save());
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ arguments: { effort: 'none' } });
  await idle();
  expect(puts()).toEqual([]);
});

test('a configuration change that does not apply leaves the level unsent and says so', async () => {
  hub.machine = () => 'rejected';
  renderPanel();
  await claimReady();
  await chainedSave({ waits: false });
  expect(await screen.findByText('Not sent: the configuration change did not apply.')).toBeVisible();
  expect(screen.getByText('Rejected; no application confirmed')).toBeVisible();
  await idle();
  expect(invokes()).toEqual([]);
  expect(selector()).toHaveValue('high');
});

test('a configuration change that applies with a refused level names both outcomes', async () => {
  hub.level = () => outcome('level-op', 'reasoning', 'rejected', null, 'busy');
  renderPanel();
  await claimReady();
  await chainedSave();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await machineApplies();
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
  pickLevel('high');
  fireEvent.click(save());
  expect(await screen.findByText('Raise the metered level')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(calls.some((call) => call.path.endsWith('/commands/confirm'))).toBe(true));
  expect(calls.find((call) => call.path.endsWith('/commands/confirm'))?.body).toMatchObject({ confirmationId: 'card', decision: 'allow-once' });
});

test('a finished level operation is not read again on later Hub events', async () => {
  renderPanel();
  await claimReady();
  pickLevel('low');
  fireEvent.click(save());
  await waitFor(() => expect(selector()).toHaveValue(''));
  await idle();
  const reads = gets.filter((path) => path.endsWith('/operations/level-op')).length;
  await hubEvent();
  await hubEvent();
  await idle();
  expect(gets.filter((path) => path.endsWith('/operations/level-op'))).toHaveLength(reads);
});

// Review r4 (architecture F-001): the host lowers the `reasoning` command to a configuration change over the session's
// baseline and routing and admits it only when routing.validate passes: the baseline and every routing candidate publish it.
test('the selector offers only levels every routing candidate publishes, and sends only those', async () => {
  const routed: Control['SessionRecord'] = { ...record, config: { ...record.config, routing: { ...record.config.routing, enabled: true, candidateIds: ['local', 'other'], fallbackCandidateId: 'local' } } };
  renderPanel(routed);
  await claimReady();
  // `low` is published by the baseline `local`, not by the routing candidate `other`.
  expect(options()).toEqual(['', 'none', 'high']);
  pickLevel('low');
  expect(selector()).toHaveValue('');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  await idle();
  expect(invokes()).toEqual([]);
});

test('a draft baseline is offered only the levels its routing candidates also publish, whether or not routing is enabled', async () => {
  renderPanel();
  await claimReady();
  // `other` publishes `medium`; the routing candidate `local` does not.
  baseline('other');
  expect(options()).toEqual(['', 'none', 'high']);
});

test('an unknown routing candidate offers nothing, as on the host', async () => {
  renderPanel({ ...record, config: { ...record.config, routing: { ...record.config.routing, candidateIds: ['local', 'gone'] } } });
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await waitFor(() => expect(save()).toBeEnabled());
  expect(options()).toEqual(['']);
});

test('a pick the draft no longer admits is shown as unavailable, blocks Save and is never sent', async () => {
  renderPanel();
  await claimReady();
  pickLevel('low');
  // `other` does not publish `low`: the selector keeps showing the pick, marked, instead of "Keep current".
  baseline('other');
  expect(selector()).toHaveValue('low');
  expect(screen.getByRole('option', { name: 'low · not accepted' })).toBeDisabled();
  expect(screen.queryByText('Sent as a separate reasoning command; the session keeps it as its choice. A session running a turn refuses it.')).toBeNull();
  expect(screen.getByText('The selected models do not all accept the level low, so it cannot be sent. Pick another level, or Keep current, to save.')).toBeVisible();
  expect(save()).toBeDisabled();
  fireEvent.click(save());
  await idle();
  expect(puts()).toEqual([]);
  expect(invokes()).toEqual([]);
  // Back to "Keep current", the switch can be saved without a level.
  pickLevel('');
  expect(save()).toBeEnabled();
});

// Flow 550 («Вынужденная смена»): a session on `other` at `medium`, which `local` does not offer. Switching the baseline to
// `local` keeps `other` in the routing set, so the levels both offer are `none` and `high`.
const onOther: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, baselineCandidateId: 'other', reasoningEffort: 'medium',
  routing: { ...sessionFixture.config.routing, candidateIds: ['other'], fallbackCandidateId: 'other' } } };

test('a level the selected models offer, picked when they do not offer the session level, travels in the configuration change and then as the reasoning command', async () => {
  renderPanel(onOther);
  await claimReady();
  baseline('local');
  pickLevel('high');
  expect(save()).toBeEnabled();
  expect(screen.queryByText(/do not offer the session level/)).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  // The Hub admits the change only with a level every candidate publishes: the pick, which the host stores without making it a choice.
  expect(puts()[0]!.body).toMatchObject({ baselineCandidateId: 'local', reasoningEffort: 'high', expectedConfigVersion: 1, expectedSessionVersion: 3,
    routing: { candidateIds: ['other'], fallbackCandidateId: 'other' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(confirms()).toHaveLength(1));
  await machineApplies();
  await idle();
  expect(invokes()).toEqual([]);
  // Once the change applied and the panel holds its record, the pick goes as the reasoning command and becomes the session's choice.
  show(advanced(onOther, { baselineCandidateId: 'local', reasoningEffort: 'high' }));
  await waitFor(() => expect(invokes('reasoning')).toHaveLength(1));
  expect(invokes('reasoning')[0]!.body).toMatchObject({ commandName: 'reasoning', arguments: { effort: 'high' }, expectedConfigVersion: 2, expectedSessionVersion: 4 });
});

test('when the selected models do not offer the session level and nothing is picked, Save is disabled and the hint asks for a level they offer', async () => {
  renderPanel(onOther);
  await claimReady();
  baseline('local');
  expect(save()).toBeDisabled();
  expect(selector()).toHaveAccessibleDescription('Pick a level the selected models offer.');
  expect(screen.getByText('The selected models do not offer the session level medium. Pick a level they offer to save.')).toBeVisible();
  // The selector offers only the levels every selected model publishes, and its empty option asks for one.
  expect(options()).toEqual(['', 'none', 'high']);
  expect(screen.getByRole('option', { name: 'Choose a level' })).toBeInTheDocument();
  fireEvent.click(save());
  await idle();
  expect(puts()).toEqual([]);
  expect(invokes()).toEqual([]);
  // Picking an offered level enables Save.
  pickLevel('none');
  expect(save()).toBeEnabled();
});

test('when the selected models share no level, the panel says the models must change', async () => {
  hub.routing = () => availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high']), candidate('solo', ['xhigh'])]);
  renderPanel(onOther);
  await claimReady();
  baseline('solo');
  expect(options()).toEqual(['']);
  expect(save()).toBeDisabled();
  expect(screen.getByText('The selected models share no reasoning level. Change the baseline model or the routing candidates to save.')).toBeVisible();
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
    baseline('other');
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

test('a read answered with a result that is not a level is a failure, not a level', async () => {
  hub.show = () => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'loud', configVersion: 1 }));
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('The session refused the read (invalid-result).')).toBeVisible();
  expect(screen.getByText('The level in force could not be read.')).toBeVisible();
});

test('a queued read whose operation cannot be followed is a failure, and "Read again" is offered', async () => {
  hub.show = () => Response.json(outcome('show', 'reasoning.show', 'queued'));
  hub.showOperation = () => Response.json({ error: { code: 'internal', message: 'lookup failed' } }, { status: 500 });
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('The level in force could not be read.')).toBeVisible();
  expect(screen.getByText(/\(internal\)$/)).toBeVisible();
  expect(screen.queryByText(/refused the read/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Read again' })).toBeEnabled();
  expect(save()).toBeEnabled();
});

test('while the read is on its way the panel says so politely, and Save waits for it', async () => {
  let answer: (response: Response) => void = () => undefined;
  hub.show = () => new Promise<Response>((resolve) => { answer = resolve; });
  renderPanel();
  await claimReady();
  fireEvent.click(screen.getByRole('button', { name: 'Show level in force' }));
  expect(await screen.findByText('Reading the level in force…')).toBeVisible();
  // The hint is a polite live region, so the progress and the result are announced.
  expect(screen.getByText('Reading the level in force…')).toHaveAttribute('aria-live', 'polite');
  expect(invokes('reasoning.show')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Show level in force' })).toBeDisabled();
  // The read holds the session's single pending slot on the Hub: a save now would be refused as session-busy.
  expect(save()).toBeDisabled();
  answer(Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: 1 })));
  expect(await screen.findByText('Level in force: high.')).toBeVisible();
  expect(save()).toBeEnabled();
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
