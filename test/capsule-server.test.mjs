import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CapsuleServer, CapsuleServerError } from '../src/capsule-server.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const code=wanted=>error=>error instanceof CapsuleServerError&&error.code===wanted&&error.message===wanted&&error.cause===undefined;
const req=(args={category:'coffee'},aggregate='catalog.start')=>({aggregate,args});
function fixture(overrides={}){
  const sessionA={}, sessionB={}, denied={}, stale={}, otherRoute={};
  const sessions=new Map([
    [sessionA,{tenant:'shop-a',route:'catalog',generation:3,principalContext:{role:'reader',id:'a'}}],
    [sessionB,{tenant:'shop-b',route:'catalog',generation:3,principalContext:{role:'reader',id:'b'}}],
    [denied,{tenant:'shop-a',route:'catalog',generation:3,principalContext:{role:'denied'}}],
    [stale,{tenant:'shop-a',route:'catalog',generation:4,principalContext:{role:'reader'}}],
    [otherRoute,{tenant:'shop-a',route:'orders',generation:3,principalContext:{role:'reader'}}],
  ]);
  const events=[];
  const config={
    authenticate:async({requestContext})=>{events.push('auth');return sessions.get(requestContext)??null;},
    operations:{
      catalog:{method:'GET',readOnly:true,argsSchema:{category:'string'},outputSchema:{items:[{id:'string',name:'string'}]},
        authorize:async({context})=>{events.push('catalog-acl');return context.principalContext.role==='reader';},
        execute:async({context,args})=>{events.push('catalog-read');return {items:[{id:context.tenant+'-1',name:args.category,privateCost:12,token:'must-not-cross-wire'}],internal:'hidden'};}},
      prices:{method:'GET',readOnly:true,argsSchema:{ids:['string']},outputSchema:{prices:[{id:'string',price:'number'}]},
        authorize:({context})=>{events.push('prices-acl');return context.principalContext.role==='reader';},
        execute:({context,args,dependencies})=>{events.push('prices-read');assert.deepEqual(Object.keys(dependencies),['items']);assert.ok(args.ids.every(id=>id.startsWith(context.tenant+'-')));return {prices:args.ids.map(id=>({id,price:5,internalCost:2}))};}},
      brand:{method:'GET',readOnly:true,argsSchema:'null',outputSchema:{name:'string'},authorize:()=>true,
        execute:({context,dependencies})=>{events.push('brand-read');assert.deepEqual(Object.keys(dependencies),[]);return {name:context.tenant}}},
    },
    aggregates:{'catalog.start':{route:'catalog',argsSchema:{category:'string'},validateArgs:args=>args.category.length>=1&&args.category.length<=32,
      members:[{id:'items',operation:'catalog'},{id:'prices',operation:'prices',deps:['items'],mapArgs:(_,{dependencies})=>({ids:dependencies.items.items.map(x=>x.id)})},{id:'brand',operation:'brand',mapArgs:()=>null}]}
    },
    ...overrides,
  };
  return {config,sessions,events,sessionA,sessionB,denied,stale,otherRoute, options:(requestContext=sessionA,expectedGeneration=3,signal)=>({requestContext,expectedGeneration,...signal===undefined?{}:{signal}})};
}

test('authenticated aggregate executes exact registered DAG, ACL before each read, and recursive allowlist removes secret/unselected fields',async()=>{
  const f=fixture();const server=new CapsuleServer(f.config);
  const result=await server.execute(req(),f.options());
  assert.deepEqual(result,{aggregate:'catalog.start',tenant:'shop-a',route:'catalog',generation:3,
    members:{items:{items:[{id:'shop-a-1',name:'coffee'}]},prices:{prices:[{id:'shop-a-1',price:5}]},brand:{name:'shop-a'}}});
  assert.equal(f.events[0],'auth');assert.ok(f.events.indexOf('catalog-acl')<f.events.indexOf('catalog-read'));
  assert.ok(f.events.indexOf('catalog-read')<f.events.indexOf('prices-acl'));
  assert.ok(f.events.indexOf('prices-acl')<f.events.indexOf('prices-read'));
  assert.doesNotMatch(JSON.stringify(result),/token|must-not|privateCost|internal/);
});
test('no caller-selected tenant or member graph; unknown operations and forwarding fields denied',async()=>{
  const f=fixture();const server=new CapsuleServer(f.config);
  for(const payload of [{...req(),tenant:'shop-b'},{...req(),members:['prices']},{...req(),operations:['prices']},{...req(),url:'https://third-party.invalid'},{...req(),route:'orders'},{...req(),generation:3}]){
    await assert.rejects(server.execute(payload,f.options()),code('INVALID_REQUEST'));
  }
  for(const args of [{category:'coffee',tenant:'shop-b'},{category:'coffee',tenant_id:'shop-b'},{category:'coffee',nested:{operation:'prices'}},{category:'coffee',nested:{refresh_token:'private'}}]){
    await assert.rejects(server.execute(req(args),f.options()),code('FORBIDDEN_FIELD'));
  }
  assert.equal(f.events.length,0);
  await assert.rejects(server.execute(req({},'prices'),f.options()),code('ACCESS_DENIED'));
  await assert.rejects(server.execute(req({category:'coffee',extra:1}),f.options()),code('INVALID_ARGS'));
  await assert.rejects(server.execute(req({category:'a'.repeat(33)}),f.options()),code('INVALID_ARGS'));
  assert.deepEqual(f.events,['auth','auth','auth']);
});
test('missing authentication, wrong server route or generation, and client-provided freshness never authorize a read',async()=>{
  const f=fixture(); const server=new CapsuleServer(f.config);
  await assert.rejects(server.execute(req(),f.options({tenant:'shop-a',role:'reader',generation:3})),code('UNAUTHENTICATED'));
  await assert.rejects(server.execute(req(),f.options(f.otherRoute)),code('ACCESS_DENIED'));
  await assert.rejects(server.execute(req(),f.options(f.stale,3)),code('STALE_GENERATION'));
  await assert.rejects(server.execute(req(),f.options(f.sessionA,99)),code('STALE_GENERATION'));
  await assert.rejects(server.execute(req(),{requestContext:f.sessionA}),code('INVALID_REQUEST'));
  assert.deepEqual(f.events,['auth','auth','auth','auth']);
});
test('requests of two different authenticated tenants use distinct server tenant context, no cache or cross-user sharing',async()=>{
  const f=fixture();const server=new CapsuleServer(f.config);
  const [a,b,a2]=await Promise.all([server.execute(req(),f.options()),server.execute(req(),f.options(f.sessionB)),server.execute(req(),f.options())]);
  assert.equal(a.tenant,'shop-a');assert.equal(b.tenant,'shop-b');assert.equal(a.members.items.items[0].id,'shop-a-1');assert.equal(b.members.items.items[0].id,'shop-b-1');
  assert.deepEqual(a,a2);a.members.items.items[0].name='changed';assert.equal(a2.members.items.items[0].name,'coffee');
  assert.equal(f.events.filter(x=>x==='catalog-read').length,3);assert.equal(f.events.filter(x=>x==='auth').length,3);
});
test('ACL denial and ACL exception fail whole capsule atomically; denied read and descendants never run, no exception details',async()=>{
  for(const throwing of [false,true]){
    const f=fixture();if(throwing)f.config.operations.catalog.authorize=()=>{throw Error('private-user/url?token=SECRET')};
    const server=new CapsuleServer(f.config);
    await assert.rejects(server.execute(req(),f.options(f.denied)),e=>code('ACCESS_DENIED')(e)&&!JSON.stringify(e).includes('SECRET'));
    assert.ok(!f.events.includes('catalog-read')&&!f.events.includes('prices-read')&&!f.events.includes('prices-acl'));
  }
});
test('registrations require read-only declaration, methods, ACL, closed schemas and valid fixed acyclic DAG',()=>{
  const mutators=[
    c=>{c.operations.catalog.method='POST'},c=>{c.operations.catalog.readOnly=false},c=>{delete c.operations.catalog.readOnly},
    c=>{delete c.operations.catalog.authorize},c=>{delete c.operations.catalog.outputSchema},
    c=>{c.operations.catalog.argsSchema={tenantId:'string'}},c=>{c.operations.catalog.outputSchema={items:[{id:'string',initData:'string'}]}},
    c=>{c.aggregates['catalog.start'].members[0].operation='unknown'},c=>{c.aggregates['catalog.start'].members[0].id='prices'},
    c=>{c.aggregates['catalog.start'].members[0].deps=['prices']},c=>{c.aggregates['catalog.start'].members[0].deps=['unknown']},
    c=>{c.aggregates['catalog.start'].members[0].url='https://invalid'},c=>{c.aggregates['catalog.start'].members[0].id='token'},
    c=>{c.aggregates['catalog.start'].argsSchema={category:'any'}},c=>{c.aggregates['catalog.start'].argsSchema={category:'string',authorization:'string'}},
  ];
  for(const mutate of mutators){const {config}=fixture();mutate(config);assert.throws(()=>new CapsuleServer(config),code('INVALID_CONFIGURATION'));}
});
test('unexpected raw nested private fields are omitted including unselected getters; projected scalar shape mismatch fails',async()=>{
  const f=fixture();f.config.operations.catalog.execute=()=>({items:[{id:'shop-a-1',name:'coffee',get hidden(){throw Error('must never access')}}],get token(){throw Error('never read token')}});
  const server=new CapsuleServer(f.config);const output=await server.execute(req(),f.options());assert.deepEqual(output.members.items,{items:[{id:'shop-a-1',name:'coffee'}]});
  const g=fixture();g.config.operations.catalog.project=()=>({items:[{id:'shop-a-1',name:{token:'PRIVATE'}}]});
  await assert.rejects(new CapsuleServer(g.config).execute(req(),g.options()),code('INVALID_OUTPUT'));
  const h=fixture();h.config.operations.catalog.execute=()=>({items:[{get id(){throw new Error('PRIVATE')},name:'coffee'}]});
  await assert.rejects(new CapsuleServer(h.config).execute(req(),h.options()),code('INVALID_OUTPUT'));
});
test('mapped operation args stay schema-bound and may not override tenant; downstream receives frozen direct projections only',async()=>{
  const f=fixture();f.config.aggregates['catalog.start'].members[1].mapArgs=()=>({ids:['shop-b-2'],tenant:'shop-b'});
  await assert.rejects(new CapsuleServer(f.config).execute(req(),f.options()),code('FORBIDDEN_FIELD'));assert.ok(!f.events.includes('prices-read'));
  const g=fixture();g.config.aggregates['catalog.start'].members[1].mapArgs=(_,{dependencies})=>{
    assert.ok(Object.isFrozen(dependencies)&&Object.isFrozen(dependencies.items)&&Object.isFrozen(dependencies.items.items));
    assert.equal(dependencies.brand,undefined);assert.equal(dependencies.items.items[0].privateCost,undefined);return {ids:['shop-a-1']};};
  assert.ok(await new CapsuleServer(g.config).execute(req(),g.options()));
});
test('read failure never returns partial response, no retry, cancellation reaches siblings and late rejection is consumed',async()=>{
  const f=fixture(); const wait=deferred(); let sideSignal,attempts=0;
  f.config.operations.catalog.execute=async()=>{attempts++;await tick();throw Error('PRIVATE-CREDENTIAL');};
  f.config.operations.brand.execute=({signal})=>{sideSignal=signal;return wait.promise;};
  const server=new CapsuleServer(f.config);
  await assert.rejects(server.execute(req(),f.options()),e=>code('READ_FAILED')(e)&&!JSON.stringify(e).includes('PRIVATE'));
  assert.equal(attempts,1);assert.equal(sideSignal.aborted,true);
  wait.reject(new Error('late ignored PRIVATE'));await tick();assert.ok(!f.events.includes('prices-read'));
});
test('client cancellation never leaks abort reason and an ignored transport cancellation keeps server-wide concurrency permit',async()=>{
  const f=fixture();f.config.concurrency=1;const ignored=deferred();const started=deferred();let sideSignal;
  f.config.operations.catalog.execute=({signal})=>{sideSignal=signal;started.resolve();return ignored.promise;};
  const server=new CapsuleServer(f.config);const abort=new AbortController();
  const pending=server.execute(req(),f.options(f.sessionA,3,abort.signal));const rejected=assert.rejects(pending,code('ABORTED'));
  await started.promise;abort.abort('SECRET-ABORT-REASON');await rejected;
  assert.equal(sideSignal.aborted,true);assert.doesNotMatch(String(sideSignal.reason),/SECRET/);
  let secondSettled=false;const second=server.execute(req(),f.options(f.sessionB)).then(x=>{secondSettled=true;return x;});
  await tick();assert.equal(secondSettled,false);assert.equal(f.events.filter(e=>e==='auth').length,1);
  ignored.resolve({items:[{id:'shop-b-1',name:'coffee'}]});
  // Second request now admitted; test fixture returns B data only (first discarded).
  assert.equal((await second).tenant,'shop-b');
});
test('global server-wide concurrency bound holds across simultaneously authenticated aggregate requests',async()=>{
  let active=0,peak=0;const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const f=fixture();f.config.concurrency=2;
  for(const op of Object.values(f.config.operations)){
    const execute=op.execute;
    op.execute=async d=>{active++;peak=Math.max(peak,active);try{await pause(8);return await execute(d);}finally{active--;}};
  }
  const server=new CapsuleServer(f.config);
  const results=await Promise.all(Array.from({length:6},(_,i)=>server.execute(req(),f.options(i%2?f.sessionB:f.sessionA))));
  assert.equal(results.length,6);assert.equal(peak,2);assert.equal(active,0);
});
test('live check denies a stale generation after reads, before any response is returned',async()=>{
  const f=fixture();const wait=deferred(),started=deferred();let current=true;
  f.config.checkCurrent=()=>current;
  const previous=f.config.operations.prices.execute;f.config.operations.prices.execute=async d=>{started.resolve();await wait.promise;return previous(d);};
  const server=new CapsuleServer(f.config);const pending=server.execute(req(),f.options());const error=assert.rejects(pending,code('STALE_GENERATION'));
  await started.promise;current=false;wait.resolve();await error;
});
test('zero queue cap works for sequential DAG and simultaneous excess work fails closed; errors never echo raw auth',async()=>{
  const f=fixture();f.config.concurrency=1;f.config.maxQueued=0;f.config.aggregates['catalog.start'].members=f.config.aggregates['catalog.start'].members.slice(0,2);
  const server=new CapsuleServer(f.config);assert.ok(await server.execute(req(),f.options()));
  const g=fixture();const gate=deferred(),started=deferred();g.config.concurrency=1;g.config.maxQueued=0;const orig=g.config.authenticate;
  g.config.authenticate=async d=>{started.resolve();await gate.promise;return orig(d);};
  const guarded=new CapsuleServer(g.config);const p=guarded.execute(req(),g.options());await started.promise;
  await assert.rejects(guarded.execute(req(),g.options(g.sessionB)),code('CAPACITY'));gate.resolve();assert.ok(await p);
  const h=fixture();h.config.authenticate=()=>{throw new Error('RAW-TOKEN-PRIVATE')};await assert.rejects(new CapsuleServer(h.config).execute(req(),h.options()),code('UNAUTHENTICATED'));
});
test('input is snapshotted before authentication, malformed accessor input not executed, and arbitrary error strings sanitized',async()=>{
  const f=fixture();const gate=deferred();const original=f.config.authenticate;f.config.authenticate=async d=>{await gate.promise;return original(d);};
  const server=new CapsuleServer(f.config);const payload=req();const p=server.execute(payload,f.options());payload.args.category='different';gate.resolve();
  assert.equal((await p).members.items.items[0].name,'coffee');
  let accessed=false;const bad={aggregate:'catalog.start',get args(){accessed=true;throw Error('SECRET');}};
  await assert.rejects(server.execute(bad,f.options()),code('INVALID_REQUEST'));assert.equal(accessed,false);
  assert.doesNotMatch(new CapsuleServerError('secret arbitrary string').message,/secret/);
});
