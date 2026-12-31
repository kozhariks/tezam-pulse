/**
 * Pulse Capsule: compile an explicitly declared read/navigation action graph.
 * It does not derive dependencies from arbitrary code, split opaque functions,
 * authorize requests, infer purity, change wire protocols, or measure live speed.
 * App-owned callbacks and aggregate candidates must be trusted, read-only and
 * validated by the authoritative server. A single scheduler invocation supplies
 * every task with the same scope/generation. Never encode credentials in IDs.
 */
const FORMAT = 'pulse-capsule/v1';
const AGGREGATE_PREFIX = 'pulse.capsule.bundle:';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const EFFECTS = new Set(['read', 'local', 'asset']);
const PRIORITIES = new Set(['critical', 'visible', 'background']);
const HARD = Object.freeze({tasks:10000, edges:100000, candidates:64, concurrency:64, bytes:1e9, serverMs:3600000, rttMs:60000, downKbps:1e9});
const DEFAULT_NETWORK = Object.freeze({rttMs:150, downKbps:1000});
const EPS_MS = 1e-6;

export class CapsuleError extends Error {
  constructor(code) {
    super(`Pulse Capsule: ${code}`); // No raw input values or callback exceptions.
    this.name = 'CapsuleError';
    this.code = code;
  }
}
const fail = code => { throw new CapsuleError(code); };
const validId = x => typeof x === 'string' && ID.test(x) && !x.startsWith(AGGREGATE_PREFIX);
const numberIn = (x, min, max) => typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
function isRecord(o) {
  return o !== null && typeof o === 'object' && (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
}
function record(o, allowed, code) {
  if (!isRecord(o)) fail(code);
  const out = Object.create(null);
  for (const key of Reflect.ownKeys(o)) {
    if (typeof key !== 'string' || !allowed.includes(key)) fail(code);
    const d = Object.getOwnPropertyDescriptor(o,key);
    if (!d || !own(d,'value') || !d.enumerable) fail(code);
    out[key] = d.value;
  }
  return out;
}
function array(o, max, code) {
  if (!Array.isArray(o) || o.length > max || Reflect.ownKeys(o).length !== o.length + 1) fail(code);
  const out = [];
  for (let i=0;i<o.length;i++) {
    const d = Object.getOwnPropertyDescriptor(o,String(i));
    if (!d || !own(d,'value') || !d.enumerable) fail(code);
    out.push(d.value);
  }
  return out;
}
function ids(o,max,code,{min=0}={}) {
  const values = array(o,max,code);
  if (values.length < min || values.some(x => !validId(x)) || new Set(values).size !== values.length) fail(code);
  return values;
}
function validateNetwork(value) {
  const n = value === undefined ? DEFAULT_NETWORK : record(value,['rttMs','downKbps'],'INVALID_NETWORK');
  const rttMs = n.rttMs === undefined ? DEFAULT_NETWORK.rttMs : n.rttMs;
  const downKbps = n.downKbps === undefined ? DEFAULT_NETWORK.downKbps : n.downKbps;
  if (!numberIn(rttMs,0,HARD.rttMs) || !numberIn(downKbps,0.001,HARD.downKbps)) fail('INVALID_NETWORK');
  return Object.freeze({rttMs,downKbps});
}
function metrics(node,code) {
  if (!Number.isSafeInteger(node.bytes) || !numberIn(node.bytes,0,HARD.bytes) || !numberIn(node.serverMs,0,HARD.serverMs)) fail(code);
  return {bytes:node.bytes,serverMs:node.serverMs};
}
function estimateNode(node,network) {
  return node.serverMs + (node.effect === 'local' ? 0 : network.rttMs + node.bytes * 8 / network.downKbps);
}
function validateTasks(raw,network) {
  const tasks = array(raw,HARD.tasks,'INVALID_TASKS');
  if (!tasks.length) fail('INVALID_TASKS');
  const seen = new Set();
  let edges = 0;
  return tasks.map(input => {
    const t = record(input,['id','deps','priority','estimateMs','run','effect','bytes','serverMs'],'INVALID_TASK');
    if (!validId(t.id) || seen.has(t.id) || typeof t.run !== 'function' || !EFFECTS.has(t.effect)) fail('INVALID_TASK');
    if (t.priority !== undefined && !PRIORITIES.has(t.priority)) fail('INVALID_TASK');
    if (t.estimateMs !== undefined && !numberIn(t.estimateMs,0,Number.MAX_SAFE_INTEGER)) fail('INVALID_TASK');
    seen.add(t.id);
    const deps = t.deps === undefined ? [] : ids(t.deps,HARD.tasks,'INVALID_DEPENDENCIES');
    edges += deps.length;
    if (edges > HARD.edges) fail('GRAPH_LIMIT');
    const m = metrics(t,'INVALID_TASK_METRICS');
    if (t.effect === 'local' && t.bytes !== 0) fail('INVALID_LOCAL_BYTES');
    const node = {id:t.id,deps,run:t.run,effect:t.effect,...m,kind:'task'};
    node.estimateMs = estimateNode(node,network);
    return node;
  });
}

/** Kahn sort: no recursion, no execution of callbacks. */
function graph(tasks,cycleCode='GRAPH_CYCLE') {
  const byId = new Map(tasks.map(t => [t.id,t]));
  if (byId.size !== tasks.length) fail('DUPLICATE_NODE');
  const children = new Map(tasks.map(t => [t.id,[]]));
  const indegree = new Map();
  let edges = 0;
  for (const t of tasks) {
    edges += t.deps.length;
    if (edges > HARD.edges * 2) fail('GRAPH_LIMIT');
    indegree.set(t.id,t.deps.length);
    for (const d of t.deps) {
      if (!byId.has(d)) fail('MISSING_DEPENDENCY');
      children.get(d).push(t.id);
    }
  }
  const topo = tasks.filter(t => t.deps.length === 0).map(t => t.id);
  for (let i=0;i<topo.length;i++) for (const child of children.get(topo[i])) {
    const count = indegree.get(child)-1;
    indegree.set(child,count);
    if (count === 0) topo.push(child);
  }
  if (topo.length !== tasks.length) fail(cycleCode);
  return {byId,children,topo};
}
function backwardClosure(targets,byId) {
  const result = new Set();
  const pending = [...targets];
  while (pending.length) {
    const id = pending.pop();
    if (result.has(id)) continue;
    if (!byId.has(id)) fail('UNKNOWN_TARGET');
    result.add(id);
    for (const d of byId.get(id).deps) if (!result.has(d)) pending.push(d);
  }
  return result;
}
function validateBundles(raw,tasksById,network,maxCandidates) {
  const values = array(raw,maxCandidates,'CANDIDATE_LIMIT');
  const seen = new Set();
  return values.map(input => {
    const b = record(input,['id','members','bytes','serverMs','run'],'INVALID_BUNDLE');
    if (!validId(b.id) || typeof b.run !== 'function' || seen.has(b.id)) fail('INVALID_BUNDLE');
    seen.add(b.id);
    const members = ids(b.members,HARD.tasks,'INVALID_BUNDLE_MEMBERS',{min:2});
    const memberSet = new Set(members);
    const external = new Set();
    for (const id of members) {
      const task = tasksById.get(id);
      if (!task || task.effect !== 'read') fail('INVALID_BUNDLE_MEMBER_EFFECT');
      for (const dep of task.deps) if (!memberSet.has(dep)) external.add(dep);
    }
    const m = metrics(b,'INVALID_BUNDLE_METRICS');
    const result = {id:b.id,taskId:AGGREGATE_PREFIX+b.id,members,memberSet,deps:[...external],run:b.run,...m};
    result.estimateMs = estimateNode({...m,effect:'read'},network);
    return result;
  });
}
function extractBundleOutput(raw,members) {
  const expected = new Set(members);
  const out = new Map();
  try {
    if (raw && Object.getPrototypeOf(raw) === Map.prototype) {
      if (Reflect.ownKeys(raw).length !== 0) fail('INVALID_AGGREGATE_OUTPUT');
      for (const [key,value] of Map.prototype.entries.call(raw)) {
        if (!expected.has(key) || out.has(key)) fail('INVALID_AGGREGATE_OUTPUT');
        out.set(key,value);
      }
    } else {
      if (!isRecord(raw)) fail('INVALID_AGGREGATE_OUTPUT');
      for (const key of Reflect.ownKeys(raw)) {
        if (!expected.has(key)) fail('INVALID_AGGREGATE_OUTPUT');
        const d = Object.getOwnPropertyDescriptor(raw,key);
        if (!d || !d.enumerable || !own(d,'value')) fail('INVALID_AGGREGATE_OUTPUT');
        out.set(key,d.value);
      }
    }
    if (out.size !== expected.size) fail('INVALID_AGGREGATE_OUTPUT');
    return out;
  } catch (error) {
    if (error instanceof CapsuleError) throw error;
    fail('INVALID_AGGREGATE_OUTPUT');
  }
}
function abortIfNeeded(signal) {
  if (signal?.aborted) throw signal.reason ?? new CapsuleError('ABORTED');
}
function aggregateRun(bundle) {
  return async context => {
    abortIfNeeded(context.signal);
    let raw;
    try { const execute = bundle.run; raw = await execute(context); }
    catch { abortIfNeeded(context.signal); fail('AGGREGATE_FAILED'); }
    abortIfNeeded(context.signal);
    return extractBundleOutput(raw,bundle.members);
  };
}
function aliasRun(aggregateId,memberId) {
  return context => {
    abortIfNeeded(context.signal);
    const values = context.results.get(aggregateId);
    if (!(values instanceof Map) || !values.has(memberId)) fail('INVALID_AGGREGATE_OUTPUT');
    return values.get(memberId);
  };
}
/** Contract each selected aggregate into one transport node, then restore each
 * original member ID as a zero-cost local projection. Never discard an original
 * task, even if it is deferred. Aggregate output has exactly the declared keys. */
function transform(tasks,critical,bundles) {
  const members = new Map();
  for (const bundle of bundles) for (const id of bundle.members) {
    if (members.has(id)) fail('BUNDLE_OVERLAP');
    members.set(id,bundle);
  }
  const emitted = new Set();
  const out = [];
  for (const task of tasks) {
    const bundle = members.get(task.id);
    if (!bundle) {
      out.push({...task,priority:critical.has(task.id)?'critical':'background'});
      continue;
    }
    if (!emitted.has(bundle.id)) {
      emitted.add(bundle.id);
      out.push({id:bundle.taskId,deps:[...bundle.deps],priority:'critical',effect:'read',
        bytes:bundle.bytes,serverMs:bundle.serverMs,estimateMs:bundle.estimateMs,
        run:aggregateRun(bundle),kind:'aggregate',bundleId:bundle.id});
    }
    out.push({id:task.id,deps:[bundle.taskId],priority:'critical',effect:'local',bytes:0,
      serverMs:0,estimateMs:0,run:aliasRun(bundle.taskId,task.id),kind:'alias',bundleId:bundle.id});
  }
  return out;
}
class Heap {
  #a=[];
  #before;
  constructor(before) { this.#before=before; }
  get size() {return this.#a.length;}
  push(x) {
    const a=this.#a; let i=a.length; a.push(x);
    while(i>0) { const p=(i-1)>>1; if(!this.#before(x,a[p])) break; a[i]=a[p]; i=p; }
    a[i]=x;
  }
  pop() {
    const a=this.#a; const first=a[0]; const last=a.pop();
    if(!a.length) return first;
    let i=0;
    while(i*2+1<a.length) {
      let c=i*2+1; if(c+1<a.length && this.#before(a[c+1],a[c])) c++;
      if(!this.#before(a[c],last)) break;
      a[i]=a[c]; i=c;
    }
    a[i]=last; return first;
  }
}
/** Deterministic fluid approximation of the declared CRITICAL graph only.
 * A task occupies one slot through local/server/RTT and transfer phases. All
 * concurrent downloads share one downlink equally. No upload, TCP/TLS setup,
 * HTTP/2/3 framing, caching, CPU overlap, packet loss, or measured runtime data.
 * This is a ranking heuristic, not a network emulator or guarantee. */
function simulate(tasks,network,concurrency,g) {
  const critical = tasks.filter(t=>t.priority==='critical');
  const set = new Set(critical.map(t=>t.id));
  const path = new Map();
  const index = new Map(tasks.map((t,i)=>[t.id,i]));
  const remaining = new Map();
  let bytes=0;
  for(const t of critical) {
    bytes+=t.bytes; remaining.set(t.id,t.deps.length);
    if(t.deps.some(d=>!set.has(d))) fail('CRITICAL_CLOSURE');
  }
  for(let i=g.topo.length-1;i>=0;i--) {
    const id=g.topo[i]; if(!set.has(id)) continue;
    let childPath=0;
    for(const child of g.children.get(id)) if(set.has(child)) childPath=Math.max(childPath,path.get(child));
    path.set(id,g.byId.get(id).estimateMs+childPath);
  }
  const ready = new Heap((a,b)=>path.get(a)>path.get(b) || (path.get(a)===path.get(b) && index.get(a)<index.get(b)));
  for(const t of critical) if(t.deps.length===0) ready.push(t.id);
  const active = [];
  const rate = network.downKbps/8; // bytes/ms, decimal kilobits/sec
  let now=0, done=0;
  const finish = id => {
    done++;
    for(const child of g.children.get(id)) if(set.has(child)) {
      const n=remaining.get(child)-1; remaining.set(child,n);
      if(n===0) ready.push(child);
    }
  };
  while(done<critical.length) {
    while(active.length<concurrency && ready.size) {
      const id=ready.pop(); const node=g.byId.get(id);
      const wait=node.serverMs+(node.effect==='local'?0:network.rttMs);
      active.push({id,wait,bytes:node.bytes,phase:wait===0?'transfer':'wait'});
    }
    if(!active.length) fail('SIMULATION_INVARIANT');
    const transfers=active.filter(job=>job.phase==='transfer' && job.bytes>0);
    let delta=Infinity;
    for(const job of active) {
      if(job.phase==='wait') delta=Math.min(delta,job.wait);
      else if(job.bytes===0) delta=0;
      else delta=Math.min(delta,job.bytes*transfers.length/rate);
    }
    if(!Number.isFinite(delta) || delta<0) fail('SIMULATION_INVARIANT');
    now+=delta;
    const chunk=transfers.length?delta*rate/transfers.length:0;
    let progressed=delta>0;
    for(let i=active.length-1;i>=0;i--) {
      const job=active[i];
      if(job.phase==='wait') {
        job.wait=Math.max(0,job.wait-delta);
        if(job.wait===0) { job.phase='transfer'; progressed=true; }
      } else if(job.bytes>0) job.bytes=Math.max(0,job.bytes-chunk);
      // Floating-point transfer subtraction can leave a sub-picobit remainder.
      if(job.phase==='transfer' && job.bytes<=1e-7) {
        finish(job.id); active.splice(i,1); progressed=true;
      }
    }
    if(!progressed) fail('SIMULATION_INVARIANT');
  }
  return {ms:now,bytes};
}
const rounded = n => Number(n.toFixed(3));
function freezeTask(task) {return Object.freeze({...task,deps:Object.freeze([...task.deps])});}

/**
 * Compile the backward closure of the declared action targets. Remaining tasks
 * stay in the graph with background priority. Bundling uses a bounded greedy
 * heuristic: evaluate each valid critical candidate alone, sort by estimated
 * readiness benefit, then add non-overlapping candidates only when the combined
 * plan improves the current estimate. Candidate alternatives may overlap, but
 * two selected aggregates never do. This is not exhaustive optimization.
 */
export function compileCapsule(config) {
  const c=record(config,['tasks','targets','bundles','network','concurrency','maxCandidates'],'INVALID_CONFIG');
  const network=validateNetwork(c.network);
  const concurrency=c.concurrency===undefined?4:c.concurrency;
  const maxCandidates=c.maxCandidates===undefined?32:c.maxCandidates;
  if(!Number.isSafeInteger(concurrency)||!numberIn(concurrency,1,HARD.concurrency)) fail('INVALID_CONCURRENCY');
  if(!Number.isSafeInteger(maxCandidates)||!numberIn(maxCandidates,0,HARD.candidates)) fail('INVALID_CANDIDATE_LIMIT');
  const tasks=validateTasks(c.tasks,network);
  const originalGraph=graph(tasks);
  const targets=ids(c.targets,HARD.tasks,'INVALID_TARGETS',{min:1});
  const critical=backwardClosure(targets,originalGraph.byId);
  const candidates=validateBundles(c.bundles===undefined?[]:c.bundles,originalGraph.byId,network,maxCandidates);
  const baselineTasks=transform(tasks,critical,[]);
  const baseline=simulate(baselineTasks,network,concurrency,graph(baselineTasks));
  const ranked=[];
  const decisions=new Map();
  let evaluatedCandidates=0;
  for(const candidate of candidates) {
    if(candidate.members.some(id=>!critical.has(id))) {
      decisions.set(candidate.id,{id:candidate.id,status:'skipped',reason:'OUTSIDE_CRITICAL_CLOSURE'});
      continue;
    }
    const plan=transform(tasks,critical,[candidate]);
    const estimate=simulate(plan,network,concurrency,graph(plan,'BUNDLE_CYCLE'));
    evaluatedCandidates++;
    ranked.push({candidate,estimate});
  }
  ranked.sort((a,b)=>a.estimate.ms-b.estimate.ms || (a.candidate.id<b.candidate.id?-1:a.candidate.id>b.candidate.id?1:0));
  let selected=[];
  let selectedPlan=baselineTasks;
  let selectedEstimate=baseline;
  const used=new Set();
  for(const {candidate,estimate:individual} of ranked) {
    if(candidate.members.some(id=>used.has(id))) {
      decisions.set(candidate.id,{id:candidate.id,status:'skipped',reason:'OVERLAP',individualMs:rounded(individual.ms)});
      continue;
    }
    const alternatives=[...selected,candidate];
    let plan,planGraph;
    try {plan=transform(tasks,critical,alternatives); planGraph=graph(plan,'BUNDLE_CYCLE');}
    catch(error) {
      if(error instanceof CapsuleError && error.code==='BUNDLE_CYCLE') {
        decisions.set(candidate.id,{id:candidate.id,status:'skipped',reason:'COMBINED_CYCLE',individualMs:rounded(individual.ms)});
        continue;
      }
      throw error;
    }
    const estimate=simulate(plan,network,concurrency,planGraph);
    if(estimate.ms < selectedEstimate.ms-EPS_MS) {
      selected=alternatives; selectedPlan=plan; selectedEstimate=estimate;
      for(const id of candidate.members) used.add(id);
      decisions.set(candidate.id,{id:candidate.id,status:'selected',reason:'ESTIMATED_IMPROVEMENT',individualMs:rounded(individual.ms),combinedMs:rounded(estimate.ms)});
    } else {
      decisions.set(candidate.id,{id:candidate.id,status:'skipped',reason:'NO_ESTIMATED_IMPROVEMENT',individualMs:rounded(individual.ms),combinedMs:rounded(estimate.ms)});
    }
  }
  const selectedBundles=Object.freeze(selected.map(b=>b.id));
  const compiledTasks=Object.freeze(selectedPlan.map(freezeTask));
  const nodes=Object.freeze(compiledTasks.map(t=>Object.freeze({id:t.id,deps:t.deps,priority:t.priority,effect:t.effect,bytes:t.bytes,
    serverMs:t.serverMs,estimateMs:t.estimateMs,kind:t.kind,...(t.bundleId===undefined?{}:{bundleId:t.bundleId})})));
  const manifest=Object.freeze({version:FORMAT,targets:Object.freeze([...targets]),
    criticalIds:Object.freeze(tasks.filter(t=>critical.has(t.id)).map(t=>t.id)),
    deferredIds:Object.freeze(tasks.filter(t=>!critical.has(t.id)).map(t=>t.id)),
    executionCriticalIds:Object.freeze(compiledTasks.filter(t=>t.priority==='critical').map(t=>t.id)),
    selectedBundles,nodes,
    bundleDecisions:Object.freeze(candidates.map(b=>Object.freeze(decisions.get(b.id))))});
  const estimates=Object.freeze({model:'fluid-shared-downlink-v1',network,concurrency,
    baselineMs:rounded(baseline.ms),selectedMs:rounded(selectedEstimate.ms),
    baselineBytes:baseline.bytes,selectedBytes:selectedEstimate.bytes,
    improvementMs:rounded(baseline.ms-selectedEstimate.ms),evaluatedCandidates});
  return Object.freeze({tasks:compiledTasks,manifest,selectedBundles,estimates});
}
