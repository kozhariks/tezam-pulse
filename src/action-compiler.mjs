import { canonicalJSON, verifyEquivalent } from './verify.mjs';

const MAX_NODES=256,MAX_CASES=64,MAX_REPLAYS=4096;
const goodId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(x);
const freeze=Object.freeze;
const fail=code=>{throw new Error('Pulse Action Compiler: '+code);};
const sorted=x=>[...x].sort();
function ids(xs,cap=MAX_NODES) {
  if(!Array.isArray(xs)||xs.length>cap)fail('INVALID_IDS');
  const seen=new Set(),out=[];
  for(let i=0;i<xs.length;i++){
    const d=Object.getOwnPropertyDescriptor(xs,String(i));
    if(!d||!d.enumerable||!Object.hasOwn(d,'value')||!goodId(d.value)||seen.has(d.value))fail('INVALID_IDS');
    seen.add(d.value);out.push(d.value);
  }
  return sorted(out);
}
function graphOf(nodes,mandatoryRoots) {
  if(!Array.isArray(nodes)||!nodes.length||nodes.length>MAX_NODES)fail('INVALID_NODES');
  const map=new Map();
  for(const n of nodes){
    if(!n||!goodId(n.id)||map.has(n.id)||!['asset','read','local'].includes(n.effect)||
      typeof n.deferable!=='boolean'||!Number.isSafeInteger(n.encodedBytes)||n.encodedBytes<0)fail('INVALID_NODE');
    map.set(n.id,freeze({id:n.id,effect:n.effect,deferable:n.deferable,encodedBytes:n.encodedBytes,deps:freeze(ids(n.deps??[]))}));
  }
  const keys=sorted(map.keys()),reverse=new Map(keys.map(k=>[k,[]]));
  for(const n of map.values()) for(const d of n.deps){
    if(!map.has(d))fail('MISSING_DEPENDENCY');
    reverse.get(d).push(n.id);
  }
  const visiting=new Set(),done=new Set();
  function visit(k){if(visiting.has(k))fail('CYCLIC_DEPENDENCIES');if(done.has(k))return;visiting.add(k);for(const d of map.get(k).deps)visit(d);visiting.delete(k);done.add(k);}
  for(const k of keys)visit(k);
  const roots=ids(mandatoryRoots??[]);
  if(!roots.length)fail('NO_MANDATORY_ROOTS');
  const mandatory=new Set();
  function keep(k){if(!map.has(k))fail('UNKNOWN_ROOT');if(mandatory.has(k))return;mandatory.add(k);for(const d of map.get(k).deps)keep(d);}
  for(const k of roots)keep(k);
  for(const n of map.values())if(!n.deferable)keep(n.id);
  let allBytes=0;
  for(const n of map.values()){allBytes+=n.encodedBytes;if(!Number.isSafeInteger(allBytes))fail('SIZE_OVERFLOW');}
  const signature=JSON.stringify({nodes:keys.map(k=>map.get(k)),roots});
  return {map,keys,reverse,mandatory,signature,allBytes};
}
function cost(g,critical){return [...critical].reduce((n,k)=>n+g.map.get(k).encodedBytes,0);}
function isClosed(g,set){
  for(const k of g.mandatory)if(!set.has(k))return false;
  for(const k of set)if(!g.map.has(k)||g.map.get(k).deps.some(d=>!set.has(d)))return false;
  return true;
}
function remove(g,critical,seeds){
  const next=new Set(critical),queue=[...seeds],seen=new Set();
  while(queue.length){const k=queue.pop();if(seen.has(k)||!next.has(k))continue;seen.add(k);if(g.mandatory.has(k))return null;next.delete(k);queue.push(...g.reverse.get(k));}
  return next;
}
function normalizeCases(cases){
  if(!Array.isArray(cases)||!cases.length||cases.length>MAX_CASES)fail('INVALID_CASES');
  const seen=new Set(),out=[];
  for(const c of cases){
    if(!c||!goodId(c.id)||seen.has(c.id)||!['train','holdout'].includes(c.split)||typeof c.check!=='function')fail('INVALID_CASE');
    seen.add(c.id);out.push({id:c.id,split:c.split,fixture:c.fixture,check:c.check});
  }
  if(!out.some(c=>c.split==='train')||!out.some(c=>c.split==='holdout'))fail('TRAIN_AND_HOLDOUT_REQUIRED');
  return out.sort((a,b)=>a.id.localeCompare(b.id,'en'));
}
const compactIssue=issue=>issue==='TIMEOUT'?'TIMEOUT':'REPLAY_FAILED';

/** Bounded, differential, counterexample-guided action-graph minimization.
 * Input graph is declared by the integration, not inferred from arbitrary JS.
 * Replays MUST run isolated test fixtures, never on a production account.
 * Output contains graph IDs and outcome counts, never fixture values. */
export async function compileActionGraph({buildId,actionId,contractId,nodes,mandatoryRoots,cases,replay,maxReplays=256,replayTimeoutMs=10000,signal}){
  if(!goodId(buildId)||!goodId(actionId)||!goodId(contractId)||typeof replay!=='function'||
    !Number.isSafeInteger(maxReplays)||maxReplays<1||maxReplays>MAX_REPLAYS||
    !Number.isSafeInteger(replayTimeoutMs)||replayTimeoutMs<1||replayTimeoutMs>120000)fail('INVALID_CONFIG');
  const g=graphOf(nodes,mandatoryRoots),cs=normalizeCases(cases),train=cs.filter(c=>c.split==='train');
  if(maxReplays<cs.length*3)fail('INSUFFICIENT_REPLAY_BUDGET');
  let replayCount=0,stopped=null,candidatesTested=0,rejected=0;
  const observed=new Set(),refs=new Map();
  let critical=new Set(g.keys);
  const report=(status,reason,eligible=false)=>freeze({
    schema:'pulse-action-graph/v1',buildId,actionId,contractId,graphSignature:g.signature,
    eligible,status,reason,criticalIds:freeze(sorted(eligible?critical:g.keys)),
    deferredIds:freeze(eligible?g.keys.filter(k=>!critical.has(k)):[]),
    mandatoryIds:freeze(sorted(g.mandatory)),baselineEncodedBytes:g.allBytes,
    selectedEncodedBytes:eligible?cost(g,critical):g.allBytes,
    caseCounts:freeze({train:train.length,holdout:cs.length-train.length}),
    replayCount,candidatesTested,rejected,observedCount:observed.size,
    evidence:'bounded-fixture-equivalence-not-global-proof'
  });
  async function one(c,set,phase){
    if(signal?.aborted){stopped='ABORTED';return null;}
    if(replayCount>=maxReplays){stopped='BUDGET_EXHAUSTED';return null;}
    replayCount++;
    const ctrl=new AbortController();let timer,onAbort;
    try{
      const interrupted=new Promise((_,reject)=>{
        onAbort=()=>{ctrl.abort();reject(new Error('ABORTED'));};
        signal?.addEventListener('abort',onAbort,{once:true});
        if(signal?.aborted)onAbort();
        timer=setTimeout(()=>{ctrl.abort();reject(new Error('TIMEOUT'));},replayTimeoutMs);
      });
      const result=await Promise.race([Promise.resolve().then(()=>replay({
        actionId,caseId:c.id,fixture:c.fixture,criticalIds:freeze(sorted(set)),phase,signal:ctrl.signal
      })),interrupted]);
      // No callback result or diagnostic is exported; require authoritative
      // receipt/state of the fixture action plus an independent case invariant.
      if(!result||result.completed!==true||!Object.hasOwn(result,'observation')||
        !Object.hasOwn(result,'effects'))return {ok:false,reason:'INCOMPLETE_ACTION'};
      const envelope={observation:result.observation,effects:result.effects};
      let snapshot;
      try{snapshot=JSON.parse(canonicalJSON(envelope));}catch{return {ok:false,reason:'INVALID_OBSERVATION'};}
      try{
        const check=c.check(snapshot,c.fixture);
        if(check!==true){if(check&&typeof check.then==='function')Promise.resolve(check).catch(()=>{});return {ok:false,reason:'INVARIANT_FAILED'};}
      }catch{return {ok:false,reason:'INVARIANT_FAILED'};}
      let touched;
      try{touched=ids(result.observedIds??[]);if(touched.some(k=>!g.map.has(k)))throw Error('unknown');}
      catch{return {ok:false,reason:'INVALID_TRACE'};}
      // Observations nominate deferrals only, never prove them safe.
      return {ok:true,snapshot:JSON.parse(canonicalJSON(envelope)),touched};
    }catch(error){
      if(ctrl.signal.aborted){stopped=signal?.aborted?'ABORTED':'TIMEOUT';return null;}
      return {ok:false,reason:compactIssue(error?.message)};
    }finally{clearTimeout(timer);if(onAbort)signal?.removeEventListener('abort',onAbort);}
  }
  // Two baseline replays per fixture: unstable or invalid reference means
  // no candidate can be certified. Holdout results are not used in search.
  for(const c of cs){
    const a=await one(c,critical,'reference');if(!a?.ok)return report('blocked',stopped??a?.reason??'REFERENCE_FAILED');
    const b=await one(c,critical,'reference');if(!b?.ok)return report('blocked',stopped??b?.reason??'REFERENCE_FAILED');
    if(!verifyEquivalent(a.snapshot,b.snapshot).ok)return report('blocked','UNSTABLE_REFERENCE');
    refs.set(c.id,a.snapshot);
    if(c.split==='train')for(const k of [...a.touched,...b.touched])observed.add(k);
  }
  const tested=new Set();
  async function tryRemove(seeds){
    const candidate=remove(g,critical,seeds);
    if(!candidate||candidate.size===critical.size||!isClosed(g,candidate))return false;
    const key=sorted(candidate).join('|');if(tested.has(key))return false;
    // Reserve all final replays before trying any candidate.
    if(replayCount+train.length+cs.length>maxReplays)return false;
    tested.add(key);candidatesTested++;
    for(const c of train){
      const o=await one(c,candidate,'candidate');
      if(!o?.ok||!verifyEquivalent(refs.get(c.id),o.snapshot).ok){rejected++;return false;}
    }
    critical=candidate;return true;
  }
  // Group removal, binary refinement on counterexample, then individual
  // high-cost omissions. Unlike arbitrary program slicing, this never
  // invents a dependency edge or moves a non-deferable guard.
  const optional=g.keys.filter(k=>!g.mandatory.has(k)).sort((a,b)=>
    Number(observed.has(a))-Number(observed.has(b))||g.map.get(b).encodedBytes-g.map.get(a).encodedBytes||a.localeCompare(b,'en'));
  const unseen=optional.filter(k=>!observed.has(k));
  async function refine(group){
    if(!group.length||stopped||replayCount+train.length+cs.length>maxReplays)return;
    const live=group.filter(k=>critical.has(k));if(!live.length)return;
    if(await tryRemove(live))return;
    if(live.length>1){const mid=Math.ceil(live.length/2);await refine(live.slice(0,mid));await refine(live.slice(mid));}
  }
  await refine(unseen);
  await refine(optional.filter(k=>observed.has(k)));
  // A later accepted grouped omission can permit a previously rejected one.
  for(const k of optional){if(stopped)break;if(critical.has(k))await tryRemove([k]);}
  if(stopped)return report('blocked',stopped);
  if(critical.size===g.keys.length)return report('unchanged','NO_ELIGIBLE_REDUCTION');
  for(const c of cs){
    const o=await one(c,critical,'confirmation');
    if(!o?.ok||!verifyEquivalent(refs.get(c.id),o.snapshot).ok)return report('blocked',stopped??'FINAL_COUNTEREXAMPLE');
  }
  return report('eligible','REPLAY_EQUIVALENT',true);
}

/** Apply a trusted build-time plan to existing PulseScheduler tasks. It never
 * deletes tasks; changes critical/visible priorities only. Configuration or
 * build mismatch returns the original array unchanged. No writes or ACLs. */
export function applyActionGraph({plan,buildId,actionId,contractId,nodes,mandatoryRoots,tasks,enabled=false}){
  if(!enabled||plan?.schema!=='pulse-action-graph/v1'||plan.eligible!==true||
    plan.buildId!==buildId||plan.actionId!==actionId||plan.contractId!==contractId)return {tasks,applied:false,reason:'disabled-or-incompatible'};
  try{
    const g=graphOf(nodes,mandatoryRoots);
    if(plan.graphSignature!==g.signature||!Array.isArray(tasks)||tasks.length!==g.keys.length)return {tasks,applied:false,reason:'graph-mismatch'};
    const critical=new Set(ids(plan.criticalIds)),deferred=ids(plan.deferredIds);
    if(!isClosed(g,critical)||sorted(g.keys.filter(k=>!critical.has(k))).join('|')!==deferred.join('|')||
      cost(g,critical)!==plan.selectedEncodedBytes)return {tasks,applied:false,reason:'invalid-plan'};
    const seen=new Set();
    for(const task of tasks){
      const n=g.map.get(task.id);
      if(!n||seen.has(task.id)||typeof task.run!=='function'||ids(task.deps??[]).join('|')!==n.deps.join('|'))return {tasks,applied:false,reason:'task-mismatch'};
      seen.add(task.id);
    }
    return {tasks:tasks.map(t=>({...t,priority:critical.has(t.id)?'critical':'background'})),applied:true,reason:'eligible-fixture-plan'};
  }catch{return {tasks,applied:false,reason:'invalid-configuration'};}
}
