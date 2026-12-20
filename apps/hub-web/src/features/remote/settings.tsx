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
import { useReasoningInForce } from './reasoning-in-force';
export function Confirmation({card,record,control,kind}:{card:Control['CommandConfirmationRequest'];record:Control['SessionRecord'];control:Controller;kind:'config'|'commands'}){const{t}=useTranslation('remote');const action=useRemoteAction();const expired=Date.parse(card.expiresAt)<=Date.now();const allowed=control.active&&control.binding?.controllerLeaseId===card.controller.controllerLeaseId&&control.binding.expectedControllerVersion===card.controller.expectedControllerVersion&&!expired&&card.expectedConfigVersion===record.config.configVersion;
 function answer(decision:'allow-once'|'deny'){if(!allowed||!control.binding||Date.parse(card.expiresAt)<=Date.now())return;action.mutate({path:sessionPath(record.projectId,record.sessionId)+'/'+kind+'/confirm',body:{expectedSessionVersion:record.version,controller:control.binding,confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision} satisfies Control['CommandConfirmation']});}
 return <Panel title={t('confirmation')}><p className="break-words">{card.summary}</p><p>{t('cost')}: {card.costEffect}</p><p>{t('privacy')}: {card.privacyEffect}</p><code className="block break-all text-xs">{card.operationDigest}</code><p className="text-sm">{card.expiresAt}</p>{expired&&<Notice tone="error">{t('expired')}</Notice>}<div className="flex flex-wrap gap-2"><Button disabled={!allowed||action.isPending} onClick={()=>answer('allow-once')}>{t('allowOnce')}</Button><Button variant="danger" disabled={!allowed||action.isPending} onClick={()=>answer('deny')}>{t('deny')}</Button></div><ActionFeedback action={action}/></Panel>;
}
export function Settings({record,control}:{record:Control['SessionRecord'];control:Controller}){const hub=useHub();const{t}=useTranslation('remote');const path=sessionPath(record.projectId,record.sessionId);const routing=useRemoteQuery<Control['RoutingAvailability']>(['routing',record.sessionId],path+'/routing');const action=useRemoteAction<Control['ConfigReceipt']>();const observed=useAppliedReceipt(record,action.data);const receipt=observed.data??action.data;const[draft,setDraft]=useDraft(`remote-settings:${hub.scopeKey}:${record.projectId}:${record.sessionId}`,{sessionVersion:record.version,configVersion:record.config.configVersion,baselineCandidateId:record.config.baselineCandidateId,reasoningEffort:null as Control['SessionConfig']['reasoningEffort']|null,routing:record.config.routing,busyPolicy:'reject' as 'reject'|'queue-at-idle'});const stale=control.advanceVersion(draft.sessionVersion)!==record.version||draft.configVersion!==record.config.configVersion;const candidate=routing.data?.candidates.find(c=>c.candidateId===draft.baselineCandidateId);
 // Flow 550: the panel starts from the level the next turn sends, not the config's starting level, so a save that leaves it alone changes nothing.
 const inForce=useReasoningInForce(record,control);const reasoningEffort=draft.reasoningEffort??(inForce.known?inForce.effort:null);
 function save(){if(!control.binding||reasoningEffort===null)return;action.mutate({method:'PUT',path:path+'/config',body:{expectedSessionVersion:control.advanceVersion(draft.sessionVersion),controller:control.binding,expectedConfigVersion:draft.configVersion,baselineCandidateId:draft.baselineCandidateId,reasoningEffort,routing:draft.routing,busyPolicy:draft.busyPolicy} satisfies Control['ConfigChange']});}
 return <Panel title={t('settings')}>
   <Feedback query={routing}/>
   <Field
     label={t('baseline')}
     hint={candidate && t('baselineModelDetails', {privacy: candidate.privacyClass, cost: candidate.costClass})}
   >
     <Select
       value={draft.baselineCandidateId}
       onChange={event => setDraft({...draft, baselineCandidateId: event.target.value})}
     >
       {routing.data?.candidates.map(option => (
         <option key={option.candidateId} value={option.candidateId} disabled={!option.available}>
           {option.providerId}/{option.modelId}{!option.available && ' · ' + option.reason}
         </option>
       ))}
     </Select>
   </Field>
   <Field label={t('reasoning')}><Select value={reasoningEffort??''} onChange={e=>{const effort=candidate?.reasoningEfforts.find(v=>v===e.target.value);if(effort)setDraft({...draft,reasoningEffort:effort});}}>{reasoningEffort===null&&<option value="" disabled>{t('reasoningInForceUnknown')}</option>}{candidate?.reasoningEfforts.map(e=><option key={e} value={e}>{e}</option>)}</Select></Field><label className="flex gap-3 text-sm"><input type="checkbox" checked={draft.routing.enabled} onChange={e=>setDraft({...draft,routing:{...draft.routing,enabled:e.target.checked}})}/>{t('routing')}</label><Field label={t('routingProfile')}><Select value={draft.routing.profileId} onChange={e=>setDraft({...draft,routing:{...draft.routing,profileId:e.target.value}})}>{routing.data?.profileIds.map(p=><option key={p} value={p}>{p}</option>)}</Select></Field><Field label={t('candidates')}><Select multiple value={draft.routing.candidateIds} onChange={e=>setDraft({...draft,routing:{...draft.routing,candidateIds:Array.from(e.target.selectedOptions,o=>o.value)}})}>{routing.data?.candidates.map(c=><option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field><Field label={t('fallback')}><Select value={draft.routing.fallbackCandidateId} onChange={e=>setDraft({...draft,routing:{...draft.routing,fallbackCandidateId:e.target.value}})}>{routing.data?.candidates.map(c=><option key={c.candidateId} value={c.candidateId} disabled={!c.available}>{c.providerId}/{c.modelId}</option>)}</Select></Field><Field label={t('busyPolicy')}><Select value={draft.busyPolicy} onChange={e=>setDraft({...draft,busyPolicy:e.target.value==='queue-at-idle'?'queue-at-idle':'reject'})}><option value="reject">{t('reject')}</option><option value="queue-at-idle">{t('queueAtIdle')}</option></Select></Field>{stale&&<Notice>{t('stale')}<Button variant="secondary" onClick={()=>setDraft({...draft,sessionVersion:record.version,configVersion:record.config.configVersion})}>{t('rebase')}</Button></Notice>}<Button disabled={!control.active||stale||action.isPending||!candidate?.available||draft.routing.candidateIds.length===0||reasoningEffort===null} onClick={save}>{t('saveConfig')}</Button><ActionFeedback action={{...action,data:receipt,error:action.error??observed.error}}/>{receipt?.confirmation&&<Confirmation card={receipt.confirmation} record={record} control={control} kind="config"/>}</Panel>;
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
