import { canonicalJSON, CanonicalDataError } from './verify.mjs';
import { PulseScheduler } from './scheduler.mjs';

const ERROR_CODES=new Set(['ABORTED','INVALID_CONFIGURATION','INVALID_REQUEST','INVALID_ARGS','INVALID_OUTPUT','FORBIDDEN_FIELD','CAPACITY','UNAUTHENTICATED','ACCESS_DENIED','STALE_GENERATION','READ_FAILED','EXECUTION_FAILED']);
/** A serializable error code, not an application exception or a credential. */
export class CapsuleServerError extends Error {
  constructor(code) {
    if(!ERROR_CODES.has(code))code='EXECUTION_FAILED';
    super(code);
    this.name = code === 'ABORTED' ? 'AbortError' : 'CapsuleServerError';
    this.code = code;
  }
}
const safeError = code => new CapsuleServerError(code);
const fail = code => { throw safeError(code); };
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const TYPE_NAMES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
// Request input cannot choose the principal, tenant, route, generation, URL,
// method, operation graph, forwarding headers, or other authority metadata.
const CONTROL_FIELDS = Object.freeze([
  'tenant','tenantId','principal','principalId','principalContext','authContext',
  'route','generation','expectedGeneration','aggregate','operation','operations',
  'members','member','deps','dependencies','url','uri','method','headers','requestContext',
]);
const LIMITS = Object.freeze({ maxDepth:64, maxNodes:100_000, maxChars:4*1024*1024 });

function isPlain(v) {
  if (!v || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function isObject(v) { return !!v && (typeof v === 'object' || typeof v === 'function'); }
function own(v,key,code,required=false) {
  const d=Object.getOwnPropertyDescriptor(v,key);
  if (!d) { if (required) fail(code); return undefined; }
  if (!d.enumerable || !Object.hasOwn(d,'value')) fail(code);
  return d.value;
}
function safeName(value) { return typeof value === 'string' && NAME.test(value) && !DANGEROUS.has(value); }
function assertKey(key,forbiddenFields,code) {
  if (typeof key !== 'string' || key.length > 200 || DANGEROUS.has(key)) fail(code);
  try { canonicalJSON({[key]:null},{forbiddenFields}); }
  catch { fail(code); }
}
function closedObject(value,keys,code) {
  if (!isPlain(value)) fail(code);
  for (const key of Reflect.ownKeys(value)) {
    if (!keys.includes(key)) fail(code);
    own(value,key,code,true);
  }
}
function safeInteger(value,min,max) { return Number.isSafeInteger(value) && value>=min && value<=max; }
function validText(value,max=200) { return typeof value==='string' && value.length>0 && value.length<=max && value.trim()===value; }
function deepFreeze(value) {
  if (value && typeof value==='object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
function throwIfAborted(signal) {
  if (signal.aborted) fail('ABORTED');
}
function validateSafeSignal(signal) {
  if (signal!==undefined && !(signal instanceof AbortSignal)) fail('INVALID_REQUEST');
  if (signal?.aborted) fail('ABORTED');
}

// Schema is deliberately narrow: primitives, homogeneous arrays, closed
// records with required properties. A registered business predicate can impose
// ranges, enums and other restrictions. No wildcard/dynamic projection.
function compileSchema(raw,forbidden,code) {
  let count=0;
  const ancestors=new Set();
  function walk(schema,depth) {
    if (++count>1024 || depth>32) fail(code);
    if (typeof schema==='string') {
      if (!TYPE_NAMES.has(schema)) fail(code);
      return schema;
    }
    if (!schema || typeof schema!=='object' || ancestors.has(schema)) fail(code);
    ancestors.add(schema);
    try {
      if (Array.isArray(schema)) {
        if (schema.length!==1 || Reflect.ownKeys(schema).length!==2) fail(code);
        return Object.freeze([walk(own(schema,'0',code,true),depth+1)]);
      }
      if (!isPlain(schema)) fail(code);
      const output=Object.create(null);
      for (const key of Reflect.ownKeys(schema)) {
        assertKey(key,forbidden,code);
        output[key]=walk(own(schema,key,code,true),depth+1);
      }
      return Object.freeze(output);
    } finally { ancestors.delete(schema); }
  }
  return walk(raw,0);
}

// For output projection, do not inspect unselected server-side fields; the
// underlying service's DTO may contain private data or accessors. Only own data
// properties in the approved schema are read. Input records are always closed.
function shapeJSON(value,schema,{strict,code}) {
  let nodes=0, chars=0;
  function visit(v,s,depth) {
    if(++nodes>LIMITS.maxNodes || depth>LIMITS.maxDepth) fail(code);
    if(typeof s==='string') {
      if(s==='null' ? v!==null : s==='integer' ? !Number.isSafeInteger(v) : typeof v!==s) fail(code);
      if(typeof v==='number' && !Number.isFinite(v)) fail(code);
      if(typeof v==='string' && (chars+=v.length)>LIMITS.maxChars) fail(code);
      return v;
    }
    if(Array.isArray(s)) {
      if(!Array.isArray(v) || v.length>LIMITS.maxNodes-nodes || (strict&&Reflect.ownKeys(v).length!==v.length+1)) fail(code);
      const result=[];
      for(let i=0;i<v.length;i++) result.push(visit(own(v,String(i),code,true),s[0],depth+1));
      return result;
    }
    if(!isPlain(v)) fail(code);
    const keys=Object.keys(s);
    if(strict) {
      const actual=Reflect.ownKeys(v);
      if(actual.length!==keys.length || actual.some(key=>typeof key!=='string'||!Object.hasOwn(s,key))) fail(code);
    }
    const result=Object.create(null);
    for(const key of keys) result[key]=visit(own(v,key,code,true),s[key],depth+1);
    return result;
  }
  return visit(value,schema,0);
}
function canonicalSnapshot(value,forbidden,code) {
  try { return JSON.parse(canonicalJSON(value,{forbiddenFields:forbidden})); }
  catch(error) {
    if(error instanceof CanonicalDataError && error.code==='FORBIDDEN_FIELD') fail('FORBIDDEN_FIELD');
    fail(code);
  }
}
function compileArgs(value,schema,forbidden,code='INVALID_ARGS') {
  const plain=canonicalSnapshot(value,forbidden,code);
  try {
    const shaped=shapeJSON(plain,schema,{strict:true,code});
    return deepFreeze(canonicalSnapshot(shaped,forbidden,code));
  } catch(error) {
    if(error instanceof CapsuleServerError) throw error;
    fail(code);
  }
}
function projectOutput(value,schema,forbidden) {
  try {
    // Drop every unselected field. Validate *selected* output as strict JSON;
    // e.g. a registered 'price' scalar cannot be an arbitrary hidden object.
    const selected=shapeJSON(value,schema,{strict:false,code:'INVALID_OUTPUT'});
    return deepFreeze(canonicalSnapshot(selected,forbidden,'INVALID_OUTPUT'));
  } catch(error) {
    if(error instanceof CapsuleServerError) throw error;
    fail('INVALID_OUTPUT');
  }
}

/** Bounded shared gate. Aborted callers reject immediately, but a callback
 * that ignores cancellation keeps its permit until actually settled. */
class ConcurrencyGate {
  #active=0;
  #queue=[];
  #limit;
  #maxQueued;
  constructor(limit,maxQueued){this.#limit=limit;this.#maxQueued=maxQueued;}
  run(signal,callback) {
    if(signal.aborted) return Promise.reject(safeError('ABORTED'));
    if(this.#active>=this.#limit&&this.#queue.length>=this.#maxQueued) return Promise.reject(safeError('CAPACITY'));
    return new Promise((resolve,reject)=>{
      const job={signal,callback,resolve,reject,started:false,settled:false,abort:undefined};
      job.abort=()=>{
        if(job.settled) return;
        job.settled=true;
        job.signal.removeEventListener('abort',job.abort);
        if(!job.started){const index=this.#queue.indexOf(job); if(index>=0)this.#queue.splice(index,1);}
        reject(safeError('ABORTED'));
      };
      this.#queue.push(job);
      signal.addEventListener('abort',job.abort,{once:true});
      if(signal.aborted)job.abort();
      this.#pump();
    });
  }
  #pump(){
    while(this.#active<this.#limit&&this.#queue.length){
      const job=this.#queue.shift();
      if(job.settled)continue;
      if(job.signal.aborted){job.abort();continue;}
      job.started=true;this.#active++;
      // The permit is tied to actual settlement, not to the public abort race.
      const complete=(success,value)=>{
        this.#active--; // release before notifying waiters (avoids a false zero-queue capacity error)
        if(!job.settled){job.settled=true;job.signal.removeEventListener('abort',job.abort);
          if(success)job.resolve(value);else job.reject(value);}
        this.#pump();
      };
      void Promise.resolve().then(()=>{throwIfAborted(job.signal);return job.callback();}).then(
        value=>complete(true,value),error=>complete(false,error),
      ).catch(()=>{});
    }
  }
}

function compileOperations(source,inputForbidden,outputForbidden) {
  const code='INVALID_CONFIGURATION';
  if(!isPlain(source)) fail(code);
  const map=new Map();
  const keys=Reflect.ownKeys(source);
  if(keys.length<1||keys.length>512) fail(code);
  for(const id of keys){
    if(!safeName(id)) fail(code);
    const def=own(source,id,code,true);
    closedObject(def,['method','readOnly','argsSchema','outputSchema','authorize','execute','project','validateArgs'],code);
    if(own(def,'method',code,true)!=='GET'||own(def,'readOnly',code,true)!==true) fail(code);
    const authorize=own(def,'authorize',code,true),execute=own(def,'execute',code,true);
    const project=own(def,'project',code),validateArgs=own(def,'validateArgs',code);
    if(typeof authorize!=='function'||typeof execute!=='function'||(project!==undefined&&typeof project!=='function')||
       (validateArgs!==undefined&&typeof validateArgs!=='function')) fail(code);
    map.set(id,Object.freeze({authorize,execute,project,validateArgs,
      argsSchema:compileSchema(own(def,'argsSchema',code,true),inputForbidden,code),
      outputSchema:compileSchema(own(def,'outputSchema',code,true),outputForbidden,code),
    }));
  }
  return map;
}
function arrayItems(raw,code,max){
  if(!Array.isArray(raw)||raw.length>max||Reflect.ownKeys(raw).length!==raw.length+1)fail(code);
  const values=[];for(let i=0;i<raw.length;i++)values.push(own(raw,String(i),code,true));return values;
}
function compileAggregates(source,operations,inputForbidden,outputForbidden,maxMembers){
  const code='INVALID_CONFIGURATION';
  if(!isPlain(source))fail(code);
  const map=new Map();const keys=Reflect.ownKeys(source);
  if(keys.length<1||keys.length>128)fail(code);
  for(const id of keys){
    if(!safeName(id))fail(code);
    const def=own(source,id,code,true);
    closedObject(def,['route','argsSchema','validateArgs','members'],code);
    const route=own(def,'route',code,true),validateArgs=own(def,'validateArgs',code);
    if(!validText(route)||(validateArgs!==undefined&&typeof validateArgs!=='function'))fail(code);
    const members=[];const byId=new Map();
    const rawMembers=arrayItems(own(def,'members',code,true),code,maxMembers);
    if(!rawMembers.length)fail(code);
    for(const raw of rawMembers){
      closedObject(raw,['id','operation','deps','mapArgs'],code);
      const memberId=own(raw,'id',code,true),operation=own(raw,'operation',code,true);
      if(!safeName(memberId)||byId.has(memberId)||typeof operation!=='string'||!operations.has(operation))fail(code);
      assertKey(memberId,outputForbidden,code);
      const deps=arrayItems(own(raw,'deps',code)??[],code,maxMembers);
      if(deps.some(d=>!safeName(d))||new Set(deps).size!==deps.length)fail(code);
      const mapArgs=own(raw,'mapArgs',code);
      if(mapArgs!==undefined&&typeof mapArgs!=='function')fail(code);
      const member=Object.freeze({id:memberId,operation:operations.get(operation),deps:Object.freeze(deps),mapArgs});
      members.push(member);byId.set(memberId,member);
    }
    // Validate configuration once; a request can select an aggregate ID only,
    // not omit/add/substitute member operations or create a cycle.
    const indegree=new Map();const children=new Map(members.map(m=>[m.id,[]]));
    for(const m of members){
      indegree.set(m.id,m.deps.length);
      for(const d of m.deps){if(!byId.has(d))fail(code);children.get(d).push(m.id);}
    }
    const ready=members.filter(m=>m.deps.length===0).map(m=>m.id);
    for(let i=0;i<ready.length;i++)for(const child of children.get(ready[i])){
      const remain=indegree.get(child)-1;indegree.set(child,remain);if(!remain)ready.push(child);
    }
    if(ready.length!==members.length)fail(code);
    map.set(id,Object.freeze({route,validateArgs,members:Object.freeze(members),argsSchema:compileSchema(own(def,'argsSchema',code,true),inputForbidden,code)}));
  }
  return map;
}

/**
 * Pulse Capsule server, local in-process endpoint model, NOT an HTTP proxy.
 * Only trusted application configuration registers the aggregate DAG, operation
 * callbacks and DTO schema. The caller supplies exactly {aggregate,args} and
 * an expectedGeneration freshness marker; no URL, headers or operation list.
 * authenticate must use the app's validated session/middleware (requestContext)
 * and derive tenant, route, generation and opaque principalContext independently
 * of all client-selected data. Every registered operation has its own normal
 * application ACL, a genuinely side-effect-free read implementation, and an
 * explicit closed args schema and recursive output projection. Granting access
 * to selected fields/rows and binding DB queries to context.tenant is the app's
 * responsibility: this adapter cannot audit arbitrary callback code or infer
 * sensitive strings. checkCurrent (optional) can revalidate live session/route
 * before operations and response; otherwise only the authenticated start
 * snapshot is matched. No server-wide cache/dedupe, writes, retries or partial
 * responses. A true HTTP binding must additionally apply app rate/size limits,
 * CSRF/session controls and normal ACL/tenant isolation; abort on disconnect.
 */
export class CapsuleServer {
  #authenticate;
  #checkCurrent;
  #aggregates;
  #inputForbidden;
  #outputForbidden;
  #concurrency;
  #gate;
  #maxActiveRequests;
  #activeRequests=0;

  constructor({authenticate,checkCurrent,operations,aggregates,concurrency=4,maxQueued=128,maxActiveRequests=32,maxMembers=64,forbiddenFields=[]}={}){
    const code='INVALID_CONFIGURATION';
    if(typeof authenticate!=='function'||(checkCurrent!==undefined&&typeof checkCurrent!=='function')||
      !safeInteger(concurrency,1,64)||!safeInteger(maxQueued,0,4096)||!safeInteger(maxActiveRequests,1,512)||
      !safeInteger(maxMembers,1,256)||!Array.isArray(forbiddenFields)||forbiddenFields.some(f=>typeof f!=='string'))fail(code);
    this.#authenticate=authenticate;this.#checkCurrent=checkCurrent;
    this.#outputForbidden=[...forbiddenFields];this.#inputForbidden=[...forbiddenFields,...CONTROL_FIELDS];
    this.#concurrency=concurrency;this.#gate=new ConcurrencyGate(concurrency,maxQueued);this.#maxActiveRequests=maxActiveRequests;
    try {
      const compiled=compileOperations(operations,this.#inputForbidden,this.#outputForbidden);
      this.#aggregates=compileAggregates(aggregates,compiled,this.#inputForbidden,this.#outputForbidden,maxMembers);
    } catch { fail(code); }
  }

  async #context(requestContext,signal){
    let source;
    try{source=await this.#authenticate({requestContext,signal});}
    catch{throwIfAborted(signal);fail('UNAUTHENTICATED');}
    throwIfAborted(signal);
    // Missing or malformed app-derived context fails closed. Never spread or
    // serialize middleware objects, session headers, or raw credentials.
    try{
      if(!isPlain(source))fail('UNAUTHENTICATED');
      const tenant=own(source,'tenant','UNAUTHENTICATED',true),route=own(source,'route','UNAUTHENTICATED',true);
      const generation=own(source,'generation','UNAUTHENTICATED',true),principalContext=own(source,'principalContext','UNAUTHENTICATED',true);
      if(!validText(tenant)||!validText(route)||!safeInteger(generation,0,Number.MAX_SAFE_INTEGER)||!isObject(principalContext))fail('UNAUTHENTICATED');
      return Object.freeze({tenant,route,generation,principalContext});
    }catch{fail('UNAUTHENTICATED');}
  }
  async #assertCurrent(context,signal){
    throwIfAborted(signal);
    if(!this.#checkCurrent)return;
    let current;
    try{current=await this.#checkCurrent({context,signal});}
    catch{throwIfAborted(signal);fail('ACCESS_DENIED');}
    throwIfAborted(signal);
    if(current!==true)fail('STALE_GENERATION');
  }
  async #checkArgs(predicate,args,details){
    if(!predicate)return;
    let valid;
    try{valid=await predicate(args,details);}
    catch{throwIfAborted(details.signal);fail('INVALID_ARGS');}
    throwIfAborted(details.signal);
    if(valid!==true)fail('INVALID_ARGS');
  }
  async #executeMember(member,args,context,results,signal){
    throwIfAborted(signal);
    await this.#assertCurrent(context,signal);
    const depRecord=Object.create(null);
    for(const id of member.deps){if(!results.has(id))fail('EXECUTION_FAILED');depRecord[id]=results.get(id);}
    const dependencies=Object.freeze(depRecord); // Projected, frozen direct dependencies only.
    const op=member.operation;
    let mapped;
    try{mapped=member.mapArgs?await member.mapArgs(args,{context,dependencies,signal}):args;}
    catch{throwIfAborted(signal);fail('INVALID_ARGS');}
    throwIfAborted(signal);
    const opArgs=compileArgs(mapped,op.argsSchema,this.#inputForbidden);
    const details=Object.freeze({context,args:opArgs,dependencies,signal});
    await this.#checkArgs(op.validateArgs,opArgs,details);
    let allowed;
    try{allowed=await op.authorize(details);}
    catch{throwIfAborted(signal);fail('ACCESS_DENIED');}
    throwIfAborted(signal);
    if(allowed!==true)fail('ACCESS_DENIED');
    let result;
    try{result=await op.execute(details);}
    catch{throwIfAborted(signal);fail('READ_FAILED');}
    throwIfAborted(signal);
    if(op.project){try{result=await op.project(result,details);}catch{throwIfAborted(signal);fail('INVALID_OUTPUT');}}
    throwIfAborted(signal);
    return projectOutput(result,op.outputSchema,this.#outputForbidden);
  }

  async execute(request,options={}){
    let requestContext,expectedGeneration,signal,aggregateId,input;
    try{
      closedObject(options,['requestContext','expectedGeneration','signal'],'INVALID_REQUEST');
      requestContext=own(options,'requestContext','INVALID_REQUEST');
      expectedGeneration=own(options,'expectedGeneration','INVALID_REQUEST',true);
      signal=own(options,'signal','INVALID_REQUEST');
      validateSafeSignal(signal);
      if(!safeInteger(expectedGeneration,0,Number.MAX_SAFE_INTEGER))fail('INVALID_REQUEST');
      closedObject(request,['aggregate','args'],'INVALID_REQUEST');
      aggregateId=own(request,'aggregate','INVALID_REQUEST',true);const rawArgs=own(request,'args','INVALID_REQUEST',true);
      if(!safeName(aggregateId))fail('INVALID_REQUEST');
      // Snapshot input synchronously before authentication can yield. This also
      // rejects secret/control field names and limits input traversal.
      input=canonicalSnapshot(rawArgs,this.#inputForbidden,'INVALID_REQUEST');
    }catch(error){if(error instanceof CapsuleServerError)throw error;fail('INVALID_REQUEST');}
    if(this.#activeRequests>=this.#maxActiveRequests)fail('CAPACITY');
    this.#activeRequests++;
    const controller=new AbortController();
    const effective=controller.signal;
    const cancel=()=>controller.abort(safeError('ABORTED'));
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();
    try{
      const context=await this.#gate.run(effective,()=>this.#context(requestContext,effective));
      throwIfAborted(effective);
      // expectedGeneration is NOT passed to authentication and never confers access.
      if(context.generation!==expectedGeneration)fail('STALE_GENERATION');
      const aggregate=this.#aggregates.get(aggregateId);
      if(!aggregate||aggregate.route!==context.route)fail('ACCESS_DENIED');
      const args=compileArgs(input,aggregate.argsSchema,this.#inputForbidden);
      if(aggregate.validateArgs)await this.#gate.run(effective,()=>this.#checkArgs(aggregate.validateArgs,args,{context,signal:effective}));
      throwIfAborted(effective);
      const scheduler=new PulseScheduler({concurrency:this.#concurrency});
      const tasks=aggregate.members.map(member=>({id:member.id,deps:[...member.deps],priority:'visible',
        run:({results,signal:runSignal})=>this.#gate.run(runSignal,()=>this.#executeMember(member,args,context,results,runSignal))}));
      const outcome=await scheduler.run(tasks,{signal:effective});
      throwIfAborted(effective);
      if(this.#checkCurrent)await this.#gate.run(effective,()=>this.#assertCurrent(context,effective));
      throwIfAborted(effective);
      const members=Object.create(null);
      if(outcome.results.size!==aggregate.members.length)fail('EXECUTION_FAILED');
      for(const member of aggregate.members){if(!outcome.results.has(member.id))fail('EXECUTION_FAILED');members[member.id]=outcome.results.get(member.id);}
      // Only after every authorized member succeeds, emit the exact independent JSON DTO
      // envelope with server-authenticated tenant/route/generation. No partials.
      return canonicalSnapshot({aggregate:aggregateId,tenant:context.tenant,route:context.route,generation:context.generation,members},this.#outputForbidden,'INVALID_OUTPUT');
    }catch(error){
      controller.abort(safeError('ABORTED')); // Cancel any queued/in-flight siblings; errors stay sanitized.
      if(error instanceof CapsuleServerError)throw error;
      fail('EXECUTION_FAILED');
    }finally{
      this.#activeRequests--;
      signal?.removeEventListener('abort',cancel);
    }
  }
}
