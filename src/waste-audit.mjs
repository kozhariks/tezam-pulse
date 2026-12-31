import {auditJourney} from './journey.mjs';
import {generateJourneyPlans} from './journey-planner.mjs';

// Review-only engineering signal; no AI authorship claims, scores or removal.
const MAX_RUNS=512,MAX_STEPS=32,MAX_REQUESTS=4096,MAX_TOTAL=100000;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=x=>x!==null&&typeof x==='object'&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const ms=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=3600000;
const fail=code=>{throw new Error('Pulse Waste Audit: '+code);};
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const key=(...x)=>x.join('|');
const freeze=x=>{if(x&&typeof x==='object'){for(const v of Object.values(x))freeze(v);Object.freeze(x);}return x;};
const groupBy=(xs,get)=>{const m=new Map();for(const x of xs){const k=get(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return m;};
function rec(o,allowed,code){
 if(!plain(o))fail(code);
 const r=Object.create(null);
 for(const k of Reflect.ownKeys(o)){
  if(typeof k!=='string'||!allowed.includes(k))fail(code);
  const d=Object.getOwnPropertyDescriptor(o,k);
  if(!d||!d.enumerable||!own(d,'value'))fail(code);
  r[k]=d.value;
 }
 return r;
}
function arr(a,max,code,min=0){
 if(!Array.isArray(a)||a.length>max||a.length<min||Reflect.ownKeys(a).length!==a.length+1)fail(code);
 const out=[];
 for(let i=0;i<a.length;i++){const d=Object.getOwnPropertyDescriptor(a,String(i));if(!d||!d.enumerable||!own(d,'value'))fail(code);out.push(d.value);}
 return out;
}
function traceCopies(input){
 let count=0;
 return arr(input,MAX_RUNS,'INVALID_RUNS',1).map(raw=>{
  const r=rec(raw,['caseId','profileId','pairId','elapsedMs','errors','completed','steps'],'INVALID_RUN');
  r.steps=arr(r.steps,MAX_STEPS,'INVALID_STEPS',1).map(rawStep=>{
   const s=rec(rawStep,['id','startMs','readyMs','captureComplete','requests'],'INVALID_STEP');
   s.requests=arr(s.requests,MAX_REQUESTS,'INVALID_REQUESTS').map(rawRequest=>{
    if(++count>MAX_TOTAL)fail('CAPTURE_LIMIT');
    return rec(rawRequest,['label','kind','startMs','endMs','transferBytes','result'],'INVALID_REQUEST');
   });
   return s;
  });
  return r;
 });
}
function totalBytes(requests){
 let n=0;
 for(const e of requests){if(e.transferBytes===null)return null;n+=e.transferBytes;if(!int(n))fail('SIZE_OVERFLOW');}
 return n;
}
function range(values){
 if(values.some(v=>v===null))return null;
 const n=[...values].sort((a,b)=>a-b);
 return {min:n[0],median:n[Math.max(0,Math.ceil(n.length/2)-1)],max:n[n.length-1]};
}
function artifactGroups(raw){
 const map=new Map();
 for(const x of arr(raw,4096,'INVALID_ARTIFACTS')){
  const a=rec(x,['label','sha256','encoding','resourceKind','comparisonDomain','classification','encodedBytes'],'INVALID_ARTIFACT');
  if(![a.label,a.comparisonDomain].every(id)||typeof a.sha256!=='string'||!/^[a-f0-9]{64}$/.test(a.sha256)||
    !['identity','gzip','br'].includes(a.encoding)||!['script','style','font','image','wasm','other'].includes(a.resourceKind)||
    a.classification!=='public-static'||!int(a.encodedBytes)||a.encodedBytes===0||map.has(a.label))fail('INVALID_ARTIFACT');
  map.set(a.label,a);
 }
 // The adapter explicitly asserts comparable public artifacts. Distinct content
 // encodings, resource kinds and comparison domains never join.
 return [...groupBy([...map.values()],a=>key(a.sha256,a.encoding,a.resourceKind,a.comparisonDomain,a.encodedBytes)).values()]
  .filter(g=>g.length>1).map(g=>g.sort((a,b)=>cmp(a.label,b.label))).sort((a,b)=>cmp(a[0].label,b[0].label));
}
function budgetMap(raw,groups){
 const out=new Map(),valid=new Set(groups.flatMap(g=>g.steps.map(s=>key(g.caseId,g.profileId,s.id))));
 for(const x of arr(raw,4096,'INVALID_BUDGETS')){
  const b=rec(x,['caseId','profileId','checkpointId','maxInitiatedRequests','maxInitiatedTransferBytes','maxReadyMs'],'INVALID_BUDGET');
  if(![b.caseId,b.profileId,b.checkpointId].every(id))fail('INVALID_BUDGET');
  const k=key(b.caseId,b.profileId,b.checkpointId);
  if(!valid.has(k)||out.has(k))fail('UNKNOWN_OR_DUPLICATE_BUDGET_GROUP');
  const metrics=['maxInitiatedRequests','maxInitiatedTransferBytes','maxReadyMs'].filter(p=>own(b,p));
  if(!metrics.length||metrics.some(p=>!(p==='maxReadyMs'?ms(b[p]):int(b[p]))))fail('INVALID_BUDGET');
  out.set(k,b);
 }
 return out;
}
function graphReviews(rawGraph,rawAliases,buildId,journeyId){
 if(rawGraph===undefined){if(rawAliases!==undefined)fail('GRAPH_REQUIRED');return [];}
 const g=rec(rawGraph,['journeyId','buildId','contractId','checkpoints','nodes'],'INVALID_GRAPH');
 if(g.journeyId!==journeyId||g.buildId!==buildId)fail('GRAPH_IDENTITY_MISMATCH');
 g.checkpoints=arr(g.checkpoints,32,'INVALID_CHECKPOINTS',2);
 g.nodes=arr(g.nodes,256,'INVALID_NODES',1).map(raw=>{
  const n=rec(raw,['id','effect','deferable','baselineStage','latestStage','encodedBytes','deps'],'INVALID_NODE');
  n.deps=arr(n.deps,256,'INVALID_DEPS');return n;
 });
 generateJourneyPlans({...g,maxPlans:1});
 const checkpoints=g.checkpoints,nodes=new Map(g.nodes.map(n=>[n.id,n])),seen=new Set(),rows=[];
 for(const raw of arr(rawAliases??[],256,'INVALID_WORK_ALIASES')){
  const a=rec(raw,['nodeId','workAlias','comparisonDomain'],'INVALID_WORK_ALIAS');
  if(![a.nodeId,a.workAlias,a.comparisonDomain].every(id)||seen.has(a.nodeId)||!nodes.has(a.nodeId))fail('INVALID_WORK_ALIAS');
  seen.add(a.nodeId);
  const n=nodes.get(a.nodeId);
  rows.push({...a,effect:n.effect,stage:n.baselineStage,deps:[...n.deps].sort(cmp)});
 }
 return [...groupBy(rows,a=>key(a.workAlias,a.comparisonDomain,a.effect,a.stage,a.deps.join(','))).values()]
  .filter(g=>g.length>1).map(g=>({kind:'same-declared-work-review',nodes:g.map(n=>n.nodeId).sort(cmp),effect:g[0].effect,
   checkpointId:checkpoints[g[0].stage],evidence:'declaration-only'})).sort((a,b)=>cmp(a.nodes[0],b.nodes[0]));
}
function finding(kind,labels,values,extra={}){
 return {kind,labels:[...labels].sort(cmp),samples:values.length,evidence:'repeatable-observation',observed:range(values),...extra};
}

/** Audit bounded, application-aliased traces and declared graph/artifact
 * metadata. Reports opportunities for review, never authorship, equivalence,
 * estimated savings, authorization, reordering or removal. */
export function auditWaste(input){
 const cfg=rec(input,['buildId','journeyId','runs','artifacts','budgets','graph','workAliases','minSamples','largeTransferBytes','maxFindingsPerCheckpoint'],'INVALID_CONFIG');
 const {buildId,journeyId}=cfg;
 const minSamples=cfg.minSamples??3,large=cfg.largeTransferBytes??65536,limit=cfg.maxFindingsPerCheckpoint??100;
 if(![buildId,journeyId].every(id)||!int(minSamples)||minSamples<2||minSamples>MAX_RUNS||!int(large)||large<1||
   !int(limit)||limit<1||limit>200)fail('INVALID_CONFIG');
 const runs=traceCopies(cfg.runs);
 // Reuse the canonical Journey validation: catches malformed timing, duplicate
 // pairs, capture incompleteness, mixed step sequences and raw URL labels.
 const journey=auditJourney({journeyId,runs,minSamples,minBytes:large});
 const artifacts=artifactGroups(cfg.artifacts??[]);
 const budgets=budgetMap(cfg.budgets??[],journey.groups);
 const traceGroups=groupBy(runs,r=>key(r.caseId,r.profileId));
 const groups=journey.groups.map(g=>{
  const rs=traceGroups.get(key(g.caseId,g.profileId));
  const settled=rs.filter(r=>r.completed&&r.errors===0&&r.steps.every(s=>s.requests.every(e=>e.result==='ok')));
  const ready=settled.length===rs.length&&rs.length>=minSamples;
  const steps=g.steps.map((s,i)=>{
   const samples=rs.map(r=>r.steps[i]);
   const initiated=samples.map(s=>s.requests.filter(e=>e.startMs<=s.readyMs));
   const observed={readyMs:range(samples.map(s=>s.readyMs-s.startMs)),
    initiatedRequests:range(initiated.map(es=>es.length)),initiatedTransferBytes:range(initiated.map(totalBytes)),
    unknownTransferSamples:initiated.filter(es=>es.some(e=>e.transferBytes===null)).length};
   const findings=[];
   if(ready){
    const labelsBySample=initiated.map(es=>groupBy(es,e=>key(e.kind,e.label)));
    for(const [k,first] of labelsBySample[0]){
     const label=first[0].label,kind=first[0].kind;
     // Writes and unclassified work never become optimization candidates.
     if(kind!=='asset'&&kind!=='read')continue;
     const es=labelsBySample.map(m=>m.get(k));if(es.some(x=>x===undefined))continue;
     const counts=es.map(x=>x.length),bytes=es.map(totalBytes);
     if(kind==='read'&&counts.every(n=>n>1))findings.push(finding('repeated-read-review',[label],counts,{unit:'requests',observedTransferBytes:range(bytes)}));
     if(es.every((x,j)=>x.some(e=>e.endMs>samples[j].readyMs))){
      const lag=es.map((x,j)=>Math.max(...x.map(e=>e.endMs-samples[j].readyMs)));
      findings.push(finding('late-completion-review',[label],lag,{unit:'ms-after-ready'}));
     }
     if(bytes.every(x=>x!==null&&x>=large))findings.push(finding('large-transfer-review',[label],bytes,{unit:'bytes'}));
    }
    for(const members of artifacts){
     const transferred=[];
     for(const a of members){
      const seen=labelsBySample.map(m=>m.get(key('asset',a.label)));
      // At least one successful observed transfer with nonzero known bytes in
      // every sample; cache hits or unknown sizes cannot prove duplicate wire work.
      if(seen.every(es=>es?.some(e=>e.transferBytes!==null&&e.transferBytes>0)))transferred.push({a,seen});
     }
     if(transferred.length>=2){
      const bytes=initiated.map((_,j)=>totalBytes(transferred.flatMap(t=>t.seen[j])));
      findings.push(finding('duplicate-content-review',transferred.map(t=>t.a.label),bytes,
       {unit:'bytes',encodedArtifactBytes:transferred[0].a.encodedBytes,artifactCount:transferred.length}));
     }
    }
    const b=budgets.get(key(g.caseId,g.profileId,s.id));
    if(b)for(const [field,metric,unit] of [['maxReadyMs','readyMs','ms'],['maxInitiatedRequests','initiatedRequests','requests'],['maxInitiatedTransferBytes','initiatedTransferBytes','bytes']]){
     const value=observed[metric];
     if(own(b,field)&&value!==null&&value.min>b[field])findings.push({kind:'budget-breach-review',labels:[],metric,unit,limit:b[field],observed:value,samples:rs.length,evidence:'repeatable-observation'});
    }
   }
   findings.sort((a,b)=>cmp(a.kind,b.kind)||cmp(a.labels.join('|'),b.labels.join('|'))||cmp(a.metric??'',b.metric??''));
   return {checkpointId:s.id,observed:ready?observed:null,findings:findings.slice(0,limit),omittedFindings:Math.max(0,findings.length-limit)};
  });
  return {caseId:g.caseId,profileId:g.profileId,samples:rs.length,settledSuccessful:settled.length,
   status:ready?'reviewable':settled.length!==rs.length?'incomplete-or-error':'insufficient-samples',steps};
 }).sort((a,b)=>cmp(key(a.caseId,a.profileId),key(b.caseId,b.profileId)));
 return freeze({schema:'pulse-waste-audit/v1',buildId,journeyId,mode:'review-only',evidence:'observed-and-declared-review-not-ai-authorship-or-removal',
   groups,declaredGraphReviews:graphReviews(cfg.graph,cfg.workAliases,buildId,journeyId)});
}
