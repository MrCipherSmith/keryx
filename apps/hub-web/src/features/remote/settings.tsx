import { useEffect, useRef } from 'react';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { isOwnedControlCommand } from '../../../../../src/remote-control/owned-controls';
import { admitsConfiguration, configurationFault, type AdmissionTarget, type ConfigurationFault } from '../../../../../src/remote-control/level-admission';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { Control } from '../../api/remote';
import { sessionPath,useRemoteAction,useRemoteQuery,useAppliedReceipt } from '../../api/remote-hooks';
import { useHub } from '../../app/hub-context';
import { useDraft } from '../../state/drafts';
import { Button,Field,Input,Notice,Panel,Select,Textarea } from '../../components/ui';
import { AssociationPicker } from './association';
import { ActionFeedback,Feedback,type Controller } from './shared';
import { historyQueryKey,latestHistoryCursor,type CommandOutcomeListener } from './session-timeline';
import { useReasoningInForce,type Effort,type LevelInForce } from './reasoning-in-force';
import { useCardAnswers,type AnswerState,type Decision } from './card-answers';
import { ApiError, errorMessage } from '../../api/client';
/**
 * `answer`: what the panel that renders the card knows of its own answer to it (card-answers.ts). A given answer is final here:
 * the card is not offered again. One whose outcome is unknown may be sent again while the card is open (the client repeats the
 * same request under its first key, so the Hub records it once). Neither claims to have expired while its change can still
 * apply. `onSent` hears the answer leave, before the request goes; `onFailed` hears the request end without an acceptance.
 */
export function Confirmation({card,record,control,kind,answer,onSent,onFailed}:{card:Control['CommandConfirmationRequest'];record:Control['SessionRecord'];control:Controller;kind:'config'|'commands';answer:AnswerState|undefined;onSent:(decision:Decision)=>void;onFailed:(error:unknown)=>void}){
 const{t}=useTranslation('remote');const action=useRemoteAction();const now=Date.now();
 const expired=Date.parse(card.expiresAt)<=now;
 const recorded=answer==='given';
 const awaitingSession=(recorded||(answer==='unknown'&&expired))&&now<cardEndsAt(card.expiresAt,true);
 const allowed=control.active&&control.binding?.controllerLeaseId===card.controller.controllerLeaseId&&control.binding.expectedControllerVersion===card.controller.expectedControllerVersion&&!expired&&!recorded&&card.expectedConfigVersion===record.config.configVersion;
 function send(decision:Decision){if(!allowed||!control.binding||Date.parse(card.expiresAt)<=Date.now())return;onSent(decision);action.mutate({path:sessionPath(record.projectId,record.sessionId)+'/'+kind+'/confirm',body:{expectedSessionVersion:control.advanceVersion(record.version),controller:control.binding,confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision} satisfies Control['CommandConfirmation']},{onError:error=>onFailed(error)});}
 return <Panel title={t('confirmation')}><p className="break-words">{card.summary}</p><p>{t('cost')}: {card.costEffect}</p><p>{t('privacy')}: {card.privacyEffect}</p><code className="block break-all text-xs">{card.operationDigest}</code><p className="text-sm">{card.expiresAt}</p>{awaitingSession?<Notice>{t('answerAwaiting')}</Notice>:expired?<Notice tone="error">{t('expired')}</Notice>:answer==='unknown'&&<Notice>{t('answerUnknown')}</Notice>}<div className="flex flex-wrap gap-2"><Button disabled={!allowed||action.isPending} onClick={()=>send('allow-once')}>{t('allowOnce')}</Button><Button variant="danger" disabled={!allowed||action.isPending} onClick={()=>send('deny')}>{t('deny')}</Button></div><ActionFeedback action={action}/></Panel>;
}
type SettingsDraft = { sessionVersion: number; configVersion: number; baselineCandidateId: string; reasoningEffort: Effort | null;
  routing: Control['SessionConfig']['routing']; busyPolicy: 'reject' | 'queue-at-idle' };
/** Why a level that waited on the configuration change was not sent. Each one ends the wait and is shown to the operator. */
type ChainEnd = 'config-failed' | 'config-expired' | 'confirm-lapsed' | 'confirm-refused' | 'superseded' | 'suspended' | 'removed' | 'follow-failed' | 'no-control' | 'not-sent';
/**
 * Why the session did not take a level it sent, as the host reported it: `busy` (a turn is running or an item waits in the queue) and
 * `policy-changed` (the configuration or the policy moved) are the host's `errorCode`s; `denied` is this operator's own Deny.
 * Every other refusal (`forbidden`, a refusal of the request itself) gives no cause.
 */
type LevelCause = 'denied' | 'busy' | 'changed' | 'unknown';
/**
 * One save is up to two operations. The configuration change carries the stored level, which the host keeps; the level
 * the operator picked travels as the `reasoning` command, the only operation that makes it the session's choice. When the
 * selected models do not offer the stored level (owner «Вынужденная смена»), the change carries the pick instead, which the
 * host stores without making it a choice; the `reasoning` command then makes it one, when the session publishes it.
 * With both, the level waits until the configuration change has applied and this panel holds the record it produced (the
 * Hub admits one pending operation per session). The wait ends, with the outcome named (`ChainEnd`), on exactly these:
 * - the Hub refuses the change or the host rejects it (`config-failed`, also a queue item the host rejected);
 * - its card expires unanswered (`config-expired`), or this panel sent an answer the Hub did not refuse and the change
 *   is still carded a grace period after the card's deadline (`confirm-lapsed`);
 * - the Hub refuses this panel's answer with a refusal that proves the card dead (`confirm-refused`, CARD_ENDING_REFUSALS);
 * - another change applied first while this one had not (`superseded`), or the session's queue shows this change
 *   suspended or removed (`suspended`, `removed`);
 * - the change can no longer be read (`follow-failed`), this panel lost control (`no-control`), or the level command could
 *   not be sent (`not-sent`).
 * A change the machine never answers ends the wait as `follow-failed`: at the command's delivery deadline the Hub fails its
 * operation (src/hub/remote-v2/delivery.ts), as command-expired when it was not delivered, or as recovery-required, with the
 * session's slot still held, when it was. A change the machine queued has no deadline: it waits for the idle boundary.
 * `sentVersion`, `retried`: the session version the level was sent under, and whether it was sent again after a transient
 * refusal.
 */
type SaveChain = { id: number; level: Effort; afterConfig: boolean; configVersion: number; phase: 'waiting' | 'sent' | 'skipped'; end?: ChainEnd;
  sentVersion?: number; retried?: boolean };
const CHAIN_END_COPY: Record<ChainEnd, string> = { 'config-failed': 'levelSkipped', 'config-expired': 'levelSkippedExpired', 'confirm-lapsed': 'levelSkippedConfirmLapsed',
  'confirm-refused': 'levelSkippedConfirmRefused', superseded: 'levelSkippedSuperseded', suspended: 'levelSkippedSuspended', removed: 'levelSkippedRemoved',
  'follow-failed': 'levelSkippedFollowFailed', 'no-control': 'levelSkippedNoControl', 'not-sent': 'levelSkippedNotSent' };
const LEVEL_FAILURE_COPY: Record<LevelCause, [levelOnly: string, afterConfig: string]> = { denied: ['levelDenied', 'levelDeniedAfterConfig'],
  busy: ['levelRefused', 'levelFailedAfterConfig'], changed: ['levelRefusedChanged', 'levelFailedAfterConfigChanged'], unknown: ['levelRefusedUnknown', 'levelFailedAfterConfigUnknown'] };
/** The cause a refused level reports: the host's own `errorCode` of the outcome, and nothing guessed from the session's state. */
const levelCauseOf = (denied: boolean, outcome: Control['CommandOutcome'] | undefined): LevelCause =>
  denied ? 'denied' : outcome?.errorCode === 'busy' ? 'busy' : outcome?.errorCode === 'policy-changed' ? 'changed' : 'unknown';
/** The words for the reason a routing candidate cannot be used: the candidate's own reasons and the two the shared rule adds. */
const FAULT_REASON_COPY: ReadonlyMap<string, string> = new Map([['not-connected', 'configFaultReasonNotConnected'], ['local-policy', 'configFaultReasonLocalPolicy'],
  ['budget', 'configFaultReasonBudget'], ['consent-required', 'configFaultReasonConsent'], ['unlisted', 'configFaultReasonUnlisted'], ['unavailable', 'configFaultReasonUnavailable']]);
/** The longest delay a browser timer keeps; a later deadline would fire at once. */
const MAX_TIMER_MS = 0x7fffffff;
/**
 * How long past its card's deadline an answered configuration change may still apply. The Hub delivers no answer after the
 * deadline (config.ts `authorizeConfirmation`) and the host takes none after it, so a change answered in time applies within
 * the delivery and event latency; the grace covers that and a modest clock difference between this browser and the machine.
 */
export const ANSWER_GRACE_MS = 30_000;
/** The wait before a level refused for a transient reason is sent once more, unless the session's record moves first. */
export const LEVEL_RETRY_MS = 2_000;
const sameRouting = (a: Control['SessionConfig']['routing'], b: Control['SessionConfig']['routing']) => a.enabled === b.enabled
  && a.profileId === b.profileId && a.fallbackCandidateId === b.fallbackCandidateId && [...a.candidateIds].sort().join('\n') === [...b.candidateIds].sort().join('\n');
function LevelHint({ level, picked, switching, command, mustPick, fault, carriedOnly }: { level: LevelInForce; picked: boolean; switching: boolean; command: boolean; mustPick: boolean; fault: boolean; carriedOnly: boolean }) {
  const { t } = useTranslation('remote');
  if (fault) return <>{t('reasoningConfigFault')}</>;
  if (mustPick) return <>{t('reasoningMustPick')}</>;
  if (carriedOnly) return <>{t('reasoningCarriedOnly')}</>;
  if (!command) return <>{t('reasoningNoCommand')}</>;
  if (picked) return <>{t('reasoningPicked')}</>;
  if (switching) return <>{t('reasoningAfterSwitch')}</>;
  if (level.state === 'known') return <>{t('reasoningInForce', { level: level.effort })}</>;
  return <>{t({ unread: 'reasoningUnread', outdated: 'reasoningOutdated', reading: 'reasoningReading', 'no-control': 'reasoningNoControl', failed: 'reasoningReadFailed' }[level.state])}</>;
}
/**
 * The refusals of a configuration card's answer that prove the card can never be answered. The /config/confirm route
 * (src/hub/remote-v2/index.ts, config.ts, guards.ts) answers:
 * - ending the card: approval-expired (its deadline passed), stale-reference (no such card, or another binding),
 *   session-closed (the session is closing), controller-conflict and controller-expired (the lease the card is bound to is
 *   gone), forbidden and human-operator-required (no authority to answer), not-found (no such session);
 * - leaving it answerable: stale-version (the session version moved, often by this panel's own lease renewal; a moved
 *   config version is caught by the superseded check), session-busy (another operation holds the session's slot),
 *   quota-exceeded (413: the machine's pending budget, or the body size), candidate-unavailable (a candidate can come back),
 *   payload-conflict (the card was already answered), the 400 validation codes, unauthorized (401), 429, 5xx and a lost
 *   connection. The card's deadline still bounds those waits, or the grace period past it when the Hub may hold an answer
 *   (card-answers.ts).
 */
const CARD_ENDING_REFUSALS: ReadonlySet<string> = new Set(['approval-expired', 'stale-reference', 'session-closed', 'controller-conflict', 'controller-expired',
  'forbidden', 'human-operator-required', 'not-found']);
const endsCard = (error: unknown) => error instanceof ApiError && CARD_ENDING_REFUSALS.has(error.code);
/** Refusals of the level command that clear on their own: the session's slot is taken, or its version moved. */
const LEVEL_RETRY_REFUSALS: ReadonlySet<string> = new Set(['session-busy', 'stale-version']);
/**
 * When a card stops counting as live: its deadline, or a grace period past it once this panel sent an answer. The Hub
 * delivers no answer after the deadline, so an answer sent in time applies, if it does, within the grace. One rule for
 * both cards the panel follows (a configuration change's and a level change's).
 */
const cardEndsAt = (expiresAt: string, answered: boolean) => Date.parse(expiresAt) + (answered ? ANSWER_GRACE_MS : 0);
/**
 * Whether a card is still worth following. An unanswered card needs its deadline ahead and the config version it is pinned
 * to unchanged. An answered one waits for the machine's receipt, which carries the outcome whatever moved since.
 */
const cardLive = (card: Control['CommandConfirmationRequest'] | null, record: Control['SessionRecord'], answered: boolean) => card !== null
  && Date.now() < cardEndsAt(card.expiresAt, answered) && (answered || card.expectedConfigVersion === record.config.configVersion);
/** A configuration change, a command, or a session operation (a queue change, or a command that opens or forks a session). */
type Followed = { status: Control['CommandOutcome']['status'] | Control['SessionOperationReceipt']['status']; sessionVersion?: number;
  confirmation?: Control['CommandConfirmationRequest'] | null };
/**
 * Whether an operation a panel sent still holds the session's one pending slot on the Hub (src/hub/remote-v2/guards.ts
 * `idleFence`), where that panel's next request would be refused session-busy. A request the Hub accepts takes the slot and
 * the machine's answer to it frees it, so there are two such times: from the acceptance to the machine's first answer (the
 * operation reads `queued`, or `pending` for a session operation), and from an answer to its card to the machine's next one
 * (it still reads `confirmation-required`). Each panel asks this of the operations it sent itself: the settings, the commands,
 * the queue and the chat's model picker.
 * - `accepted` is the Hub's acceptance. A machine that queues the operation for the idle boundary, or starts a turn for it,
 *   answers with `queued` too, and moves the session past the version the operation was accepted under; the slot is free
 *   from then on.
 * - A card's answer is waited for while the card is live. A config version that moved past the card settles it: its change
 *   applied, or the machine refuses the answer.
 * - An operation that cannot be read holds nothing back here: nothing would end the hold.
 * The grace period of a card ends on the clock, which the controller hook's one-second tick renders.
 */
export const holdsSlot = (accepted: Followed | undefined, latest: Followed | undefined, readFailed: boolean, record: Control['SessionRecord'], answered: boolean) =>
  accepted !== undefined && latest !== undefined && !readFailed && (latest.status === 'pending' || (latest.status === 'queued'
    ? accepted.sessionVersion !== undefined && record.version <= accepted.sessionVersion : latest.status === 'confirmation-required' && answered && latest.confirmation?.expectedConfigVersion === record.config.configVersion && cardLive(latest.confirmation, record, true)));
export function Settings({ record, control }: { record: Control['SessionRecord']; control: Controller }) {
  const hub = useHub(); const { t } = useTranslation('remote'); const path = sessionPath(record.projectId, record.sessionId);
  const routing = useRemoteQuery<Control['RoutingAvailability']>(['routing', record.sessionId], path + '/routing');
  const catalogue = useRemoteQuery<Control['CommandCatalogue']>(['catalogue', record.sessionId], path + '/commands');
  const action = useRemoteAction<Control['ConfigReceipt']>(); const observed = useAppliedReceipt(record, action.data); const receipt = observed.data ?? action.data;
  // The answers this panel gave to the two cards it follows. A card with one is followed past its deadline (cardLive).
  const answers = useCardAnswers();
  // Review r5 (performance F-001): a level card that is no longer live settles the follow, as a final outcome does.
  const levelSettled = (outcome: Control['CommandOutcome']) => outcome.status === 'applied' || outcome.status === 'rejected' || outcome.status === 'recovery-required'
    || (outcome.status === 'confirmation-required' && !cardLive(outcome.confirmation, record, answers.of(outcome.confirmation) !== undefined));
  const level = useRemoteAction<Control['CommandOutcome']>(); const levelObserved = useAppliedReceipt(record, level.data, levelSettled); const levelReceipt = levelObserved.data ?? level.data;
  const [chain, setChain] = useState<SaveChain | null>(null);
  const chainIds = useRef(0);
  const [draft, setDraft] = useDraft<SettingsDraft>(`remote-settings:${hub.scopeKey}:${record.projectId}:${record.sessionId}`, { sessionVersion: record.version, configVersion: record.config.configVersion,
    baselineCandidateId: record.config.baselineCandidateId, reasoningEffort: null, routing: record.config.routing, busyPolicy: 'reject' });
  const stale = control.advanceVersion(draft.sessionVersion) !== record.version || draft.configVersion !== record.config.configVersion;
  const candidate = routing.data?.candidates.find(c => c.candidateId === draft.baselineCandidateId);
  const inForce = useReasoningInForce(record, control);
  const entries = catalogue.data?.entries;
  const reasoningEntry = Array.isArray(entries) ? entries.find(e => e.commandName === 'reasoning' && e.availability === 'available') : undefined;
  // The session publishes its catalogue and it has no `reasoning` command.
  const noCommand = catalogue.data !== undefined && reasoningEntry === undefined;
  // Review r3 (FE-003, owner «Командой reasoning»): `reasoningEffort` is the pick of this edit only; null means untouched.
  // Review r4 (F-001): a touched pick travels as the `reasoning` command. Only that command makes a level the session's
  // choice, and the panel cannot tell whether the session already chose the level it reads in force.
  const stored = record.config.reasoningEffort; const pick = draft.reasoningEffort;
  const switching = draft.baselineCandidateId !== record.config.baselineCandidateId;
  const configChanges = switching || !sameRouting(draft.routing, record.config.routing);
  // Review r5 (architecture F-001, root D): the host's admission rule, shared with routing.validate and the Hub
  // (src/remote-control/level-admission.ts). A fault is a reason the draft is refused whatever its level; it is named as
  // such and never reported as a missing level.
  const target: AdmissionTarget = { baselineCandidateId: draft.baselineCandidateId, routing: draft.routing, policyDigest: record.config.policyDigest, capabilityDigest: record.config.capabilityDigest };
  const fault = routing.data === undefined ? null : configurationFault(routing.data, target);
  const accepts = (effort: Effort) => routing.data !== undefined && admitsConfiguration(routing.data, { ...target, reasoningEffort: effort });
  const offered = (candidate?.reasoningEfforts ?? []).filter(accepts);
  // A pick the draft configuration does not admit is kept and shown as unavailable, and it blocks Save: it is never sent.
  const pickUnavailable = pick !== null && routing.data !== undefined && fault === null && !offered.includes(pick);
  // «Вынужденная смена»: the Hub refuses a configuration change whose candidates do not publish the level it carries. When a
  // changed baseline or routing does not admit the stored level, the change carries the operator's pick. An unchanged
  // configuration never carries another level (owner «Отклонять»: the host refuses a change of the level alone).
  const storedUnpublished = configChanges && fault === null && !accepts(stored);
  const carried = storedUnpublished && pick !== null && offered.includes(pick) ? pick : null;
  const mustPick = storedUnpublished && carried === null;
  // Owner «Чинить в раунде 6» (UX-104): on a session without a `reasoning` command the forced pick travels in the change alone.
  const carriedOnly = carried !== null && noCommand;
  const sendsLevel = pick !== null && !carriedOnly;
  const sendsConfig = !sendsLevel || configChanges;
  const selectable = reasoningEntry !== undefined || pick !== null || (storedUnpublished && noCommand);
  const blocked = fault !== null || mustPick || pickUnavailable || (sendsLevel && reasoningEntry === undefined);
  // Review r4 (FE4-003): the panel's own read holds the session's single pending slot on the Hub, so Save waits for it.
  const reading = inForce.level.state === 'reading';
  // Review r5 (highload F-002), r7 (highload F-001): so do this panel's configuration change and level, by one rule.
  const slotHeld = holdsSlot(action.data, receipt, observed.error !== null, record, answers.of(receipt?.confirmation) !== undefined)
    || holdsSlot(level.data, levelReceipt, levelObserved.error !== null, record, answers.of(levelReceipt?.confirmation) !== undefined);
  const waiting = chain?.phase === 'waiting' && chain.afterConfig ? chain : null; const waitingId = waiting?.id ?? null;
  const configStatus = receipt?.status; const appliedConfig = receipt?.configVersion ?? null;
  // Review r5 (root C): a change the host queued can be suspended or removed with no config version moving (restart,
  // close, a re-claim, an admission refusal). The Hub projects the queue item's state, which the panel reads while the change is queued.
  const queueWatched = waiting !== null && configStatus === 'queued';
  const queue = useRemoteQuery<Control['QueuePage']>(['queue', record.sessionId], path + '/queue', queueWatched);
  const queueItems = queue.data?.items;
  const queuedItem = queueWatched && Array.isArray(queueItems) ? queueItems.find(item => item.operationId === receipt?.operationId) : undefined;
  const queueEnd: ChainEnd | null = queuedItem?.state === 'suspended' ? 'suspended' : queuedItem?.state === 'removed' ? 'removed' : queuedItem?.state === 'rejected' ? 'config-failed' : null;
  const retryPending = chain?.phase === 'sent' && chain.afterConfig && chain.retried !== true && level.error instanceof ApiError && LEVEL_RETRY_REFUSALS.has(level.error.code);
  const sending = action.isPending || level.isPending || chain?.phase === 'waiting' || slotHeld || retryPending;
  const saving = sending || reading;
  /** Sends the pick as the `reasoning` command with that command's own busy policy (RR-201). Returns whether it went. */
  function sendLevel(effort: Effort, sessionVersion: number, configVersion: number): boolean {
    if (!control.binding || catalogue.data === undefined || reasoningEntry === undefined) return false;
    level.mutate({ path: path + '/commands/invoke', body: { expectedSessionVersion: control.advanceVersion(sessionVersion), controller: control.binding,
      expectedConfigVersion: configVersion, catalogueDigest: catalogue.data.catalogueDigest, commandName: 'reasoning', arguments: { effort },
      busyPolicy: reasoningEntry.busyPolicy === 'queue-at-idle' ? 'queue-at-idle' : 'reject' } satisfies Control['CommandInvoke'] });
    return true;
  }
  const endChain = (id: number, end: ChainEnd) => setChain(current => current?.id === id && current.phase === 'waiting' ? { ...current, phase: 'skipped', end } : current);
  function save() {
    if (!control.binding || saving || blocked) return;
    const id = ++chainIds.current;
    if (!sendsConfig && pick !== null) {
      action.reset();
      const sent = sendLevel(pick, draft.sessionVersion, draft.configVersion);
      setChain({ id, level: pick, afterConfig: false, configVersion: draft.configVersion, phase: sent ? 'sent' : 'skipped', ...(sent ? {} : { end: 'not-sent' as const }) });
      return;
    }
    level.reset(); setChain(sendsLevel && pick !== null ? { id, level: pick, afterConfig: true, configVersion: draft.configVersion, phase: 'waiting' } : null);
    action.mutate({ method: 'PUT', path: path + '/config', body: { expectedSessionVersion: control.advanceVersion(draft.sessionVersion), controller: control.binding,
      expectedConfigVersion: draft.configVersion, baselineCandidateId: draft.baselineCandidateId, reasoningEffort: carried ?? stored, routing: draft.routing,
      busyPolicy: draft.busyPolicy } satisfies Control['ConfigChange'] });
  }
  // The level follows once the configuration change has applied and this panel holds the record it produced.
  const configFailed = action.isError || configStatus === 'rejected';
  // Review r5 (architecture F-003): lease liveness is the controller hook's; a renewal is not a loss.
  const leaseLost = waiting !== null && control.lost;
  const ready = control.active && configStatus === 'applied' && appliedConfig !== null && record.config.configVersion >= appliedConfig && !catalogue.isFetching;
  const followUp = useRef(sendLevel); followUp.current = sendLevel;
  const end = useRef(endChain); end.current = endChain;
  const refetchOperation = useRef(observed.refetch); refetchOperation.current = observed.refetch;
  useEffect(() => {
    if (waiting === null) return;
    if (configFailed) { end.current(waiting.id, 'config-failed'); return; }
    if (observed.error && configStatus !== 'applied') { end.current(waiting.id, 'follow-failed'); return; }
    if (queueEnd !== null) { end.current(waiting.id, queueEnd); return; }
    if (leaseLost) { end.current(waiting.id, 'no-control'); return; }
    if (!ready) return;
    const sent = followUp.current(waiting.level, record.version, record.config.configVersion);
    setChain(current => current?.id === waiting.id && current.phase === 'waiting'
      ? { ...current, phase: sent ? 'sent' : 'skipped', ...(sent ? { sentVersion: record.version } : { end: 'not-sent' as const }) } : current);
  }, [waiting, configFailed, observed.error, configStatus, queueEnd, leaseLost, ready, record.version, record.config.configVersion]);
  // Review r5 (root A2), r6 (root E): the Hub keeps the change carded after an accepted answer until the machine's receipt,
  // so an unanswered card ends the wait at its deadline, and one this panel sent an answer for that the Hub did not
  // refuse only when it is still carded a grace period later (cardEndsAt).
  const card = configStatus === 'confirmation-required' ? receipt?.confirmation ?? null : null;
  const cardExpiresAt = card?.expiresAt;
  const cardAnswered = card !== null && answers.of(card) !== undefined;
  useEffect(() => {
    if (waitingId === null || cardExpiresAt === undefined) return;
    const delay = Math.max(0, cardEndsAt(cardExpiresAt, cardAnswered) - Date.now());
    if (delay > MAX_TIMER_MS) return;
    let live = true;
    const timer = setTimeout(() => {
      if (!cardAnswered) { end.current(waitingId, 'config-expired'); return; }
      void refetchOperation.current().then(result => { if (live && !result.isError && result.data?.status === 'confirmation-required') end.current(waitingId, 'confirm-lapsed'); });
    }, delay);
    return () => { live = false; clearTimeout(timer); };
  }, [waitingId, cardExpiresAt, cardAnswered]);
  // Another configuration change applied first: one pinned to the older config version can no longer apply (a direct one
  // is refused as stale, a queued one is suspended). The operation is read again after the move, so this save's own applied
  // change, whose record may arrive before its receipt, is not taken for another one.
  const moved = waiting !== null && record.config.configVersion > waiting.configVersion;
  const followed = configStatus !== undefined && configStatus !== 'applied';
  useEffect(() => {
    if (!moved || waitingId === null || !followed) return;
    let live = true;
    void refetchOperation.current().then(result => { if (live && !result.isError && result.data?.status !== 'applied') end.current(waitingId, 'superseded'); });
    return () => { live = false; };
  }, [moved, waitingId, followed, record.config.configVersion]);
  // Review r5 (frontend F-501): a level sent the moment its change applied can meet the session's slot taken by another
  // operation (this panel's lease renewal, for one) or a session version that just moved. It is sent once more when the
  // session's record moves, or after LEVEL_RETRY_MS.
  const latest = useRef(record); latest.current = record;
  useEffect(() => {
    if (!retryPending || chain === null) return;
    const id = chain.id; const effort = chain.level;
    const resend = () => {
      const now = latest.current; const sent = followUp.current(effort, now.version, now.config.configVersion);
      setChain(current => current?.id === id ? { ...current, retried: true, sentVersion: now.version, ...(sent ? {} : { phase: 'skipped' as const, end: 'not-sent' as const }) } : current);
    };
    if (record.version !== chain.sentVersion) { resend(); return; }
    const timer = setTimeout(resend, LEVEL_RETRY_MS);
    return () => clearTimeout(timer);
  }, [retryPending, chain, record.version]);
  // An applied level ends the edit: the selector follows the session again.
  const levelStatus = levelReceipt?.status; const levelOperation = levelReceipt?.operationId;
  const clearPick = useRef(setDraft); clearPick.current = setDraft;
  useEffect(() => { if (levelStatus === 'applied') clearPick.current(current => ({ ...current, reasoningEffort: null })); }, [levelStatus, levelOperation]);
  const levelFailed = (level.isError && !retryPending) || levelStatus === 'rejected' || levelStatus === 'recovery-required';
  // Review r5 (UX-203), r6 (architecture F-001): the refusal names the cause the host reported in the outcome's errorCode (a
  // final outcome does not change), and the operator's own Deny as such. The session's state at the time says nothing of it.
  const levelCause = levelCauseOf(answers.denied(levelReceipt?.operationId), levelReceipt);
  const readFailure = inForce.level.state === 'failed' ? inForce.level : null;
  const showRead = reasoningEntry !== undefined && pick === null && !switching && !(inForce.level.state === 'known' && inForce.level.source === 'config');
  const again = inForce.level.state === 'failed' || inForce.level.state === 'outdated' || inForce.level.state === 'known';
  const noSharedLevel = mustPick && routing.data !== undefined && offered.length === 0;
  // Review r6 (UX-302): a pick on a session that takes no `reasoning` command, with the forced state lifted, has nowhere to go.
  // Beside a configuration fault it is not named: Save waits for the fault, and the forced state may return once it is gone.
  const pickHasNoCommand = pick !== null && fault === null && sendsLevel && noCommand && !pickUnavailable;
  // Review r5 (UX-202): one alert for the level field, naming the empty option as it is labelled in that state.
  const levelAlert = mustPick
    ? noSharedLevel ? t('noSharedLevel') : pickUnavailable ? t('reasoningPickUnavailableForced', { level: pick, stored }) : t('storedLevelUnpublished', { level: stored })
    : pickUnavailable ? t('reasoningPickUnavailable', { level: pick }) : pickHasNoCommand ? t('reasoningPickNoCommand') : null;
  const candidateLabel = (id: string) => { const listed = routing.data?.candidates.find(c => c.candidateId === id); return listed ? listed.providerId + '/' + listed.modelId : id; };
  const faultCopy = (value: ConfigurationFault) => value.kind === 'digest' ? t('configFaultDigest')
    : value.kind === 'profile' ? t('configFaultProfile', { profile: value.profileId })
    : value.kind === 'candidate' ? t('configFaultCandidate', { candidate: candidateLabel(value.candidateId), reason: t(FAULT_REASON_COPY.get(value.reason) ?? 'configFaultReasonOther') })
    : t('configFaultFallback', { candidate: candidateLabel(value.candidateId) });
  return <Panel title={t('settings')}>
    <Feedback query={routing} />
    <Field label={t('baseline')} hint={candidate && t('baselineModelDetails', { privacy: candidate.privacyClass, cost: candidate.costClass })}>
      <Select value={draft.baselineCandidateId} onChange={event => setDraft({ ...draft, baselineCandidateId: event.target.value })}>
        {routing.data?.candidates.map(option => (
          <option key={option.candidateId} value={option.candidateId} disabled={!option.available}>
            {option.providerId}/{option.modelId}{!option.available && ' · ' + t(FAULT_REASON_COPY.get(option.reason) ?? 'configFaultReasonOther')}
          </option>
        ))}
      </Select>
    </Field>
    <Field live label={t('reasoning')} hint={<LevelHint level={inForce.level} picked={pick !== null && !pickUnavailable} switching={switching} command={catalogue.data === undefined || reasoningEntry !== undefined}
      mustPick={mustPick} fault={fault !== null} carriedOnly={carriedOnly} />}>
      <Select value={pick ?? ''} disabled={!selectable} onChange={event => {
        const effort = offered.find(value => value === event.target.value);
        setDraft({ ...draft, reasoningEffort: effort ?? null });
      }}>
        <option value="">{t(mustPick ? 'reasoningChoose' : 'reasoningKeep')}</option>
        {offered.map(effort => <option key={effort} value={effort}>{effort}</option>)}
        {pick !== null && !offered.includes(pick) && <option value={pick} disabled>{pickUnavailable ? t('reasoningUnavailableOption', { level: pick }) : pick}</option>}
      </Select>
    </Field>
    {levelAlert !== null && <Notice tone="error">{levelAlert}</Notice>}
    {readFailure && <Notice tone="error">{readFailure.code === null ? errorMessage(readFailure.error) : readFailure.code === 'unanswered' ? t('reasoningReadUnanswered') : t('reasoningReadRefused', { code: readFailure.code })}</Notice>}
    {showRead && <div><Button variant="secondary" disabled={!inForce.canRead || sending} onClick={inForce.read}>{t(again ? 'reasoningReadAgain' : 'reasoningRead')}</Button></div>}
    <label className="flex gap-3 text-sm"><input type="checkbox" checked={draft.routing.enabled} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, enabled: e.target.checked } })} />{t('routing')}</label>
    <Field label={t('routingProfile')}><Select value={draft.routing.profileId} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, profileId: e.target.value } })}>{routing.data?.profileIds.map(p => <option key={p} value={p}>{p}</option>)}</Select></Field>
    <Field label={t('candidates')}><Select multiple value={draft.routing.candidateIds} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, candidateIds: Array.from(e.target.selectedOptions, o => o.value) } })}>{routing.data?.candidates.map(c => <option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field>
    <Field label={t('fallback')}><Select value={draft.routing.fallbackCandidateId} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, fallbackCandidateId: e.target.value } })}>{routing.data?.candidates.map(c => <option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field>
    <Field label={t('busyPolicy')}><Select value={draft.busyPolicy} onChange={e => setDraft({ ...draft, busyPolicy: e.target.value === 'queue-at-idle' ? 'queue-at-idle' : 'reject' })}><option value="reject">{t('reject')}</option><option value="queue-at-idle">{t('queueAtIdle')}</option></Select></Field>
    {stale && <Notice>{t('stale')}<Button variant="secondary" onClick={() => { setChain(null); setDraft({ ...draft, reasoningEffort: null, sessionVersion: record.version, configVersion: record.config.configVersion }); }}>{t('rebase')}</Button></Notice>}
    {fault !== null && <Notice tone="error">{faultCopy(fault)}</Notice>}
    <Button disabled={!control.active || stale || saving || !candidate?.available || draft.routing.candidateIds.length === 0 || blocked} onClick={save}>{t('saveConfig')}</Button>
    {chain?.afterConfig && <p className="text-sm font-medium">{t('configStep')}</p>}
    <ActionFeedback action={{ ...action, data: receipt, error: action.error ?? observed.error }} />
    {receipt?.confirmation && <Confirmation key={receipt.confirmation.confirmationId} card={receipt.confirmation} record={record} control={control} kind="config"
      answer={answers.of(receipt.confirmation)} onSent={decision => answers.given(receipt.confirmation!, decision)}
      onFailed={error => {
        answers.failed(receipt.confirmation!, error);
        if (waitingId !== null && endsCard(error)) endChain(waitingId, 'confirm-refused');
      }} />}
    {chain && <>
      <p className="text-sm font-medium">{t('levelStep', { level: chain.level })}</p>
      {chain.phase === 'waiting' && <Notice>{t('levelWaiting')}</Notice>}
      {chain.phase === 'skipped' && <Notice tone="error">{t(CHAIN_END_COPY[chain.end ?? 'config-failed'])}</Notice>}
      {chain.phase === 'sent' && <ActionFeedback action={{ ...level, data: levelReceipt, error: retryPending ? null : level.error ?? levelObserved.error }} />}
      {chain.phase === 'sent' && levelFailed && <Notice tone="error">{t(LEVEL_FAILURE_COPY[levelCause][chain.afterConfig ? 1 : 0])}</Notice>}
      {chain.phase === 'sent' && levelReceipt?.confirmation && <Confirmation key={levelReceipt.confirmation.confirmationId} card={levelReceipt.confirmation} record={record} control={control} kind="commands"
        answer={answers.of(levelReceipt.confirmation)} onSent={decision => answers.given(levelReceipt.confirmation!, decision)}
        onFailed={error => answers.failed(levelReceipt.confirmation!, error)} />}
    </>}
  </Panel>;
}
export function Commands({record,control,onOutcome,visible=true,focusToken=0,initialSearch,confirmationTarget}:{record:Control['SessionRecord'];control:Controller;onOutcome?:CommandOutcomeListener;visible?:boolean;focusToken?:number;initialSearch?:string | undefined;confirmationTarget?:HTMLDivElement|null}){const{t}=useTranslation('remote');const hub=useHub();const path=sessionPath(record.projectId,record.sessionId);const query=useRemoteQuery<Control['CommandCatalogue']>(['catalogue',record.sessionId],path+'/commands');const[name,setName]=useState('');const[association,setAssociation]=useState<Control['FlowAssociation']|null>(null);const[draft,setDraft]=useDraft(`remote-command:${hub.scopeKey}:${record.projectId}:${record.sessionId}`,{args:'{}',sessionVersion:record.version,configVersion:record.config.configVersion,catalogueDigest:''});const action=useRemoteAction<Control['CommandOutcome']>();const observed=useAppliedReceipt(record,action.data);const receipt=observed.data??action.data;const answers=useCardAnswers();const slotHeld=holdsSlot(action.data,receipt,observed.error!==null,record,answers.of(receipt?.confirmation)!==undefined);const queryClient=useQueryClient();const invokedAt=useRef('');const anchor=useRef<number|undefined>(undefined);useEffect(()=>{if(receipt)onOutcome?.(receipt,invokedAt.current||new Date().toISOString(),anchor.current);},[receipt,onOutcome]);const[invalid,setInvalid]=useState(false);const entry=query.data?.entries.find(e=>e.commandName===name);const stale=control.advanceVersion(draft.sessionVersion)!==record.version||draft.configVersion!==record.config.configVersion||!!draft.catalogueDigest&&draft.catalogueDigest!==query.data?.catalogueDigest;const allowed=entry?.availability==='available'&&entry.confirmation!=='local-only'&&entry.mutationClass!=='sensitive-setup'&&entry.states.some(s=>s===record.state)&&(record.state!=='busy'||entry.mutationClass==='read'&&entry.busyPolicy==='read-only'||entry.mutationClass==='session'&&isOwnedControlCommand(entry.commandName));
 const [search, setSearch] = useState("");
 useEffect(() => {
   setSearch(initialSearch ?? "");
 }, [initialSearch, focusToken]);
 const searchInput = useRef<HTMLInputElement>(null);
 useEffect(() => {
   if (visible) searchInput.current?.focus();
 }, [visible, focusToken]);
 const needle = search.trim().replace(/^\//, "").toLowerCase();
 const matches = query.data?.entries.filter(item =>
   item.commandName.toLowerCase().includes(needle) || item.summary.toLowerCase().includes(needle)
 );
 const options = entry && !matches?.includes(entry) ? [entry, ...(matches ?? [])] : matches;
 function invoke(){if(!allowed||stale||action.isPending||slotHeld||!control.active||!entry||!control.binding||!query.data||entry.mutationClass==='workspace'&&!association)return;let args:Control['BoundedJson'];try{args=JSON.parse(draft.args) as Control['BoundedJson'];if(new TextEncoder().encode(draft.args).length>32768)throw new SyntaxError();}catch{setInvalid(true);return;}setInvalid(false);invokedAt.current=new Date().toISOString();anchor.current=Math.max(record.historyCursor,latestHistoryCursor(queryClient.getQueryData<InfiniteData<Control['HistoryPage']>>(historyQueryKey(hub.scopeKey,record.projectId,record.sessionId))));action.mutate({path:path+'/commands/invoke',body:{expectedSessionVersion:control.advanceVersion(draft.sessionVersion),controller:control.binding,expectedConfigVersion:draft.configVersion,catalogueDigest:draft.catalogueDigest||query.data.catalogueDigest,commandName:entry.commandName,arguments:args,busyPolicy:entry.busyPolicy==='queue-at-idle'?'queue-at-idle':'reject',...(entry.mutationClass==='workspace'&&association?{association}:{})} satisfies Control['CommandInvoke']});}
 const confirmation = receipt?.confirmation
   ? <Confirmation key={receipt.confirmation.confirmationId} card={receipt.confirmation}
       record={record} control={control} kind="commands" answer={answers.of(receipt.confirmation)}
       onSent={decision => answers.given(receipt.confirmation!, decision)} onFailed={error => answers.failed(receipt.confirmation!, error)} />
   : null;
 return <Panel title={t('commands')}><Feedback query={query}/>
 <Field label={t('searchCommands')}><Input ref={searchInput} type="search" value={search} onChange={event => setSearch(event.target.value)} /></Field>
 {matches?.length === 0 && <Notice>{t('noCommandsFound')}</Notice>}
 <Field label={t('command')}><Select value={name} onChange={e=>{setName(e.target.value);setAssociation(null);setDraft({...draft,args:'{}',catalogueDigest:query.data?.catalogueDigest??''});}}><option value="">{t('choose')}</option>{options?.map(e=><option key={e.commandName} value={e.commandName}>{e.commandName} · {e.availability}</option>)}</Select></Field>{entry&&<><p className="break-words text-sm">{entry.summary} · {entry.reason}</p><details><summary className="text-sm">{t('arguments')}</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(entry.inputSchema,null,2)}</pre></details><Field label={t('arguments')} hint={t('secretWarning')}><Textarea value={draft.args} maxLength={32768} onChange={e=>setDraft({...draft,args:e.target.value})}/></Field></>}{entry?.mutationClass==='workspace'&&<AssociationPicker projectId={record.projectId} onChange={setAssociation}/>} {invalid&&<Notice tone="error">{t('required')}</Notice>}{stale&&<Notice>{t('stale')}<Button variant="secondary" onClick={()=>setDraft({...draft,sessionVersion:record.version,configVersion:record.config.configVersion,catalogueDigest:query.data?.catalogueDigest??''})}>{t('rebase')}</Button></Notice>}<Button disabled={!control.active||!allowed||stale||action.isPending||slotHeld||entry?.mutationClass==='workspace'&&!association} onClick={invoke}>{t('invoke')}</Button><ActionFeedback action={{...action,data:receipt,error:action.error??observed.error}}/>{confirmationTarget ? createPortal(confirmation, confirmationTarget) : confirmation}</Panel>;
}
