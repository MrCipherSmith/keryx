// The remote panels under a mock Hub that moves operations, and the session's one pending slot with them, as the real Hub and host do
// (flow 550, review rounds 3 to 8).
import { act, configure, fireEvent, getConfig, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { expect, vi } from 'vitest';
import { HubContext, type HubContextValue } from '../src/app/hub-context';
import { Settings } from '../src/features/remote/settings';
import { useController, type Controller } from '../src/features/remote/shared';
import { sessionFixture } from './remote-fixtures';
import { useDraftStore } from '../src/state/drafts';
import i18n from '../src/i18n';
import type { Control } from '../src/api/remote';

const context: HubContextValue = { projectId: 'p', principal: { id: 'human:test', kind: 'human', role: 'operator' }, scopeKey: 1, location: { projectId: 'p', tab: 'sessions' }, navigate: () => undefined, refresh: async () => undefined };
// A session that starts with `none`, on a model whose own default (`high`) is what its turns send.
export const record: Control['SessionRecord'] = { ...sessionFixture, config: { ...sessionFixture.config, reasoningEffort: 'none' } };
/** The record the machine publishes once a configuration change applied: one session version and one config version further. */
export const advanced = (from: Control['SessionRecord'], config: Partial<Control['SessionConfig']> = {}, rest: Partial<Control['SessionRecord']> = {}): Control['SessionRecord'] =>
  ({ ...from, ...rest, version: from.version + 1, config: { ...from.config, ...config, configVersion: from.config.configVersion + 1 } });
/** The same session one session version further, with the controller lease changed as given: what a renewal or a release publishes. */
export const withController = (from: Control['SessionRecord'], controller: Partial<NonNullable<Control['SessionRecord']['controller']>>): Control['SessionRecord'] =>
  ({ ...from, version: from.version + 1, controller: { ...sessionFixture.controller!, ...controller } });
const empty = { type: 'object', additionalProperties: false, properties: {}, required: [] } as const;
/** The session's catalogue. `reasoning: false`: the session publishes no `reasoning` command. */
export const catalogueWith = (digest: string, { reasoning = true }: { reasoning?: boolean } = {}) => ({ catalogueDigest: digest, entries: [
  { commandName: 'reasoning.show', summary: 'Read', handlerId: 'native.reasoning.show', inputSchema: empty, resultSchema: { type: 'object' }, mutationClass: 'read',
    states: ['idle', 'busy', 'paused'], busyPolicy: 'read-only', confirmation: 'none', availability: 'available', reason: 'shared-reasoning-operation' },
  ...(reasoning ? [{ commandName: 'reasoning', summary: 'Set', handlerId: 'native.reasoning', inputSchema: { type: 'object', additionalProperties: false, properties: { effort: { type: 'string', maxLength: 16 } }, required: ['effort'] },
    resultSchema: { type: 'string', maxLength: 32768 }, mutationClass: 'session', states: ['idle', 'busy', 'paused'], busyPolicy: 'reject', confirmation: 'none', availability: 'available', reason: 'shared-native-handler' }] : []),
] });
type Candidate = Control['RoutingAvailability']['candidates'][number];
export const candidate = (candidateId: string, reasoningEfforts: Candidate['reasoningEfforts'], extra: Partial<Candidate> = {}): Candidate =>
  ({ candidateId, providerId: 'local', modelId: candidateId, reasoningEfforts, available: true, reason: 'none', privacyClass: 'local', costClass: 'local', ...extra });
export const availability = (candidates: Candidate[], extra: Partial<Control['RoutingAvailability']> = {}): Control['RoutingAvailability'] =>
  ({ version: 1, policyDigest: 'a'.repeat(64), capabilityDigest: 'a'.repeat(64), profileIds: ['default'], candidates, ...extra });
export const routingAvailability = availability([candidate('local', ['none', 'low', 'high']), candidate('other', ['none', 'medium', 'high'])]);
export const outcome = (operationId: string, commandName: string, status: Control['CommandOutcome']['status'], result: Control['CommandOutcome']['result'] = null,
  errorCode: Control['CommandOutcome']['errorCode'] = null): Control['CommandOutcome'] =>
  ({ operationId, sessionId: 's', commandName, status, sessionVersion: 3, result, confirmationId: null, errorCode, confirmation: null, runId: null, turnId: null });
export const configReceipt = (status: Control['ConfigReceipt']['status'], configVersion: number | null = null): Control['ConfigReceipt'] =>
  ({ receiptId: 'receipt', operationId: 'config-op', sessionId: 's', sessionVersion: 4, status, configVersion, effectiveFromTurnOrdinal: configVersion === null ? null : 2,
    reason: status === 'rejected' ? 'candidate-unavailable' : 'none', confirmation: null });
export const inAMinute = () => new Date(Date.now() + 60_000).toISOString();
const configCard = (expiresAt: string, confirmationId: string): Control['CommandConfirmationRequest'] => ({ confirmationId, sessionId: 's', operationId: 'config-op', operationDigest: 'a'.repeat(64),
  policyDigest: 'a'.repeat(64), expectedConfigVersion: 1, proposedConfigDigest: 'b'.repeat(64), controller: { controllerLeaseId: 'lease', expectedControllerVersion: 1 }, actorId: 'human:test',
  expiresAt, summary: 'Change the session model', costEffect: 'none', privacyEffect: 'none' });
/** A card the `reasoning` command asks for on a metered session, pinned to config version 1. */
export const levelCard = (expiresAt: string): Control['CommandConfirmationRequest'] => ({ confirmationId: 'card', sessionId: 's', operationId: 'level-op', operationDigest: 'a'.repeat(64),
  policyDigest: 'a'.repeat(64), expectedConfigVersion: 1, proposedConfigDigest: 'b'.repeat(64), controller: { controllerLeaseId: 'lease', expectedControllerVersion: 1 }, actorId: 'human:test',
  expiresAt, summary: 'Raise the metered level', costEffect: 'Metered provider cost', privacyEffect: 'No change' });
/** The `reasoning` command's outcome while its card waits for an answer. */
export const levelCarded = (expiresAt: string): Control['CommandOutcome'] => ({ ...outcome('level-op', 'reasoning', 'confirmation-required'), confirmationId: 'card', confirmation: levelCard(expiresAt) });
/** A refusal as the Hub sends it. */
export const refusal = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status });
export type Body = Record<string, unknown>;
/** Every configuration change's card has its own id, as on the Hub; the first of a case is `cfg-card`. */
let cards = 0;
const cardId = () => (++cards === 1 ? 'cfg-card' : `cfg-card-${cards}`);
export const calls: { path: string; method: string; body: Body; key: string | null }[] = [];
export const gets: string[] = [];
/**
 * The configuration operation as the producer moves it. The Hub answers the PUT `queued`. The host answers a baseline or
 * routing switch `confirmation-required` (host.ts `switchesModelOrRouting`) and any other change `applied`. The Hub's
 * answer to the card (config.ts `configConfirm`) marks the card answered and leaves the operation where it is: only the
 * machine's next receipt moves it, to `applied` (machineApplies), to `queued` for a change queued at idle on a busy
 * session (machineQueues), or to `rejected` for a denied card.
 */
export type ConfigOperation = { request: Body; state: 'queued' | 'card' | 'applied' | 'rejected'; expiresAt: string; cardId: string };
/** What the mock Hub holds now. Who holds the session's slot is not a field: `slotNow` reads it from the operations. */
export const held: { configOp: ConfigOperation | undefined; current: Control['SessionRecord']; levelNow: Control['CommandOutcome'] | undefined; showNow: Control['CommandOutcome'] | undefined; queue: Control['QueueItem'][] } =
  { configOp: undefined, current: record, levelNow: undefined, showNow: undefined, queue: [] };
/**
 * An answered card: `pending` while the answer's command holds the session's slot, `settled` once the slot is free with the
 * operation still carded. Only the Hub's acceptance and the machine's moves below change it.
 */
type CardAnswer = 'none' | 'pending' | 'settled';
type Slot = { operationId: string; kind: string };
type Followed = 'config-op' | 'level-op' | 'show';
let answered: { 'config-op': CardAnswer; 'level-op': CardAnswer } = { 'config-op': 'none', 'level-op': 'none' };
/** The operations whose delivery deadline passed, by the code the Hub fails them with (delivery.ts `expirePendingCommands`). */
let expired: Partial<Record<Followed, 'command-expired' | 'recovery-required'>> = {};
/** A lease claim or renewal the Hub accepted, by the session version it applies at; and an operation of somebody else. */
let claimedAt = 0; let foreign: Slot | null = null;
/**
 * The operation that holds the session's one pending slot, or null: accepted by the Hub and not answered by the machine yet. The
 * mock refuses by it (guards.ts `idleFence`) and answers the panel's slot read by it (read-model.ts), so the two cannot differ, and
 * a case moves an operation and never the slot. As on the Hub, an operation the machine queued for the idle boundary or started a
 * run for has left the slot, one the Hub failed undelivered freed it, and one that was delivered and never answered keeps it.
 */
function slotNow(): Slot | null {
  if (foreign) return foreign;
  const waits = (id: Followed, status: string | undefined) => status === 'queued' && expired[id] !== 'command-expired' && !held.queue.some((item) => item.operationId === id);
  if (waits('config-op', held.configOp?.state)) return { operationId: 'config-op', kind: 'change-config' };
  if (held.configOp?.state === 'card' && answered['config-op'] === 'pending') return { operationId: 'config-answer', kind: 'confirm-command' };
  // `pending`: a command that opens another session, answered by a session operation (lifecycle.ts).
  if ((waits('level-op', held.levelNow?.status) && !held.levelNow?.runId) || (held.levelNow?.status as string | undefined) === 'pending') return { operationId: 'level-op', kind: 'invoke-command' };
  if (held.levelNow?.status === 'confirmation-required' && answered['level-op'] === 'pending') return { operationId: 'level-answer', kind: 'confirm-command' };
  if (waits('show', held.showNow?.status)) return { operationId: 'show', kind: 'invoke-command' };
  // The machine applied the claim once the session's record shows its version.
  return held.current.version < claimedAt ? { operationId: 'claim', kind: 'claim-controller' } : null;
}
const busy = () => refusal(409, 'session-busy');
/** An operation as the Hub answers its read: failed at its delivery deadline while the machine had not answered it, or as it stands. */
const operationNow = (id: Followed, now: { status: string } | undefined) => { const code = expired[id]; return code && now?.status === 'queued' ? refusal(409, code) : Response.json(now); };
const switches = (request: Body) => request.baselineCandidateId !== held.current.config.baselineCandidateId || JSON.stringify(request.routing) !== JSON.stringify(held.current.config.routing);
const receiptOf = (operation: ConfigOperation): Control['ConfigReceipt'] => operation.state === 'card'
  ? { ...configReceipt('confirmation-required'), reason: 'confirmation-required', confirmation: configCard(operation.expiresAt, operation.cardId) }
  : operation.state === 'applied' ? configReceipt('applied', Number(operation.request.expectedConfigVersion) + 1) : configReceipt(operation.state);
/** What the Hub answers. Each test replaces the parts it drives; the GET of an operation answers what the operation holds now. */
export type MockHub = {
  slot: () => Response | Promise<Response>; show: (body: Body) => Response | Promise<Response>; showOperation: () => Response; level: (body: Body) => Control['CommandOutcome'] | Response; levelOperation: () => Response;
  machine: (request: Body) => ConfigOperation['state']; cardExpiresAt: () => string; put: (body: Body) => Response | Promise<Response>; operation: (operation: ConfigOperation) => Response;
  confirm: (body: Body) => Response | Promise<Response>; catalogue: () => Response | Promise<Response>; routing: () => Control['RoutingAvailability'];
  levelConfirm: (body: Body) => Response | Promise<Response>; renew: () => Response; routingAnswer: () => Response | Promise<Response>;
  claim: () => Response; claimVerified: () => Response;
};
export const hub = {} as MockHub;
/**
 * The real Hub's answer to a configuration card (index.ts, then config.ts `configConfirm`). A second answer meets the slot the
 * first one holds, session-busy; only once that slot is free and the change is still carded is it payload-conflict.
 */
export function hubConfirm(body: Body): Response {
  const operation = held.configOp!;
  if (slotNow()) return busy();
  if (answered['config-op'] !== 'none') return refusal(409, 'payload-conflict');
  answered['config-op'] = 'pending';
  // The machine answers a denied card at once: the change is rejected.
  if (body.decision === 'deny') operation.state = 'rejected';
  return Response.json({ ...receiptOf(operation), status: 'queued', reason: 'none', confirmation: null });
}
/** The real Hub's answer to a configuration change (config.ts `configChange`), accepted under the session version it was sent for. */
export function hubPut(body: Body): Response {
  if (slotNow()) return busy();
  held.configOp = { request: body, state: hub.machine(body), expiresAt: hub.cardExpiresAt(), cardId: cardId() }; answered['config-op'] = 'none'; delete expired['config-op'];
  return Response.json({ ...configReceipt('queued'), sessionVersion: Number(body.expectedSessionVersion) });
}
/** The real Hub's answer to a level's card (session-operations.ts `invoke`): as above, but a card answered before is stale-reference. */
export function hubLevelConfirm(): Response {
  if (slotNow()) return busy();
  if (answered['level-op'] !== 'none') return refusal(409, 'stale-reference');
  answered['level-op'] = 'pending';
  return Response.json(outcome('level-op', 'reasoning', 'queued'));
}
export const invokes = (name?: string) => calls.filter((call) => call.path.endsWith('/commands/invoke') && (name === undefined || call.body.commandName === name));
export const puts = () => calls.filter((call) => call.method === 'PUT');
export const confirms = () => calls.filter((call) => call.path.endsWith('/config/confirm'));
export const levelConfirms = () => calls.filter((call) => call.path.endsWith('/commands/confirm'));

type Shown = ComponentType<{ record: Control['SessionRecord']; control: Controller }>;
function Probe({ session, panel: Panel }: { session: Control['SessionRecord']; panel: Shown }) { const control = useController(session); return <><button onClick={control.claim}>claim</button><Panel record={session} control={control} /></>; }
export let show: (session: Control['SessionRecord']) => void = () => undefined;
export let client = new QueryClient();
/** What the Hub's event socket does when an operation moves on: the panel's queries are invalidated and fetched again. */
export const hubEvent = () => act(() => client.invalidateQueries());
/** The machine applies the allowed configuration change; the Hub's event socket tells the panel. */
export const machineApplies = async () => { held.configOp!.state = 'applied'; await hubEvent(); };
/**
 * The machine queues the allowed change, or the command, for the idle boundary, as the host does on a busy session: the session
 * moves one version (host.ts `applyConfig`) and no config version. The Hub's event socket tells the panel.
 */
export const machineQueues = async (kind: 'config' | 'command' = 'config') => {
  if (kind === 'config') held.configOp!.state = 'queued';
  held.queue = [{ queueItemId: 'item', version: 1, kind, operationId: kind === 'config' ? 'config-op' : 'level-op', state: 'queued', position: 1, text: null, commandName: null, expectedConfigVersion: 1, replacesOperationId: null }];
  show({ ...held.current, version: held.current.version + 1 });
  await hubEvent();
};
/**
 * The machine starts a run for the command, allowed on its card or not: the slot is free, the session is busy one version on, and
 * the command's own operation stays as it was, carded or queued, until the run ends.
 */
export const machineRuns = async () => {
  if (held.levelNow?.status === 'confirmation-required') answered['level-op'] = 'settled'; else held.levelNow = { ...held.levelNow!, runId: 'run-1' };
  show({ ...held.current, version: held.current.version + 1, state: 'busy', activeRunId: 'run-1', activeTurnId: 'turn-1' });
  await hubEvent();
};
/**
 * The answer to a card ends with the card's operation unchanged: the machine refused the answer, or its command expired before it was
 * delivered. The slot is free, the operation still reads as carded, and no version moved.
 */
export const answerEnds = async () => {
  for (const id of ['config-op', 'level-op'] as const) if (answered[id] === 'pending') answered[id] = 'settled';
  await hubEvent();
};
/** The delivery deadline of the operation passes on the Hub: undelivered, it fails and frees the slot; delivered, it fails and keeps it. */
export const deadlinePasses = async (id: Followed, delivered: boolean) => { expired[id] = delivered ? 'recovery-required' : 'command-expired'; await hubEvent(); };
/** Somebody else's operation takes the session's slot, or (null) leaves it. */
export const elsewhere = async (slot: Slot | null) => { foreign = slot; await hubEvent(); };
/** An earlier answer to the configuration card, from another tab, that ended without acting on it. */
export const answeredElsewhere = () => { answered['config-op'] = 'settled'; };
/** The host moves the queued change's item to `state` without moving the config version; the Hub projects it. */
export const queueItemBecomes = async (state: Control['QueueItem']['state']) => { held.queue = held.queue.map((item) => ({ ...item, state, version: item.version + 1 })); await hubEvent(); };
export function renderPanel(session: Control['SessionRecord'] = record, panel: Shown = Settings) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  held.current = session;
  const tree = (next: Control['SessionRecord']) => <QueryClientProvider client={client}><HubContext.Provider value={context}><Probe session={next} panel={panel} /></HubContext.Provider></QueryClientProvider>;
  const view = render(tree(session));
  show = (next) => { held.current = next; view.rerender(tree(next)); };
}
export const save = () => screen.getByRole('button', { name: 'Request configuration change' });
export const selector = () => screen.getByLabelText('Reasoning effort');
export const options = () => Array.from(selector().querySelectorAll('option'), (option) => option.value);
export const baseline = (value: string) => fireEvent.change(screen.getByLabelText('Baseline model'), { target: { value } });
export const pickLevel = (value: string) => fireEvent.change(selector(), { target: { value } });
export const fallback = (value: string) => fireEvent.change(screen.getByLabelText('Fallback candidate'), { target: { value } });
export const whenBusy = (value: 'reject' | 'queue-at-idle') => fireEvent.change(screen.getByLabelText('When busy'), { target: { value } });
export function selectCandidates(ids: string[]) {
  const select = screen.getByLabelText('Allowed routing candidates') as HTMLSelectElement;
  for (const option of Array.from(select.options)) option.selected = ids.includes(option.value);
  fireEvent.change(select);
}
/** Claim control and wait for a positive sign that the panel is ready: the candidates are listed and Save is enabled. */
export async function claimReady() {
  fireEvent.click(screen.getByRole('button', { name: 'claim' }));
  await screen.findByRole('option', { name: 'high' });
  await waitFor(() => expect(save()).toBeEnabled());
}
/**
 * Nothing is left in flight: no query is fetching and no request is being sent. The second wait catches an effect that a
 * settled query triggered: a mutation counts as in flight from the moment it is started.
 */
export async function idle() {
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
}
/** A save that switches the model and carries a picked level. `waits`: the level is seen waiting on the configuration change. */
export async function chainedSave({ waits = true }: { waits?: boolean } = {}) {
  baseline('other');
  pickLevel('high');
  fireEvent.click(save());
  await waitFor(() => expect(puts()).toHaveLength(1));
  if (waits) expect(await screen.findByText('Sent once the configuration change applies.')).toBeVisible();
}
/** The record the machine publishes once the chained save's switch applied. */
export const switched = () => advanced(record, { baselineCandidateId: 'other' });

/** Resets the mock Hub; call it from each case file's beforeEach. */
export async function installHub() {
  cards = 0; calls.length = 0; gets.length = 0; held.levelNow = undefined; held.showNow = undefined; held.configOp = undefined; held.queue = [];
  answered = { 'config-op': 'none', 'level-op': 'none' }; expired = {}; claimedAt = 0; foreign = null;
  useDraftStore.getState().clearAll(); await i18n.changeLanguage('en');
  Object.assign(hub, {
    slot: () => Response.json({ slot: slotNow() }),
    show: (body) => Response.json(outcome('show', 'reasoning.show', 'applied', { effort: 'high', configVersion: Number(body.expectedConfigVersion) })),
    showOperation: () => operationNow('show', held.showNow),
    level: (body) => outcome('level-op', 'reasoning', 'applied', 'reasoning ' + String((body.arguments as { effort?: unknown } | undefined)?.effort)),
    levelOperation: () => operationNow('level-op', held.levelNow),
    machine: (request) => switches(request) ? 'card' : 'applied', cardExpiresAt: inAMinute,
    put: hubPut, operation: (operation) => operationNow('config-op', receiptOf(operation)),
    // A renewal keeps the lease and its version and moves the session version (sessions.ts `controllerMutation`).
    confirm: hubConfirm, levelConfirm: hubLevelConfirm,
    claim: () => Response.json({ receiptId: 'claim', sessionVersion: 3, lease: sessionFixture.controller }), claimVerified: () => Response.json({ applied: true }),
    renew: () => Response.json({ receiptId: 'renew', sessionVersion: held.current.version + 1, lease: held.current.controller ?? sessionFixture.controller }),
    catalogue: () => Response.json(catalogueWith('c'.repeat(64))), routing: () => routingAvailability, routingAnswer: () => Response.json(hub.routing()),
  } satisfies MockHub);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url); const method = init?.method ?? 'GET';
    const body = method === 'GET' ? {} : JSON.parse(String(init?.body)) as Body;
    if (method === 'GET') gets.push(path); else calls.push({ path, method, body, key: new Headers(init?.headers).get('idempotency-key') });
    if (path.endsWith('/slot')) return hub.slot();
    if (path.endsWith('/sessions/s')) return Response.json(held.current);
    if (path.endsWith('/controller/claim') || path.endsWith('/controller/renew')) {
      if (slotNow()) return busy();
      const answer = path.endsWith('/claim') ? hub.claim() : hub.renew();
      if (answer.ok) claimedAt = (await answer.clone().json() as { sessionVersion: number }).sessionVersion;
      return answer;
    }
    if (path.includes('/controller-claims/')) return hub.claimVerified();
    if (path.endsWith('/routing')) return hub.routingAnswer();
    if (path.endsWith('/commands')) return hub.catalogue();
    if (path.endsWith('/commands/invoke') && body.commandName === 'reasoning.show') {
      if (slotNow()) return busy();
      const answer = await hub.show(body);
      // The read's operation answers what the read was answered, so a follow reads the same outcome.
      if (answer.ok) { held.showNow = await answer.clone().json().catch(() => undefined) as typeof held.showNow; delete expired.show; }
      return answer;
    }
    if (path.endsWith('/commands/invoke')) {
      if (slotNow()) return busy();
      const answer = hub.level(body); if (answer instanceof Response) return answer;
      held.levelNow = answer.status === 'queued' ? { ...answer, sessionVersion: Number(body.expectedSessionVersion) } : answer; answered['level-op'] = 'none'; delete expired['level-op'];
      return Response.json(held.levelNow);
    }
    if (path.endsWith('/commands/confirm')) return hub.levelConfirm(body);
    if (path.endsWith('/operations/level-op')) return hub.levelOperation();
    if (path.endsWith('/operations/show')) return hub.showOperation();
    if (path.endsWith('/config/confirm')) return hub.confirm(body);
    if (path.endsWith('/config') && method === 'PUT') return hub.put(body);
    if (path.endsWith('/operations/config-op')) return hub.operation(held.configOp!);
    if (path.includes('/machines?')) return Response.json({ machines: [] });
    if (path.includes('/sessions?after=')) return Response.json({ sessions: [], cursor: 0, hasMore: false });
    if (path.endsWith('/queue')) return Response.json({ items: held.queue, queueVersion: 1, cursor: 0, hasMore: false } satisfies Control['QueuePage']);
    return Response.json({});
  });
}

/**
 * The panel's clock for a case that moves time. `Date` and every `setTimeout` with a delay are held by the case: they move only
 * when `advance` moves them, never with real elapsed time, so no assertion depends on how long the machine takes between two
 * steps. Real time still runs a timer with no delay (the scheduler of Testing Library and of the query cache), every
 * `setInterval` (the controller hook's one-second tick, `waitFor`'s polling) and the timeout of a `waitFor` or a `findBy`: it
 * is set while the real `setTimeout` is back in place, so a state that never arrives fails the case with its own message.
 * Pair it with `restoreClock` in afterEach.
 */
type HeldTimer = { at: number; run: () => void };
let held_: HeldTimer[] = []; let realTimers: { set: typeof setTimeout; clear: typeof clearTimeout; asyncWrapper: ReturnType<typeof getConfig>['asyncWrapper'] } | undefined;
export const fakeClock = () => {
  realTimers = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, asyncWrapper: getConfig().asyncWrapper }; held_ = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  const real = realTimers;
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if ((delay ?? 0) <= 0) return real.set(handler, delay, ...args);
    const timer: HeldTimer = { at: Date.now() + delay!, run: () => handler(...args) }; held_.push(timer); return timer as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: ReturnType<typeof setTimeout>) => {
    if (typeof timer === 'object' && timer !== null && 'at' in timer) held_ = held_.filter(entry => entry !== (timer as unknown as HeldTimer)); else real.clear(timer);
  }) as typeof clearTimeout;
  // `waitFor` sets its timeout synchronously, inside the wrapper React Testing Library installs; that wrapper stays in charge.
  const heldSet = globalThis.setTimeout;
  configure({ asyncWrapper: (start) => real.asyncWrapper(() => {
    globalThis.setTimeout = real.set;
    try { return start(); } finally { globalThis.setTimeout = heldSet; }
  }) });
};
export const restoreClock = () => {
  if (realTimers) { globalThis.setTimeout = realTimers.set; globalThis.clearTimeout = realTimers.clear; configure({ asyncWrapper: realTimers.asyncWrapper }); realTimers = undefined; }
  held_ = []; vi.useRealTimers();
};
/** Moves the clock forward by `ms`, running the timers that fall due, in order, with the clock at each one's moment. */
export const advance = (ms: number) => act(async () => {
  const target = Date.now() + ms;
  for (;;) {
    const next = held_.filter(entry => entry.at <= target).sort((a, b) => a.at - b.at)[0];
    if (next === undefined) break;
    held_ = held_.filter(entry => entry !== next); vi.setSystemTime(next.at); next.run(); await Promise.resolve();
  }
  vi.setSystemTime(target);
});
