import { verifyEquivalent } from './verify.mjs';

const MAX_RUNS=512,MAX_STEPS=32,MAX_REQUESTS=4096,MAX_TOTAL_REQUESTS=100000;
const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const ms=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=3600000;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const fail=code=>{throw new Error('Pulse Journey: '+code);};
const quantile=(xs,q)=>{const a=[...xs].sort((a,b)=>a-b);return a[Math.max(0,Math.ceil(q*a.length)-1)];};
const stats=xs=>({p50:quantile(xs,.5),p95:quantile(xs,.95),min:Math.min(...xs),max:Math.max(...xs)});
const gain=(a,b)=>a===0?null:Math.round((a-b)/a*10000)/100;
const key=(...x)=>x.join('|');
const groupBy=(xs,get)=>{const m=new Map();for(const x of xs){const k=get(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return m;};
function shape(r,withRequests=false) {
  if(!r||!id(r.pairId)||!id(r.caseId)||!id(r.profileId)||!ms(r.elapsedMs)||!int(r.errors)||
    typeof r.completed!=='boolean'||!Array.isArray(r.steps)||!r.steps.length||r.steps.length>MAX_STEPS)fail('INVALID_RUN');
  const seen=new Set();let end=0;
  const steps=r.steps.map(s=>{
    if(!s||!id(s.id)||seen.has(s.id)||!ms(s.startMs)||!ms(s.readyMs)||s.startMs<end||s.readyMs<s.startMs||s.readyMs>r.elapsedMs)
      fail('INVALID_STEP');
    seen.add(s.id);end=s.readyMs;
    const out={id:s.id,startMs:s.startMs,readyMs:s.readyMs,durationMs:s.readyMs-s.startMs};
    if(withRequests){
      if(!Array.isArray(s.requests)||s.requests.length>MAX_REQUESTS||s.captureComplete!==true)fail('INCOMPLETE_CAPTURE');
      out.requests=s.requests.map(e=>{
        if(!e||!id(e.label)||!['asset','read','write','other'].includes(e.kind)||!ms(e.startMs)||
          e.startMs<s.startMs||e.startMs>r.elapsedMs||!(e.endMs===null||ms(e.endMs)&&e.endMs>=e.startMs&&e.endMs<=r.elapsedMs)||
          !(e.transferBytes===null||int(e.transferBytes))||!['ok','failed','pending'].includes(e.result)||
          ((e.endMs===null)!==(e.result==='pending')))fail('INVALID_REQUEST');
        return {label:e.label,kind:e.kind,startMs:e.startMs,endMs:e.endMs,transferBytes:e.transferBytes,result:e.result};
      });
    }
    return out;
  });
  return {pairId:r.pairId,caseId:r.caseId,profileId:r.profileId,elapsedMs:r.elapsedMs,completed:r.completed,errors:r.errors,steps};
}
function normalized(runs,withRequests){
  if(!Array.isArray(runs)||!runs.length||runs.length>MAX_RUNS)fail('INVALID_RUNS');
  const seen=new Set(),out=[];let total=0;
  for(const raw of runs){
    const r=shape(raw,withRequests),k=key(r.caseId,r.profileId,r.pairId);
    if(seen.has(k))fail('DUPLICATE_PAIR');seen.add(k);
    if(withRequests){total+=r.steps.reduce((n,s)=>n+s.requests.length,0);if(total>MAX_TOTAL_REQUESTS)fail('CAPTURE_LIMIT');}
    out.push(r);
  }
  // Cases may have different journeys. Profiles and repetitions of the same
  // case must declare the identical ordered sequence of business checkpoints.
  for(const rs of groupBy(out,r=>r.caseId).values()){
    const sig=rs[0].steps.map(s=>s.id).join('|');
    if(rs.some(r=>r.steps.map(s=>s.id).join('|')!==sig))fail('STEP_MISMATCH');
  }
  return out;
}
function bytes(es){let known=0,unknown=0;for(const e of es){if(e.transferBytes===null)unknown++;else{known+=e.transferBytes;if(!int(known))fail('SIZE_OVERFLOW');}}
  return {known,unknown,total:unknown?null:known};}

/** Analyze repeated, application-labeled browser observations. No requests are
 * executed, reordered, replayed or classified as equivalent by this function.
 * Use stable schema aliases, never URLs, parameters, user identifiers or tokens. */
export function auditJourney({journeyId,runs,minSamples=3,minBytes=16384}){
  if(!id(journeyId)||!int(minSamples)||minSamples<2||!int(minBytes))fail('INVALID_CONFIG');
  const data=normalized(runs,true),groups=[];
  for(const rs of groupBy(data,r=>key(r.caseId,r.profileId)).values()){
    const successful=rs.filter(r=>r.completed&&r.errors===0&&r.steps.every(s=>s.requests.every(e=>e.result!=='failed')));
    const steps=rs[0].steps.map((s,i)=>{
      const samples=successful.map(r=>r.steps[i]),candidates=[],byLabel=new Map();
      for(const sample of samples){
        const by=groupBy(sample.requests,e=>key(e.kind,e.label));
        for(const [k,es] of by){
          const a=byLabel.get(k)??{label:es[0].label,kind:es[0].kind,seen:0,repeated:0,late:0,large:0,bytes:[]};
          a.seen++;
          if(es.filter(e=>e.startMs<=sample.readyMs&&e.result==='ok').length>1&&a.kind==='read')a.repeated++;
          if(es.some(e=>e.startMs<=sample.readyMs&&e.endMs!==null&&e.endMs>sample.readyMs&&e.result==='ok'))a.late++;
          const b=bytes(es);if(b.total!==null){a.bytes.push(b.total);if(b.total>=minBytes)a.large++;}
          byLabel.set(k,a);
        }
      }
      const sufficient=samples.length>=minSamples&&successful.length===rs.length;
      for(const a of byLabel.values()){
        if(!sufficient||a.seen!==samples.length||!['asset','read'].includes(a.kind))continue;
        const add=(reason,support)=>{if(support===samples.length)candidates.push({label:a.label,kind:a.kind,reason,support,samples:samples.length,medianKnownBytes:a.bytes.length===samples.length?quantile(a.bytes,.5):null});};
        add('repeated-read-review',a.repeated);add('late-completion-review',a.late);add('large-transfer-review',a.large);
      }
      candidates.sort((a,b)=>(b.medianKnownBytes??0)-(a.medianKnownBytes??0)||a.label.localeCompare(b.label)||a.reason.localeCompare(b.reason));
      return {id:s.id,readyMs:samples.length?stats(samples.map(x=>x.durationMs)):null,
        requestCount:samples.length?stats(samples.map(x=>x.requests.length)):null,
        transferredBytes:bytes(samples.flatMap(x=>x.requests)),candidates};
    });
    groups.push({caseId:rs[0].caseId,profileId:rs[0].profileId,samples:rs.length,successful:successful.length,
      elapsedMs:successful.length?stats(successful.map(r=>r.elapsedMs)):null,steps});
  }
  return {schema:'pulse-journey-audit/v1',journeyId,evidence:'observed-review-candidates-not-dependencies-or-savings',groups};
}

/** Compare paired independent runs of the same action script. The caller must
 * provide authoritative, schema-limited outcomes and an independent synchronous
 * invariant. No payloads, exception messages or outcome fields leave the gate. */
export function compareJourneyRuns({journeyId,referenceBuild,candidateBuild,contractId,requiredGroups,reference,candidate,check,
  minPairs=30,minGainPercent=5,maxP95RegressionPercent=5,maxP95RegressionMs=50}){
  if(![journeyId,referenceBuild,candidateBuild,contractId].every(id)||typeof check!=='function'||
    !int(minPairs)||minPairs<3||minPairs>MAX_RUNS||!Number.isFinite(minGainPercent)||minGainPercent<0||minGainPercent>100||
    !Number.isFinite(maxP95RegressionPercent)||maxP95RegressionPercent<0||maxP95RegressionPercent>100||!ms(maxP95RegressionMs))fail('INVALID_CONFIG');
  if(!Array.isArray(requiredGroups)||!requiredGroups.length||requiredGroups.length>MAX_RUNS||requiredGroups.some(g=>!g||!id(g.caseId)||!id(g.profileId)))fail('INVALID_COVERAGE');
  const expected=new Set(requiredGroups.map(g=>key(g.caseId,g.profileId)));if(expected.size!==requiredGroups.length)fail('INVALID_COVERAGE');
  const a=normalized(reference,false),b=normalized(candidate,false),byKey=new Map(b.map((r,i)=>[key(r.caseId,r.profileId,r.pairId),{r,raw:candidate[i]}]));
  const report={schema:'pulse-journey-gate/v1',journeyId,referenceBuild,candidateBuild,contractId,eligible:false,
    evidence:'paired-fixture-equivalence-not-global-proof',groups:[],reason:null};
  const stop=reason=>({...report,reason});
  if(a.length!==b.length)return stop('PAIR_MISMATCH');
  const observed=new Set(a.map(r=>key(r.caseId,r.profileId)));if(expected.size!==observed.size||[...expected].some(k=>!observed.has(k)))return stop('COVERAGE_MISMATCH');
  const pairs=[];
  for(let i=0;i<a.length;i++){
    const r=a[i],m=byKey.get(key(r.caseId,r.profileId,r.pairId));
    if(!m)return stop('PAIR_MISMATCH');
    if(r.steps.map(s=>s.id).join('|')!==m.r.steps.map(s=>s.id).join('|'))return stop('STEP_MISMATCH');
    if(!r.completed||!m.r.completed||r.errors||m.r.errors||r.elapsedMs===0||m.r.elapsedMs===0)return stop('INCOMPLETE_OR_ERRORS');
    if(!Object.hasOwn(reference[i],'outcome')||!Object.hasOwn(m.raw,'outcome'))return stop('MISSING_OUTCOME');
    const context={caseId:r.caseId,profileId:r.profileId};
    const eq=verifyEquivalent(reference[i].outcome,m.raw.outcome,{policy:(v)=>{const x=check(v,context);if(x&&typeof x.then==='function')Promise.resolve(x).catch(()=>{});return x===true;},context});
    if(!eq.ok)return stop('OUTCOME_OR_INVARIANT_MISMATCH');
    pairs.push({r,c:m.r});
  }
  const exceeds=(x,y)=>y-x>Math.max(maxP95RegressionMs,x*maxP95RegressionPercent/100);
  let reason='PASS';
  for(const ps of groupBy(pairs,p=>key(p.r.caseId,p.r.profileId)).values()){
    const ref=stats(ps.map(p=>p.r.elapsedMs)),cand=stats(ps.map(p=>p.c.elapsedMs));
    const pairedGain=ps.map(p=>gain(p.r.elapsedMs,p.c.elapsedMs));
    const medianPairedGain=pairedGain.includes(null)?null:quantile(pairedGain,.5);
    const stepStats=ps[0].r.steps.map((s,i)=>{const x=stats(ps.map(p=>p.r.steps[i].durationMs)),y=stats(ps.map(p=>p.c.steps[i].durationMs));return {id:s.id,reference:x,candidate:y,gainPercent:gain(x.p50,y.p50),p95Regressed:exceeds(x.p95,y.p95)};});
    const p95Regressed=exceeds(ref.p95,cand.p95)||stepStats.some(s=>s.p95Regressed);
    const groupReason=ps.length<minPairs?'INSUFFICIENT_PAIRS':p95Regressed?'TAIL_REGRESSION':
      medianPairedGain===null||medianPairedGain<minGainPercent||gain(ref.p50,cand.p50)===null||gain(ref.p50,cand.p50)<minGainPercent?'INSUFFICIENT_GAIN':'PASS';
    report.groups.push({caseId:ps[0].r.caseId,profileId:ps[0].r.profileId,pairs:ps.length,reference:ref,candidate:cand,
      gainPercent:gain(ref.p50,cand.p50),medianPairedGain,p95Regressed,steps:stepStats,reason:groupReason});
    if(groupReason!=='PASS'&&reason==='PASS')reason=groupReason;
  }
  return {...report,eligible:reason==='PASS',reason};
}
