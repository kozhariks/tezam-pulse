import test from 'node:test';
import assert from 'node:assert/strict';
import {generateJourneyPlans} from '../src/journey-planner.mjs';
import {createWitnessedJourneyRunner,verifyJourneyExecution,searchWitnessedJourneyGraph} from '../src/execution-witness.mjs';
const graph={journeyId:'checkout',buildId:'build1',contractId:'contract1',checkpoints:['open','cart'],nodes:[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'price',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:300,deps:['auth']},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:70000,deps:[]},
 {id:'summary',effect:'read',deferable:false,baselineStage:1,latestStage:1,encodedBytes:500,deps:['price']}
]};
const plans=generateJourneyPlans(graph),plan=plans.candidates[0];
async function execute(p=plan) {
 const runner=createWitnessedJourneyRunner({graph,plan:p,runTask:async(n,ctx)=>{for(const dep of n.deps)assert.equal(ctx.dependency(dep),dep+'-private-value');return n.id+'-private-value';}});
 await runner.runStage('open');assert.equal(runner.read('price'),'price-private-value');await runner.runStage('cart');
 const receipt=runner.receipt();runner.dispose();return receipt;
}
test('real runner captures all tasks and dependency order with no payloads',async()=>{
 const receipt=await execute();const v=verifyJourneyExecution({graph,plan,receipt});
 assert.equal(v.ok,true);assert.equal(v.taskCount,4);assert(!JSON.stringify(receipt).includes('private-value'));
 assert(Object.isFrozen(receipt.tasks[0]));assert.equal(receipt.tasks.find(x=>x.id==='hero').stage,1);
});
test('rejects missing, duplicate, swapped, failed, out-of-window and stale tasks',async()=>{
 const orig=await execute();
 for(const mutate of [
  r=>r.tasks.pop(),r=>r.tasks[1]=r.tasks[0],r=>r.tasks[0].extra='private',r=>r.tasks.find(x=>x.id==='hero').stage=0,
  r=>r.tasks[0].status='failed',r=>r.tasks[0].finishedMs=r.elapsedMs+1,
  r=>r.buildId='stale',r=>r.stages[0].finishedMs=-1,r=>r.planSignature='baseline'
 ]) {const r=structuredClone(orig);mutate(r);assert.equal(verifyJourneyExecution({graph,plan,receipt:r}).ok,false);}
});
test('rejects receipt with dependent starting before dependency completed',async()=>{
 const receipt=structuredClone(await execute()),price=receipt.tasks.find(x=>x.id==='price'),auth=receipt.tasks.find(x=>x.id==='auth');
 price.startedMs=auth.startedMs;assert.equal(verifyJourneyExecution({graph,plan,receipt}).reason,'DEPENDENCY_ORDER');
});
test('failed and partial runs never certify',async()=>{
 const r=createWitnessedJourneyRunner({graph,plan,runTask:()=>{throw Error('private-error');}});
 assert.equal(r.receipt().status,'incomplete');await assert.rejects(r.runStage('open'));
 assert.equal(r.receipt().status,'failed');assert(!JSON.stringify(r.receipt()).includes('private-error'));
 assert(!verifyJourneyExecution({graph,plan,receipt:r.receipt()}).ok);r.dispose();
});
test('rejects a checkpoint measurement shorter than actual stage duration',async()=>{
 const runner=createWitnessedJourneyRunner({graph,plan,runTask:()=>new Promise(r=>setTimeout(r,5))});
 await runner.runStage('open');await runner.runStage('cart');const receipt=runner.receipt();runner.dispose();
 assert.equal(verifyJourneyExecution({graph,plan,receipt,steps:[{id:'open',startMs:0,readyMs:0},{id:'cart',startMs:0,readyMs:1}]}).reason,'CHECKPOINT_MISMATCH');
});
const cases=[{caseId:'train',profileId:'slow4g',split:'train',fixture:{price:10}},{caseId:'holdout',profileId:'slow4g',split:'holdout',fixture:{price:14}}];
const cfg={...graph,cases,isolation:'test-fixtures-only',trainPairs:3,confirmationPairs:3,check:(o,c)=>o.price===c.fixture.price};
const replay=async({plan,fixture})=>{
 const e=await execute(plan),elapsedMs=plan.id==='baseline'?1000:700;
 return {completed:true,elapsedMs,errors:0,steps:[{id:'open',startMs:0,readyMs:elapsedMs-200},{id:'cart',startMs:elapsedMs-200,readyMs:elapsedMs}],outcome:{price:fixture.price},execution:e};
};
test('witnessed search requires receipt on every arm, plus independent outcome',async()=>{
 const r=await searchWitnessedJourneyGraph({...cfg,replay});assert.equal(r.status,'eligible');assert.equal(r.witnessed,true);
 assert(!JSON.stringify(r).includes('startedMs'));assert(!JSON.stringify(r).includes('private-value'));
 const bad=await searchWitnessedJourneyGraph({...cfg,replay:async x=>{const r=await replay(x);delete r.execution;return r;}});
 assert.equal(bad.reason,'REFERENCE_FAILED');assert.equal(bad.selectedPlan,null);
});

test('receipt identity remains bound to original graph even if caller mutates graph object',async()=>{
 const copy=structuredClone(graph),runner=createWitnessedJourneyRunner({graph:copy,plan,runTask:()=>null});
 copy.buildId='different';copy.checkpoints[0]='changed';
 await runner.runStage('open');await runner.runStage('cart');const receipt=runner.receipt();runner.dispose();
 assert.equal(receipt.buildId,'build1');assert.equal(verifyJourneyExecution({graph,plan,receipt}).ok,true);
});
test('transcript commits all verified train and confirmation executions without raw traces',async()=>{
 const r=await searchWitnessedJourneyGraph({...cfg,replay});assert.equal(r.status,'eligible');
 assert.equal(r.executionEvidence.confirmationVerified,12);assert.equal(r.executionEvidence.trainingVerified,6);
 assert.equal(r.executionEvidence.rejected,0);assert.match(r.executionEvidence.transcriptDigest,/^[a-f0-9]{64}$/);
});
