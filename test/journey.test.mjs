import test from 'node:test';
import assert from 'node:assert/strict';
import {auditJourney,compareJourneyRuns} from '../src/journey.mjs';

const read=(startMs,endMs,transferBytes=4000)=>({label:'catalog-read',kind:'read',startMs,endMs,transferBytes,result:'ok'});
const trace=(i,patch={})=>({pairId:'p'+i,caseId:'catalog',profileId:'slow4g',elapsedMs:1000,errors:0,completed:true,
 steps:[{id:'open',startMs:0,readyMs:500,captureComplete:true,requests:[read(30,200),read(230,400),{label:'hero',kind:'asset',startMs:10,endMs:700,transferBytes:32768,result:'ok'},{label:'private-action',kind:'write',startMs:100,endMs:800,transferBytes:99999,result:'ok'}]}],...patch});
const traces=()=>[1,2,3].map(i=>trace(i));
const run=(i,elapsed=1000,patch={})=>({pairId:'p'+i,caseId:'catalog',profileId:'slow4g',completed:true,errors:0,elapsedMs:elapsed,steps:[{id:'open',startMs:0,readyMs:elapsed*.5},{id:'product',startMs:elapsed*.5,readyMs:elapsed}],outcome:{sku:'fixture',price:5,currency:'BYN',effects:[]},...patch});
const cfg=(patch={})=>({journeyId:'demo',referenceBuild:'old',candidateBuild:'new',contractId:'contract',requiredGroups:[{caseId:'catalog',profileId:'slow4g'}],reference:[1,2,3].map(i=>run(i)),candidate:[1,2,3].map(i=>run(i,800)),check:o=>o.price===5&&o.currency==='BYN'&&o.effects.length===0,minPairs:3,...patch});
test('repeated reads and late large asset nominated, writes never nominated',()=>{
 const r=auditJourney({journeyId:'demo',runs:traces()}); const s=r.groups[0].steps[0];
 assert(s.candidates.some(x=>x.label==='catalog-read'&&x.reason==='repeated-read-review'));
 assert(s.candidates.some(x=>x.label==='hero'&&x.reason==='late-completion-review'));
 assert(s.candidates.some(x=>x.label==='hero'&&x.reason==='large-transfer-review'));
 assert(!s.candidates.some(x=>x.kind==='write'));assert.equal(s.readyMs.p50,500);
});
test('one sample is not repeatable evidence',()=>assert.deepEqual(auditJourney({journeyId:'demo',runs:[trace(1)]}).groups[0].steps[0].candidates,[]));
test('failed sample prevents candidates, not silently dropped',()=>{
 const r=auditJourney({journeyId:'demo',runs:[trace(1),trace(2),trace(3,{errors:1})]});
 assert.equal(r.groups[0].successful,2);assert.deepEqual(r.groups[0].steps[0].candidates,[]);
});
test('unknown bytes remain unknown',()=>{
 const r=trace(1);r.steps[0].requests[0].transferBytes=null;
 const p=auditJourney({journeyId:'demo',runs:[r]}).groups[0].steps[0].transferredBytes;
 assert.equal(p.total,null);assert.equal(p.unknown,1);
});
test('reject raw url, incomplete capture, invalid timestamps and duplicate run',()=>{
 const a=trace(1);a.steps[0].requests[0].label='https://secret.test/?token=hidden';assert.throws(()=>auditJourney({journeyId:'demo',runs:[a]}),/INVALID_REQUEST/);
 const b=trace(1);b.steps[0].captureComplete=false;assert.throws(()=>auditJourney({journeyId:'demo',runs:[b]}),/INCOMPLETE_CAPTURE/);
 const c=trace(1);c.steps[0].requests[0].endMs=1;assert.throws(()=>auditJourney({journeyId:'demo',runs:[c]}),/INVALID_REQUEST/);
 assert.throws(()=>auditJourney({journeyId:'demo',runs:[trace(1),trace(1)]}),/DUPLICATE_PAIR/);
});
test('paired gate accepts genuine gain with same outcome and invariant',()=>{
 const r=compareJourneyRuns(cfg());assert.equal(r.eligible,true);assert.equal(r.groups[0].gainPercent,20);assert.equal(r.groups[0].medianPairedGain,20);assert(!JSON.stringify(r).includes('\"sku\"'));
});
test('minimum default thirty pairs; no promotion based on three trials',()=>assert.equal(compareJourneyRuns(cfg({minPairs:30})).reason,'INSUFFICIENT_PAIRS'));
test('missing pairs and missing expected groups fail closed',()=>{
 assert.equal(compareJourneyRuns(cfg({candidate:[run(1,800),run(2,800),run(9,800)]})).reason,'PAIR_MISMATCH');
 assert.equal(compareJourneyRuns(cfg({requiredGroups:[{caseId:'catalog',profileId:'slow4g'},{caseId:'catalog',profileId:'wifi'}]})).reason,'COVERAGE_MISMATCH');
});
test('mismatched or erroneous outcomes rejected even when faster',()=>{
 const c=cfg();c.candidate[0].outcome.price=6;assert.equal(compareJourneyRuns(c).reason,'OUTCOME_OR_INVARIANT_MISMATCH');
 const d=cfg();d.reference[0].errors=1;assert.equal(compareJourneyRuns(d).reason,'INCOMPLETE_OR_ERRORS');
 const e=cfg();delete e.candidate[1].outcome;assert.equal(compareJourneyRuns(e).reason,'MISSING_OUTCOME');
});
test('both sides must meet independent invariant',()=>assert.equal(compareJourneyRuns(cfg({check:()=>false})).eligible,false));
test('async invariants do not certify',()=>assert.equal(compareJourneyRuns(cfg({check:async()=>true})).eligible,false));
test('tail regression blocks aggregate gain',()=>{
 const c=cfg();c.candidate[2]=run(3,1200);assert.equal(compareJourneyRuns(c).reason,'TAIL_REGRESSION');
});
test('individual action regression cannot hide inside whole journey',()=>{
 const c=cfg();for(const x of c.candidate){x.steps[0].readyMs=650;x.steps[1].startMs=650;}
 assert.equal(compareJourneyRuns(c).reason,'TAIL_REGRESSION');
});
test('same-speed and slower alternatives never promoted with standard gain',()=>assert.equal(compareJourneyRuns(cfg({candidate:[1,2,3].map(i=>run(i))})).reason,'INSUFFICIENT_GAIN'));
test('outcome values and failure content are not returned',()=>{
 const c=cfg();c.candidate[0].outcome={sku:'secretvalue',price:5,currency:'BYN',effects:[]};
 const r=compareJourneyRuns(c);assert(!JSON.stringify(r).includes('secretvalue'));
});
test('same profile and case may be paired in different order',()=>{
 const c=cfg();c.candidate.reverse();assert.equal(compareJourneyRuns(c).eligible,true);
});
