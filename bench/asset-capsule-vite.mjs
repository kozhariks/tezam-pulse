/** Real Vite build of a synthetic app, using an installed Vite requested by
 * the caller (no package download). It exercises monorepo-safe source
 * identifiers, independent build entries, code splitting and emitted plans.
 * The computed transfer times are model predictions, not browser timings. */
import {mkdtemp, mkdir, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {pulseAssetCapsuleVite} from '../src/vite-asset-capsule.mjs';
import {selectAssetCapsule} from '../src/asset-capsule.mjs';
import assert from 'node:assert/strict';
const location=process.argv[2];
if(!location)throw new Error('Pass the absolute path to installed vite/dist/node/index.js');
const {build}=await import(pathToFileURL(path.resolve(location)).href);
const root=await mkdtemp(path.join(tmpdir(),'pulse-vite-fixture-'));
const src=path.join(root,'src');await mkdir(src);
const write=(name,body)=>writeFile(path.join(src,name),body,'utf8');
const payload=n=>Array.from({length:n},(_,i)=>createHash('sha256').update('pulse-fixture-'+i).digest('hex')).join('');
await write('shared.js',"export function mount(){document.body.textContent='Catalog ready';return 'catalog-ready';}");
await write('heavy.js',"export const details="+JSON.stringify(payload(9000))+";export function openDetails(){return details.length;}");
await write('legacy.js',"import {mount} from './shared.js';import {openDetails} from './heavy.js';export const ready=mount();window.openDetails=openDetails;");
await write('shell.js',"import {mount} from './shared.js';export const ready=mount();window.openDetails=async()=> (await import('./heavy.js')).openDetails();");
await writeFile(path.join(root,'index.html'),'<!doctype html><meta charset="utf-8"><body></body>');
const routes=[{id:'catalog',baseline:'legacy',budgetBytes:220000,variants:[
 {id:'legacy',verified:true,entryKeys:['src/legacy.js']},
 {id:'shell',verified:true,entryKeys:['src/shell.js']},
]}];
const buildId='fixture-real-vite';
await build({configFile:false,root,logLevel:'warn',plugins:[pulseAssetCapsuleVite({routes,buildId})],
  build:{outDir:'dist',rollupOptions:{input:{legacy:path.join(src,'legacy.js'),shell:path.join(src,'shell.js')}}}});
const plan=JSON.parse(await readFile(path.join(root,'dist','.vite','pulse-asset-capsules.json'),'utf8'));
const manifest=JSON.parse(await readFile(path.join(root,'dist','.vite','manifest.json'),'utf8'));
const [legacy,shell]=plan.routes[0].variants;
assert.ok(legacy.bytes.totalEncodedBytes>200000);
assert.ok(shell.bytes.totalEncodedBytes<legacy.bytes.totalEncodedBytes);
assert.ok(!shell.required.some(x=>x.path===manifest['src/heavy.js']?.file));
const baseURL=pathToFileURL(path.join(root,'dist')+path.sep);
let state;
globalThis.document={body:{set textContent(v){state=v;}}};globalThis.window={};
let entry=await import(new URL(manifest['src/legacy.js'].file,baseURL));
assert.equal(state,'Catalog ready');
const legacyDetail=await window.openDetails();
state=undefined;globalThis.window={};
entry=await import(new URL(manifest['src/shell.js'].file,baseURL));
assert.equal(state,'Catalog ready');assert.equal(await window.openDetails(),legacyDetail);
console.log(JSON.stringify({fixture:'real Vite compilation and ESM execution; not TEZAM',
  legacyBytes:legacy.bytes.totalEncodedBytes,shellBytes:shell.bytes.totalEncodedBytes,
  sameActionAndDeferredDetail:true,profiles:[{downKbps:20000,rttMs:40},{downKbps:1600,rttMs:300},{downKbps:250,rttMs:450}].map(network=>({network,...selectAssetCapsule({plan,routeId:'catalog',buildId,enabled:true,network})}))},null,2));
