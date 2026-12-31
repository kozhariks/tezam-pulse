import { createJourneyStageRunner, generateJourneyPlans, searchJourneyGraph } from './journey-planner.mjs';
import { canonicalJSON } from './verify.mjs';

const freeze=Object.freeze;
const fail=code=>{throw Error('Pulse Execution Witness: '+code);};
const ms=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=3600000;
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===[...fields].sort().join('|');
const fingerprint=(graph)=>generateJourneyPlans({...graph,trainingRuns:undefined,maxPlans:1}).graphSignature;
const planIdentity=p=>canonicalJSON({id:p.id,stages:p.stages,shiftedIds:p.shiftedIds,totalEncodedBytes:p.totalEncodedBytes});

/**
 * Instrument the real stage runner, not network timings reported by an
 * adapter. Receipt contains only declared aliases, statuses and relative
 * monotonic timestamps. It contains no result values, URLs or raw errors.
 * This is locally generated evidence, not proof against a malicious adapter.
 */
export function createWitnessedJourneyRunner({graph,plan,runTask,concurrency=6,signal}) {
  if(typeof runTask!=='function')fail('INVALID_ADAPTER');
  const graphSignature=fingerprint(graph),planSignature=planIdentity(plan);
  const identity=freeze({journeyId:graph.journeyId,buildId:graph.buildId,contractId:graph.contractId,checkpoints:freeze([...graph.checkpoints])});
  const started=performance.now(),now=()=>performance.now()-started;
  const tasks=[],stages=[];let closed=false,failed=false,activeStage=null,next=0;
  const runner=createJourneyStageRunner({graph,plan,concurrency,signal,runTask:async(node,ctx)=>{
    if(activeStage===null)fail('TASK_OUTSIDE_STAGE');
    const t={id:node.id,stage:activeStage,startedMs:now(),finishedMs:null,status:'running'};
    tasks.push(t);
    try {
      const result=await runTask(node,ctx);
      t.status=ctx.signal.aborted?'aborted':'ok';
      return result;
    } catch(e) {t.status=ctx.signal.aborted?'aborted':'failed';throw e;}
    finally {t.finishedMs=now();}
  }});
  async function runStage(checkpoint) {
    if(closed||failed||activeStage!==null||checkpoint!==identity.checkpoints[next])fail('INVALID_STAGE_ORDER');
    activeStage=next;
    const s={id:checkpoint,index:next,startedMs:now(),finishedMs:null,status:'running'};stages.push(s);
    try {const r=await runner.runStage(checkpoint);s.status='ok';next++;return r;}
    catch(e){s.status=signal?.aborted||closed?'aborted':'failed';failed=true;throw e;}
    finally{s.finishedMs=now();activeStage=null;}
  }
  function receipt() {
    return freeze({schema:'pulse-execution-witness/v1',journeyId:identity.journeyId,buildId:identity.buildId,
      contractId:identity.contractId,graphSignature,planSignature,
      status:next===identity.checkpoints.length&&!failed?'complete':failed?'failed':closed||signal?.aborted?'aborted':'incomplete',
      elapsedMs:now(),stages:freeze(stages.map(x=>freeze({...x}))),tasks:freeze(tasks.map(x=>freeze({...x})))});
  }
  return freeze({runStage,read:runner.read,receipt,dispose(){closed=true;runner.dispose();}});
}

/** Independently evaluate a deserialized receipt against the declared plan.
 * Completeness, task barriers, timestamps, order and dependency closure must
 * all match. Returning pass does not cryptographically attest origin. */
export function verifyJourneyExecution({graph,plan,receipt,steps}) {
  const block=reason=>freeze({ok:false,reason,taskCount:0,stageCount:0});
  try {
    const guard=createJourneyStageRunner({graph,plan,runTask:()=>fail('UNEXPECTED_EXECUTION')});guard.dispose();
    receipt=JSON.parse(canonicalJSON(receipt));
    if(!exact(receipt,['schema','journeyId','buildId','contractId','graphSignature','planSignature','status','elapsedMs','stages','tasks'])||receipt?.schema!=='pulse-execution-witness/v1'||receipt.status!=='complete'||
       receipt.journeyId!==graph.journeyId||receipt.buildId!==graph.buildId||receipt.contractId!==graph.contractId||
       receipt.graphSignature!==fingerprint(graph)||receipt.planSignature!==planIdentity(plan)||!ms(receipt.elapsedMs))
      return block('IDENTITY_OR_INCOMPLETE');
    if(!Array.isArray(receipt.stages)||receipt.stages.length!==plan.stages.length||
       !Array.isArray(receipt.tasks)||receipt.tasks.length!==graph.nodes.length)return block('COVERAGE_MISMATCH');
    if(steps!==undefined&&(!Array.isArray(steps)||steps.length!==plan.stages.length))return block('CHECKPOINT_MISMATCH');
    const expected=new Map(),observed=new Map(),definitions=new Map(graph.nodes.map(n=>[n.id,n]));
    let previousEnd=0,previousCheckpointEnd=0;
    for(let i=0;i<plan.stages.length;i++) {
      const p=plan.stages[i],s=receipt.stages[i];
      if(!exact(s,['id','index','startedMs','finishedMs','status'])||s.id!==p.checkpoint||s.index!==i||s.status!=='ok'||!ms(s.startedMs)||!ms(s.finishedMs)||
         s.startedMs<previousEnd||s.finishedMs<s.startedMs||s.finishedMs>receipt.elapsedMs)return block('INVALID_STAGE_TRACE');
      previousEnd=s.finishedMs;
      for(const k of p.taskIds)expected.set(k,i);
      if(steps!==undefined) {
        const c=steps[i];
        if(!c||c.id!==s.id||!ms(c.startMs)||!ms(c.readyMs)||c.startMs<previousCheckpointEnd||c.readyMs<c.startMs||
           s.finishedMs-s.startedMs>c.readyMs-c.startMs+2)return block('CHECKPOINT_MISMATCH');
        previousCheckpointEnd=c.readyMs;
      }
    }
    for(const t of receipt.tasks) {
      if(!exact(t,['id','stage','startedMs','finishedMs','status'])||!expected.has(t.id)||observed.has(t.id)||t.stage!==expected.get(t.id)||t.status!=='ok'||
         !ms(t.startedMs)||!ms(t.finishedMs)||t.finishedMs<t.startedMs)return block('INVALID_TASK_TRACE');
      const s=receipt.stages[t.stage];
      if(t.startedMs<s.startedMs||t.finishedMs>s.finishedMs)return block('TASK_OUTSIDE_STAGE');
      observed.set(t.id,t);
    }
    for(const [k,t] of observed)for(const d of definitions.get(k).deps)
      if(!observed.has(d)||observed.get(d).finishedMs>t.startedMs)return block('DEPENDENCY_ORDER');
    return freeze({ok:true,reason:'COMPLETE_EXECUTION',taskCount:observed.size,stageCount:receipt.stages.length});
  }catch{return block('INVALID_RECEIPT');}
}

/** Stronger search entry point. Every baseline and candidate replay must
 * include the witnessed runner receipt, match measured checkpoints and pass
 * the independent outcome oracle. The receipt is excluded from the report. */
const sha256=async value=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(canonicalJSON(value)))),b=>b.toString(16).padStart(2,'0')).join('');

export async function searchWitnessedJourneyGraph(input) {
  if(typeof input?.replay!=='function')fail('INVALID_ADAPTER');
  const records=[];
  const result=await searchJourneyGraph({...input,replay:async ctx=>{
    const r=await input.replay(ctx);
    const v=verifyJourneyExecution({graph:input,plan:ctx.plan,receipt:r?.execution,steps:r?.steps});
    let digest=null;
    if(v.ok)digest=await sha256(r.execution);
    records.push({caseId:ctx.caseId,profileId:ctx.profileId,pairId:ctx.pairId,phase:ctx.phase,
      planId:ctx.planId,verified:v.ok,digest});
    if(!v.ok)return {completed:false,errors:1};
    return r;
  }});
  const executionEvidence=freeze({schema:'pulse-witness-transcript/v1',
    trainingVerified:records.filter(r=>r.phase==='train'&&r.verified).length,
    confirmationVerified:records.filter(r=>r.phase==='confirmation'&&r.verified).length,
    rejected:records.filter(r=>!r.verified).length,
    transcriptDigest:await sha256(records)});
  return freeze({...result,evidence:'bounded-witnessed-execution-and-independent-outcome-oracle',witnessed:true,executionEvidence});
}