/** Real Chromium mobile-shaped network/CDP CPU fixture. Explicitly artificial
 * public catalogue; compares precompressed conventional full JSON at the same
 * build against Pulse table/delta. No DEV/PROD or real user data. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {preparePublicDelivery,choosePublicDelivery} from '../src/public-delivery.mjs';
import {compareJourneyRuns} from '../src/journey.mjs';
const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/public-mobile-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const baseContract={classification:'public-static',schemaId:'synthetic-catalog',scopeId:'fixture-public',revision:'r1',key:'id',fields:[
 {name:'id',type:'integer',nullable:false},{name:'name',type:'string',nullable:false},{name:'category',type:'string',nullable:false},
 {name:'priceCents',type:'integer',nullable:false},{name:'quantity',type:'integer',nullable:false},{name:'available',type:'boolean',nullable:false},
 {name:'currency',type:'string',nullable:false},{name:'description',type:'string',nullable:false}
]},contract={...baseContract,revision:'r2'};
const base=Array.from({length:1200},(_,i)=>({id:i+1,name:'Catalog product '+(i+1),category:'Category '+(i%12),
 priceCents:399+(i*137)%10981,quantity:i%37,available:i%37>0,currency:'BYN',description:'Public fixture product specification '+(i%15)}));
const rows=base.map((r,i)=>i%100===0?{...r,priceCents:r.priceCents+100}:r);
const prepared=await preparePublicDelivery({contract,rows,base:{contract:baseContract,rows:base},mode:'precomputed'});
const basePrepared=await preparePublicDelivery({contract:baseContract,rows:base});
const best=(p,f)=>p.variants.filter(v=>v.format===f).sort((a,b)=>a.wireBytes-b.wireBytes)[0];
const variants={json:best(prepared,'json'),table:best(prepared,'table'),delta:best(prepared,'delta'),base:best(basePrepared,'json')};
assert(variants.delta&&variants.table);
const modules=new Map(await Promise.all(['public-packet.mjs','verify.mjs'].map(async n=>['/'+n,await readFile(new URL('../src/'+n,import.meta.url))])));
const script=String.raw
`
import {unpackPublicTable,applyPublicTableDelta,hashPublicTable} from '/public-packet.mjs';
const {contract,baseContract}=window.cfg;
let cached,latest,start,actionMs;
window.preload=async()=>{const r=await fetch('/data/base',{cache:'no-store'});if(!r.ok)throw Error('base');cached=await r.json();};
window.load=async format=>{
 start=performance.now();const r=await fetch('/data/'+format,{cache:'no-store'});if(!r.ok)throw Error('data');
 const text=await r.text(),networkMs=performance.now()-start,parseStart=performance.now();
 const parsed=JSON.parse(text);
 latest=format==='json'?parsed:format==='table'?unpackPublicTable({contract,packet:parsed}):
   (await applyPublicTableDelta({baseContract,targetContract:contract,baseRows:cached,delta:parsed})).rows;
 const decodeMs=performance.now()-parseStart;
 const root=document.querySelector('main');root.replaceChildren();
 for(const x of latest.slice(0,24)){
  const e=document.createElement('button');e.textContent=x.name+' '+x.priceCents+' '+x.currency;e.dataset.id=x.id;
  e.onclick=()=>{const selected=document.querySelector('#selected');selected.textContent=x.id+'|'+x.priceCents+'|'+x.currency;actionMs=performance.now()-start;};root.append(e);
 }
 return {readyMs:performance.now()-start,networkMs,decodeMs};
};
window.finish=async()=>({actionMs,digest:await hashPublicTable({contract,rows:latest}),count:latest.length,chosen:document.querySelector('#selected').textContent});
`;
const server=createServer((req,res)=>{
 if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});return res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><p id="selected"></p><script>window.cfg='+JSON.stringify({contract,baseContract})+'</script><script type="module" src="/app.mjs"></script>');}
 if(req.url==='/app.mjs'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(script);}
 if(modules.has(req.url)){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(modules.get(req.url));}
 const f=req.url?.startsWith('/data/')?req.url.slice(6):null,v=Object.hasOwn(variants,f)?variants[f]:null;if(v){
  res.writeHead(200,{'Content-Type':'application/json','Content-Length':v.wireBytes,'Cache-Control':'no-store',...(v.encoding!=='identity'?{'Content-Encoding':v.encoding}:{})});return res.end(v.body);
 }
 res.writeHead(404);res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
const profiles={slow4g:{latency:150,downloadThroughput:200000,uploadThroughput:100000},slow2g:{latency:300,downloadThroughput:16000,uploadThroughput:8000}};
const stat=(xs,k)=>{const a=xs.map(x=>x[k]).sort((a,b)=>a-b);return {p50:a[Math.floor(a.length/2)],p95:a[Math.ceil(a.length*.95)-1]};};
const results=[];let browser;
async function run(format,profile,warm){
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
 try{
  const page=await context.newPage();let errors=0;page.on('pageerror',()=>errors++);page.on('requestfailed',()=>errors++);
  await page.goto(url);await page.waitForFunction(()=>typeof window.load==='function');
  if(warm)await page.evaluate(()=>window.preload());
  const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  await cdp.send('Network.emulateNetworkConditions',{offline:false,...profiles[profile]});
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
  const v=await page.evaluate(f=>window.load(f),format);
  await page.getByRole('button',{name:new RegExp('^Catalog product 1 ')}).click();
  const outcome=await page.evaluate(()=>window.finish());
  assert.equal(outcome.digest,prepared.targetDigest);assert.equal(outcome.count,rows.length);
  assert.equal(outcome.chosen,'1|'+rows[0].priceCents+'|BYN');assert.equal(errors,0);
  return {...v,actionMs:outcome.actionMs,outcome:{digest:outcome.digest,count:outcome.count,chosen:outcome.chosen}};
 }finally{await context.close();}
}
try{
 browser=await chromium.launch({executablePath,headless:true});
 for(const profile of Object.keys(profiles))for(const format of ['table','delta']){
   const arms={json:[],[format]:[]};
   for(let i=0;i<3;i++)for(const f of i%2?[format,'json']:['json',format])arms[f].push(await run(f,profile,format==='delta'));
   const summary=Object.fromEntries(Object.entries(arms).map(([f,xs])=>[f,{wireBytes:variants[f].wireBytes,encoding:variants[f].encoding,readyMs:stat(xs,'readyMs'),actionMs:stat(xs,'actionMs'),decodeMs:stat(xs,'decodeMs')}]));
   const gain=(summary.json.actionMs.p50-summary[format].actionMs.p50)/summary.json.actionMs.p50*100;
   const caseId=format==='table'?'cold':'warm';
   const captured=xs=>xs.map((r,i)=>({pairId:'pair'+i,caseId,profileId:profile,elapsedMs:r.actionMs,completed:true,errors:0,steps:[{id:'catalog-ready',startMs:0,readyMs:r.readyMs},{id:'inspect-action',startMs:r.readyMs,readyMs:r.actionMs}],outcome:r.outcome}));
   const gate=compareJourneyRuns({journeyId:'public-mobile-fixture',referenceBuild:'fixture-v010',candidateBuild:'fixture-v010',contractId:'public-catalog-v1',requiredGroups:[{caseId,profileId:profile}],reference:captured(arms.json),candidate:captured(arms[format]),minPairs:3,check:o=>o.digest===prepared.targetDigest&&o.count===rows.length&&o.chosen==='1|'+rows[0].priceCents+'|BYN'});
   const acceptedEncodings=[...new Set([summary.json.encoding,summary[format].encoding])];
   const modeled=choosePublicDelivery({prepared,enabled:true,approvedVariantIds:gate.eligible?[variants[format].id]:[],acceptedEncodings,acceptedFormats:['json',format],clientBase:format==='delta'?{revision:prepared.baseRevision,digest:prepared.baseDigest}:undefined,network:{downKbps:profiles[profile].downloadThroughput*8/1000},decodeMs:{[variants.json.id]:summary.json.decodeMs.p50,[variants[format].id]:summary[format].decodeMs.p50}});
   results.push({smokeGate:gate.reason,smokeEligible:gate.eligible,modeledChoice:modeled.id,modeledReason:modeled.reason,profile,scenario:format==='table'?'cold-full-snapshot':'warm-version-refresh',format,summary,gainPercent:gain});
 }
 console.log(JSON.stringify({fixture:'1200 artificial public products, 12 price changes; shaped real Chromium, 4x CPU, 390x844, 3 paired repeats; not a physical phone or TEZAM',
  representationBytes:prepared.variants.map(({id,wireBytes,jsonBytes})=>({id,wireBytes,jsonBytes})),results},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
