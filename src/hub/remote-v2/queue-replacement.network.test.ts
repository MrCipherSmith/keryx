import{afterEach,expect,test}from'bun:test';
import{fixture,admittedSession,appliedController,success,hubSessionPending,type Fixture}from'./fixture.test-support';
import{canonicalDigest,catalogueDigest,type Control,type FrameOf}from'../../remote-control/protocol';
let f:Fixture;afterEach(async()=>{if(f)await f.close();});
test('actual replacement config receipt resolves only its immutable reauthorization lineage and replays once',async()=>{
 f=await fixture();const s=await admittedSession(f),c=await appliedController(f,s);const controller={controllerLeaseId:c.lease.controllerLeaseId,expectedControllerVersion:c.lease.version};
 const times=new Map<number,string>();const emit=async(seq:number,event:object)=>{const observedAt=times.get(seq)??new Date().toISOString();times.set(seq,observedAt);s.peer.send('session-event',{sessionId:s.session.sessionId,projectId:f.project.id,checkoutId:'checkout',sessionEventSeq:seq,observedAt,...event});try{await s.peer.next('session-event-ack');}catch(cause){throw new Error(`Native projection ${seq} was not acknowledged`,{cause});}};
 const run=await success<Control['TurnReceipt']>(await f.call(`${s.path}/messages`,{method:'POST',cookie:f.cookie,body:{expectedSessionVersion:2,expectedConfigVersion:1,controller,text:'protocol owner',interpretation:'literal-message',busyPolicy:'reject',association:{mode:'ad-hoc',profileConsentVersion:1}}}));await s.peer.next('command');
 let record:Control['SessionRecord']={...s.session,state:'busy',version:3,activeRunId:run.runId,activeTurnId:run.turnId,nextTurnOrdinal:2,sessionEventCursor:4};await emit(4,{kind:'session-state',session:record});
 const originalRequest:Control['ConfigChange']={expectedSessionVersion:3,controller,expectedConfigVersion:1,baselineCandidateId:'local',reasoningEffort:'none',routing:record.config.routing,busyPolicy:'queue-at-idle'};
 const original=await success<Control['ConfigReceipt']>(await f.call(`${s.path}/config`,{method:'PUT',cookie:f.cookie,body:originalRequest}));await s.peer.next('session-command');await emit(5,{kind:'config-receipt',receipt:original});
 const item:Control['QueueItem']={queueItemId:'native-original',version:1,kind:'config',operationId:original.operationId,state:'queued',position:0,text:null,commandName:null,expectedConfigVersion:1,replacesOperationId:null};await emit(6,{kind:'queue-changed',queueVersion:1,item});record={...record,queueVersion:1,sessionEventCursor:7};await emit(7,{kind:'session-state',session:record});
 const suspended={...item,state:'suspended' as const,version:2};await emit(8,{kind:'queue-changed',queueVersion:2,item:suspended});record={...record,state:'idle',version:4,activeRunId:null,activeTurnId:null,config:{...record.config,configVersion:2},queueVersion:2,sessionEventCursor:9};await emit(9,{kind:'session-state',session:record});
 const replacementRequest:Control['QueueReauthorize']={expectedSessionVersion:4,controller,expectedQueueVersion:2,expectedItemVersion:2,originalOperationId:original.operationId,expectedConfigVersion:2,association:{mode:'ad-hoc',profileConsentVersion:1},queueItemId:item.queueItemId};
 expect((await f.call(`${s.path}/queue/${item.queueItemId}/reauthorize`,{method:'POST',cookie:f.cookie,body:{...replacementRequest,originalOperationId:'foreign-operation'}})).status).toBe(409);
 const replacement=await success<Control['SessionOperationReceipt']>(await f.call(`${s.path}/queue/${item.queueItemId}/reauthorize`,{method:'POST',cookie:f.cookie,body:replacementRequest}));await s.peer.next('session-command');
 await emit(10,{kind:'queue-changed',queueVersion:3,item:{...suspended,state:'removed',version:3}});const next:Control['QueueItem']={...item,queueItemId:'native-replacement',operationId:replacement.operationId,replacesOperationId:original.operationId,expectedConfigVersion:2};s.peer.send('session-event',{sessionId:record.sessionId,projectId:f.project.id,checkoutId:'checkout',sessionEventSeq:11,observedAt:new Date().toISOString(),kind:'queue-changed',queueVersion:3,item:{...next,replacesOperationId:'foreign-operation'}});expect((await s.peer.next('error')).payload).toMatchObject({code:'stale-reference'});await s.peer.next('session-event-ack');await emit(12,{kind:'queue-changed',queueVersion:3,item:next});record={...record,version:5,queueVersion:3,sessionEventCursor:14};await emit(13,{kind:'operation-receipt',receipt:{...replacement,status:'applied',observedSessionVersion:5,session:record}});await emit(14,{kind:'session-state',session:record});
 const delivery=await s.peer.next('session-command'),command=delivery.payload as FrameOf<'session-command'>['payload'];expect(command.kind).toBe('change-config');
 const applied:Control['ConfigReceipt']={receiptId:'native-applied',operationId:replacement.operationId,sessionId:record.sessionId,sessionVersion:6,status:'applied',configVersion:3,effectiveFromTurnOrdinal:2,reason:'none',confirmation:null};await emit(15,{kind:'config-receipt',receipt:applied});record={...record,version:6,config:{...record.config,configVersion:3},sessionEventCursor:16};await emit(16,{kind:'session-state',session:record});await emit(17,{kind:'queue-changed',queueVersion:4,item:{...next,state:'applied',version:2}});
 await emit(15,{kind:'config-receipt',receipt:applied});const result=await success<Control['ConfigReceipt']>(await f.call(`${s.path}/operations/${replacement.operationId}`,{cookie:f.cookie}));expect(result).toMatchObject({status:'applied',configVersion:3,operationId:replacement.operationId});expect((await success<Control['RecoveryPage']>(await f.call(`/hub/v2/machines/${s.machine.machineId}/recovery`,{token:s.machine.secret,origin:null}))).hubSequence).toBe(command.hubSequence);expect(canonicalDigest(replacementRequest)).not.toBe(canonicalDigest(originalRequest));
});
// Review r5 root B: a machine before the RR-201 host fix queued a `reasoning` CommandInvoke sent to wait as a `config` item (a
// catalogue entry that lets `reasoning` wait stands in for that machine here: the Hub refuses the wait under the real entry).
// The Hub projects the item with the request its operation holds, so the queue lists it; it never delivers it, and the operator
// removes it through the Hub, also when a serve restart suspended it (review r6 root F: its reauthorization is refused). The session then takes a turn.
const reasoningEntry:Control['CommandCatalogueEntry']={commandName:'reasoning',summary:'Set reasoning effort',handlerId:'native.reasoning',inputSchema:{type:'object',additionalProperties:false,properties:{effort:{type:'string',maxLength:16,enum:['none','minimal','low','medium','high','xhigh','max']}},required:['effort']},resultSchema:{type:'string',maxLength:32768},mutationClass:'session',states:['idle','busy','paused'],busyPolicy:'queue-at-idle',confirmation:'none',availability:'available',reason:'shared-native-handler'};
async function misfiledQueue(wellFormed=false){
 f=await fixture();const s=await admittedSession(f,[reasoningEntry]),c=await appliedController(f,s);const controller={controllerLeaseId:c.lease.controllerLeaseId,expectedControllerVersion:c.lease.version};
 const emit=async(seq:number,event:object)=>{s.peer.send('session-event',{sessionId:s.session.sessionId,projectId:f.project.id,checkoutId:'checkout',sessionEventSeq:seq,observedAt:new Date().toISOString(),...event});try{await s.peer.next('session-event-ack');}catch(cause){throw new Error(`Native projection ${seq} was not acknowledged`,{cause});}};
 const run=await success<Control['TurnReceipt']>(await f.call(`${s.path}/messages`,{method:'POST',cookie:f.cookie,body:{expectedSessionVersion:2,expectedConfigVersion:1,controller,text:'busy turn',interpretation:'literal-message',busyPolicy:'reject',association:{mode:'ad-hoc',profileConsentVersion:1}}}));await s.peer.next('command');
 let record:Control['SessionRecord']={...s.session,state:'busy',version:3,activeRunId:run.runId,activeTurnId:run.turnId,nextTurnOrdinal:2,sessionEventCursor:4};await emit(4,{kind:'session-state',session:record});
 // The queued operation: a lowered `reasoning` CommandInvoke (misfiled as a config item), or, as a control, a real ConfigChange.
 const invoke=wellFormed?await success<Control['ConfigReceipt']>(await f.call(`${s.path}/config`,{method:'PUT',cookie:f.cookie,body:{expectedSessionVersion:3,controller,expectedConfigVersion:1,baselineCandidateId:'local',reasoningEffort:'none',routing:record.config.routing,busyPolicy:'queue-at-idle'} satisfies Control['ConfigChange']})):await success<Control['CommandOutcome']>(await f.call(`${s.path}/commands/invoke`,{method:'POST',cookie:f.cookie,body:{expectedSessionVersion:3,expectedConfigVersion:1,controller,catalogueDigest:catalogueDigest([reasoningEntry]),commandName:'reasoning',arguments:{effort:'low'},busyPolicy:'queue-at-idle'}}));
 expect(((await s.peer.next('session-command')).payload as FrameOf<'session-command'>['payload']).kind).toBe(wellFormed?'change-config':'invoke-command');
 await emit(5,wellFormed?{kind:'config-receipt',receipt:invoke as Control['ConfigReceipt']}:{kind:'command-outcome',outcome:{operationId:invoke.operationId,sessionId:record.sessionId,commandName:'reasoning',status:'queued',sessionVersion:4,result:null,confirmationId:null,errorCode:null,confirmation:null,runId:null,turnId:null} satisfies Control['CommandOutcome']});
 const item:Control['QueueItem']={queueItemId:'native-lowered-reasoning',version:1,kind:'config',operationId:invoke.operationId,state:'queued',position:0,text:null,commandName:null,expectedConfigVersion:1,replacesOperationId:null};await emit(6,{kind:'queue-changed',queueVersion:1,item});
 record={...record,version:4,queueVersion:1,sessionEventCursor:7};await emit(7,{kind:'session-state',session:record});
 const queue=async()=>(await success<Control['QueuePage']>(await f.call(`${s.path}/queue`,{cookie:f.cookie}))).items.map(i=>[i.queueItemId,i.kind,i.state]);
 /** Session commands the Hub sent the machine and the machine has not read yet: a delivery would show here. */
 const undelivered=()=>s.peer.pendingFrames().filter(frame=>frame.type==='session-command'||frame.type==='command');
 /** The Hub's session slot, written in the same transaction as a delivery: true exactly when the Hub delivered a command, at the ack of the event that made it due. */
 const delivering=()=>hubSessionPending(f.dataDir,s.session.sessionId);
 const remove=async(queueItemId:string)=>{const current=await success<Control['SessionRecord']>(await f.call(s.path,{cookie:f.cookie}));const page=await success<Control['QueuePage']>(await f.call(`${s.path}/queue`,{cookie:f.cookie}));const it=page.items.find(i=>i.queueItemId===queueItemId)!;
  return f.call(`${s.path}/queue/${queueItemId}`,{method:'DELETE',cookie:f.cookie,body:{expectedSessionVersion:current.version,controller,expectedQueueVersion:page.queueVersion,expectedItemVersion:it.version,queueItemId}});};
 /** The machine's applied receipt for the session command it was sent, sent after the events it emitted for it, as the bridge does. */
 const applied=(frame:Record<string,unknown>,receipt:Control['SessionOperationReceipt'],observedSessionVersion:number)=>{const command=frame.payload as FrameOf<'session-command'>['payload'];
  s.peer.send('session-command-receipt',{commandId:command.commandId,hubSequence:command.hubSequence,sessionId:s.session.sessionId,observedSessionVersion,status:'applied',receiptId:receipt.receiptId,errorCode:null});};
 /** A turn once the Hub has read the machine's receipt (it travels apart from this request): the session is idle with an empty queue. */
 const turnAfter=async()=>{for(let attempt=0;;attempt++){const current=await success<Control['SessionRecord']>(await f.call(s.path,{cookie:f.cookie}));
  const sent=await f.call(`${s.path}/messages`,{method:'POST',cookie:f.cookie,body:{expectedSessionVersion:current.version,expectedConfigVersion:1,controller,text:'after the removal',interpretation:'literal-message',busyPolicy:'reject',association:{mode:'ad-hoc',profileConsentVersion:1}}});
  if(sent.status===409&&attempt<20&&((await sent.clone().json()) as {error:{message:string}}).error.message.includes('waiting for machine application')){await Bun.sleep(50);continue;}
  await success(sent);return ((await s.peer.next('command')).payload as {kind:string}).kind;}};
 return {s,controller,emit,item,invoke,turnOperationId:run.operationId,queue,undelivered,delivering,remove,applied,turnAfter,get record(){return record;},set record(next){record=next;}};
}
test('review r5 root B: a config item an older machine queued from a reasoning command is listed, never delivered, and removed through the Hub',async()=>{
 const q=await misfiledQueue();
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','queued']]);
 // The run ends: idle, with the item at the head. The Hub delivers nothing; the item fences the queue as it does on the machine.
 q.record={...q.record,state:'idle',version:5,activeRunId:null,activeTurnId:null,sessionEventCursor:9};await q.emit(8,{kind:'session-state',session:q.record});
 expect(q.delivering()).toBe(false);expect(q.undelivered()).toEqual([]);
 const removal=await success<Control['SessionOperationReceipt']>(await q.remove(q.item.queueItemId));
 const sent=await q.s.peer.next('session-command');expect((sent.payload as FrameOf<'session-command'>['payload']).kind).toBe('remove-queue');
 await q.emit(9,{kind:'queue-changed',queueVersion:2,item:{...q.item,state:'removed',version:2}});
 q.record={...q.record,version:6,queueVersion:2,sessionEventCursor:12};await q.emit(10,{kind:'operation-receipt',receipt:{...removal,status:'applied',observedSessionVersion:6,session:q.record}});await q.emit(11,{kind:'session-state',session:q.record});
 q.applied(sent,removal,6);
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','removed']]);
 // Mutant M6-HUB-6: a queue item whose operation holds no queue request (here the removal itself) is refused, never projected from it.
 q.s.peer.send('session-event',{sessionId:q.s.session.sessionId,projectId:f.project.id,checkoutId:'checkout',sessionEventSeq:12,observedAt:new Date().toISOString(),kind:'queue-changed',queueVersion:3,item:{...q.item,queueItemId:'native-foreign',operationId:removal.operationId,position:1,state:'queued',version:1}});
 expect((await q.s.peer.next('error')).payload).toMatchObject({code:'stale-reference'});await q.s.peer.next('session-event-ack');
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','removed']]);
 // The refused event is kept and acknowledged; the session takes work again once the machine has restated its state.
 q.record={...q.record,version:7,sessionEventCursor:14};await q.emit(13,{kind:'session-state',session:q.record});
 expect(await q.turnAfter()).toBe('start-turn');
});
test('review r6 root F: after a serve restart suspends the item, its reauthorization is refused and the operator removes the suspended item itself',async()=>{
 const q=await misfiledQueue();
 await q.emit(8,{kind:'queue-changed',queueVersion:2,item:{...q.item,state:'suspended',version:2}});
 q.record={...q.record,state:'idle',version:5,activeRunId:null,activeTurnId:null,queueVersion:2,sessionEventCursor:10};await q.emit(9,{kind:'session-state',session:q.record});
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','suspended']]);
 expect(q.delivering()).toBe(false);expect(q.undelivered()).toEqual([]);
 // Reauthorizing a misfiled item is refused before any command is sent: it holds no request of its own kind to authorize again.
 const authorization:Control['QueueReauthorize']={expectedSessionVersion:5,controller:q.controller,expectedQueueVersion:2,expectedItemVersion:2,originalOperationId:q.invoke.operationId,expectedConfigVersion:1,association:{mode:'ad-hoc',profileConsentVersion:1},queueItemId:q.item.queueItemId};
 const refused=await f.call(`${q.s.path}/queue/${q.item.queueItemId}/reauthorize`,{method:'POST',cookie:f.cookie,body:authorization});
 expect(refused.status).toBe(409);expect(await refused.json()).toMatchObject({error:{code:'invalid-arguments'}});
 expect(q.delivering()).toBe(false);expect(q.undelivered()).toEqual([]);
 // Removal is the way out of the fence it holds.
 const removal=await success<Control['SessionOperationReceipt']>(await q.remove(q.item.queueItemId));
 const sentRemove=await q.s.peer.next('session-command');expect((sentRemove.payload as FrameOf<'session-command'>['payload']).kind).toBe('remove-queue');
 await q.emit(10,{kind:'queue-changed',queueVersion:3,item:{...q.item,state:'removed',version:3}});
 q.record={...q.record,version:6,queueVersion:3,sessionEventCursor:12};await q.emit(11,{kind:'operation-receipt',receipt:{...removal,status:'applied',observedSessionVersion:6,session:q.record}});await q.emit(12,{kind:'session-state',session:q.record});
 q.applied(sentRemove,removal,6);
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','removed']]);
 expect(await q.turnAfter()).toBe('start-turn');
});
// The control that gives the "never delivered" checks their power: a well-formed config head IS delivered once the session is idle, and
// the Hub's session slot shows it at the ack of the idle event, with no wait.
test('review r6 testing F-001: a well-formed config head is delivered at the idle boundary, and the check sees it without a wait',async()=>{
 const q=await misfiledQueue(true);
 q.record={...q.record,state:'idle',version:5,activeRunId:null,activeTurnId:null,sessionEventCursor:9};await q.emit(8,{kind:'session-state',session:q.record});
 expect(q.delivering()).toBe(true);
 expect(((await q.s.peer.next('session-command')).payload as FrameOf<'session-command'>['payload']).kind).toBe('change-config');
});
test('review r5 root B: a message or command item whose request is of another kind is listed too, never edited and never delivered',async()=>{
 const q=await misfiledQueue();
 // A message item from a configuration change's operation, and a command item from the running turn's message operation.
 const config=await success<Control['ConfigReceipt']>(await f.call(`${q.s.path}/config`,{method:'PUT',cookie:f.cookie,body:{expectedSessionVersion:4,controller:q.controller,expectedConfigVersion:1,baselineCandidateId:'local',reasoningEffort:'none',routing:q.record.config.routing,busyPolicy:'queue-at-idle'} satisfies Control['ConfigChange']}));
 await q.s.peer.next('session-command');await q.emit(8,{kind:'config-receipt',receipt:config});
 const message:Control['QueueItem']={queueItemId:'native-message',version:1,kind:'message',operationId:config.operationId,state:'queued',position:1,text:'not a message',commandName:null,expectedConfigVersion:1,replacesOperationId:null};
 const command:Control['QueueItem']={queueItemId:'native-command',version:1,kind:'command',operationId:q.turnOperationId,state:'queued',position:2,text:null,commandName:'reasoning',expectedConfigVersion:1,replacesOperationId:null};
 await q.emit(9,{kind:'queue-changed',queueVersion:2,item:message});await q.emit(10,{kind:'queue-changed',queueVersion:3,item:command});
 q.record={...q.record,state:'idle',version:5,activeRunId:null,activeTurnId:null,queueVersion:3,sessionEventCursor:12};await q.emit(11,{kind:'session-state',session:q.record});
 expect(await q.queue()).toEqual([[q.item.queueItemId,'config','queued'],['native-message','message','queued'],['native-command','command','queued']]);
 expect(q.delivering()).toBe(false);expect(q.undelivered()).toEqual([]);
 const page=await success<Control['QueuePage']>(await f.call(`${q.s.path}/queue`,{cookie:f.cookie}));const listed=page.items.find(i=>i.queueItemId==='native-message')!;
 const edited=await f.call(`${q.s.path}/queue/native-message`,{method:'PATCH',cookie:f.cookie,body:{expectedSessionVersion:5,controller:q.controller,expectedQueueVersion:page.queueVersion,expectedItemVersion:listed.version,text:'edited',queueItemId:'native-message'}});
 expect(edited.status).toBe(409);expect(await edited.json()).toMatchObject({error:{code:'invalid-arguments'}});
 // Suspended, as after a serve restart, it is removable all the same (mutant M8-HUB-39): no reauthorization could free it.
 await q.emit(12,{kind:'queue-changed',queueVersion:4,item:{...command,state:'suspended',version:2}});await q.emit(13,{kind:'session-state',session:{...q.record,queueVersion:4,sessionEventCursor:13}});
 expect((await success<Control['SessionOperationReceipt']>(await q.remove('native-command'))).kind).toBe('remove-queue');
 expect(((await q.s.peer.next('session-command')).payload as FrameOf<'session-command'>['payload']).kind).toBe('remove-queue');
});
