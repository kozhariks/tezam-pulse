import { auditJourney } from './journey.mjs';
import { selectJourneyOptimization } from './journey-selector.mjs';

const validId = x => typeof x === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const int = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const fail = code => { throw new Error('Pulse Journey Planner: '+code); };
const freeze = Object.freeze;

/**
 * The integration declares a closed graph of read/asset/local tasks and their
 * release windows. A stage is the beginning of a real business checkpoint.
 * The planner moves work later, never omits it, executes it, or infers edges
 * from timestamps. All tasks must still complete inside the final checkpoint.
 */
function normalize({journeyId,buildId,contractId,checkpoints,nodes,maxPlans=6}) {
  if (![journeyId,buildId,contractId].every(validId) || !int(maxPlans,1,16) ||
      !Array.isArray(checkpoints) || checkpoints.length<2 || checkpoints.length>32 ||
      !checkpoints.every(validId) || new Set(checkpoints).size!==checkpoints.length ||
      !Array.isArray(nodes) || !nodes.length || nodes.length>256) fail('INVALID_INPUT');
  const steps=freeze([...checkpoints]), last=steps.length-1, map=new Map();
  let total=0;
  for (const n of nodes) {
    if (!n || !validId(n.id) || map.has(n.id) || !['asset','read','local'].includes(n.effect) ||
        typeof n.deferable!=='boolean' || !int(n.baselineStage,0,last) ||
        !int(n.latestStage,n.baselineStage,last) || (!n.deferable&&n.latestStage!==n.baselineStage) ||
        !int(n.encodedBytes,0,Number.MAX_SAFE_INTEGER) || !Array.isArray(n.deps) ||
        n.deps.length>256 || !n.deps.every(validId) || new Set(n.deps).size!==n.deps.length) fail('INVALID_NODE');
    total+=n.encodedBytes;
    if (!Number.isSafeInteger(total)) fail('SIZE_OVERFLOW');
    map.set(n.id, freeze({id:n.id,effect:n.effect,deferable:n.deferable,baselineStage:n.baselineStage,
      latestStage:n.latestStage,encodedBytes:n.encodedBytes,deps:freeze([...n.deps].sort(cmp))}));
  }
  const keys=[...map.keys()].sort(cmp), topo=[], visiting=new Set(),done=new Set();
  function visit(k) {
    if (visiting.has(k)) fail('CYCLIC_DEPENDENCIES');
    if (done.has(k)) return;
    visiting.add(k);
    const n=map.get(k);
    for(const d of n.deps) {
      if(!map.has(d)) fail('MISSING_DEPENDENCY');
      if(map.get(d).baselineStage>n.baselineStage) fail('INVALID_BASELINE_DEPENDENCY');
      visit(d);
    }
    visiting.delete(k);done.add(k);topo.push(k);
  }
  keys.forEach(visit);
  const graphSignature=JSON.stringify({checkpoints:steps,nodes:keys.map(k=>map.get(k))});
  return {journeyId,buildId,contractId,maxPlans,steps,keys,map,topo,graphSignature,total};
}
function nominate(g,trainingRuns) {
  if(trainingRuns===undefined) return new Set();
  if(!Array.isArray(trainingRuns)||!trainingRuns.length) fail('INVALID_TRAINING_TRACE');
  if(trainingRuns.some(r=>!r||!Array.isArray(r.steps)||r.steps.map(s=>s.id).join('|')!==g.steps.join('|')))
    fail('TRACE_CHECKPOINT_MISMATCH');
  const audit=auditJourney({journeyId:g.journeyId,runs:trainingRuns});
  // Require repeatable nominations in every captured group. A trace only
  // ranks declared legal alternatives; it never broadens any release window.
  let intersection;
  for(const group of audit.groups) {
    const labels=new Set(group.steps.flatMap(step=>step.candidates.filter(c=>{
      const n=g.map.get(c.label);
      return n?.effect===c.kind && c.reason!=='repeated-read-review';
    }).map(c=>c.label)));
    intersection=intersection===undefined?labels:new Set([...intersection].filter(x=>labels.has(x)));
  }
  return intersection??new Set();
}
function materialize(g,id,selected,shift) {
  const stage=new Map(g.keys.map(k=>{
    const n=g.map.get(k);
    return [k, selected.has(k)?Math.min(n.latestStage,n.baselineStage+shift):n.baselineStage];
  }));
  // Reverse topological propagation: if a dependent remains early, every
  // prerequisite must remain equally early. No dependency is moved earlier
  // than its declared baseline, and nondeferable stages cannot move.
  for(const k of [...g.topo].reverse()) for(const d of g.map.get(k).deps)
    stage.set(d, Math.min(stage.get(d),stage.get(k)));
  const stages=g.steps.map((checkpoint,index)=>{
    const taskIds=g.topo.filter(k=>stage.get(k)===index);
    const encodedBytes=taskIds.reduce((sum,k)=>sum+g.map.get(k).encodedBytes,0);
    return freeze({checkpoint,index,taskIds:freeze(taskIds),encodedBytes});
  });
  const shifted=g.keys.filter(k=>stage.get(k)>g.map.get(k).baselineStage);
  return freeze({id,stages:freeze(stages),shiftedIds:freeze(shifted),totalEncodedBytes:g.total});
}
function signature(plan) {return JSON.stringify(plan.stages.map(s=>s.taskIds));}

/** Enumerate bounded deterministic candidates. These are hypotheses, not
 * approved plans. Include every task exactly once and keep total bytes equal.
 * No requests or payloads are exported. */
export function generateJourneyPlans(input) {
  const g=normalize(input),nominated=nominate(g,input.trainingRuns);
  const eligible=g.keys.filter(k=>g.map.get(k).deferable && g.map.get(k).latestStage>g.map.get(k).baselineStage)
    .sort((a,b)=>Number(nominated.has(b))-Number(nominated.has(a))||
      g.map.get(b).encodedBytes-g.map.get(a).encodedBytes||cmp(a,b));
  const baseline=materialize(g,'baseline',new Set(),0), plans=[],seen=new Set([signature(baseline)]);
  const add=(id,keys,shift)=>{
    if(plans.length>=g.maxPlans||!keys.length)return;
    const p=materialize(g,id,new Set(keys),shift), s=signature(p);
    if(seen.has(s))return;seen.add(s);plans.push(p);
  };
  add('shift-all',eligible,32);
  add('shift-one-stage',eligible,1);
  add('shift-nominated',eligible.filter(k=>nominated.has(k)),32);
  add('shift-heavy-half',eligible.slice(0,Math.ceil(eligible.length/2)),32);
  for(let i=0;i<eligible.length&&plans.length<g.maxPlans;i++)add('shift-node-'+(i+1),[eligible[i]],32);
  return freeze({schema:'pulse-journey-plans/v1',journeyId:g.journeyId,buildId:g.buildId,contractId:g.contractId,
    graphSignature:g.graphSignature,checkpoints:g.steps,baseline,candidates:freeze(plans),
    nominatedIds:freeze([...nominated].sort(cmp)),evidence:'declared-constraints-candidates-not-verified'});
}

/** Generate the experimental plans, compare them against the exact same
 * baseline, and expose only a holdout-confirmed winner. The adapter implements
 * real actions and captures independent fixture state; never call on PROD. */
export async function searchJourneyGraph(input) {
  if(input.isolation!=='test-fixtures-only'||!Array.isArray(input.cases)||
     typeof input.replay!=='function'||typeof input.check!=='function')fail('INVALID_ISOLATION');
  if(input.trainingRuns!==undefined) {
    const train=new Set(input.cases.filter(c=>c?.split==='train').map(c=>c.caseId+'|'+c.profileId));
    if(!Array.isArray(input.trainingRuns)||input.trainingRuns.some(r=>!r||!train.has(r.caseId+'|'+r.profileId)))
      fail('HOLDOUT_TRACE_FORBIDDEN');
  }
  const generated=generateJourneyPlans(input);
  const wrap=(status,reason,decision=null,selectedPlan=null)=>freeze({
    schema:'pulse-journey-graph-search/v1',journeyId:generated.journeyId,buildId:generated.buildId,
    contractId:generated.contractId,graphSignature:generated.graphSignature,status,reason,
    candidates:generated.candidates,baseline:generated.baseline,selectedPlan,decision,
    evidence:'bounded-isolated-real-action-oracle-required'
  });
  if(!generated.candidates.length)return wrap('unchanged','NO_LEGAL_CANDIDATES');
  const plans=new Map([generated.baseline,...generated.candidates].map(p=>[p.id,p]));
  const decision=await selectJourneyOptimization({
    journeyId:input.journeyId,buildId:input.buildId,contractId:input.contractId,isolation:input.isolation,
    cases:input.cases,plans:generated.candidates,check:input.check,
    trainPairs:input.trainPairs,confirmationPairs:input.confirmationPairs,minGainPercent:input.minGainPercent,
    maxP95RegressionPercent:input.maxP95RegressionPercent,maxP95RegressionMs:input.maxP95RegressionMs,
    maxReplays:input.maxReplays,replayTimeoutMs:input.replayTimeoutMs,signal:input.signal,
    replay:async ctx=>{
      const result=await input.replay({...ctx,plan:plans.get(ctx.planId)});
      if(!result||!Array.isArray(result.steps)||
        result.steps.map(s=>s.id).join('|')!==generated.checkpoints.join('|'))return {completed:false,errors:1};
      return result;
    }
  });
  return wrap(decision.status,decision.reason,decision,decision.status==='eligible'?plans.get(decision.selectedPlanId):null);
}

/** Execute an explicitly supplied release plan in an isolated caller-owned
 * context. Validates structure, NOT authenticity or proof of correctness.
 * runTask must implement the declared read/asset/local effect. It receives
 * only dependency values and the abort signal. No automatic retry or write. */
export function createJourneyStageRunner({graph,plan,runTask,concurrency=6,signal}) {
  const g=normalize(graph);
  if(!plan||!validId(plan.id)||!Array.isArray(plan.stages)||plan.stages.length!==g.steps.length||
      !Array.isArray(plan.shiftedIds)||plan.totalEncodedBytes!==g.total||
      typeof runTask!=='function'||!int(concurrency,1,32))fail('INVALID_EXECUTION_PLAN');
  const locations=new Map(), stages=[];
  for(let i=0;i<g.steps.length;i++) {
    const s=plan.stages[i];
    if(!s||s.index!==i||s.checkpoint!==g.steps[i]||!Array.isArray(s.taskIds)||s.taskIds.length>g.keys.length)
      fail('INVALID_EXECUTION_PLAN');
    let bytes=0;
    for(const k of s.taskIds) {
      const n=g.map.get(k);
      if(!n||locations.has(k)||i<n.baselineStage||i>n.latestStage)fail('INVALID_EXECUTION_PLAN');
      locations.set(k,i);bytes+=n.encodedBytes;
    }
    if(bytes!==s.encodedBytes)fail('INVALID_EXECUTION_PLAN');
    stages.push(freeze([...s.taskIds]));
  }
  if(locations.size!==g.keys.length)fail('INVALID_EXECUTION_PLAN');
  for(const n of g.map.values())for(const d of n.deps)
    if(locations.get(d)>locations.get(n.id))fail('INVALID_EXECUTION_PLAN');
  const shifted=g.keys.filter(k=>locations.get(k)>g.map.get(k).baselineStage);
  if(JSON.stringify(shifted)!==JSON.stringify(plan.shiftedIds))fail('INVALID_EXECUTION_PLAN');
  const ctrl=new AbortController(),values=new Map();
  let next=0,busy=false,closed=false,failed=false;
  const onAbort=()=>ctrl.abort();
  signal?.addEventListener('abort',onAbort,{once:true});
  if(signal?.aborted)ctrl.abort();
  function dispose() {
    closed=true;ctrl.abort();values.clear();signal?.removeEventListener('abort',onAbort);
  }
  async function runStage(checkpoint) {
    if(closed||failed||ctrl.signal.aborted)fail('RUNNER_STOPPED');
    if(busy||next>=g.steps.length||checkpoint!==g.steps[next])fail('INVALID_STAGE_ORDER');
    busy=true;
    const pending=new Set(stages[next]),running=new Map();
    let failure=false;
    try {
      while(pending.size||running.size) {
        if(ctrl.signal.aborted)failure=true;
        if(!failure)for(const k of g.topo) {
          if(running.size>=concurrency)break;
          if(!pending.has(k))continue;
          const n=g.map.get(k);if(!n.deps.every(d=>values.has(d)))continue;
          pending.delete(k);
          const dependency=(d)=>{
            if(!n.deps.includes(d)||!values.has(d))fail('UNDECLARED_DEPENDENCY');
            return values.get(d);
          };
          const job=Promise.resolve().then(()=>{
            if(ctrl.signal.aborted)fail('RUNNER_STOPPED');
            return runTask(n,{dependency,signal:ctrl.signal});
          }).then(value=>({k,ok:true,value}),()=>({k,ok:false}));
          running.set(k,job);
        }
        if(!running.size) {
          if(failure||pending.size)fail('STAGE_FAILED');
          break;
        }
        const done=await Promise.race(running.values());running.delete(done.k);
        if(!done.ok||ctrl.signal.aborted){failure=true;ctrl.abort();}
        if(!failure&&!closed)values.set(done.k,done.value);
      }
      if(failure||closed||ctrl.signal.aborted)fail('STAGE_FAILED');
      next++;
      if(next===g.steps.length)signal?.removeEventListener('abort',onAbort);
      return freeze({checkpoint,completed:true,remainingStages:g.steps.length-next});
    }catch(error) {
      failed=true;ctrl.abort();values.clear();signal?.removeEventListener('abort',onAbort);
      await Promise.allSettled(running.values());
      throw error;
    }finally{busy=false;}
  }
  return freeze({runStage,read(id){
    if(closed||failed||ctrl.signal.aborted||!values.has(id))fail('RESULT_NOT_READY');
    return values.get(id);
  },dispose});
}

/** Runtime gate for a trusted build artifact. This is not a signature check:
 * the application must control artifact provenance. Disabled, stale,
 * insufficiently sampled, or malformed selections resolve to baseline. */
export function resolveJourneyReleasePlan({graph,selection,enabled=false}) {
  const g=normalize(graph),baseline=materialize(g,'baseline',new Set(),0);
  const fallback=reason=>freeze({applied:false,reason,plan:baseline});
  if(!enabled)return fallback('DISABLED');
  try {
    const d=selection?.decision, c=d?.confirmation, p=selection?.selectedPlan;
    if(selection?.schema!=='pulse-journey-graph-search/v1'||selection.status!=='eligible'||selection.reason!=='CONFIRMED'||
       selection.buildId!==g.buildId||selection.journeyId!==g.journeyId||selection.contractId!==g.contractId||
       selection.graphSignature!==g.graphSignature||d?.status!=='eligible'||d.reason!=='CONFIRMED'||
       d.buildId!==g.buildId||d.journeyId!==g.journeyId||d.contractId!==g.contractId||
       !p||p.id==='baseline'||p.id!==d.selectedPlanId||c?.eligible!==true||c.reason!=='PASS'||
       c.referenceBuild!==g.buildId||c.candidateBuild!==g.buildId||c.journeyId!==g.journeyId||c.contractId!==g.contractId)
      return fallback('UNCONFIRMED_OR_STALE');
    if(!Array.isArray(c.groups)||c.groups.length<2||new Set(c.groups.map(x=>x.caseId)).size<2||
       c.groups.some(x=>!int(x.pairs,30,512)||x.reason!=='PASS'||x.p95Regressed!==false||
         !Number.isFinite(x.gainPercent)||x.gainPercent<5||!Number.isFinite(x.medianPairedGain)||x.medianPairedGain<5))
      return fallback('INSUFFICIENT_CONFIRMATION');
    const matched=selection.candidates?.filter(x=>x.id===p.id);
    if(!Array.isArray(matched)||matched.length!==1||JSON.stringify(matched[0])!==JSON.stringify(p)||
       !d.trainReports?.some(x=>x.planId===p.id&&x.gate?.eligible===true))return fallback('PLAN_MISMATCH');
    const tailOk=(a,b)=>Number.isFinite(a?.p95)&&Number.isFinite(b?.p95)&&a.p95>=0&&b.p95>=0&&
      b.p95-a.p95<=Math.max(50,a.p95*0.05);
    if(c.groups.some(x=>!tailOk(x.reference,x.candidate)||!Array.isArray(x.steps)||
       x.steps.map(s=>s.id).join('|')!==g.steps.join('|')||
       x.steps.some(s=>!tailOk(s.reference,s.candidate))))return fallback('TAIL_REGRESSION');
    // Build an inert canonical copy. Never retain a mutable object from
    // deserialization, and never invoke an application task while validating.
    const copy=freeze({id:p.id,stages:freeze(p.stages.map(s=>freeze({checkpoint:s.checkpoint,index:s.index,
      taskIds:freeze([...s.taskIds]),encodedBytes:s.encodedBytes}))),
      shiftedIds:freeze([...p.shiftedIds]),totalEncodedBytes:p.totalEncodedBytes});
    if(!copy.shiftedIds.length)return fallback('UNCHANGED');
    const guard=createJourneyStageRunner({graph,plan:copy,runTask:()=>{fail('UNEXPECTED_EXECUTION');}});guard.dispose();
    return freeze({applied:true,reason:'TRUSTED_CONFIRMED_PLAN',plan:copy});
  }catch{return fallback('INVALID_ARTIFACT');}
}
