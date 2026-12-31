/** Real Chromium + isolated fixture HTTP server. Artificial resource sizes
 * and latency, not a benchmark of TEZAM or arbitrary websites. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {searchJourneyGraph} from '../src/journey-planner.mjs';
import {searchWitnessedJourneyGraph} from '../src/execution-witness.mjs';
const witnessed=process.argv.includes('--witnessed');
const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/journey-graph-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const graph={journeyId:'checkout-browser',buildId:'fixture-v08',contractId:'fixture-cart-v1',checkpoints:['catalog-ready','cart-ready'],nodes:[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'catalog',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:500,deps:['auth']},
 {id:'price',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:500,deps:['catalog']},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:70000,deps:[]},
 {id:'recommendations',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:80000,deps:['catalog']},
 {id:'summary',effect:'read',deferable:false,baselineStage:1,latestStage:1,encodedBytes:300,deps:['price']}
]};
const fixtures=[{caseId:'normal',profileId:'slow4g',split:'train',fixture:{sku:'A-1',price:89,currency:'BYN'}},
 {caseId:'holdout',profileId:'slow4g',split:'holdout',fixture:{sku:'B-9',price:145.5,currency:'RUB'}}];
const sessions=new Map(),assets=new Map(graph.nodes.filter(n=>n.effect==='asset').map(n=>[n.id,randomBytes(n.encodedBytes)]));
const modules=new Map(await Promise.all(['journey-planner.mjs','journey.mjs','journey-selector.mjs','verify.mjs','execution-witness.mjs'].map(async n=>['/'+n,await readFile(new URL('../src/'+n,import.meta.url))])));
const script=String.raw
`
import {createJourneyStageRunner} from '/journey-planner.mjs';
import {createWitnessedJourneyRunner} from '/execution-witness.mjs';
const {graph,plan}=window.config;const sid=location.pathname.split('/')[1];const root=document.querySelector('main');
const runner=(window.config.witnessed?createWitnessedJourneyRunner:createJourneyStageRunner)({graph,plan,concurrency:4,runTask:async(n,{signal})=>{
  const r=await fetch('/'+sid+'/read/'+n.id,{cache:'no-store',signal});
  if(!r.ok)throw Error('Read failed');
  return n.effect==='asset'?r.arrayBuffer():r.json();
}});
try{
 await runner.runStage('catalog-ready');
 const item=runner.read('catalog'),price=runner.read('price');
 const name=document.createElement('h1');name.textContent=item.sku;name.id='sku';
 const cost=document.createElement('p');cost.textContent=String(price.price);cost.id='price';
 const currency=document.createElement('span');currency.textContent=price.currency;currency.id='currency';
 const button=document.createElement('button');button.textContent='Add to cart';
 root.append(name,cost,currency,button);
 window.readyMs=performance.now();document.body.dataset.ready='true';
 button.onclick=async()=>{
  button.disabled=true;
  try {
   // All deferred work still completes before the final checkpoint; the cart
   // POST is the actual UI action, never a synthetic write by the replay.
   const [_,receipt]=await Promise.all([runner.runStage('cart-ready'),fetch('/'+sid+'/cart',{method:'POST',
     headers:{'Content-Type':'application/json'},body:JSON.stringify({sku:item.sku,quantity:1})}).then(async r=>{if(!r.ok)throw Error('cart');return r.json();})]);
   const summary=document.createElement('p');summary.id='receipt';summary.textContent=receipt.sku+'|'+receipt.quantity+'|'+receipt.price+'|'+receipt.currency;root.append(summary);
   window.doneMs=performance.now();window.execution=runner.receipt?.();document.body.dataset.complete='true';
  }catch{document.body.dataset.error='true';}
 };
}catch{document.body.dataset.error='true';}
`;
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1'),[sid,op,k]=url.pathname.slice(1).split('/'),s=sessions.get(sid);
 const send=(code,body,type='application/json')=>{res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'});res.end(type==='application/json'?JSON.stringify(body):body);};
 if(modules.has(url.pathname))return send(200,modules.get(url.pathname),'text/javascript');
 if(url.pathname==='/app.mjs')return send(200,script,'text/javascript');
 if(!s)return send(404,{error:'unknown'});
 if(!op)return send(200,'<!doctype html><meta charset="utf-8"><title>Pulse staged fixture</title><main></main><script>window.config='+JSON.stringify({graph,plan:s.plan,witnessed}).replaceAll('<','\\u003c')+'</script><script type="module" src="/app.mjs"></script>','text/html');
 if(op==='read'&&req.method==='GET'){
  s.reads.push(k);
  if(k==='auth')return send(200,{allowed:true});
  if(k==='catalog')return send(200,{sku:s.fixture.sku});
  if(k==='price')return send(200,{price:s.fixture.price,currency:s.fixture.currency});
  if(k==='summary')return send(200,{available:true});
  if(assets.has(k))return send(200,assets.get(k),'application/octet-stream');
 }
 if(op==='cart'&&req.method==='POST'){
  let data='';for await(const chunk of req){data+=chunk;if(data.length>2048)return send(413,{error:'large'});}
  let line;try{line=JSON.parse(data);}catch{return send(400,{error:'bad'});}
  if(line.sku!==s.fixture.sku||line.quantity!==1)return send(409,{error:'invalid'});
  const receipt={sku:s.fixture.sku,quantity:1,price:s.fixture.price,currency:s.fixture.currency};
  s.lines.push(receipt);
  // Controlled fixture latency gives the otherwise idle second stage a chance
  // to overlap background transfers; intentionally not a production estimate.
  await new Promise(r=>setTimeout(r,1400));return send(200,receipt);
 }
 return send(404,{error:'unknown'});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath,headless:true});
 const decision=await (witnessed?searchWitnessedJourneyGraph:searchJourneyGraph)({...graph,isolation:'test-fixtures-only',cases:fixtures,maxPlans:2,trainPairs:3,confirmationPairs:3,maxReplays:30,
  // This is a tiny sample used for smoke validation, not release acceptance.
  maxP95RegressionMs:120,maxP95RegressionPercent:10,
  check:(o,{fixture:f})=>o.sku===f.sku&&o.price===f.price&&o.currency===f.currency&&o.receipt===f.sku+'|1|'+f.price+'|'+f.currency&&
    o.lines.length===1&&o.lines[0].sku===f.sku&&o.lines[0].price===f.price&&o.lines[0].currency===f.currency&&o.lines[0].quantity===1&&
    JSON.stringify(o.reads)===JSON.stringify(graph.nodes.map(n=>n.id).sort()),
  replay:async({plan,fixture,signal})=>{
   const id=randomUUID(),s={plan,fixture,reads:[],lines:[]};sessions.set(id,s);
   const context=await browser.newContext(),close=()=>context.close().catch(()=>{});
   signal.addEventListener('abort',close,{once:true});
   try{
    const page=await context.newPage(),cdp=await context.newCDPSession(page);let errors=0;
    page.on('pageerror',()=>errors++);page.on('requestfailed',()=>errors++);
    await cdp.send('Network.enable');await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:100000});
    await page.goto(base+'/'+id,{waitUntil:'domcontentloaded'});
    await page.locator('body[data-ready=true]').waitFor({timeout:15000});
    await page.getByRole('button',{name:'Add to cart'}).click();
    await page.locator('body[data-complete=true]').waitFor({timeout:15000});
    const v=await page.evaluate(()=>({sku:document.querySelector('#sku').textContent,price:Number(document.querySelector('#price').textContent),
     currency:document.querySelector('#currency').textContent,receipt:document.querySelector('#receipt').textContent,readyMs:window.readyMs,doneMs:window.doneMs,execution:window.execution}));
    return {completed:true,errors,elapsedMs:v.doneMs,execution:v.execution,steps:[{id:'catalog-ready',startMs:0,readyMs:v.readyMs},{id:'cart-ready',startMs:v.readyMs,readyMs:v.doneMs}],
     outcome:{sku:v.sku,price:v.price,currency:v.currency,receipt:v.receipt,lines:structuredClone(s.lines),reads:[...s.reads].sort()}};
   }finally{signal.removeEventListener('abort',close);await close();sessions.delete(id);}
  }
 });
 console.log(JSON.stringify({fixture:'synthetic local browser fixture, not TEZAM; actual button and server ledger; all reads completed',decision},null,2));
 assert(decision.decision,'selector did not run');
 // A noisy browser may legitimately reject every candidate; never assert speed
 // as success. The result above includes the actual bound and release decision.
 assert(decision.status!=='blocked'||decision.reason==='CONFIRMATION_FAILED','invalid benchmark');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
