import { canonicalJSON, verifyEquivalent } from './verify.mjs';
import { compareJourneyRuns } from './journey.mjs';

const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const key=(a,b)=>a+'|'+b;
const count=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const fail=code=>{throw Error('Pulse Journey Selector: '+code);};
const sorted=(a,b)=>a<b?-1:a>b?1:0;

/** Bounded deterministic plan selection. The caller implements candidate plans
 * in fully isolated fixtures and provides an authoritative oracle. This module
 * has no access to the application or network and never activates a plan. */
export async function selectJourneyOptimization({
 journeyId,buildId,contractId,isolation,cases,plans,replay,check,
 trainPairs=5,confirmationPairs=30,minGainPercent=5,maxP95RegressionPercent=5,maxP95RegressionMs=50,
 maxReplays=1200,replayTimeoutMs=30000,signal
}){
 if(![journeyId,buildId,contractId].every(id)||isolation!=='test-fixtures-only'||typeof replay!=='function'||typeof check!=='function'||
   !count(trainPairs,3,100)||!count(confirmationPairs,3,100)||!count(maxReplays,1,4096)||!count(replayTimeoutMs,1,120000)||
   !Number.isFinite(minGainPercent)||minGainPercent<=0||minGainPercent>100||
   !Number.isFinite(maxP95RegressionPercent)||maxP95RegressionPercent<0||maxP95RegressionPercent>100||
   !Number.isFinite(maxP95RegressionMs)||maxP95RegressionMs<0||maxP95RegressionMs>3600000)fail('INVALID_CONFIG');
 if(!Array.isArray(cases)||!cases.length||cases.length>16||!Array.isArray(plans)||!plans.length||plans.length>16)fail('INVALID_INPUT');
 const keys=new Set(),planIds=new Set(),groups=[];
 for(const c of cases){
  if(!c||!id(c.caseId)||!id(c.profileId)||!['train','holdout'].includes(c.split)||keys.has(key(c.caseId,c.profileId)))fail('INVALID_CASE');
  keys.add(key(c.caseId,c.profileId));groups.push({caseId:c.caseId,profileId:c.profileId,split:c.split,fixture:c.fixture});
 }
 const train=groups.filter(c=>c.split==='train'),hold=groups.filter(c=>c.split==='holdout');
 if(!train.length||!hold.length||hold.some(h=>train.some(t=>t.caseId===h.caseId)))fail('DISTINCT_HOLDOUT_CASE_REQUIRED');
 for(const p of plans){if(!p||!id(p.id)||p.id==='baseline'||planIds.has(p.id))fail('INVALID_PLAN');planIds.add(p.id);}
 const worst=2*(planIds.size*train.length*trainPairs+groups.length*confirmationPairs);
 if(worst>maxReplays||train.length*trainPairs>512||groups.length*confirmationPairs>512)fail('INSUFFICIENT_BUDGET');
 const ordered=groups.sort((a,b)=>sorted(key(a.caseId,a.profileId),key(b.caseId,b.profileId)));
 const training=ordered.filter(c=>c.split==='train'),eligiblePlans=[],trainReports=[],anchors=new Map();
 let replayCount=0,stopped=null;
 const make=(status,reason,confirmation=null,selectedPlanId=null)=>({
   schema:'pulse-journey-selection/v1',journeyId,buildId,contractId,status,reason,selectedPlanId,
   evidence:'bounded-isolated-train-and-holdout-not-global-proof',replayCount,trainReports,confirmation
 });
 async function one(group,planId,pairId,phase){
   if(signal?.aborted){stopped='ABORTED';return null;}
   if(replayCount>=maxReplays){stopped='BUDGET_EXHAUSTED';return null;}
   replayCount++;
   const ctl=new AbortController();let timer,onAbort;
   try{
    const stop=new Promise((_,reject)=>{
      onAbort=()=>{ctl.abort();reject(Error('ABORTED'));};signal?.addEventListener('abort',onAbort,{once:true});
      if(signal?.aborted)onAbort();
      timer=setTimeout(()=>{ctl.abort();reject(Error('TIMEOUT'));},replayTimeoutMs);
    });
    if(ctl.signal.aborted){stop.catch(()=>{});stopped='ABORTED';return null;}
    const r=await Promise.race([Promise.resolve().then(()=>replay({
      planId,caseId:group.caseId,profileId:group.profileId,fixture:group.fixture,pairId,phase,signal:ctl.signal
    })),stop]);
    if(!r||!Object.hasOwn(r,'outcome')||r.completed!==true||r.errors!==0||!Array.isArray(r.steps)||!r.steps.length||
      typeof r.elapsedMs!=='number'||!Number.isFinite(r.elapsedMs)||r.elapsedMs<=0||r.elapsedMs>3600000||r.steps.length>32)return null;
    const outcome=JSON.parse(canonicalJSON(r.outcome)); // keep receipts local
    const steps=r.steps.map(s=>({id:s.id,startMs:s.startMs,readyMs:s.readyMs}));
    let end=0;const used=new Set();for(const t of steps){if(!id(t.id)||used.has(t.id)||!Number.isFinite(t.startMs)||!Number.isFinite(t.readyMs)||t.startMs<end||t.readyMs<t.startMs||t.readyMs>r.elapsedMs)return null;used.add(t.id);end=t.readyMs;}
    const checked=check(JSON.parse(canonicalJSON(outcome)),{caseId:group.caseId,profileId:group.profileId,fixture:group.fixture});
    if(checked&&typeof checked.then==='function')Promise.resolve(checked).catch(()=>{});
    if(checked!==true)return null;
    if(planId==='baseline'){
      const k=key(group.caseId,group.profileId);
      if(anchors.has(k)&&!verifyEquivalent(anchors.get(k),outcome).ok){stopped='UNSTABLE_REFERENCE';return null;}
      if(!anchors.has(k))anchors.set(k,JSON.parse(canonicalJSON(outcome)));
    }
    return {pairId,caseId:group.caseId,profileId:group.profileId,completed:true,errors:0,elapsedMs:r.elapsedMs,steps,outcome};
   }catch{
    if(ctl.signal.aborted)stopped=signal?.aborted?'ABORTED':'REPLAY_TIMEOUT';
    return null;
   }finally{clearTimeout(timer);if(onAbort)signal?.removeEventListener('abort',onAbort);}
 }
 async function evaluate(planId,gs,n,phase){
   const reference=[],candidate=[];
   for(const g of gs)for(let i=0;i<n;i++){
     const pairId='p'+(i+1);
     // Alternate direction to avoid always giving one arm the warmer host.
     const order=i%2?[planId,'baseline']:['baseline',planId];
     const pair={};
     for(const arm of order){
       const r=await one(g,arm,pairId,phase);if(stopped)return {reason:stopped,gate:null};
       if(!r){if(arm==='baseline'){stopped='REFERENCE_FAILED';return {reason:stopped,gate:null};}return {reason:'CANDIDATE_FAILED',gate:null};}
       pair[arm]=r;
     }
     reference.push(pair.baseline);candidate.push(pair[planId]);
   }
   try{
    const gate=compareJourneyRuns({journeyId,referenceBuild:buildId,candidateBuild:buildId,contractId,
      requiredGroups:gs.map(g=>({caseId:g.caseId,profileId:g.profileId})),reference,candidate,minPairs:n,minGainPercent,
      maxP95RegressionPercent,maxP95RegressionMs,check:(v,ctx)=>{
        const g=gs.find(x=>x.caseId===ctx.caseId&&x.profileId===ctx.profileId);if(!g)return false;
        const x=check(v,{...ctx,fixture:g.fixture});if(x&&typeof x.then==='function')Promise.resolve(x).catch(()=>{});return x===true;
      }});
    return {reason:gate.reason,gate};
   }catch{return {reason:'INVALID_MEASUREMENT',gate:null};}
 }
 for(const p of [...planIds].sort(sorted)){
    const r=await evaluate(p,training,trainPairs,'train');
    trainReports.push({planId:p,reason:r.reason,gate:r.gate});
    if(stopped)return make('blocked',stopped);
    if(r.gate?.eligible){
      const score=Math.min(...r.gate.groups.map(x=>Math.min(x.gainPercent,x.medianPairedGain)));
      eligiblePlans.push({planId:p,score});
    }
 }
 if(!eligiblePlans.length)return make('unchanged','NO_ELIGIBLE_PLAN');
 eligiblePlans.sort((a,b)=>b.score-a.score||sorted(a.planId,b.planId));
 const winner=eligiblePlans[0].planId;
 // The holdout is only consulted once, never used to choose a replacement.
 const last=await evaluate(winner,ordered,confirmationPairs,'confirmation');
 if(stopped)return make('blocked',stopped,last.gate);
 if(!last.gate?.eligible)return make('blocked','CONFIRMATION_FAILED',last.gate);
 return make('eligible','CONFIRMED',last.gate,winner);
}
