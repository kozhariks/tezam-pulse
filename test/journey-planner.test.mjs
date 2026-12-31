import test from 'node:test';
import assert from 'node:assert/strict';
import {generateJourneyPlans,searchJourneyGraph,createJourneyStageRunner,resolveJourneyReleasePlan} from '../src/journey-planner.mjs';
const nodes=[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'catalog',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:1000,deps:['auth']},
 {id:'price',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:500,deps:['catalog']},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:2,encodedBytes:80000,deps:[]},
 {id:'reviews',effect:'read',deferable:true,baselineStage:0,latestStage:1,encodedBytes:60000,deps:['catalog']},
 {id:'recommendations',effect:'read',deferable:true,baselineStage:0,latestStage:2,encodedBytes:100000,deps:['reviews']},
 {id:'tax',effect:'read',deferable:true,baselineStage:0,latestStage:2,encodedBytes:500,deps:['auth']},
 {id:'cart',effect:'local',deferable:false,baselineStage:1,latestStage:1,encodedBytes:0,deps:['tax','price']},
];
const input=(patch={})=>({journeyId:'checkout',buildId:'build1',contractId:'contract1',checkpoints:['catalog-ready','cart-ready','receipt'],nodes,...patch});
const stage=(p,k)=>p.stages.find(s=>s.taskIds.includes(k)).index;
const allIds=p=>p.stages.flatMap(s=>s.taskIds).sort();
const cases=[{caseId:'normal',profileId:'slow4g',split:'train',fixture:{expected:7}},{caseId:'unseen',profileId:'slow4g',split:'holdout',fixture:{expected:11}}];
const result=(p,fixture,patch={})=>{
 const elapsed=p.id==='baseline'?1200:800;
 return {completed:true,errors:0,elapsedMs:elapsed,steps:[
 {id:'catalog-ready',startMs:0,readyMs:elapsed-400},
 {id:'cart-ready',startMs:elapsed-400,readyMs:elapsed-200},
 {id:'receipt',startMs:elapsed-200,readyMs:elapsed}],outcome:{price:fixture.expected,count:1},...patch};
};
const config=(patch={})=>input({isolation:'test-fixtures-only',cases,trainPairs:3,confirmationPairs:3,
 check:(o,c)=>o.price===c.fixture.expected&&o.count===1,replay:({plan,fixture})=>result(plan,fixture),...patch});
test('constructs multiple distinct bounded alternatives with exact conservation of tasks and bytes',()=>{
 const g=generateJourneyPlans(input());assert(g.candidates.length>=3&&g.candidates.length<=6);
 assert.equal(new Set(g.candidates.map(p=>JSON.stringify(p.stages.map(s=>s.taskIds)))).size,g.candidates.length);
 for(const p of [g.baseline,...g.candidates]){
   assert.deepEqual(allIds(p),nodes.map(n=>n.id).sort());
   assert.equal(p.totalEncodedBytes,nodes.reduce((a,n)=>a+n.encodedBytes,0));
   assert.equal(p.stages.reduce((a,s)=>a+s.encodedBytes,0),p.totalEncodedBytes);
   for(const n of nodes){assert(stage(p,n.id)>=n.baselineStage&&stage(p,n.id)<=n.latestStage);
     for(const d of n.deps)assert(stage(p,d)<=stage(p,n.id));}
 }
});
test('dependency propagation preserves an earlier protected consumer',()=>{
 const g=generateJourneyPlans(input());const p=g.candidates.find(x=>x.id==='shift-all');
 assert.equal(stage(p,'tax'),1);assert.equal(stage(p,'cart'),1);assert.equal(stage(p,'auth'),0);
 assert.equal(stage(p,'reviews'),1);assert.equal(stage(p,'recommendations'),2);
});
test('same graph yields deterministic candidates regardless of node ordering',()=>{
 assert.deepEqual(generateJourneyPlans(input()),generateJourneyPlans(input({nodes:[...nodes].reverse()})));
});
test('candidate budget and deduplication are enforced',()=>{
 assert.equal(generateJourneyPlans(input({maxPlans:1})).candidates.length,1);
 const g=generateJourneyPlans(input({nodes:nodes.map(n=>({...n,latestStage:n.baselineStage}))}));assert.equal(g.candidates.length,0);
});
test('rejects writes, invalid windows, missing deps, cyclic graphs, early dependent and duplicate ids',()=>{
 for(const bad of [
   [{...nodes[0],effect:'write'},...nodes.slice(1)],
   [{...nodes[0],latestStage:1},...nodes.slice(1)],
   [{...nodes[0],deps:['missing']},...nodes.slice(1)],
   [{...nodes[0],deps:['catalog']},...nodes.slice(1)],
   [{...nodes[0],baselineStage:1,latestStage:1},...nodes.slice(1)],
   [...nodes,nodes[0]]
 ])assert.throws(()=>generateJourneyPlans(input({nodes:bad})),/Pulse Journey Planner/);
});
test('graph signature changes on changed dependencies and windows; stages immutable',()=>{
 const a=generateJourneyPlans(input()),b=generateJourneyPlans(input({nodes:nodes.map(n=>n.id==='hero'?{...n,latestStage:1}:n)}));
 assert.notEqual(a.graphSignature,b.graphSignature);assert.throws(()=>a.candidates[0].stages[0].taskIds.push('evil'),TypeError);
});
const trace=(caseId='normal',profileId='slow4g',label='hero')=>[1,2,3].map(i=>({caseId,profileId,pairId:'p'+i,elapsedMs:300,completed:true,errors:0,
 steps:[{id:'catalog-ready',startMs:0,readyMs:100,captureComplete:true,requests:[{label,kind:'asset',startMs:10,endMs:150,transferBytes:80000,result:'ok'}]},
 {id:'cart-ready',startMs:100,readyMs:200,captureComplete:true,requests:[]},{id:'receipt',startMs:200,readyMs:300,captureComplete:true,requests:[]}]}));
test('training traces nominate but never override the declared graph',()=>{
 const a=generateJourneyPlans(input({trainingRuns:trace()}));assert.deepEqual(a.nominatedIds,['hero']);
 const b=generateJourneyPlans(input({trainingRuns:[...trace(),...trace('normal','wifi','unknown')]}));assert.deepEqual(b.nominatedIds,[]);
 assert.throws(()=>generateJourneyPlans(input({trainingRuns:trace().map(r=>({...r,steps:r.steps.slice(1)}))})),/TRACE_CHECKPOINT_MISMATCH/);
});
test('rejects holdout traces before adapter is called',async()=>{
 let count=0;await assert.rejects(searchJourneyGraph(config({trainingRuns:trace('unseen'),replay:()=>{count++;}})),/HOLDOUT_TRACE_FORBIDDEN/);assert.equal(count,0);
});
test('selects a confirmed generated plan, passes immutable concrete stages to replay',async()=>{
 const seen=[];const out=await searchJourneyGraph(config({replay:x=>{seen.push([x.plan.id,x.phase,x.caseId]);assert.equal(x.plan.id,x.planId);assert(Object.isFrozen(x.plan.stages));return result(x.plan,x.fixture);}}));
 assert.equal(out.status,'eligible');assert.equal(out.selectedPlan.id,out.decision.selectedPlanId);assert(seen.some(x=>x[1]==='confirmation'&&x[2]==='unseen'));
 assert(!JSON.stringify(out).includes('expected'));
});
test('rejects a fast plan with wrong price and uses only a valid candidate',async()=>{
 const out=await searchJourneyGraph(config({replay:x=>x.plan.id==='shift-all'?result(x.plan,x.fixture,{outcome:{price:0,count:1}}):result(x.plan,x.fixture)}));
 assert.equal(out.status,'eligible');assert.notEqual(out.selectedPlan.id,'shift-all');assert(out.decision.trainReports.some(r=>r.planId==='shift-all'&&r.reason==='CANDIDATE_FAILED'));
});
test('no output plan on holdout counterexample',async()=>{
 const out=await searchJourneyGraph(config({replay:x=>x.caseId==='unseen'&&x.plan.id!=='baseline'?result(x.plan,x.fixture,{outcome:{price:0,count:1}}):result(x.plan,x.fixture)}));
 assert.equal(out.status,'blocked');assert.equal(out.selectedPlan,null);
});
test('cannot pass when a checkpoint is silently omitted',async()=>{
 const out=await searchJourneyGraph(config({replay:x=>{const r=result(x.plan,x.fixture);return x.plan.id==='baseline'?r:{...r,steps:r.steps.slice(0,2)};}}));
 assert.equal(out.status,'unchanged');assert.equal(out.selectedPlan,null);
});
test('fails closed under too little replay budget, production isolation, or no gain',async()=>{
 await assert.rejects(searchJourneyGraph(config({maxReplays:1})),/INSUFFICIENT_BUDGET/);
 await assert.rejects(searchJourneyGraph(config({isolation:'production'})),/INVALID_ISOLATION/);
 const out=await searchJourneyGraph(config({replay:x=>result({...x.plan,id:'baseline'},x.fixture)}));assert.equal(out.selectedPlan,null);
});
test('no work delegated when no legal plan exists',async()=>{
 let calls=0;const out=await searchJourneyGraph(config({nodes:nodes.map(n=>({...n,latestStage:n.baselineStage})),replay:()=>{calls++;}}));
 assert.equal(out.reason,'NO_LEGAL_CANDIDATES');assert.equal(calls,0);
});


test('stage runner executes every legal task once, releases prerequisites in order and withholds later tasks',async()=>{
 const graph=input(),p=generateJourneyPlans(graph).candidates[0],calls=[];
 const runner=createJourneyStageRunner({graph,plan:p,concurrency:2,runTask:async(n,ctx)=>{
   for(const dep of n.deps)assert.equal(ctx.dependency(dep),dep);calls.push(n.id);return n.id;
 }});
 await assert.rejects(runner.runStage('cart-ready'),/INVALID_STAGE_ORDER/);
 await runner.runStage('catalog-ready');
 assert.deepEqual([...calls].sort(),p.stages[0].taskIds.toSorted());
 assert.throws(()=>runner.read('hero'),/RESULT_NOT_READY/);
 await runner.runStage('cart-ready');await runner.runStage('receipt');
 assert.deepEqual(calls.toSorted(),nodes.map(n=>n.id).toSorted());assert.equal(runner.read('hero'),'hero');runner.dispose();
 assert.throws(()=>runner.read('hero'),/RESULT_NOT_READY/);
});
test('stage runner refuses a forged early/late plan or missing node before any task runs',()=>{
 const graph=input(),p=structuredClone(generateJourneyPlans(graph).baseline);p.stages[0].taskIds=p.stages[0].taskIds.filter(k=>k!=='auth');
 assert.throws(()=>createJourneyStageRunner({graph,plan:p,runTask:()=>assert.fail()}),/INVALID_EXECUTION_PLAN/);
});
test('stage runner never retries a failed task or starts next checkpoint, discards partial results',async()=>{
 const graph=input(),p=generateJourneyPlans(graph).baseline,calls=[];
 const runner=createJourneyStageRunner({graph,plan:p,runTask:(n)=>{calls.push(n.id);if(n.id==='auth')throw Error('fixture');return n.id;}});
 await assert.rejects(runner.runStage('catalog-ready'),/STAGE_FAILED/);await assert.rejects(runner.runStage('cart-ready'),/RUNNER_STOPPED/);
 assert.equal(calls.filter(k=>k==='auth').length,1);assert(!calls.includes('catalog'));assert.throws(()=>runner.read('hero'),/RESULT_NOT_READY/);
});
test('concurrency and cancellation do not permit duplicate stage execution',async()=>{
 const graph=input(),p=generateJourneyPlans(graph).baseline,ctrl=new AbortController();let active=0,peak=0;let release;
 const runner=createJourneyStageRunner({graph,plan:p,concurrency:2,signal:ctrl.signal,runTask:async()=>{active++;peak=Math.max(active,peak);await new Promise(r=>setTimeout(r,5));active--;return null;}});
 const first=runner.runStage('catalog-ready');await assert.rejects(runner.runStage('catalog-ready'),/INVALID_STAGE_ORDER/);
 ctrl.abort();await assert.rejects(first,/STAGE_FAILED/);assert(peak<=2);await assert.rejects(runner.runStage('cart-ready'),/RUNNER_STOPPED/);
});


test('runtime resolver is opt-in, rejects stale build and fewer than 30 confirmation pairs',async()=>{
 const graph=input(),sel=await searchJourneyGraph(config());
 assert.equal(resolveJourneyReleasePlan({graph,selection:sel}).reason,'DISABLED');
 assert.equal(resolveJourneyReleasePlan({graph,selection:sel,enabled:true}).reason,'INSUFFICIENT_CONFIRMATION');
 assert.equal(resolveJourneyReleasePlan({graph:{...graph,buildId:'new-build'},selection:sel,enabled:true}).reason,'UNCONFIRMED_OR_STALE');
});
test('runtime resolver accepts only matched trusted artifact with adequate confirmation and immutable legal plan',async()=>{
 const graph=input(),selection=await searchJourneyGraph(config({confirmationPairs:30}));
 const r=resolveJourneyReleasePlan({graph,selection,enabled:true});assert.equal(r.applied,true);
 assert.deepEqual(r.plan,selection.selectedPlan);assert(Object.isFrozen(r.plan.stages[0].taskIds));
 const corrupted=JSON.parse(JSON.stringify(selection));corrupted.selectedPlan.stages[0].taskIds.push('unknown');
 assert.equal(resolveJourneyReleasePlan({graph,selection:corrupted,enabled:true}).reason,'PLAN_MISMATCH');
});

test('deterministic generated DAGs preserve all release windows, dependencies and declared bytes',()=>{
 let seed=8123;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let trial=0;trial<150;trial++){
  const ns=[];
  for(let i=0;i<24;i++){
   const baselineStage=rand(4),deferable=!!rand(3),latestStage=deferable?baselineStage+rand(4-baselineStage):baselineStage;
   const deps=ns.filter(n=>n.baselineStage<=baselineStage&&rand(5)===0).map(n=>n.id),encodedBytes=rand(150000);
   ns.push({id:'node-'+i,effect:['read','asset','local'][rand(3)],deferable,baselineStage,latestStage,deps,encodedBytes});
  }
  const graph=input({nodes:ns,checkpoints:['one','two','three','four'],maxPlans:16});
  const g=generateJourneyPlans(graph);
  for(const p of [g.baseline,...g.candidates]){
   assert.deepEqual(allIds(p),ns.map(n=>n.id).sort());
   for(const n of ns){assert(stage(p,n.id)>=n.baselineStage&&stage(p,n.id)<=n.latestStage);for(const d of n.deps)assert(stage(p,d)<=stage(p,n.id));}
   assert.equal(p.stages.reduce((a,s)=>a+s.encodedBytes,0),ns.reduce((a,n)=>a+n.encodedBytes,0));
   createJourneyStageRunner({graph,plan:p,runTask:()=>null}).dispose();
  }
 }
});
test('runtime resolver independently rejects a loose p95 threshold',async()=>{
 const graph=input(),sel=await searchJourneyGraph(config({confirmationPairs:30}));
 const altered=JSON.parse(JSON.stringify(sel));
 altered.decision.confirmation.groups[0].steps[1].candidate.p95+=500;
 assert.equal(resolveJourneyReleasePlan({graph,selection:altered,enabled:true}).reason,'TAIL_REGRESSION');
});
