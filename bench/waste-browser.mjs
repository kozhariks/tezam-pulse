/** Real resource-timing capture of a controlled fixture with explicit
 * aliases/completeness. Not arbitrary third-party URL scan or AI authorship. */
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {auditWaste} from '../src/waste-audit.mjs';
const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/waste-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const blob=randomBytes(65536),sha256=createHash('sha256').update(blob).digest('hex');
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><script>(async()=>{const go=async path=>{const r=await fetch(path,{cache:"no-store"});if(!r.ok)throw Error("fixture");return r.arrayBuffer()};const late=go("/late");await Promise.all([go("/read"),go("/read"),go("/asset-a"),go("/asset-b")]);document.querySelector("main").textContent="Ready";window.readyMs=performance.now();await late;window.doneMs=performance.now();window.complete=true;})().catch(()=>window.failed=true)</script>';
const server=createServer(async(req,res)=>{
 const send=(code,type,data)=>{res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store'});res.end(data);};
 if(req.url==='/')return send(200,'text/html',html);
 if(req.url==='/read')return send(200,'application/json','{"value":1}');
 if(req.url==='/asset-a'||req.url==='/asset-b')return send(200,'application/octet-stream',blob);
 if(req.url==='/late'){await new Promise(r=>setTimeout(r,1400));return send(200,'application/octet-stream',Buffer.alloc(32));}
 return send(404,'text/plain','unknown');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath,headless:true});const runs=[];
 for(let i=0;i<3;i++){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  try{
   const page=await context.newPage(),cdp=await context.newCDPSession(page);let errors=0;
   page.on('pageerror',()=>errors++);page.on('requestfailed',()=>errors++);
   await cdp.send('Network.enable');await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
   await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:100000});
   await page.goto(url);await page.waitForFunction(()=>window.complete===true||window.failed===true);
   const v=await page.evaluate(()=>{
    const map={'/read':{label:'catalog-read',kind:'read'},'/asset-a':{label:'asset-a',kind:'asset'},'/asset-b':{label:'asset-b',kind:'asset'},'/late':{label:'late-decoration',kind:'asset'}};
    const requests=performance.getEntriesByType('resource').filter(e=>Object.hasOwn(map,new URL(e.name).pathname))
      .map(e=>({...map[new URL(e.name).pathname],startMs:e.startTime,endMs:e.responseEnd,transferBytes:e.transferSize,result:'ok'}));
    return {readyMs:window.readyMs,doneMs:performance.now(),complete:window.complete===true&&requests.length===5&&requests.filter(r=>r.label==='catalog-read').length===2,requests};
   });
   assert.equal(v.complete,true);assert.equal(errors,0);
   runs.push({caseId:'fixture',profileId:'slow4g',pairId:'p'+i,elapsedMs:v.doneMs,errors,completed:true,
    steps:[{id:'ready',startMs:0,readyMs:v.readyMs,captureComplete:true,requests:v.requests}]});
  }finally{await context.close();}
 }
 const report=auditWaste({buildId:'fixture-v010',journeyId:'public-mobile',runs,largeTransferBytes:32768,
  artifacts:['asset-a','asset-b'].map(label=>({label,sha256,encoding:'identity',resourceKind:'other',comparisonDomain:'fixture-public',classification:'public-static',encodedBytes:blob.length})),
  budgets:[{caseId:'fixture',profileId:'slow4g',checkpointId:'ready',maxInitiatedRequests:3,maxInitiatedTransferBytes:65536}]});
 const findings=report.groups[0].steps[0].findings;
 assert(findings.some(f=>f.kind==='repeated-read-review'));assert(findings.some(f=>f.kind==='duplicate-content-review'));assert(findings.some(f=>f.kind==='late-completion-review'));assert(findings.some(f=>f.kind==='budget-breach-review'));
 console.log(JSON.stringify({fixture:'controlled real Chromium ResourceTiming, not a site-wide scan',findings},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
