import {expect,test} from 'bun:test';
import {refusalBeforeStart} from './refusal-code';
import {admissionOutcome} from '../../hub/remote-v2/queue-retry';

/** What the bridge says for its own refusal, and what the Hub makes of it for a queued item, together: the two lists have to agree. */
const CASES:Array<[string,'again'|'person']>=[
 ['machine-offline','again'],['machine-disconnected','again'],['machine-stopping','again'],['machine-request-failed','again'],['machine-request-aborted','again'],['authorization-not-applied','again'],
 ['machine-http-408','again'],['machine-http-409','again'],['machine-http-429','again'],['machine-http-500','again'],['machine-http-503','again'],
 ['machine-busy','again'],['quota-exceeded','again'],['command-expired','again'],['stale-reference','again'],
 ['machine-http-400','person'],['machine-http-401','person'],['machine-http-403','person'],['machine-http-404','person'],['scope-denied','person'],['local-policy','person'],
 ['checkout-dirty','person'],['workspace-conflict','person'],['payload-conflict','person'],['setup-required','person'],['recovery-required','person'],['invalid-frame','person'],['a-code-nobody-classified','person'],
];
for(const [code,outcome] of CASES)test(`the bridge's ${code} before a start: ${outcome}, in a turn's receipt and in a session command's`,()=>{
 const codes=refusalBeforeStart(code,false);
 expect(admissionOutcome({kind:'message',state:'queued'},codes.run)).toBe(outcome);expect(admissionOutcome({kind:'config',state:'queued'},codes.session)).toBe(outcome);expect(admissionOutcome({kind:'command',state:'queued'},codes.session)).toBe(outcome);
});
test('a grant the Hub denies because the delivery ran out of time is an expired delivery, not a denied one',()=>{
 expect(refusalBeforeStart('machine-http-403',true)).toEqual({run:'command-expired',session:'command-expired'});expect(refusalBeforeStart('machine-http-403',false)).toEqual({run:'scope-denied',session:'scope-denied'});
 // Only that answer is about the time: another cause keeps its own word on an expired delivery.
 expect(refusalBeforeStart('local-policy',true)).toEqual({run:'forbidden',session:'ad-hoc-forbidden'});
});
test('a held checkout is named as such, never as an unfinished run to recover',()=>{
 expect(refusalBeforeStart('checkout-busy',false)).toEqual({run:'machine-busy',session:'workspace-conflict'});
});
test('an item that is no longer waiting is over whatever the code; a suspended one always waits for a person',()=>{
 for(const state of ['applied','rejected','removed','admitted'] as const)expect(admissionOutcome({kind:'config',state},'session-busy')).toBe('over');
 expect(admissionOutcome({kind:'message',state:'suspended'},'session-busy')).toBe('person');
});
