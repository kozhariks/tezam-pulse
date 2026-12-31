import test from 'node:test';
import assert from 'node:assert/strict';
import {compileActionGraph,applyActionGraph} from '../src/action-compiler.mjs';
import {PulseScheduler} from '../src/scheduler.mjs';
const nodes=[
 {id:'auth',effect:'read',deferable:false,encodedBytes:200},
 {id:'shell',effect:'asset',deferable:false,encodedBytes:10000},
 {id:'item',effect:'read',deferable:true,encodedBytes:2000,deps:['auth']},
 {id:'price',effect:'read',deferable:true,encodedBytes:500,deps:['item']},
 {id:'recs',effect:'read',deferable:true,encodedBytes:50000,deps:['item']},
 {id:'reviews',effect:'asset',deferable:true,encodedBytes:30000,deps:['item']},
 {id:'banner',effect:'asset',deferable:true,encodedBytes:100000},
];
const mandatoryRoots=['shell'];
const cases=[
 {id:'normal',split:'train',fixture:1,check:x=>x.effects.count===1&&x.observation.price===10},
 {id:'denied',split:'train',fixture:0,check:x=>x.effects.count===0&&x.observation.status==='denied'},
 {id:'holdout',split:'holdout',fixture:2,check:x=>x.effects.count===1&&x.observation.price===20},
];
const replay=({fixture,criticalIds})=>{
 const has=x=>criticalIds.includes(x);
 const allowed=fixture!==0&&has('auth');
 const price=allowed&&has('price')?fixture*10:null;
 return {completed:true,observation:allowed?{status:'ok',price}:{status:'denied'},effects:{count:allowed&&has('item')?1:0},observedIds:['auth','shell','item']};
};
const config={buildId:'build1',actionId:'cart',contractId:'v1',nodes,mandatoryRoots,cases,replay};
test('compiler automatically identifies minimal tested closure despite incomplete observation trace',async()=>{
 const p=await compileActionGraph(config);
 assert.equal(p.eligible,true);assert.deepEqual(p.criticalIds,['auth','item','price','shell']);
 assert.deepEqual(p.deferredIds,['banner','recs','reviews']);assert.equal(p.selectedEncodedBytes,12700);
 assert.ok(p.rejected>0);assert.ok(p.replayCount<=256);
 assert.ok(!JSON.stringify(p).includes('observation'));assert.ok(!JSON.stringify(p).includes('fixture":'));
});
test('holdout counterexample rejects training result rather than leaking it into runtime',async()=>{
 const p=await compileActionGraph({...config,replay:r=>{
  const o=replay(r);if(r.fixture===2&&!r.criticalIds.includes('banner'))o.observation.price=99;return o;
 }});
 assert.equal(p.eligible,false);assert.equal(p.reason,'FINAL_COUNTEREXAMPLE');assert.equal(p.deferredIds.length,0);
});
test('invariant rejects reference with a forbidden side effect',async()=>{
 const p=await compileActionGraph({...config,replay:r=>({...replay(r),effects:{count:2}})});
 assert.equal(p.eligible,false);assert.equal(p.reason,'INVARIANT_FAILED');
});
test('unstable baseline is blocked even when invariant accepts',async()=>{
 let count=0;const p=await compileActionGraph({...config,replay:r=>({...replay(r),observation:{...replay(r).observation,nonce:++count}})});
 assert.equal(p.reason,'UNSTABLE_REFERENCE');
});
test('missing action completion and secret field fail closed',async()=>{
 assert.equal((await compileActionGraph({...config,replay:r=>({...replay(r),completed:false})})).reason,'INCOMPLETE_ACTION');
 assert.equal((await compileActionGraph({...config,replay:r=>({...replay(r),observation:{token:'not-exported'}})})).reason,'INVALID_OBSERVATION');
});
test('abort and timeout stop compilation rather than selecting unverified plan',async()=>{
 const c=new AbortController();c.abort();
 assert.equal((await compileActionGraph({...config,signal:c.signal})).reason,'ABORTED');
 assert.equal((await compileActionGraph({...config,replay:()=>new Promise(()=>{}),replayTimeoutMs:5})).reason,'TIMEOUT');
});
test('validation rejects mutations, cycles, missing holdout, unknown graph deps',async()=>{
 for(const bad of [
 {...config,nodes:[...nodes,{id:'charge',effect:'write',deferable:true,encodedBytes:1}]},
 {...config,nodes:[...nodes,{id:'cycle',effect:'read',deferable:true,encodedBytes:1,deps:['cycle']}]},
 {...config,nodes:[...nodes,{id:'missing',effect:'read',deferable:true,encodedBytes:1,deps:['no']}]},
 {...config,cases:cases.filter(c=>c.split==='train')}
 ])await assert.rejects(compileActionGraph(bad));
});
test('search stays within budget, reserves final replays',async()=>{
 const p=await compileActionGraph({...config,maxReplays:9});
 assert.equal(p.eligible,false);assert.ok(p.replayCount<=9);
});
test('actual Pulse scheduler keeps all tasks and exposes critical closure first',async()=>{
 const p=await compileActionGraph(config);
 const tasks=nodes.map(n=>({id:n.id,deps:n.deps,priority:'critical',run:()=>n.id}));
 const a=applyActionGraph({...config,plan:p,tasks,enabled:true});
 assert.equal(a.applied,true);let ready;
 const ended=await new PulseScheduler().run(a.tasks,{onReady:s=>ready=[...s.results.keys()].sort()});
 assert.deepEqual(ready,p.criticalIds);assert.deepEqual([...ended.results.keys()].sort(),nodes.map(n=>n.id).sort());
 for(const wrong of [{buildId:'other'},{contractId:'v2'},{enabled:false},{nodes:nodes.slice(1)},{tasks:tasks.slice(1)},
 {plan:{...p,criticalIds:['shell'],deferredIds:[]}}]){
  const rejected=applyActionGraph({...config,plan:p,tasks,enabled:true,...wrong});
  assert.equal(rejected.applied,false);
 }
});
