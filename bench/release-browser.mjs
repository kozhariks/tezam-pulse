/** Cross-runtime signature fixture. Real Node-generated P-256 signature
 * verified in real Chromium WebCrypto against a digest of explicit sources.
 * Synthetic timings only; this checks interop, not deployment approval. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {searchWitnessedJourneyGraph,createWitnessedJourneyRunner} from '../src/execution-witness.mjs';
import {signJourneyRelease} from '../src/release-certificate.mjs';
import {hashPulseBuild} from '../src/build-fingerprint.mjs';
const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/release-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const graph={journeyId:'release-checkout',buildId:'fixture-v09',contractId:'contract1',checkpoints:['open','cart'],nodes:[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:70000,deps:[]}]};
const cases=[{caseId:'train',profileId:'slow4g',split:'train',fixture:1},{caseId:'holdout',profileId:'slow4g',split:'holdout',fixture:2}];
const selection=await searchWitnessedJourneyGraph({...graph,cases,isolation:'test-fixtures-only',trainPairs:3,confirmationPairs:30,
 check:(o,c)=>o.price===c.fixture,replay:async({plan,fixture})=>{
  const r=createWitnessedJourneyRunner({graph,plan,runTask:()=>null});await r.runStage('open');await r.runStage('cart');const execution=r.receipt();r.dispose();
  const elapsedMs=plan.id==='baseline'?1000:700;return {completed:true,elapsedMs,errors:0,steps:[{id:'open',startMs:0,readyMs:elapsedMs-200},{id:'cart',startMs:elapsedMs-200,readyMs:elapsedMs}],outcome:{price:fixture},execution};
 }});
const names=['journey-planner.mjs','journey.mjs','journey-selector.mjs','verify.mjs','execution-witness.mjs','release-certificate.mjs'];
const root=fileURLToPath(new URL('../src/',import.meta.url));
const manifest=await hashPulseBuild({root,buildId:graph.buildId,paths:names});
const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const publicJwk=await crypto.subtle.exportKey('jwk',keys.publicKey),now=Date.now();
const certificate=await signJourneyRelease({graph,selection,buildDigest:manifest.buildDigest,scopeId:'fixture',keyId:'ephemeral-ci',
 privateKey:keys.privateKey,issuedAtMs:now,expiresAtMs:now+60000});
const modules=new Map(await Promise.all(names.map(async n=>['/'+n,await readFile(new URL('../src/'+n,import.meta.url))])));
const server=createServer((req,res)=>{
 if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<!doctype html><title>Pulse crypto fixture</title>');}
 if(modules.has(req.url)){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(modules.get(req.url));}
 res.writeHead(404);res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await chromium.launch({executablePath,headless:true});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
 const result=await page.evaluate(async({graph,certificate,publicJwk,digest,now})=>{
  const {verifyJourneyRelease}=await import('/release-certificate.mjs');
  const publicKey=await crypto.subtle.importKey('jwk',publicJwk,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const cfg={graph,certificate,enabled:true,expectedBuildDigest:digest,expectedScopeId:'fixture',expectedKeyId:'ephemeral-ci',publicKey,nowMs:now+1};
  const correct=await verifyJourneyRelease(cfg);
  const tampered=structuredClone(certificate);tampered.payload.selection.decision.confirmation.groups[0].pairs++;
  const wrong=await verifyJourneyRelease({...cfg,certificate:tampered});
  const stale=await verifyJourneyRelease({...cfg,expectedBuildDigest:'f'.repeat(64)});
  const expired=await verifyJourneyRelease({...cfg,nowMs:now+60000});
  return {correct:{applied:correct.applied,reason:correct.reason},tampered:{applied:wrong.applied,reason:wrong.reason},
   stale:{applied:stale.applied,reason:stale.reason},expired:{applied:expired.applied,reason:expired.reason}};
 },{graph,certificate,publicJwk,digest:manifest.buildDigest,now});
 assert.equal(result.correct.applied,true);assert.equal(result.tampered.reason,'SIGNATURE_INVALID');assert.equal(result.stale.applied,false);assert.equal(result.expired.applied,false);
 console.log(JSON.stringify({fixture:'Chrome WebCrypto interoperability, synthetic replay timings; not a production certificate',result,filesHashed:manifest.files.length},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
