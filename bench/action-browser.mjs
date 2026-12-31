/** Isolated browser/HTTP fixture. Uses installed Playwright and local Chromium
 * only; never contacts TEZAM or external endpoints. Every replay gets a fresh
 * server-side ledger and browser context. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {compileActionGraph,applyActionGraph} from '../src/action-compiler.mjs';
import {selectJourneyOptimization} from '../src/journey-selector.mjs';

const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/action-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const nodes=[
 {id:'auth',effect:'read',deferable:false,encodedBytes:200},
 {id:'shell',effect:'local',deferable:false,encodedBytes:0},
 {id:'catalog',effect:'read',deferable:true,encodedBytes:1000,deps:['auth']},
 {id:'pricing',effect:'read',deferable:true,encodedBytes:500,deps:['catalog']},
 {id:'stock',effect:'read',deferable:true,encodedBytes:500,deps:['catalog']},
 {id:'reviews',effect:'asset',deferable:true,encodedBytes:60000,deps:['catalog']},
 {id:'recommendations',effect:'asset',deferable:true,encodedBytes:90000,deps:['catalog']},
 {id:'hero',effect:'asset',deferable:true,encodedBytes:100000}
];
const mandatoryRoots=['shell'];
const buildId='fixture-browser-v1',actionId='add-to-cart',contractId='cart-contract-v1';
const fixtures=[
 {id:'normal',split:'train',fixture:{allowed:true,inStock:true,sku:'S-1',price:1200,currency:'BYN'}},
 {id:'blocked',split:'train',fixture:{allowed:false,inStock:true,sku:'S-2',price:500,currency:'BYN'}},
 {id:'soldout',split:'train',fixture:{allowed:true,inStock:false,sku:'S-3',price:800,currency:'BYN'}},
 {id:'holdout',split:'holdout',fixture:{allowed:true,inStock:true,sku:'S-4',price:650,currency:'EUR'}},
];
function check({observation:o,effects:e},f){
 const expected=f.allowed?(f.inStock?'added':'sold-out'):'denied';
 return o.status===expected&&e.count===(expected==='added'?1:0)&&
  (expected==='denied'?o.sku===null:o.sku===f.sku&&o.price===f.price&&o.currency===f.currency&&o.inStock===f.inStock)&&
  (expected==='added'?e.lines.length===1&&e.lines[0].sku===f.sku&&e.lines[0].price===f.price&&e.lines[0].currency===f.currency&&e.lines[0].quantity===1:e.lines.length===0);
}
const cases=fixtures.map(x=>({...x,check}));
const sessions=new Map();
const blobs=new Map(nodes.filter(n=>n.effect==='asset').map(n=>[n.id,randomBytes(n.encodedBytes)]));
const schedulerSource=await readFile(new URL('../src/scheduler.mjs',import.meta.url));
const appScript=`
import {PulseScheduler} from '/scheduler.mjs';
const runId=location.pathname.split('/')[1];const root=document.getElementById('root');
const cfg=window.fixtureConfig;const trace=new Set();let state={status:'loading',sku:null,price:null,currency:null,inStock:null};
window.pulseFixture={snapshot:()=>state,trace:()=>[...trace],readyMs:null,actionMs:null};
function html(el,text){const x=document.createElement(el);x.textContent=text;return x;}
const tasks=cfg.nodes.map(n=>({id:n.id,deps:n.deps,priority:cfg.criticalIds.includes(n.id)?'critical':'background',
 run:async({signal})=>{
   if(n.id==='shell')return {exists:true};
   const r=await fetch('/'+runId+'/read/'+n.id,{signal,cache:'no-store'});
   if(!r.ok)throw Error('fixture read failed');
   return n.effect==='asset'?await r.arrayBuffer():await r.json();
 }}));
function render(snap){
 if(!snap.isCurrent())return;
 const read=id=>{trace.add(id);return snap.results.get(id);};
 root.replaceChildren();
 const a=read('auth');
 if(a?.allowed!==true){state={status:'denied',sku:null,price:null,currency:null,inStock:null};root.append(html('p','Access denied'));}
 else{
  const c=read('catalog'),p=read('pricing'),stock=read('stock');
  state={status:stock?.inStock===false?'sold-out':'ready',sku:c?.sku??null,price:p?.price??null,currency:p?.currency??null,inStock:stock?.inStock??null};
  root.append(html('h1',state.sku??'Missing item'),html('p',String(state.price??'missing')+' '+(state.currency??'')));
  const button=html('button','Add to cart');
  button.disabled=!(state.sku&&state.price!==null&&state.currency&&state.inStock===true);
  button.onclick=async()=>{
    button.disabled=true;
    const r=await fetch('/'+runId+'/cart',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sku:state.sku,quantity:1})});
    if(r.ok){await r.json();state={...state,status:'added'};root.append(html('p','Added'));window.pulseFixture.actionMs=performance.now();document.body.dataset.action='complete';}
    else{state={...state,status:'rejected'};window.pulseFixture.actionMs=performance.now();document.body.dataset.action='complete';}
  };
  root.append(button);
 }
 window.pulseFixture.readyMs=performance.now();document.body.dataset.ready='true';
 if(state.status==='denied'||state.status==='sold-out'){window.pulseFixture.actionMs=performance.now();document.body.dataset.action='complete';}
}
new PulseScheduler({concurrency:4}).run(tasks,{onReady:render}).catch(()=>{document.body.dataset.error='true';});
`;
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 const [id,op,kind]=url.pathname.slice(1).split('/');
 const s=sessions.get(id);
 function send(code,body,type='application/json'){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'});res.end(type==='application/json'?JSON.stringify(body):body);}
 if(url.pathname==='/scheduler.mjs')return send(200,schedulerSource,'text/javascript');
 if(url.pathname==='/fixture.mjs')return send(200,appScript,'text/javascript');
 if(!s)return send(404,{error:'unknown-fixture'});
 const f=s.fixture;
 if(op===undefined)return send(200,'<!doctype html><meta charset="utf-8"><title>Pulse independent fixture</title><div id="root"></div><script>window.fixtureConfig='+JSON.stringify({nodes,criticalIds:s.criticalIds}).replaceAll('<','\\u003c')+'</script><script type="module" src="/fixture.mjs"></script>','text/html');
 if(op==='read'&&req.method==='GET'){
  if(kind==='auth')return send(200,{allowed:f.allowed});
  if(blobs.has(kind))return send(200,blobs.get(kind),'application/octet-stream');
  // Server applies authoritative fixture access policy even if a candidate
  // accidentally schedules protected reads before auth.
  if(!f.allowed)return send(200,{denied:true});
  if(kind==='catalog')return send(200,{sku:f.sku});
  if(kind==='pricing')return send(200,{price:f.price,currency:f.currency});
  if(kind==='stock')return send(200,{inStock:f.inStock});
 }
 if(op==='cart'&&req.method==='POST'){
  let body='';for await(const c of req){body+=c;if(body.length>2048)return send(413,{error:'too-large'});}
  let input;try{input=JSON.parse(body);}catch{return send(400,{error:'invalid'});}
  if(!f.allowed||!f.inStock||input.sku!==f.sku||input.quantity!==1)return send(403,{error:'denied'});
  s.lines.push({sku:f.sku,quantity:1,price:f.price,currency:f.currency});return send(200,{ok:true});
 }
 return send(404,{error:'unknown'});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
const base='http://127.0.0.1:'+server.address().port;
async function browserReplay({fixture,criticalIds,signal},throttle=false){
 const id=randomUUID(),s={fixture,criticalIds,lines:[]};sessions.set(id,s);
 let context;
 const close=()=>{context?.close().catch(()=>{});};
 try{
  context=await browser.newContext();
  signal?.addEventListener('abort',close,{once:true});if(signal?.aborted)throw Error('aborted');
  const page=await context.newPage();
  if(throttle){const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:100000});}
  await page.goto(base+'/'+id,{waitUntil:'domcontentloaded',timeout:15000});
  await page.locator('body[data-ready=true]').waitFor({timeout:15000});
  const button=page.getByRole('button',{name:'Add to cart'});
  if(await button.count()&&await button.isEnabled())await button.click();
  const result=await page.evaluate(()=>({observation:window.pulseFixture.snapshot(),observedIds:window.pulseFixture.trace(),readyMs:window.pulseFixture.readyMs,actionMs:window.pulseFixture.actionMs,completed:document.body.dataset.action==='complete'}));
  if(!result.completed&&result.actionMs===null&&await button.count()&&!(await button.isEnabled())&&result.observation.status==='ready'){
    // A genuinely pending POST must be awaited; an incomplete candidate
    // with missing dependencies is not allowed to pass.
    if(result.observation.sku&&result.observation.price!==null&&result.observation.inStock===true){
      await page.locator('body[data-action=complete]').waitFor({timeout:15000});
      Object.assign(result,await page.evaluate(()=>({observation:window.pulseFixture.snapshot(),actionMs:window.pulseFixture.actionMs,completed:true})));
    }
  }
  return {...result,effects:{count:s.lines.length,lines:structuredClone(s.lines)}};
 }finally{signal?.removeEventListener('abort',close);if(context)await context.close().catch(()=>{});sessions.delete(id);}
}
try{
 browser=await chromium.launch({executablePath,headless:true});
 if(process.argv.includes('--journey-select')){
 const plans={baseline:nodes.map(n=>n.id),compact:['auth','shell','catalog','pricing','stock'],unsafe:['auth','shell']};
 const selected=await selectJourneyOptimization({journeyId:'cart-browser',buildId,contractId,isolation:'test-fixtures-only',cases:[{caseId:'normal',profileId:'slow4g',split:'train',fixture:fixtures[0].fixture},{caseId:'holdout',profileId:'slow4g',split:'holdout',fixture:fixtures[3].fixture}],plans:[{id:'compact'},{id:'unsafe'}],trainPairs:3,confirmationPairs:3,maxReplays:30,replayTimeoutMs:20000,check:(o,c)=>check(o,c.fixture),replay:async({planId,fixture,signal})=>{const o=await browserReplay({fixture,criticalIds:plans[planId],signal},true);return {completed:o.completed,errors:o.observation.status==='rejected'?1:0,elapsedMs:o.actionMs,steps:[{id:'ready',startMs:0,readyMs:o.readyMs},{id:'cart',startMs:o.readyMs,readyMs:o.actionMs}],outcome:{observation:o.observation,effects:o.effects}};}});
 console.log(JSON.stringify({fixture:'local synthetic browser fixture; NOT TEZAM',selected},null,2));
 assert.equal(selected.selectedPlanId,'compact');
 }else{
 const plan=await compileActionGraph({buildId,actionId,contractId,nodes,mandatoryRoots,cases,replay:browserReplay,maxReplays:160,replayTimeoutMs:20000});
 assert.ok(plan.eligible,JSON.stringify(plan));
 assert.deepEqual(plan.deferredIds,['hero','recommendations','reviews']);
 const tasks=nodes.map(n=>({...n,run:()=>null}));
 assert.ok(applyActionGraph({plan,buildId,actionId,contractId,nodes,mandatoryRoots,tasks,enabled:true}).applied);
 const runs={baseline:[],candidate:[]};
 for(let i=0;i<3;i++){
  const order=i%2?['candidate','baseline']:['baseline','candidate'];
  for(const name of order){
   const f=fixtures[0].fixture,criticalIds=name==='baseline'?nodes.map(n=>n.id):plan.criticalIds;
   const o=await browserReplay({fixture:f,criticalIds},true);
   assert.ok(o.completed&&check(o,f));runs[name].push({readyMs:Math.round(o.readyMs),actionMs:Math.round(o.actionMs)});
  }
 }
 const median=(a,k)=>a.map(x=>x[k]).sort((a,b)=>a-b)[1];
 console.log(JSON.stringify({fixture:'independent browser/HTTP app; NOT TEZAM; synthetic bytes',plan:{criticalIds:plan.criticalIds,deferredIds:plan.deferredIds,baselineEncodedBytes:plan.baselineEncodedBytes,selectedEncodedBytes:plan.selectedEncodedBytes,replayCount:plan.replayCount,rejected:plan.rejected,caseCounts:plan.caseCounts},profile:{rttMs:150,downBytesPerSecond:200000,runsPerArm:3},runs,median:{baselineReadyMs:median(runs.baseline,'readyMs'),candidateReadyMs:median(runs.candidate,'readyMs'),baselineActionMs:median(runs.baseline,'actionMs'),candidateActionMs:median(runs.candidate,'actionMs')}},null,2));
}
}finally{await browser?.close();await new Promise(r=>server.close(r));}
