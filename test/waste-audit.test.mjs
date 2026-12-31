import test from 'node:test';
import assert from 'node:assert/strict';
import {auditWaste} from '../src/waste-audit.mjs';
const request=(label,kind,startMs,endMs,transferBytes)=>({label,kind,startMs,endMs,transferBytes,result:'ok'});
const trace=(i,profileId='slow4g')=>({pairId:'p'+i,caseId:'catalog',profileId,elapsedMs:1000,errors:0,completed:true,
 steps:[{id:'open',startMs:0,readyMs:500,captureComplete:true,requests:[
  request('catalog-read','read',10,100,5000),request('catalog-read','read',200,400,7000),
  request('hero','asset',10,700,70000),request('hero-copy','asset',20,200,70000),
  request('payment','write',100,900,150000),request('payment','write',200,950,150000),
  request('after-ready','asset',600,900,100000)]}]});
const artifact=(label,patch={})=>({label,sha256:'a'.repeat(64),encoding:'gzip',resourceKind:'image',
 comparisonDomain:'catalog-public',classification:'public-static',encodedBytes:70000,...patch});
const cfg=(patch={})=>({journeyId:'store',buildId:'build1',runs:[1,2,3].map(i=>trace(i)),
 artifacts:[artifact('hero'),artifact('hero-copy')],
 budgets:[{caseId:'catalog',profileId:'slow4g',checkpointId:'open',maxInitiatedRequests:4,maxInitiatedTransferBytes:100000,maxReadyMs:450}],...patch});
const step=(r)=>r.groups[0].steps[0];
test('nominates repeat reads, slow-completing and large assets; never writes or after-ready requests',()=>{
 const r=auditWaste(cfg()),s=step(r);
 assert.equal(r.mode,'review-only');
 assert(s.findings.some(x=>x.kind==='repeated-read-review'&&x.labels[0]==='catalog-read'&&x.observed.min===2));
 assert(s.findings.some(x=>x.kind==='late-completion-review'&&x.labels[0]==='hero'&&x.observed.min===200));
 assert(s.findings.some(x=>x.kind==='large-transfer-review'&&x.labels[0]==='hero'));
 assert(!s.findings.some(x=>x.labels.includes('payment')||x.labels.includes('after-ready')));
 assert.equal(s.observed.initiatedRequests.min,6);assert.equal(s.observed.initiatedTransferBytes.min,452000);
});
test('exact comparable encoded public artifacts with repeated nonzero transfers nominate duplicate content',()=>{
 const s=step(auditWaste(cfg())),f=s.findings.find(x=>x.kind==='duplicate-content-review');
 assert.deepEqual(f.labels,['hero','hero-copy']);assert.equal(f.artifactCount,2);assert.equal(f.encodedArtifactBytes,70000);
 assert.equal(f.observed.median,140000);assert.equal(f.evidence,'repeatable-observation');
 assert(!JSON.stringify(s).includes('a'.repeat(64)));
});
test('same digest with different encoding, domain, type or size is not comparable',()=>{
 for(const patch of [{encoding:'br'},{resourceKind:'script'},{comparisonDomain:'other'},{encodedBytes:70001},{sha256:'b'.repeat(64)}]){
  const r=auditWaste(cfg({artifacts:[artifact('hero'),artifact('hero-copy',patch)]}));
  assert(!step(r).findings.some(x=>x.kind==='duplicate-content-review'));
 }
});
test('cache hit, missing occurrence or unknown transfer cannot establish duplicate-content wire review',()=>{
 for(const x of [0,null,'missing']){
  const c=cfg(),es=c.runs[1].steps[0].requests;
  if(x==='missing')es.splice(3,1);else es[3].transferBytes=x;
  assert(!step(auditWaste(c)).findings.some(x=>x.kind==='duplicate-content-review'));
 }
});
test('budget pressure includes writes in metrics but never calls them waste',()=>{
 const s=step(auditWaste(cfg())),f=s.findings.filter(x=>x.kind==='budget-breach-review');
 assert.equal(f.length,3);assert.deepEqual(f.map(x=>x.metric).sort(),['initiatedRequests','initiatedTransferBytes','readyMs']);
 assert(f.every(x=>x.labels.length===0));
});
test('budget breaches require every repeated sample; unknown transfer bytes are not zero',()=>{
 const c=cfg();c.runs[1].steps[0].readyMs=440;c.runs[2].steps[0].requests[4].transferBytes=null;
 const s=step(auditWaste(c));
 assert.equal(s.observed.initiatedTransferBytes,null);assert.equal(s.observed.unknownTransferSamples,1);
 assert(!s.findings.some(x=>x.kind==='budget-breach-review'&&['readyMs','initiatedTransferBytes'].includes(x.metric)));
});
test('one sample, error, incomplete journey and pending request block every observation candidate',()=>{
 for(const mutate of [c=>c.runs.splice(1),c=>c.runs[1].errors=1,c=>c.runs[1].completed=false,
  c=>{c.runs[1].steps[0].requests[0].result='pending';c.runs[1].steps[0].requests[0].endMs=null;}]){
   const c=cfg();mutate(c);const r=auditWaste(c);
   assert.notEqual(r.groups[0].status,'reviewable');assert.equal(step(r).observed,null);assert.deepEqual(step(r).findings,[]);
 }
});
test('profile groups never combine samples or inherit budgets and order is deterministic',()=>{
 const c=cfg();c.runs.push(...[1,2,3].map(i=>trace(i,'wifi')));const a=auditWaste(c);
 const b=auditWaste({...c,runs:[...c.runs].reverse(),artifacts:[...c.artifacts].reverse()});
 assert.deepEqual(a,b);assert.equal(a.groups.length,2);
 assert(a.groups.find(x=>x.profileId==='slow4g').steps[0].findings.some(x=>x.kind==='budget-breach-review'));
 assert(!a.groups.find(x=>x.profileId==='wifi').steps[0].findings.some(x=>x.kind==='budget-breach-review'));
});
test('rejects unknown budget groups, duplicate entries and bad thresholds',()=>{
 for(const budgets of [[{...cfg().budgets[0],profileId:'unknown'}],[cfg().budgets[0],cfg().budgets[0]],[{...cfg().budgets[0],maxReadyMs:-1}]]){
  assert.throws(()=>auditWaste(cfg({budgets})),/BUDGET/);
 }
});
test('strict data shapes reject raw URL aliases, extra payloads, accessors and malformed metadata',()=>{
 const mutations=[
  c=>c.runs[0].steps[0].requests[0].label='https://example.test/?secret=foo',
  c=>c.runs[0].steps[0].requests[0].body='private',
  c=>c.runs[0].steps[0].captureComplete=false,
  c=>c.artifacts[0].classification='private',
  c=>c.artifacts[0].sha256='x',
  c=>c.artifacts[0].encodedBytes=0,
  c=>c.runs.push(c.runs[0]),
  c=>c.runs[0].steps[0].requests[0].endMs=0
 ];
 for(const mutate of mutations){const c=cfg();mutate(c);assert.throws(()=>auditWaste(c));}
 const c=cfg();let called=false;Object.defineProperty(c.runs[0].steps[0].requests[0],'label',{get(){called=true;return 'hero';}});
 assert.throws(()=>auditWaste(c));assert.equal(called,false);
});
const graph=()=>({journeyId:'store',buildId:'build1',contractId:'contract1',checkpoints:['open','item'],
 nodes:[
  {id:'root',effect:'local',deferable:false,baselineStage:0,latestStage:0,encodedBytes:0,deps:[]},
  ...['first-read','second-read','different-read'].map(id=>({id,effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:100,deps:['root']})),
  {id:'later',effect:'read',deferable:false,baselineStage:1,latestStage:1,encodedBytes:100,deps:['root']}
 ]});
const aliases=()=>['first-read','second-read','different-read','later'].map(nodeId=>({nodeId,workAlias:'catalog',comparisonDomain:nodeId==='different-read'?'other':'same'}));
test('declared equal work alias, domain, effect, stage, deps nominates only explicit graph review',()=>{
 const r=auditWaste(cfg({graph:graph(),workAliases:aliases()}));
 assert.deepEqual(r.declaredGraphReviews,[{kind:'same-declared-work-review',nodes:['first-read','second-read'],effect:'read',checkpointId:'open',evidence:'declaration-only'}]);
 const g=graph();g.nodes[2].deps.push('different-read');
 assert.deepEqual(auditWaste(cfg({graph:g,workAliases:aliases()})).declaredGraphReviews,[]);
});
test('malformed or stale graph and unbound aliases fail closed',()=>{
 const g=graph();g.nodes[0].deps=['first-read'];assert.throws(()=>auditWaste(cfg({graph:g,workAliases:aliases()})));
 assert.throws(()=>auditWaste(cfg({graph:{...graph(),buildId:'stale'},workAliases:aliases()})),/GRAPH_IDENTITY_MISMATCH/);
 assert.throws(()=>auditWaste(cfg({workAliases:aliases()})),/GRAPH_REQUIRED/);
});
test('bounded findings explicitly report omissions, output deeply frozen',()=>{
 const r=auditWaste(cfg({maxFindingsPerCheckpoint:1})),s=step(r);
 assert.equal(s.findings.length,1);assert(s.omittedFindings>0);assert(Object.isFrozen(s.findings[0]));assert(Object.isFrozen(r.groups));
});
