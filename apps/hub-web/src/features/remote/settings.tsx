import { useEffect, useRef } from 'react';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { isOwnedControlCommand } from '../../../../../src/remote-control/owned-controls';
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
import { ApiError, errorMessage } from '../../api/client';
/** `onRefused` hears the Hub's refusal of an answer (an HTTP error), which leaves the original operation where it was. */
export function Confirmation({card,record,control,kind,onRefused}:{card:Control['CommandConfirmationRequest'];record:Control['SessionRecord'];control:Controller;kind:'config'|'commands';onRefused?:(error:unknown)=>void}){const{t}=useTranslation('remote');const action=useRemoteAction();const expired=Date.parse(card.expiresAt)<=Date.now();const allowed=control.active&&control.binding?.controllerLeaseId===card.controller.controllerLeaseId&&control.binding.expectedControllerVersion===card.controller.expectedControllerVersion&&!expired&&card.expectedConfigVersion===record.config.configVersion;
 function answer(decision:'allow-once'|'deny'){if(!allowed||!control.binding||Date.parse(card.expiresAt)<=Date.now())return;action.mutate({path:sessionPath(record.projectId,record.sessionId)+'/'+kind+'/confirm',body:{expectedSessionVersion:record.version,controller:control.binding,confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision} satisfies Control['CommandConfirmation']},{onError:error=>onRefused?.(error)});}
 return <Panel title={t('confirmation')}><p className="break-words">{card.summary}</p><p>{t('cost')}: {card.costEffect}</p><p>{t('privacy')}: {card.privacyEffect}</p><code className="block break-all text-xs">{card.operationDigest}</code><p className="text-sm">{card.expiresAt}</p>{expired&&<Notice tone="error">{t('expired')}</Notice>}<div className="flex flex-wrap gap-2"><Button disabled={!allowed||action.isPending} onClick={()=>answer('allow-once')}>{t('allowOnce')}</Button><Button variant="danger" disabled={!allowed||action.isPending} onClick={()=>answer('deny')}>{t('deny')}</Button></div><ActionFeedback action={action}/></Panel>;
}
type SettingsDraft = { sessionVersion: number; configVersion: number; baselineCandidateId: string; reasoningEffort: Effort | null;
  routing: Control['SessionConfig']['routing']; busyPolicy: 'reject' | 'queue-at-idle' };
/** Why a level that waited on the configuration change was not sent. Each one ends the wait and is shown to the operator. */
type ChainEnd = 'config-failed' | 'config-expired' | 'confirm-refused' | 'superseded' | 'follow-failed' | 'no-control' | 'not-sent';
/**
 * One save is up to two operations. The configuration change carries the stored level, which the host keeps; the level
 * the operator picked travels as the `reasoning` command, the only operation that makes it the session's choice. When the
 * selected models do not offer the stored level (owner «Вынужденная смена»), the change carries the pick instead, which the
 * host stores without making it a choice, and the `reasoning` command then makes it one.
 * With both, the level waits until the configuration change has applied (the Hub admits one pending operation per
 * session). Every way the change can stop short of applying ends the wait with a named outcome (`ChainEnd`), so Save is
 * never held by a change that will not apply.
 */
type SaveChain = { id: number; level: Effort; afterConfig: boolean; configVersion: number; leaseId: string; phase: 'waiting' | 'sent' | 'skipped'; end?: ChainEnd };
const CHAIN_END_COPY: Record<ChainEnd, string> = { 'config-failed': 'levelSkipped', 'config-expired': 'levelSkippedExpired', 'confirm-refused': 'levelSkippedConfirmRefused',
  superseded: 'levelSkippedSuperseded', 'follow-failed': 'levelSkippedFollowFailed', 'no-control': 'levelSkippedNoControl', 'not-sent': 'levelSkippedNotSent' };
/** The longest delay a browser timer keeps; a later deadline would fire at once. */
const MAX_TIMER_MS = 0x7fffffff;
const sameRouting = (a: Control['SessionConfig']['routing'], b: Control['SessionConfig']['routing']) => a.enabled === b.enabled
  && a.profileId === b.profileId && a.fallbackCandidateId === b.fallbackCandidateId && [...a.candidateIds].sort().join('\n') === [...b.candidateIds].sort().join('\n');
type LevelTarget = Pick<Control['SessionConfig'], 'baselineCandidateId' | 'routing' | 'policyDigest' | 'capabilityDigest'>;
/**
 * Whether the host admits `effort` for this configuration: the same test as `routing.validate` (src/session/routing.ts),
 * which the host runs on the configuration a `reasoning` command or a configuration change produces. The baseline and
 * every routing candidate must be listed, available, free of a reason and publish the level; the fallback must be a
 * routing candidate; the profile and both digests must match. An unknown candidate offers nothing, as on the host.
 */
export function acceptsLevel(availability: Control['RoutingAvailability'] | undefined, target: LevelTarget, effort: Effort): boolean {
  if (availability === undefined) return false;
  const available = (id: string) => availability.candidates.some(candidate => candidate.candidateId === id && candidate.available
    && candidate.reason === 'none' && candidate.reasoningEfforts.includes(effort));
  return target.policyDigest === availability.policyDigest && target.capabilityDigest === availability.capabilityDigest
    && availability.profileIds.includes(target.routing.profileId)
    && available(target.baselineCandidateId)
    && target.routing.candidateIds.every(available)
    && target.routing.candidateIds.includes(target.routing.fallbackCandidateId);
}
function LevelHint({ level, picked, switching, command, mustPick }: { level: LevelInForce; picked: boolean; switching: boolean; command: boolean; mustPick: boolean }) {
  const { t } = useTranslation('remote');
  if (!command) return <>{t('reasoningNoCommand')}</>;
  if (mustPick) return <>{t('reasoningMustPick')}</>;
  if (picked) return <>{t('reasoningPicked')}</>;
  if (switching) return <>{t('reasoningAfterSwitch')}</>;
  if (level.state === 'known') return <>{t('reasoningInForce', { level: level.effort })}</>;
  return <>{t({ unread: 'reasoningUnread', outdated: 'reasoningOutdated', reading: 'reasoningReading', 'no-control': 'reasoningNoControl', failed: 'reasoningReadFailed' }[level.state])}</>;
}
/** A refusal of the configuration card's answer means the card can no longer be answered; a conflict over an answer already given does not. */
const refusesCard = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'payload-conflict';
const terminalOutcome = (outcome: Control['CommandOutcome']) => outcome.status === 'applied' || outcome.status === 'rejected' || outcome.status === 'recovery-required';
export function Settings({ record, control }: { record: Control['SessionRecord']; control: Controller }) {
  const hub = useHub(); const { t } = useTranslation('remote'); const path = sessionPath(record.projectId, record.sessionId);
  const routing = useRemoteQuery<Control['RoutingAvailability']>(['routing', record.sessionId], path + '/routing');
  const catalogue = useRemoteQuery<Control['CommandCatalogue']>(['catalogue', record.sessionId], path + '/commands');
  const action = useRemoteAction<Control['ConfigReceipt']>(); const observed = useAppliedReceipt(record, action.data); const receipt = observed.data ?? action.data;
  const level = useRemoteAction<Control['CommandOutcome']>(); const levelObserved = useAppliedReceipt(record, level.data, terminalOutcome); const levelReceipt = levelObserved.data ?? level.data;
  const [chain, setChain] = useState<SaveChain | null>(null);
  const chainIds = useRef(0);
  const [draft, setDraft] = useDraft<SettingsDraft>(`remote-settings:${hub.scopeKey}:${record.projectId}:${record.sessionId}`, { sessionVersion: record.version, configVersion: record.config.configVersion,
    baselineCandidateId: record.config.baselineCandidateId, reasoningEffort: null, routing: record.config.routing, busyPolicy: 'reject' });
  const stale = control.advanceVersion(draft.sessionVersion) !== record.version || draft.configVersion !== record.config.configVersion;
  const candidate = routing.data?.candidates.find(c => c.candidateId === draft.baselineCandidateId);
  const inForce = useReasoningInForce(record, control);
  const entries = catalogue.data?.entries;
  const reasoningEntry = Array.isArray(entries) ? entries.find(e => e.commandName === 'reasoning' && e.availability === 'available') : undefined;
  // Review r3 (FE-003, owner «Командой reasoning»): `reasoningEffort` is the pick of this edit only; null means untouched.
  // Review r4 (F-001): a touched pick always travels as the `reasoning` command. Only that command makes a level the
  // session's choice, and the panel cannot tell whether the session already chose the level it reads in force.
  const stored = record.config.reasoningEffort; const pick = draft.reasoningEffort;
  const switching = draft.baselineCandidateId !== record.config.baselineCandidateId;
  const configChanges = switching || !sameRouting(draft.routing, record.config.routing);
  // Review r4 (architecture F-001): the selector offers only levels the host admits for the draft configuration.
  const target: LevelTarget = { baselineCandidateId: draft.baselineCandidateId, routing: draft.routing, policyDigest: record.config.policyDigest, capabilityDigest: record.config.capabilityDigest };
  const accepts = (effort: Effort) => acceptsLevel(routing.data, target, effort);
  const offered = (candidate?.reasoningEfforts ?? []).filter(accepts);
  // A pick the draft configuration does not admit is kept and shown as unavailable, and it blocks Save: it is never sent.
  const pickUnavailable = pick !== null && routing.data !== undefined && !offered.includes(pick);
  const sendsLevel = pick !== null;
  const sendsConfig = !sendsLevel || configChanges;
  // «Вынужденная смена»: the Hub refuses a configuration change whose candidates do not publish the level it carries. When a
  // changed baseline or routing does not admit the stored level, the change carries the operator's pick. An unchanged
  // configuration never carries another level (owner «Отклонять»: the host refuses a change of the level alone).
  const storedUnpublished = configChanges && !accepts(stored);
  const carried = storedUnpublished && pick !== null && offered.includes(pick) ? pick : null;
  const mustPick = storedUnpublished && carried === null;
  // Review r4 (FE4-003): the panel's own read holds the session's single pending slot on the Hub, so Save waits for it.
  const reading = inForce.level.state === 'reading';
  const sending = action.isPending || level.isPending || chain?.phase === 'waiting';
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
    if (!control.binding || saving || mustPick || pickUnavailable || (sendsLevel && reasoningEntry === undefined)) return;
    const id = ++chainIds.current; const leaseId = control.binding.controllerLeaseId;
    if (!sendsConfig && pick !== null) {
      action.reset();
      const sent = sendLevel(pick, draft.sessionVersion, draft.configVersion);
      setChain({ id, level: pick, afterConfig: false, configVersion: draft.configVersion, leaseId, phase: sent ? 'sent' : 'skipped', ...(sent ? {} : { end: 'not-sent' as const }) });
      return;
    }
    level.reset(); setChain(pick !== null ? { id, level: pick, afterConfig: true, configVersion: draft.configVersion, leaseId, phase: 'waiting' } : null);
    action.mutate({ method: 'PUT', path: path + '/config', body: { expectedSessionVersion: control.advanceVersion(draft.sessionVersion), controller: control.binding,
      expectedConfigVersion: draft.configVersion, baselineCandidateId: draft.baselineCandidateId, reasoningEffort: carried ?? stored, routing: draft.routing,
      busyPolicy: draft.busyPolicy } satisfies Control['ConfigChange'] });
  }
  // The level follows once the configuration change has applied and this panel holds the record it produced.
  const configStatus = receipt?.status; const appliedConfig = receipt?.configVersion ?? null;
  const configFailed = action.isError || configStatus === 'rejected';
  const waiting = chain?.phase === 'waiting' && chain.afterConfig ? chain : null; const waitingId = waiting?.id ?? null;
  const holder = record.controller;
  // Control is lost when this panel holds no live lease and the session no longer shows the lease the save was made under.
  // A renewal briefly leaves the panel inactive under the same lease; the level waits through it.
  const leaseLost = waiting !== null && !control.active && (control.failed || holder?.controllerLeaseId !== waiting.leaseId || holder.state !== 'held' || Date.parse(holder.expiresAt) <= Date.now());
  const ready = control.active && configStatus === 'applied' && appliedConfig !== null && record.config.configVersion >= appliedConfig && !catalogue.isFetching;
  const followUp = useRef(sendLevel); followUp.current = sendLevel;
  const end = useRef(endChain); end.current = endChain;
  useEffect(() => {
    if (waiting === null) return;
    if (configFailed) { end.current(waiting.id, 'config-failed'); return; }
    if (observed.error && configStatus !== 'applied') { end.current(waiting.id, 'follow-failed'); return; }
    if (leaseLost) { end.current(waiting.id, 'no-control'); return; }
    if (!ready) return;
    const sent = followUp.current(waiting.level, record.version, record.config.configVersion);
    setChain(current => current?.id === waiting.id && current.phase === 'waiting' ? { ...current, phase: sent ? 'sent' : 'skipped', ...(sent ? {} : { end: 'not-sent' as const }) } : current);
  }, [waiting, configFailed, observed.error, configStatus, leaseLost, ready, record.version, record.config.configVersion]);
  // A configuration card that expires unanswered leaves the operation where it is: nothing on the Hub or the host moves it.
  const card = configStatus === 'confirmation-required' ? receipt?.confirmation ?? null : null;
  const cardExpiresAt = card?.expiresAt;
  useEffect(() => {
    if (waitingId === null || cardExpiresAt === undefined) return;
    const delay = Math.max(0, Date.parse(cardExpiresAt) - Date.now());
    if (delay > MAX_TIMER_MS) return;
    const timer = setTimeout(() => end.current(waitingId, 'config-expired'), delay);
    return () => clearTimeout(timer);
  }, [waitingId, cardExpiresAt]);
  // Another configuration change applied first: one pinned to the older config version can no longer apply (a direct one
  // is refused as stale, a queued one is suspended). The operation is read again after the move, so this save's own applied
  // change, whose record may arrive before its receipt, is not taken for another one.
  const moved = waiting !== null && record.config.configVersion > waiting.configVersion;
  const refetchOperation = useRef(observed.refetch); refetchOperation.current = observed.refetch;
  const followed = configStatus !== undefined && configStatus !== 'applied';
  useEffect(() => {
    if (!moved || waitingId === null || !followed) return;
    let live = true;
    void refetchOperation.current().then(result => { if (live && !result.isError && result.data?.status !== 'applied') end.current(waitingId, 'superseded'); });
    return () => { live = false; };
  }, [moved, waitingId, followed, record.config.configVersion]);
  // An applied level ends the edit: the selector follows the session again.
  const levelStatus = levelReceipt?.status; const levelOperation = levelReceipt?.operationId;
  const clearPick = useRef(setDraft); clearPick.current = setDraft;
  useEffect(() => { if (levelStatus === 'applied') clearPick.current(current => ({ ...current, reasoningEffort: null })); }, [levelStatus, levelOperation]);
  const levelFailed = level.isError || levelStatus === 'rejected' || levelStatus === 'recovery-required';
  const readFailure = inForce.level.state === 'failed' ? inForce.level : null;
  const showRead = reasoningEntry !== undefined && pick === null && !switching && !(inForce.level.state === 'known' && inForce.level.source === 'config');
  const again = inForce.level.state === 'failed' || inForce.level.state === 'outdated' || inForce.level.state === 'known';
  const noSharedLevel = mustPick && routing.data !== undefined && offered.length === 0;
  return <Panel title={t('settings')}>
    <Feedback query={routing} />
    <Field label={t('baseline')} hint={candidate && t('baselineModelDetails', { privacy: candidate.privacyClass, cost: candidate.costClass })}>
      <Select value={draft.baselineCandidateId} onChange={event => setDraft({ ...draft, baselineCandidateId: event.target.value })}>
        {routing.data?.candidates.map(option => (
          <option key={option.candidateId} value={option.candidateId} disabled={!option.available}>
            {option.providerId}/{option.modelId}{!option.available && ' · ' + option.reason}
          </option>
        ))}
      </Select>
    </Field>
    <Field live label={t('reasoning')} hint={<LevelHint level={inForce.level} picked={pick !== null && !pickUnavailable} switching={switching} command={catalogue.data === undefined || reasoningEntry !== undefined} mustPick={mustPick} />}>
      <Select value={pick ?? ''} disabled={reasoningEntry === undefined} onChange={event => {
        const effort = offered.find(value => value === event.target.value);
        setDraft({ ...draft, reasoningEffort: effort ?? null });
      }}>
        <option value="">{t(mustPick ? 'reasoningChoose' : 'reasoningKeep')}</option>
        {offered.map(effort => <option key={effort} value={effort}>{effort}</option>)}
        {pick !== null && !offered.includes(pick) && <option value={pick} disabled>{t('reasoningUnavailableOption', { level: pick })}</option>}
      </Select>
    </Field>
    {pickUnavailable && <Notice tone="error">{t('reasoningPickUnavailable', { level: pick })}</Notice>}
    {readFailure && <Notice tone="error">{readFailure.code === null ? errorMessage(readFailure.error) : t('reasoningReadRefused', { code: readFailure.code })}</Notice>}
    {showRead && <div><Button variant="secondary" disabled={!inForce.canRead || sending} onClick={inForce.read}>{t(again ? 'reasoningReadAgain' : 'reasoningRead')}</Button></div>}
    <label className="flex gap-3 text-sm"><input type="checkbox" checked={draft.routing.enabled} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, enabled: e.target.checked } })} />{t('routing')}</label>
    <Field label={t('routingProfile')}><Select value={draft.routing.profileId} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, profileId: e.target.value } })}>{routing.data?.profileIds.map(p => <option key={p} value={p}>{p}</option>)}</Select></Field>
    <Field label={t('candidates')}><Select multiple value={draft.routing.candidateIds} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, candidateIds: Array.from(e.target.selectedOptions, o => o.value) } })}>{routing.data?.candidates.map(c => <option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field>
    <Field label={t('fallback')}><Select value={draft.routing.fallbackCandidateId} onChange={e => setDraft({ ...draft, routing: { ...draft.routing, fallbackCandidateId: e.target.value } })}>{routing.data?.candidates.map(c => <option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field>
    <Field label={t('busyPolicy')}><Select value={draft.busyPolicy} onChange={e => setDraft({ ...draft, busyPolicy: e.target.value === 'queue-at-idle' ? 'queue-at-idle' : 'reject' })}><option value="reject">{t('reject')}</option><option value="queue-at-idle">{t('queueAtIdle')}</option></Select></Field>
    {stale && <Notice>{t('stale')}<Button variant="secondary" onClick={() => { setChain(null); setDraft({ ...draft, reasoningEffort: null, sessionVersion: record.version, configVersion: record.config.configVersion }); }}>{t('rebase')}</Button></Notice>}
    {mustPick && <Notice tone="error">{noSharedLevel ? t('noSharedLevel') : t('storedLevelUnpublished', { level: stored })}</Notice>}
    <Button disabled={!control.active || stale || saving || !candidate?.available || draft.routing.candidateIds.length === 0 || mustPick || pickUnavailable || (sendsLevel && reasoningEntry === undefined)} onClick={save}>{t('saveConfig')}</Button>
    {chain?.afterConfig && <p className="text-sm font-medium">{t('configStep')}</p>}
    <ActionFeedback action={{ ...action, data: receipt, error: action.error ?? observed.error }} />
    {receipt?.confirmation && <Confirmation card={receipt.confirmation} record={record} control={control} kind="config"
      onRefused={error => { if (waitingId !== null && refusesCard(error)) endChain(waitingId, 'confirm-refused'); }} />}
    {chain && <>
      <p className="text-sm font-medium">{t('levelStep', { level: chain.level })}</p>
      {chain.phase === 'waiting' && <Notice>{t('levelWaiting')}</Notice>}
      {chain.phase === 'skipped' && <Notice tone="error">{t(CHAIN_END_COPY[chain.end ?? 'config-failed'])}</Notice>}
      {chain.phase === 'sent' && <ActionFeedback action={{ ...level, data: levelReceipt, error: level.error ?? levelObserved.error }} />}
      {chain.phase === 'sent' && levelFailed && <Notice tone="error">{t(chain.afterConfig ? 'levelFailedAfterConfig' : 'levelRefused')}</Notice>}
      {chain.phase === 'sent' && levelReceipt?.confirmation && <Confirmation key={levelReceipt.confirmation.confirmationId} card={levelReceipt.confirmation} record={record} control={control} kind="commands" />}
    </>}
  </Panel>;
}
export function Commands({record,control,onOutcome,visible=true,focusToken=0,initialSearch,confirmationTarget}:{record:Control['SessionRecord'];control:Controller;onOutcome?:CommandOutcomeListener;visible?:boolean;focusToken?:number;initialSearch?:string | undefined;confirmationTarget?:HTMLDivElement|null}){const{t}=useTranslation('remote');const hub=useHub();const path=sessionPath(record.projectId,record.sessionId);const query=useRemoteQuery<Control['CommandCatalogue']>(['catalogue',record.sessionId],path+'/commands');const[name,setName]=useState('');const[association,setAssociation]=useState<Control['FlowAssociation']|null>(null);const[draft,setDraft]=useDraft(`remote-command:${hub.scopeKey}:${record.projectId}:${record.sessionId}`,{args:'{}',sessionVersion:record.version,configVersion:record.config.configVersion,catalogueDigest:''});const action=useRemoteAction<Control['CommandOutcome']>();const observed=useAppliedReceipt(record,action.data);const receipt=observed.data??action.data;const queryClient=useQueryClient();const invokedAt=useRef('');const anchor=useRef<number|undefined>(undefined);useEffect(()=>{if(receipt)onOutcome?.(receipt,invokedAt.current||new Date().toISOString(),anchor.current);},[receipt,onOutcome]);const[invalid,setInvalid]=useState(false);const entry=query.data?.entries.find(e=>e.commandName===name);const stale=control.advanceVersion(draft.sessionVersion)!==record.version||draft.configVersion!==record.config.configVersion||!!draft.catalogueDigest&&draft.catalogueDigest!==query.data?.catalogueDigest;const allowed=entry?.availability==='available'&&entry.confirmation!=='local-only'&&entry.mutationClass!=='sensitive-setup'&&entry.states.some(s=>s===record.state)&&(record.state!=='busy'||entry.mutationClass==='read'&&entry.busyPolicy==='read-only'||entry.mutationClass==='session'&&isOwnedControlCommand(entry.commandName));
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
 function invoke(){if(!allowed||stale||action.isPending||!control.active||!entry||!control.binding||!query.data||entry.mutationClass==='workspace'&&!association)return;let args:Control['BoundedJson'];try{args=JSON.parse(draft.args) as Control['BoundedJson'];if(new TextEncoder().encode(draft.args).length>32768)throw new SyntaxError();}catch{setInvalid(true);return;}setInvalid(false);invokedAt.current=new Date().toISOString();anchor.current=Math.max(record.historyCursor,latestHistoryCursor(queryClient.getQueryData<InfiniteData<Control['HistoryPage']>>(historyQueryKey(hub.scopeKey,record.projectId,record.sessionId))));action.mutate({path:path+'/commands/invoke',body:{expectedSessionVersion:control.advanceVersion(draft.sessionVersion),controller:control.binding,expectedConfigVersion:draft.configVersion,catalogueDigest:draft.catalogueDigest||query.data.catalogueDigest,commandName:entry.commandName,arguments:args,busyPolicy:entry.busyPolicy==='queue-at-idle'?'queue-at-idle':'reject',...(entry.mutationClass==='workspace'&&association?{association}:{})} satisfies Control['CommandInvoke']});}
 const confirmation = receipt?.confirmation
   ? <Confirmation key={receipt.confirmation.confirmationId} card={receipt.confirmation}
       record={record} control={control} kind="commands" />
   : null;
 return <Panel title={t('commands')}><Feedback query={query}/>
 <Field label={t('searchCommands')}><Input ref={searchInput} type="search" value={search} onChange={event => setSearch(event.target.value)} /></Field>
 {matches?.length === 0 && <Notice>{t('noCommandsFound')}</Notice>}
 <Field label={t('command')}><Select value={name} onChange={e=>{setName(e.target.value);setAssociation(null);setDraft({...draft,args:'{}',catalogueDigest:query.data?.catalogueDigest??''});}}><option value="">{t('choose')}</option>{options?.map(e=><option key={e.commandName} value={e.commandName}>{e.commandName} · {e.availability}</option>)}</Select></Field>{entry&&<><p className="break-words text-sm">{entry.summary} · {entry.reason}</p><details><summary className="text-sm">{t('arguments')}</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(entry.inputSchema,null,2)}</pre></details><Field label={t('arguments')} hint={t('secretWarning')}><Textarea value={draft.args} maxLength={32768} onChange={e=>setDraft({...draft,args:e.target.value})}/></Field></>}{entry?.mutationClass==='workspace'&&<AssociationPicker projectId={record.projectId} onChange={setAssociation}/>} {invalid&&<Notice tone="error">{t('required')}</Notice>}{stale&&<Notice>{t('stale')}<Button variant="secondary" onClick={()=>setDraft({...draft,sessionVersion:record.version,configVersion:record.config.configVersion,catalogueDigest:query.data?.catalogueDigest??''})}>{t('rebase')}</Button></Notice>}<Button disabled={!control.active||!allowed||stale||action.isPending||entry?.mutationClass==='workspace'&&!association} onClick={invoke}>{t('invoke')}</Button><ActionFeedback action={{...action,data:receipt,error:action.error??observed.error}}/>{confirmationTarget ? createPortal(confirmation, confirmationTarget) : confirmation}</Panel>;
}
