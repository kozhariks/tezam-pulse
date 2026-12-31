import test from 'node:test';
import assert from 'node:assert/strict';
import {compileAssetCapsules,normalizeViteGraph,selectAssetCapsule,compactAssetDecision} from '../src/asset-capsule.mjs';
import {pulseAssetCapsuleVite} from '../src/vite-asset-capsule.mjs';
const m={
 '/legacy.html':{file:'assets/legacy.js',imports:['../../core/shared.ts','heavy'],isEntry:true},
 'shell.html':{file:'assets/shell.js',imports:['../../core/shared.ts'],dynamicImports:['heavy'],isEntry:true},
 '../../core/shared.ts':{file:'assets/shared.js',css:['assets/base.css']},
 heavy:{file:'assets/heavy.js',assets:['assets/picture.webp']},
};
const sizes={'assets/legacy.js':20000,'assets/shell.js':10000,'assets/shared.js':180000,'assets/base.css':10000,'assets/heavy.js':400000,'assets/picture.webp':20000};
const routes=[{id:'catalog',baseline:'legacy',budgetBytes:220000,variants:[
 {id:'legacy',verified:true,entryKeys:['/legacy.html']},{id:'shell',verified:true,entryKeys:['shell.html']},
]}];
const buildId='build-1';
const compile=(o={})=>compileAssetCapsules({manifest:m,routes,encodedSizes:sizes,buildId,...o});
const select=(o={})=>selectAssetCapsule({plan:compile(),routeId:'catalog',buildId,enabled:true,network:{downKbps:250,rttMs:450},...o});
test('source identifiers are opaque, shared static and CSS retained, dynamic only candidate',()=>{
 const plan=compile(),[legacy,shell]=plan.routes[0].variants;
 assert.equal(legacy.bytes.totalEncodedBytes,630000);
 assert.equal(shell.bytes.totalEncodedBytes,200000);
 assert.equal(shell.budget.status,'within');
 assert.equal(shell.deferredCandidateCount,3);
 assert.deepEqual(new Set(shell.required.map(a=>a.path)),new Set(['assets/shell.js','assets/shared.js','assets/base.css']));
 assert.ok(!JSON.stringify(plan).includes('../../core'));
 assert.equal(select().variantId,'shell');
 assert.equal(select().estimatedSavingsMs,13760);
});
test('same manifest source identifiers cannot be output traversal or URL',()=>{
 for(const bad of ['../evil.js','https://evil.example/x.js','%2e%2e/evil.js','//evil.js']){
  assert.throws(()=>compile({manifest:{...m,heavy:{file:bad}}}),/UNSAFE_OUTPUT_PATH/);
 }
 assert.throws(()=>compile({manifest:{...m,heavy:{file:'safe.js',css:['../evil.css']}}}),/UNSAFE_PATH/);
});
test('all references validated incl unselected',()=>assert.throws(()=>normalizeViteGraph({...m,heavy:{file:'safe.js',dynamicImports:['missing']}}),/MISSING_SOURCE_EDGE/));
test('disabled, out of date build, missing network, unapproved variant fallback',()=>{
 assert.equal(select({enabled:false}).variantId,'legacy');
 assert.equal(select({buildId:'old'}).reason,'build-mismatch');
 assert.equal(select({network:undefined}).reason,'unknown-network');
 let rr=structuredClone(routes);rr[0].variants[1].verified=false;
 assert.equal(select({plan:compile({routes:rr})}).variantId,'legacy');
});
test('unknown encoded size is not a fabricated transfer gain',()=>{
 const s={...sizes};delete s['assets/shell.js'];
 assert.equal(select({plan:compile({encodedSizes:s})}).variantId,'legacy');
 delete s['assets/legacy.js'];
 assert.equal(select({plan:compile({encodedSizes:s})}).reason,'unknown-baseline');
});
test('warm same-build verified cache: use baseline when already warm; ignore cross-build hint',()=>{
 const cachedPaths=Object.keys(sizes).filter(p=>p!=='assets/shell.js');
 assert.equal(select({cachedPaths,cacheBuildId:buildId,cacheEncoding:'gzip'}).variantId,'legacy');
 assert.equal(select({cachedPaths,cacheBuildId:'old',cacheEncoding:'gzip'}).variantId,'shell');
});
test('static dependency always retained even if dynamic also references it',()=>{
 const manifest={...m,'shell.html':{file:'assets/shell.js',imports:['heavy','../../core/shared.ts'],isEntry:true}};
 const v=compile({manifest}).routes[0].variants[1];
 assert.ok(v.required.some(x=>x.path==='assets/heavy.js'));
 assert.equal(v.budget.status,'exceeded');
 assert.equal(select({plan:compile({manifest}),minSavingsRatio:.1}).variantId,'legacy');
});
test('invalid configurations and prototype/accessor attacks rejected',()=>{
 assert.throws(()=>compile({routes:[{...routes[0],baseline:'no'}]}),/INVALID_BASELINE/);
 assert.throws(()=>compile({routes:[{...routes[0],variants:[routes[0].variants[0],routes[0].variants[0]]}]}),/INVALID_VARIANT/);
 const evil={...m};Object.defineProperty(evil,'heavy',{enumerable:true,get(){throw new Error('executed');}});
 assert.throws(()=>compile({manifest:evil}),/INVALID_RECORD/);
});
test('plugin plans actual emitted byte payloads, does not alter original chunks',()=>{
 const bundle={'.vite/manifest.json':{type:'asset',fileName:'.vite/manifest.json',source:JSON.stringify(m)}};
 for(const p of Object.keys(sizes))bundle[p]={type:'asset',fileName:p,source:Buffer.alloc(sizes[p],42)};
 const before=Object.keys(bundle);let emitted=[];
 const plugin=pulseAssetCapsuleVite({routes,buildId,encoding:'identity'});
 plugin.generateBundle.handler.call({error:msg=>{throw Error(msg);},emitFile:x=>{emitted.push(x);}},{},bundle);
 assert.deepEqual(Object.keys(bundle),before);
 assert.equal(emitted[0].fileName,'.vite/pulse-asset-capsules.json');
 const plan=JSON.parse(emitted[0].source);assert.equal(plan.routes[0].variants[1].bytes.totalEncodedBytes,200000);
});

test('explicit demand excludes only associated assets and exposes full inventory; compare same demand modes',()=>{
 const rr=structuredClone(routes);
 rr[0].variants[0].criticalAssetPaths=[];
 rr[0].variants[1].criticalAssetPaths=[];
 const plan=compile({routes:rr}),v=plan.routes[0].variants[0];
 assert.equal(v.bytes.totalEncodedBytes,610000);
 assert.equal(v.inventoryBytes.totalEncodedBytes,630000);
 assert.equal(v.associatedCandidateCount,1);
 assert.ok(v.required.some(x=>x.path==='assets/heavy.js'));
 assert.ok(v.required.some(x=>x.path==='assets/base.css'));
 assert.equal(select({plan}).variantId,'shell');
 delete rr[0].variants[0].criticalAssetPaths;
 assert.equal(select({plan:compile({routes:rr})}).variantId,'legacy');
 rr[0].variants[0].criticalAssetPaths=['assets/picture.webp'];
 assert.equal(compile({routes:rr}).routes[0].variants[0].bytes.totalEncodedBytes,630000);
 rr[0].variants[0].criticalAssetPaths=['../unsafe'];
 assert.throws(()=>compile({routes:rr}),/UNKNOWN_CRITICAL_ASSET/);
});

test('compact decision is path-free and identical to full cold selector',()=>{
 const plan=compile(),compact=compactAssetDecision(plan);
 assert.ok(JSON.stringify(compact).length<JSON.stringify(plan).length);
 assert.ok(!JSON.stringify(compact).includes('assets/'));
 assert.deepEqual(select({plan:compact,coldStart:true}),select({plan}));
 assert.equal(select({plan:compact}).reason,'cold-start-unconfirmed');
 assert.equal(select({plan:compact,enabled:false}).variantId,'legacy');
});
