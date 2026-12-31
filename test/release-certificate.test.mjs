import test from 'node:test';
import assert from 'node:assert/strict';
import {searchWitnessedJourneyGraph,createWitnessedJourneyRunner} from '../src/execution-witness.mjs';
import {signJourneyRelease,verifyJourneyRelease} from '../src/release-certificate.mjs';
const graph={journeyId:'checkout',buildId:'build1',contractId:'contract1',checkpoints:['open','cart'],nodes:[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:70000,deps:[]}]};
const cases=[{caseId:'train',profileId:'slow4g',split:'train',fixture:1},{caseId:'holdout',profileId:'slow4g',split:'holdout',fixture:2}];
const replay=async({plan,fixture})=>{
 const r=createWitnessedJourneyRunner({graph,plan,runTask:()=>null});await r.runStage('open');await r.runStage('cart');const execution=r.receipt();r.dispose();
 const elapsedMs=plan.id==='baseline'?1000:700;return {completed:true,elapsedMs,errors:0,steps:[{id:'open',startMs:0,readyMs:elapsedMs-200},{id:'cart',startMs:elapsedMs-200,readyMs:elapsedMs}],outcome:{price:fixture},execution};
};
const selection=await searchWitnessedJourneyGraph({...graph,cases,isolation:'test-fixtures-only',trainPairs:3,confirmationPairs:30,replay,check:(o,c)=>o.price===c.fixture});
const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const other=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const ts=Date.now(),buildDigest='a'.repeat(64),scopeId='dev-checkout',keyId='ci-2026';
const signCfg={graph,selection,buildDigest,scopeId,keyId,privateKey:keys.privateKey,issuedAtMs:ts,expiresAtMs:ts+10000};
const cert=await signJourneyRelease(signCfg);
const cfg={graph,certificate:cert,enabled:true,expectedBuildDigest:buildDigest,expectedScopeId:scopeId,expectedKeyId:keyId,publicKey:keys.publicKey,nowMs:ts+1};
test('real P-256 signing and JSON roundtrip verify scoped release',async()=>{
 const v=await verifyJourneyRelease({...cfg,certificate:JSON.parse(JSON.stringify(cert))});assert.equal(v.applied,true);assert.equal(v.plan.id,selection.selectedPlan.id);
 assert(Object.isFrozen(cert.payload));assert(!JSON.stringify(cert).includes('execution-witness/v1'));assert(!JSON.stringify(cert).includes('privateKey'));
});
test('disabled, expired, wrong digest, scope, key id, public key and rollback stay baseline',async()=>{
 for(const patch of [{enabled:false},{nowMs:ts+10000},{nowMs:ts-1},{expectedBuildDigest:'b'.repeat(64)},
  {expectedScopeId:'prod'},{expectedKeyId:'rotated'},{publicKey:other.publicKey},{minIssuedAtMs:ts+1},
  {graph:{...graph,buildId:'build2'}}]){
  const v=await verifyJourneyRelease({...cfg,...patch});assert.equal(v.applied,false);assert.equal(v.plan.id,'baseline');
 }
});
test('signature detects modified plan, evidence, lifetime and scope even if selectors match',async()=>{
 for(const mutate of [
  c=>{c.payload.selection.selectedPlan.stages[0].taskIds.push('hero');},
  c=>{c.payload.selection.decision.confirmation.groups[0].pairs+=1;},
  c=>{c.payload.expiresAtMs+=1;},c=>{c.payload.scopeId='prod';}
 ]){
  const c=JSON.parse(JSON.stringify(cert));mutate(c);
  const v=await verifyJourneyRelease({...cfg,certificate:c,expectedScopeId:c.payload.scopeId});assert.equal(v.applied,false);assert.equal(v.reason,'SIGNATURE_INVALID');
 }
});
test('does not sign un-witnessed, insufficient or expired release evidence',async()=>{
 await assert.rejects(signJourneyRelease({...signCfg,selection:{...selection,witnessed:false}}),/WITNESSED_SELECTION_REQUIRED/);
 const tooFew=await searchWitnessedJourneyGraph({...graph,cases,isolation:'test-fixtures-only',trainPairs:3,confirmationPairs:3,replay,check:(o,c)=>o.price===c.fixture});
 await assert.rejects(signJourneyRelease({...signCfg,selection:tooFew}),/UNCONFIRMED_SELECTION/);
 await assert.rejects(signJourneyRelease({...signCfg,expiresAtMs:ts}),/INVALID_SIGNING_CONFIG/);
});
test('rejects extra certificate fields, accessor and malformed signature without executing getter',async()=>{
 let ran=0;const getter={get payload(){ran++;return cert.payload;}};
 for(const c of [{...cert,extra:true},getter,{...cert,signature:'not-a-sig'}]){
  assert.equal((await verifyJourneyRelease({...cfg,certificate:c})).applied,false);
 }assert.equal(ran,0);
});

test('signer refuses missing or miscounted witnessed transcript; browser rejects tampered root digest',async()=>{
 const bad=structuredClone(selection);bad.executionEvidence.confirmationVerified--;
 await assert.rejects(signJourneyRelease({...signCfg,selection:bad}),/INCOMPLETE_WITNESS_TRANSCRIPT/);
 const c=structuredClone(cert);c.payload.executionEvidence.transcriptDigest='b'.repeat(64);
 assert.equal((await verifyJourneyRelease({...cfg,certificate:c})).reason,'SIGNATURE_INVALID');
});
