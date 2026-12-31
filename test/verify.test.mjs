import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJSON, verifyEquivalent, CanonicalDataError } from '../src/verify.mjs';
import { SafeReadClient, SafeReadError } from '../src/safe-reads.mjs';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes,no)=>{resolve=yes; reject=no;});
  return {promise,resolve,reject};
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const errorCode = code => e => e instanceof SafeReadError && e.code === code;
const op = (args = {section:'coffee'}) => ({operation:'catalog',method:'GET',args});
const mkclient = (execute, opts={}) => new SafeReadClient({operations:{catalog:{method:'GET',dedupe:true,execute},detail:{method:'GET',execute}}, ...opts});
const scope = (client, cfg={}) => client.createScope({tenant:'shop-a',authContext:{},generation:1,...cfg});

// Pulse Verify: strict JSON semantics and non-value diagnostics.
test('canonical semantic identity ignores object ordering, preserves arrays and exact primitive types',()=>{
  const a={z:1,a:[{b:2,a:null},false],v:-0};
  const b={a:[{a:null,b:2},false],v:0,z:1};
  assert.deepEqual(verifyEquivalent(a,b),{ok:true,issues:[]});
  assert.deepEqual(verifyEquivalent({items:[1,2]},{items:[2,1]}),{ok:false,issues:[{code:'SEMANTIC_MISMATCH'}]});
  assert.equal(verifyEquivalent({price:1},{price:'1'}).ok,false);
});
test('mismatch never echoes data or field names',()=>{
  const x=verifyEquivalent({'person-secret-name': 'PRIVATE-A'},{'different-person':'PRIVATE-B'});
  assert.deepEqual(x,{ok:false,issues:[{code:'SEMANTIC_MISMATCH'}]});
  assert.doesNotMatch(JSON.stringify(x), /PRIVATE|person|secret/);
});
test('secret names denied even when both outputs are identical; custom policy can add fields',()=>{
  const secret={profile:{raw_initData:'very private'}};
  assert.deepEqual(verifyEquivalent(secret,secret),{ok:false,issues:[{code:'FORBIDDEN_FIELD',side:'reference'},{code:'FORBIDDEN_FIELD',side:'candidate'}]});
  assert.equal(verifyEquivalent({internalCost:30},{internalCost:30},{forbiddenFields:['internal_cost']}).ok,false);
  for(const key of ['Authorization','set-cookie','refresh_token','telegramInitData','sessionToken','X-API-Key','privateKey']) {
    assert.throws(()=>canonicalJSON({[key]:'test'}), e=>e instanceof CanonicalDataError && e.code==='FORBIDDEN_FIELD');
  }
});
test('non-JSON, sparse arrays, custom classes, accessors and cycles fail closed',()=>{
  const circular={}; circular.a=circular;
  const accessor={get value(){throw Error('must not execute');}};
  const sym={ [Symbol('private')]:1 };
  for (const value of [undefined, Infinity, NaN, 1n, new Date(), new Map(), new Uint8Array(1), circular, accessor, sym, [,1], [1,undefined], {x:undefined}]) {
    assert.throws(()=>canonicalJSON(value), e=>e instanceof CanonicalDataError);
  }
  assert.throws(()=>canonicalJSON({a:{b:1}},{limits:{maxDepth:1}}),e=>e.code==='SIZE_LIMIT');
  assert.throws(()=>canonicalJSON('😀'.repeat(100),{limits:{maxChars:10}}),e=>e.code==='SIZE_LIMIT');
});
test('authorization/business predicates are required on both sides, exceptions and async predicates fail closed',async()=>{
  const allowed={tenant:'a',permissions:['read'],total:43};
  const policy=(value,{context})=>value.tenant===context.tenant && value.permissions.length===1 && value.permissions[0]==='read';
  const options={policy,context:{tenant:'a'}};
  assert.equal(verifyEquivalent(allowed,allowed,options).ok,true);
  const wrong={...allowed,tenant:'b'};
  assert.deepEqual(verifyEquivalent(wrong,wrong,options).issues,[{code:'POLICY_DENIED',side:'reference'},{code:'POLICY_DENIED',side:'candidate'}]);
  assert.equal(verifyEquivalent(allowed,wrong,options).ok,false);
  const thrown=verifyEquivalent(allowed,allowed,{policy:()=>{throw Error('private-error');}});
  assert.doesNotMatch(JSON.stringify(thrown), /private-error/);
  assert.equal(verifyEquivalent(allowed,allowed,{policy:async()=>{throw Error('async-private');}}).ok,false);
  await tick();
});

// SafeReads: scoped adapter, not a generic HTTP proxy.
test('deduplicates equivalent concurrent reads only within same scope; gives independent snapshots and never caches completed data',async()=>{
  const gate=deferred(); let runs=0;
  const client=mkclient(async({args})=>{runs++; await gate.promise; return {args,records:[{id:1}]};});
  const s=scope(client);
  const a=client.read(s,op({section:'coffee',page:1}));
  const b=client.read(s,op({page:1,section:'coffee'}));
  await tick(); assert.equal(runs,1); gate.resolve();
  const [x,y]=await Promise.all([a,b]); assert.deepEqual(x,y); x.records[0].id=12; assert.equal(y.records[0].id,1);
  await client.read(s,op({page:1,section:'coffee'})); assert.equal(runs,2);
});
test('never dedupes non-opted-in reads or across auth, tenant, route generation or lane',async()=>{
  const gate=deferred(); let runs=0;
  const client=mkclient(async({context})=>{runs++; await gate.promise; return {tenant:context.tenant,generation:context.generation};});
  const session={};
  const scopes=[
    scope(client,{lane:{},authContext:session}),
    scope(client,{lane:{},authContext:{}}),
    scope(client,{lane:{},authContext:session,tenant:'shop-b'}),
    scope(client,{lane:{},authContext:session,generation:2}),
    scope(client,{lane:{},authContext:session}),
  ];
  const results=scopes.map(s=>client.read(s,op()));
  const non={operation:'detail',method:'GET',args:null};
  results.push(client.read(scopes[0],non),client.read(scopes[0],non));
  await tick(); assert.equal(runs,7); gate.resolve();
  assert.deepEqual((await Promise.all(results)).slice(0,4),[
    {tenant:'shop-a',generation:1},{tenant:'shop-a',generation:1},{tenant:'shop-b',generation:1},{tenant:'shop-a',generation:2},
  ]);
});
test('new generation in same lane invalidates old scope immediately; ignored cancellation cannot deliver stale data',async()=>{
  const old=deferred(); let oldSignal; let calls=0;
  const client=mkclient(({context,signal})=>{calls++; if(context.generation===1){oldSignal=signal;return old.promise;} return {generation:context.generation};});
  const lane={}; const session={};
  const s1=scope(client,{lane,authContext:session});
  const pending=client.read(s1,op()); const rejection=assert.rejects(pending,errorCode('STALE_SCOPE'));
  await tick();
  const s2=scope(client,{lane,authContext:session,generation:2});
  assert.equal(client.isCurrent(s1),false); assert.equal(client.isCurrent(s2),true); assert.equal(oldSignal.aborted,true);
  await rejection; old.resolve({generation:1});
  assert.deepEqual(await client.read(s2,op()),{generation:2});
  await tick(); assert.equal(calls,2); await assert.rejects(client.read(s1,op()),errorCode('STALE_SCOPE'));
});
test('one canceled subscriber does not cancel other dedup subscribers; last cancels underlying request',async()=>{
  const gate=deferred(); let upstreamSignal, runs=0;
  const client=mkclient(({signal})=>{runs++;upstreamSignal=signal; return gate.promise;}); const s=scope(client);
  const a=new AbortController(),b=new AbortController();
  const p=client.read(s,op(),{signal:a.signal}); const q=client.read(s,op(),{signal:b.signal});
  const first=assert.rejects(p,errorCode('ABORTED')); const second=assert.rejects(q,errorCode('ABORTED'));
  await tick(); a.abort('secret-reason'); await first; assert.equal(upstreamSignal.aborted,false);
  b.abort(); await second; assert.equal(upstreamSignal.aborted,true); assert.equal(runs,1);
  gate.reject(new Error('late private exception')); await tick();
});
test('cancelled subscriber leaves remaining one successful',async()=>{
  const gate=deferred(); const client=mkclient(()=>gate.promise); const s=scope(client); const ac=new AbortController();
  const p=client.read(s,op(),{signal:ac.signal}); const q=client.read(s,op()); const rejection=assert.rejects(p,errorCode('ABORTED'));
  await tick(); ac.abort(); await rejection; gate.resolve({ok:true}); assert.deepEqual(await q,{ok:true});
});
test('failed transport exposes only safe code and never retries; late rejection is consumed',async()=>{
  let attempts=0;
  const client=mkclient(async()=>{attempts++;throw new Error('https://secret-host/?token=PRIVATE');});
  await assert.rejects(client.read(scope(client),op()), e=>errorCode('READ_FAILED')(e) && !e.message.includes('PRIVATE') && e.cause===undefined);
  assert.equal(attempts,1);
});
test('rejects writes, unknown operations, injected headers/URLs or sensitive data before transport',async()=>{
  let runs=0; const client=mkclient(()=>{runs++;return {ok:true};});const s=scope(client);
  assert.throws(()=>new SafeReadClient({operations:{evil:{method:'POST',execute:()=>{}}}}),errorCode('INVALID_OPERATION'));
  const descriptors=[{...op(),method:'POST'},{...op(),method:'DELETE'},{...op(),method:'get'},{...op(),operation:'unknown'},{...op(),url:'https://third-party.invalid'}, {...op(),headers:{Authorization:'secret'}}];
  for (const descriptor of descriptors) await assert.rejects(client.read(s,descriptor),errorCode('INVALID_DESCRIPTOR'));
  await assert.rejects(client.read(s,op({nested:{access_token:'PRIVATE'}})),errorCode('FORBIDDEN_FIELD'));
  await assert.rejects(client.batch(s,[op(),{...op(),method:'PUT'}]),errorCode('INVALID_DESCRIPTOR'));
  assert.equal(runs,0);
});
test('denies secret fields from response and corrupt non-JSON responses',async()=>{
  const client=mkclient(async()=>({nested:{initData:'PRIVATE'}}));
  await assert.rejects(client.read(scope(client),op()),e=>errorCode('FORBIDDEN_FIELD')(e)&&!e.message.includes('PRIVATE'));
  const invalid=mkclient(async()=>({value:undefined})); await assert.rejects(invalid.read(scope(invalid),op()),errorCode('INVALID_RESPONSE'));
});
test('batch preserves descriptor ordering, deduplicates opt-in entries, fails fast before executing invalid batches',async()=>{
  const gates={a:deferred(),b:deferred()}; let runs=0;
  const client=mkclient(async({args})=>{runs++;await gates[args.section].promise;return {section:args.section};}); const s=scope(client);
  const result=client.batch(s,[op({section:'a'}),op({section:'b'}),op({section:'a'})]);
  await tick(); assert.equal(runs,2); gates.b.resolve(); gates.a.resolve(); assert.deepEqual(await result,[{section:'a'},{section:'b'},{section:'a'}]);
});
test('batch failure cancels siblings but not other subscribers to shared in-flight operation',async()=>{
  const gate=deferred();let sideSignal;
  const client=mkclient(({args,signal})=>{if(args.section==='fail')throw Error('wrong'); sideSignal=signal;return gate.promise;});
  const s=scope(client);const separate=client.read(s,op({section:'shared'}));
  const broken=client.batch(s,[op({section:'shared'}),op({section:'fail'})]);
  await assert.rejects(broken,errorCode('READ_FAILED')); assert.equal(sideSignal.aborted,false); gate.resolve({ok:true}); assert.deepEqual(await separate,{ok:true});
});
test('unknown scopes, token string auth context, aborted and over-capacity batches reject before new transport',async()=>{
  let runs=0; const client=mkclient(()=>{runs++;return {ok:true};},{maxInFlight:1});const s=scope(client);
  const a=new AbortController();a.abort();
  assert.throws(()=>client.createScope({tenant:'a',authContext:'secret',generation:2}),errorCode('INVALID_CONTEXT'));
  await assert.rejects(client.read({},op()),errorCode('INVALID_SCOPE'));
  await assert.rejects(client.read(s,op(),{signal:a.signal}),errorCode('ABORTED'));
  await assert.rejects(client.batch(s,[op(),op({section:'b'})]),errorCode('INVALID_DESCRIPTOR'));
  assert.equal(runs,0);
});

test('lane generations increase strictly across session/tenant changes and after release; stale creation never disrupts active scope',async()=>{
  const gate=deferred(); let upstreamSignal;
  const client=mkclient(({signal})=>{upstreamSignal=signal;return gate.promise;});
  const lane={}; const session={};
  const current=scope(client,{lane,authContext:session,generation:8});
  const read=client.read(current,op()); await tick();
  for(const generation of [5,8]) {
    assert.throws(()=>scope(client,{lane,authContext:{},tenant:'new-tenant',generation}),errorCode('STALE_GENERATION'));
    assert.equal(client.isCurrent(current),true); assert.equal(upstreamSignal.aborted,false);
  }
  gate.resolve({ok:true}); assert.deepEqual(await read,{ok:true});
  assert.equal(client.invalidate(current),true); assert.equal(client.invalidate(current),false);
  assert.throws(()=>scope(client,{lane,authContext:session,generation:8}),errorCode('STALE_GENERATION'));
  assert.throws(()=>scope(client,{lane,authContext:session,generation:7}),errorCode('STALE_GENERATION'));
  const newer=scope(client,{lane,authContext:{},tenant:'new-tenant',generation:9});
  assert.equal(client.invalidate(current),false); assert.equal(client.isCurrent(newer),true);
  assert.equal(client.isCurrent(scope(client,{lane:{},authContext:session,generation:1})),true);
});
test('synchronous cancellation reentrancy cannot overwrite a more recent generation',async()=>{
  const wait=deferred(); let newest;
  const lane={};const authContext={};
  let client;
  client=mkclient(({signal})=>{
    signal.addEventListener('abort',()=>{newest=scope(client,{lane,authContext,generation:3});},{once:true});
    return wait.promise;
  });
  const first=scope(client,{lane,authContext,generation:1});
  const request=client.read(first,op());const rejected=assert.rejects(request,errorCode('STALE_SCOPE'));await tick();
  assert.throws(()=>scope(client,{lane,authContext,generation:2}),errorCode('STALE_GENERATION'));
  assert.equal(client.isCurrent(newest),true); assert.equal(client.isCurrent(first),false);
  assert.throws(()=>scope(client,{lane,authContext,generation:2}),errorCode('STALE_GENERATION'));
  await rejected;wait.resolve({ignored:true});await tick();
});
