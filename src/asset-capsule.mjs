import { analyzeAssetFrontier, isSafeAssetPath } from './asset-frontier.mjs';

const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const plain = o => o !== null && typeof o === 'object' &&
  (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const idOK = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(x);
const keyOK = x => typeof x === 'string' && x.length > 0 && x.length <= 2048 &&
  !/[\u0000-\u001f\u007f-\u009f\\]/u.test(x);
const fail = code => { throw new Error('Pulse Asset Capsule: '+code); };
const data = (o,k) => {
  const d=Object.getOwnPropertyDescriptor(o,k);
  if (!d || !own(d,'value') || !d.enumerable) fail('INVALID_RECORD');
  return d.value;
};
const freeze = x => Object.freeze(x);

/** Source keys are opaque graph identifiers, never output paths.
 * Vite may produce ../../packages/core/... in a monorepo. Re-key the graph
 * bijectively and retain strict output path validation in Asset Frontier. */
export function normalizeViteGraph(manifest) {
  if (!plain(manifest)) fail('INVALID_MANIFEST');
  const keys=Reflect.ownKeys(manifest);
  if (!keys.length || keys.length>50000 || keys.some(k=>!keyOK(k))) fail('INVALID_SOURCE_KEY');
  keys.sort();
  const ids=new Map(keys.map((k,i)=>[k,'module/'+i]));
  const out=Object.create(null);
  let edgeCount=0;
  for (const k of keys) {
    const raw=data(manifest,k);
    if (!plain(raw) || Reflect.ownKeys(raw).length>64) fail('INVALID_CHUNK');
    const m=Object.create(null);
    for (const f of ['file','css','assets','isEntry','isWorker','isWorkerEntry']) {
      if (own(raw,f)) m[f]=data(raw,f);
    }
    if (!isSafeAssetPath(m.file)) fail('UNSAFE_OUTPUT_PATH');
    for (const f of ['imports','dynamicImports']) {
      if (!own(raw,f)) continue;
      const a=data(raw,f);
      if (!Array.isArray(a) || a.length>500000 || (edgeCount+=a.length)>500000) fail('INVALID_EDGE');
      m[f]=Array.from({length:a.length},(_,i)=>{
        const k=data(a,String(i));
        if (!ids.has(k)) fail('MISSING_SOURCE_EDGE');
        return ids.get(k);
      });
    }
    out[ids.get(k)]=freeze(m);
  }
  return {manifest:freeze(out),sourceToId:ids};
}
function rootIds(keys,ids) {
  if (keys===undefined) return [];
  if (!Array.isArray(keys)||keys.length>1000) fail('INVALID_ROOTS');
  return Array.from({length:keys.length},(_,i)=>{
    const k=data(keys,String(i)); if(!ids.has(k))fail('UNKNOWN_ROOT'); return ids.get(k);
  });
}
function list(x,max) { if(!Array.isArray(x)||!x.length||x.length>max)fail('INVALID_LIST');return x; }

/** Compile variants of the same declared action into conservative resource
 * closures. Alternate entries must already exist in the build. An explicit
 * verified flag is an application-owned equivalence approval, not proof.
 * No generated JS, no URL execution, no rewriting existing entry points. */
export function compileAssetCapsules({manifest,routes,encodedSizes,encoding='gzip',buildId}) {
  if (!idOK(buildId)||!['gzip','br','identity'].includes(encoding)) fail('INVALID_BUILD');
  const norm=normalizeViteGraph(manifest), routeIds=new Set(), compiled=[];
  for(const r of list(routes,64)) {
    if(!plain(r)||!idOK(r.id)||!idOK(r.baseline)||routeIds.has(r.id))fail('INVALID_ROUTE');
    routeIds.add(r.id);
    const variants=[], seen=new Set();
    for(const v of list(r.variants,8)) {
      if(!plain(v)||!idOK(v.id)||seen.has(v.id)||typeof v.verified!=='boolean')fail('INVALID_VARIANT');
      seen.add(v.id);
      const entryKeys=rootIds(v.entryKeys,norm.sourceToId), actionRoots=rootIds(v.actionRoots,norm.sourceToId);
      if (!entryKeys.length) fail('NO_ENTRY');
      const report=analyzeAssetFrontier({manifest:norm.manifest,entryKeys,actionRoots,encodedSizes,budgetBytes:r.budgetBytes});
      // Static module files and styles can never be excluded. Associated
      // media/fonts may be deferred only under an explicit app-owned demand
      // declaration; the full conservative inventory remains visible.
      let critical=report.required,demand='all-associated';
      if(v.criticalAssetPaths!==undefined){
        if(!Array.isArray(v.criticalAssetPaths)||v.criticalAssetPaths.length>200000)fail('INVALID_CRITICAL_ASSETS');
        const inventory=new Set(report.required.map(x=>x.path)),declared=new Set();
        for(let i=0;i<v.criticalAssetPaths.length;i++){
          const path=data(v.criticalAssetPaths,String(i));
          if(!isSafeAssetPath(path)||!inventory.has(path))fail('UNKNOWN_CRITICAL_ASSET');
          declared.add(path);
        }
        critical=report.required.filter(x=>x.kind==='script'||x.kind==='style'||
          x.reasons.some(r=>r.type==='module-file')||declared.has(x.path));
        demand='static-and-declared';
      }
      let knownEncodedBytes=0,unknownFileCount=0;
      for(const x of critical){
        if(x.encodedBytes===null)unknownFileCount++;
        else knownEncodedBytes+=x.encodedBytes;
        if(!Number.isSafeInteger(knownEncodedBytes))fail('SIZE_OVERFLOW');
      }
      const bytes=freeze({fileCount:critical.length,knownEncodedBytes,unknownFileCount,
        totalEncodedBytes:unknownFileCount?null:knownEncodedBytes});
      const budget=r.budgetBytes===undefined?null:freeze({limitEncodedBytes:r.budgetBytes,
        status:knownEncodedBytes>r.budgetBytes?'exceeded':unknownFileCount?'unknown':'within'});
      variants.push(freeze({id:v.id,verified:v.verified,roots:freeze(entryKeys),demand,
        required:freeze(critical.map(({path,kind,encodedBytes})=>freeze({path,kind,encodedBytes}))),
        preload:report.preload,bytes,budget,inventoryBytes:report.bytes.required,
        associatedCandidateCount:report.required.length-critical.length,
        deferredCandidateCount:report.deferred.length}));
    }
    const baseline=variants.find(v=>v.id===r.baseline);
    if(!baseline||!baseline.verified)fail('INVALID_BASELINE');
    // Keep source identities out of emitted browser metadata.
    compiled.push(freeze({id:r.id,baseline:r.baseline,variants:freeze(variants.map(({roots,...v})=>freeze(v)))}));
  }
  return freeze({schema:'pulse-asset-capsule/v1',buildId,encoding,routes:freeze(compiled)});
}

/** A conservative body-transfer model, not an observed browser timing.
 * Cache hints must be known present for the exact build and encoding.
 * Selection returns a logical ID only, never evaluates arbitrary code. */
export function selectAssetCapsule({plan,routeId,buildId,enabled=false,coldStart=false,network,cachedPaths=[],cacheBuildId,cacheEncoding,minSavingsMs=100,minSavingsRatio=.1}) {
  if(!plain(plan)||!['pulse-asset-capsule/v1','pulse-asset-decision/v1'].includes(plan.schema)||!Array.isArray(plan.routes))fail('INVALID_PLAN');
  const route=plan.routes.find(r=>r.id===routeId);
  if(!route||!Array.isArray(route.variants))fail('UNKNOWN_ROUTE');
  const fallback=(reason,baselineBytes=null)=>freeze({variantId:route.baseline,reason,baselineBytes,selectedBytes:baselineBytes,estimatedSavingsMs:0});
  if(!enabled)return fallback('disabled');
  if(plan.buildId!==buildId)return fallback('build-mismatch');
  if(!plain(network)||!Number.isFinite(network.downKbps)||network.downKbps<=0||
    !Number.isFinite(network.rttMs)||network.rttMs<0||!Number.isFinite(minSavingsMs)||minSavingsMs<0||
    !Number.isFinite(minSavingsRatio)||minSavingsRatio<0||minSavingsRatio>1)return fallback('unknown-network');
  const compact=plan.schema==='pulse-asset-decision/v1';
  if(compact&&coldStart!==true)return fallback('cold-start-unconfirmed');
  const cache=!compact&&cacheBuildId===buildId&&cacheEncoding===plan.encoding&&Array.isArray(cachedPaths)
    ? new Set(cachedPaths.filter(isSafeAssetPath)) : new Set();
  function cost(v) {
    if(compact){
      const bytes=v.bytes?.totalEncodedBytes;
      if(!Number.isSafeInteger(bytes)||bytes<0||!Number.isSafeInteger(v.bytes?.fileCount)||v.bytes.fileCount<1)return null;
      return {bytes,ms:bytes*8/network.downKbps+network.rttMs};
    }
    if(!Array.isArray(v.required)||!v.required.length||v.required.length>200000)return null;
    let bytes=0,misses=0; const paths=new Set();
    for (const f of v.required) {
      if(!isSafeAssetPath(f.path)||paths.has(f.path))return null;
      paths.add(f.path);
      if(cache.has(f.path))continue;
      if(!Number.isSafeInteger(f.encodedBytes)||f.encodedBytes<0)return null;
      bytes+=f.encodedBytes;misses++;
      if(!Number.isSafeInteger(bytes))return null;
    }
    return {bytes,ms:bytes*8/network.downKbps+(misses?network.rttMs:0)};
  }
  const base=route.variants.find(v=>v.id===route.baseline);
  const baseCost=base?.verified===true?cost(base):null;
  if(!baseCost||!Number.isFinite(baseCost.ms))return fallback('unknown-baseline');
  let chosen=base,best=baseCost;
  for(const v of route.variants) {
    if(v.verified!==true||v.id===route.baseline||v.demand!==base.demand)continue;
    const c=cost(v);
    if(c&&c.ms<best.ms){best=c;chosen=v;}
  }
  const gain=baseCost.ms-best.ms;
  if(chosen===base||gain<minSavingsMs||gain<baseCost.ms*minSavingsRatio)return fallback('not-worth-switching',baseCost.bytes);
  return freeze({variantId:chosen.id,reason:'lower-estimated-transfer',baselineBytes:baseCost.bytes,selectedBytes:best.bytes,estimatedSavingsMs:gain});
}


/** Extract tiny build-local cold decision metadata for inline HTML or existing
 * config. Deliberately excludes all paths and per-file cache hints. */
export function compactAssetDecision(plan) {
  if(plan?.schema!=='pulse-asset-capsule/v1'||!Array.isArray(plan.routes))fail('INVALID_PLAN');
  return freeze({schema:'pulse-asset-decision/v1',buildId:plan.buildId,encoding:plan.encoding,
    routes:freeze(plan.routes.map(r=>freeze({id:r.id,baseline:r.baseline,
      variants:freeze(r.variants.map(v=>freeze({id:v.id,verified:v.verified,demand:v.demand,bytes:v.bytes})))
    })))});
}
