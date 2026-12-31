import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileCapsule,CapsuleError} from '../src/capsule.mjs';
import {PulseScheduler,PulseStaleGenerationError} from '../src/scheduler.mjs';
const network={rttMs:100,downKbps:1000};
const mk=(id,opts={})=>({id,effect:'read',bytes:8000,serverMs:0,run:()=>id,...opts});
const local=(id,deps,run=()=>id)=>mk(id,{deps,run,effect:'local',bytes:0});
const compile=(tasks,targets,other={})=>compileCapsule({tasks,targets,network,concurrency:2,...other});
const errorCode=code=>error=>error instanceof CapsuleError&&error.code===code;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve,reject;const promise=new Promise((ok,no)=>{resolve=ok;reject=no;});return {promise,resolve,reject};}

test('derives action dependency closure, defers others without removing outputs or edges',async()=>{
  const log=[];
  const tasks=[mk('root',{run:()=>{log.push('root');return 2;}}),local('screen',['root'],({results})=>results.get('root')+1),
    mk('unrelated',{priority:'critical',run:()=>9}),local('deferred',['screen','unrelated'],({results})=>results.get('screen')+results.get('unrelated'))];
  const plan=compile(tasks,['screen']);
  assert.deepEqual(log,[]); // compile never invokes callbacks
  assert.deepEqual(plan.manifest.criticalIds,['root','screen']);
  assert.deepEqual(plan.manifest.deferredIds,['unrelated','deferred']);
  assert.deepEqual(plan.tasks.find(t=>t.id==='deferred').deps,['screen','unrelated']);
  assert.equal(plan.tasks.find(t=>t.id==='unrelated').priority,'background');
  assert.equal(plan.estimates.baselineMs,164);
  assert.equal(plan.estimates.selectedMs,164);
  const run=await new PulseScheduler({concurrency:2}).run(plan.tasks,{onReady(ready){
    assert.deepEqual([...ready.results],[['root',2],['screen',3]]);
  }});
  assert.equal(run.results.get('deferred'),12);
  assert.deepEqual(log,['root']);
});

test('shared-bandwidth estimate selects only a faster aggregate and preserves every original ID',async()=>{
  let originalReads=0,bundleReads=0;
  const tasks=[mk('a',{run:()=>{originalReads++;return 1;}}),mk('b',{run:()=>{originalReads++;return 2;}}),
    local('screen',['a','b'],({results})=>results.get('a')+results.get('b')),local('optional',['screen','b'],({results})=>results.get('screen')*results.get('b'))];
  const baseline=compile(tasks,['screen']);
  const choice=compile(tasks,['screen'],{bundles:[{id:'ab',members:['a','b'],bytes:12000,serverMs:10,run:({results})=>{assert.equal(results.size,0);bundleReads++;return {a:1,b:2};}}]});
  assert.equal(baseline.estimates.baselineMs,228);
  assert.equal(choice.estimates.selectedMs,206);
  assert.deepEqual(choice.selectedBundles,['ab']);
  assert.equal(choice.estimates.selectedBytes,12000);
  assert.equal(choice.estimates.baselineBytes,16000);
  assert.equal(choice.estimates.improvementMs,22);
  assert.equal(originalReads,0);assert.equal(bundleReads,0);
  const expected=await new PulseScheduler({concurrency:2}).run(baseline.tasks);
  const actual=await new PulseScheduler({concurrency:2}).run(choice.tasks);
  assert.equal(originalReads,2);assert.equal(bundleReads,1);
  for(const t of tasks) assert.equal(actual.results.get(t.id),expected.results.get(t.id),t.id);
  assert.equal(choice.tasks.find(t=>t.id==='a').kind,'alias');
  assert.equal(choice.tasks.find(t=>t.id==='a').effect,'local');
  assert.equal(choice.tasks.find(t=>t.id==='a').bytes,0);
  assert.ok(choice.manifest.executionCriticalIds.includes('pulse.capsule.bundle:ab'));
  assert.ok(Object.isFrozen(choice));assert.ok(Object.isFrozen(choice.tasks));assert.ok(Object.isFrozen(choice.manifest.nodes[0].deps));
  assert.ok(!JSON.stringify(choice.manifest).includes('run'));
});

test('unprofitable aggregate stays unused; equal estimated readiness does not switch',async()=>{
  const tasks=[mk('a'),mk('b'),local('screen',['a','b'])];
  let invoked=false;
  const plan=compile(tasks,['screen'],{bundles:[{id:'same',members:['a','b'],bytes:16000,serverMs:0,run:()=>{invoked=true;return {a:'a',b:'b'};}},
    {id:'slower',members:['a','b'],bytes:16000,serverMs:500,run:()=>{invoked=true;return {a:'a',b:'b'};}}]});
  assert.deepEqual(plan.selectedBundles,[]);
  assert.equal(plan.estimates.selectedMs,plan.estimates.baselineMs);
  assert.ok(plan.manifest.bundleDecisions.every(d=>d.reason==='NO_ESTIMATED_IMPROVEMENT'));
  await new PulseScheduler().run(plan.tasks);
  assert.equal(invoked,false);
});

test('internal aggregate dependencies allowed; external union supplied in private Map with run scope',async()=>{
  const scope={};let received;
  const tasks=[mk('auth',{run:()=>5}),mk('a',{deps:['auth'],run:({results})=>results.get('auth')+1}),
    mk('b',{deps:['a','auth'],run:({results})=>results.get('a')+results.get('auth')}),local('screen',['b'],({results})=>results.get('b'))];
  const bundle={id:'ab',members:['a','b'],bytes:1000,serverMs:3,run:context=>{
    received=context; const a=context.results.get('auth')+1;return new Map([['b',a+context.results.get('auth')],['a',a]]);
  }};
  const plan=compile(tasks,['screen'],{bundles:[bundle]});
  assert.deepEqual(plan.selectedBundles,['ab']);
  const out=await new PulseScheduler().run(plan.tasks,{scope,generation:7});
  assert.equal(received.scope,scope);assert.equal(received.generation,7);assert.ok(received.signal instanceof AbortSignal);
  assert.deepEqual([...received.results],[['auth',5]]);
  assert.equal(out.results.get('a'),6);assert.equal(out.results.get('b'),11);assert.equal(out.results.get('screen'),11);
});

test('overlapping candidate alternatives are disjoint on output; deferred member candidates never fetch early',()=>{
  const tasks=[mk('a'),mk('b'),mk('c'),mk('deferred'),local('screen',['a','b','c'])];
  const bundles=[{id:'ab',members:['a','b'],bytes:500,serverMs:0,run:()=>({a:1,b:2})},
    {id:'bc',members:['b','c'],bytes:1000,serverMs:0,run:()=>({b:2,c:3})},
    {id:'ad',members:['a','deferred'],bytes:0,serverMs:0,run:()=>({a:1,deferred:2})}];
  const plan=compile(tasks,['screen'],{bundles});
  assert.deepEqual(plan.selectedBundles,['ab']);
  assert.equal(plan.manifest.bundleDecisions.find(x=>x.id==='bc').reason,'OVERLAP');
  assert.equal(plan.manifest.bundleDecisions.find(x=>x.id==='ad').reason,'OUTSIDE_CRITICAL_CLOSURE');
  assert.equal(plan.tasks.find(t=>t.id==='deferred').priority,'background');
});

test('reject cycles in original graph or a single aggregate contraction',()=>{
  assert.throws(()=>compile([mk('a',{deps:['b']}),mk('b',{deps:['a']})],['a']),errorCode('GRAPH_CYCLE'));
  const tasks=[mk('a'),local('middle',['a']),mk('b',{deps:['middle']}),local('screen',['b'])];
  assert.throws(()=>compile(tasks,['screen'],{bundles:[{id:'bad',members:['a','b'],bytes:0,serverMs:0,run:()=>({a:1,b:2})}]}),errorCode('BUNDLE_CYCLE'));
});

test('selects disjoint beneficial aggregates and skips a combined dependency cycle',()=>{
  const tasks=[mk('a1'),mk('b1',{deps:['a1']}),mk('b2'),mk('a2',{deps:['b2']}),local('screen',['a2','b1'])];
  const bundles=[{id:'A',members:['a1','a2'],bytes:0,serverMs:0,run:()=>({a1:1,a2:2})},
    {id:'B',members:['b1','b2'],bytes:0,serverMs:0,run:()=>({b1:1,b2:2})}];
  const plan=compile(tasks,['screen'],{bundles});
  assert.equal(plan.selectedBundles.length,1);
  assert.ok(plan.manifest.bundleDecisions.some(d=>d.reason==='COMBINED_CYCLE'));
  const independent=[mk('a'),mk('b'),mk('c'),mk('d'),local('screen',['a','b','c','d'])];
  const two=compile(independent,['screen'],{bundles:[{id:'AB',members:['a','b'],bytes:0,serverMs:0,run:()=>({a:1,b:2})},
    {id:'CD',members:['c','d'],bytes:0,serverMs:0,run:()=>({c:3,d:4})}]});
  assert.equal(two.selectedBundles.length,2);
});

test('output validation is exact, fail closed; no getters or original fallback reads',async()=>{
  let getterCalls=0,originalCalls=0;
  const tasks=[mk('a',{run:()=>{originalCalls++;}}),mk('b',{run:()=>{originalCalls++;}}),local('screen',['a','b'])];
  const malformed=[()=>({a:1}),()=>({a:1,b:2,extra:3}),()=>new Map([['a',1],['wrong',2]]),()=>({a:1,get b(){getterCalls++;return 2;}}),()=>Object.create({a:1,b:2}),()=>[]];
  for(const run of malformed){
    const plan=compile(tasks,['screen'],{bundles:[{id:'ab',members:['a','b'],bytes:0,serverMs:0,run}]});
    assert.deepEqual(plan.selectedBundles,['ab']);
    await assert.rejects(new PulseScheduler().run(plan.tasks),errorCode('INVALID_AGGREGATE_OUTPUT'));
  }
  assert.equal(getterCalls,0);assert.equal(originalCalls,0);
  const failed=compile(tasks,['screen'],{bundles:[{id:'ab',members:['a','b'],bytes:0,serverMs:0,run(){throw new Error('private data');}}]});
  await assert.rejects(new PulseScheduler().run(failed.tasks),errorCode('AGGREGATE_FAILED'));
});

test('aggregate cancellation and supersession suppress old aliases and readiness',async()=>{
  const gate=deferred();let ready=false,signal;
  const tasks=[mk('a'),mk('b'),local('screen',['a','b'])];
  const plan=compile(tasks,['screen'],{bundles:[{id:'ab',members:['a','b'],bytes:0,serverMs:0,run:context=>{signal=context.signal;return gate.promise;}}]});
  const scheduler=new PulseScheduler();
  const scope={};
  const old=scheduler.run(plan.tasks,{scope,generation:1,onReady(){ready=true;}});
  const rejection=assert.rejects(old,PulseStaleGenerationError);
  await tick();
  const next=await scheduler.run([local('new',[])],{scope,generation:2});
  await rejection; assert.equal(signal.aborted,true);
  gate.reject(new Error('late aggregate'));
  await tick(); assert.equal(ready,false);assert.equal(next.isCurrent(),true);
});

test('reject writes, absent effects, invalid annotations and dangerous descriptor extras before callback execution',()=>{
  let invoked=false,getterInvoked=false;
  const run=()=>{invoked=true;};
  const bad=[mk('a',{effect:'write',run}),{id:'a',bytes:0,serverMs:0,run},mk('a',{bytes:NaN,run}),mk('a',{serverMs:-1,run}),mk('a',{effect:'local',bytes:1,run}),
    mk('a',{url:'https://example.test',run}),mk('a',{scope:'other',run}),{id:'a',effect:'local',bytes:0,serverMs:0,get run(){getterInvoked=true;return run;}},
    mk('pulse.capsule.bundle:x',{run})];
  for(const task of bad) assert.throws(()=>compile([task],['a']),CapsuleError);
  assert.equal(invoked,false);assert.equal(getterInvoked,false);
  assert.throws(()=>compile([mk('a',{deps:['missing']})],['a']),errorCode('MISSING_DEPENDENCY'));
  assert.throws(()=>compile([mk('a')],['missing']),errorCode('UNKNOWN_TARGET'));
  assert.throws(()=>compile([mk('a'),mk('a')],['a']),CapsuleError);
  assert.throws(()=>compile([mk('a',{deps:['b','b']}),mk('b')],['a']),CapsuleError);
  assert.throws(()=>compile([mk('a')],['a'],{network:{rttMs:100,downKbps:0}}),errorCode('INVALID_NETWORK'));
  assert.throws(()=>compile([mk('a')],['a'],{network:{rttMs:null,downKbps:1000}}),errorCode('INVALID_NETWORK'));
  assert.throws(()=>compile([mk('a')],['a'],{concurrency:0}),errorCode('INVALID_CONCURRENCY'));
  assert.throws(()=>compile([mk('a')],['a'],{bundles:[{id:'x',members:['a','a'],bytes:0,serverMs:0,run}],maxCandidates:1}),errorCode('INVALID_BUNDLE_MEMBERS'));
  assert.throws(()=>compile([mk('a'),local('b',['a'])],['b'],{bundles:[{id:'x',members:['a','b'],bytes:0,serverMs:0,run}]}),errorCode('INVALID_BUNDLE_MEMBER_EFFECT'));
  assert.throws(()=>compile([mk('a')],['a'],{bundles:[{id:'x',members:['a','a'],bytes:0,serverMs:0,run}],maxCandidates:0}),errorCode('CANDIDATE_LIMIT'));
  assert.throws(()=>compile([mk('a'),,mk('b')],['a']),errorCode('INVALID_TASKS'));
});

test('large chain compiles without recursion and does not execute callbacks',()=>{
  const tasks=Array.from({length:5000},(_,i)=>local(`t${i}`,i?[`t${i-1}`]:[],()=>{throw new Error('must not execute');}));
  const plan=compile(tasks,['t4999']);
  assert.equal(plan.manifest.criticalIds.length,5000);
  assert.equal(plan.estimates.selectedMs,0);
});
