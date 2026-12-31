import { compileAssetCapsules } from './asset-capsule.mjs';
import { isSafeAssetPath } from './asset-frontier.mjs';

const fail = code => { throw new Error('Pulse Build Delivery: '+code); };
const freeze = Object.freeze;
const sorted = s => [...s].sort();
const plain = x => x !== null && typeof x === 'object' &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
function paths(a, code) {
  if (!Array.isArray(a) || a.length > 200000) fail(code);
  const out = new Set();
  for (let i=0;i<a.length;i++) {
    const d=Object.getOwnPropertyDescriptor(a,String(i));
    if(!d || !own(d,'value') || !isSafeAssetPath(d.value)) fail(code);
    out.add(d.value);
  }
  return out;
}
function bytesFor(sizes,p) {
  let n;
  if(sizes instanceof Map) n=sizes.get(p);
  else if(sizes!==undefined) {
    if(!plain(sizes)) fail('INVALID_SIZES');
    const d=Object.getOwnPropertyDescriptor(sizes,p);
    if(d&&!own(d,'value')) fail('INVALID_SIZE');
    n=d?.value;
  }
  if(n===undefined) return null;
  if(!Number.isSafeInteger(n)||n<0) fail('INVALID_SIZE');
  return n;
}
function stats(set,sizes) {
  let knownEncodedBytes=0,unknownFileCount=0;
  for(const p of set) {
    const n=bytesFor(sizes,p);
    if(n===null) unknownFileCount++; else knownEncodedBytes+=n;
    if(!Number.isSafeInteger(knownEncodedBytes)) fail('SIZE_OVERFLOW');
  }
  return freeze({fileCount:set.size,knownEncodedBytes,unknownFileCount,
    totalEncodedBytes:unknownFileCount?null:knownEncodedBytes});
}
function difference(a,b) { return new Set([...a].filter(p=>!b.has(p))); }

/** Audit a build's declared route roots, optional observed build-file paths and
 * actual precache list. No source rewrite, network access, runtime or ACL.
 * Static-and-declared mode deliberately requires explicitly named media,
 * workers, global CSS, HTML and dynamic action roots the manifest cannot infer.
 * A complete static closure is NOT a functional offline proof. */
export function auditBuildDelivery({manifest,routes,encodedSizes,encoding='gzip',
    buildId,precachePaths,buildPaths,mandatoryPaths=[]}={}) {
  if(!Array.isArray(routes)||routes.length<1||routes.length>64)fail('INVALID_ROUTES');
  const requiredGlobal=paths(mandatoryPaths,'INVALID_MANDATORY_PATHS');
  const existing=precachePaths===undefined?null:paths(precachePaths,'INVALID_PRECACHE');
  const inventory=buildPaths===undefined?null:paths(buildPaths,'INVALID_BUILD_PATHS');
  const allOffline=new Set(),definitions=[];
  for(const r of routes) {
    if(!plain(r)||typeof r.offline!=='boolean')fail('INVALID_ROUTE');
    const extra=paths(r.extraPaths??[],'INVALID_EXTRA_PATHS');
    const observed=r.observedPaths===undefined?null:paths(r.observedPaths,'INVALID_OBSERVED_PATHS');
    const config={id:r.id,baseline:'declared',variants:[{id:'declared',verified:true,
      entryKeys:r.entryKeys,actionRoots:r.actionRoots,
      ...(r.criticalAssetPaths===undefined?{}:{criticalAssetPaths:r.criticalAssetPaths})}]};
    definitions.push({r,extra,observed,config});
  }
  const plan=compileAssetCapsules({manifest,routes:definitions.map(d=>d.config),encodedSizes,encoding,buildId});
  const result=[];
  for(let i=0;i<definitions.length;i++) {
    const {r,extra,observed}=definitions[i], v=plan.routes[i].variants[0];
    const required=new Set([...v.required.map(x=>x.path),...requiredGlobal,...extra]);
    if(inventory)for(const p of required)if(!inventory.has(p))fail('MISSING_BUILD_FILE');
    if(r.offline)for(const p of required)allOffline.add(p);
    const missing=r.offline&&existing?difference(required,existing):null;
    const observedBuild=observed&&inventory?new Set([...observed].filter(p=>inventory.has(p))):observed;
    const unexpected=observedBuild?difference(observedBuild,required):null;
    const unobserved=observedBuild?difference(required,observedBuild):null;
    const unknownObserved=observed&&inventory?difference(observed,inventory):null;
    const heaviest=sorted(required).map(path=>freeze({path,encodedBytes:bytesFor(encodedSizes,path)}))
      .filter(x=>x.encodedBytes!==null).sort((a,b)=>b.encodedBytes-a.encodedBytes||(a.path<b.path?-1:a.path>b.path?1:0)).slice(0,10);
    result.push(freeze({id:r.id,offline:r.offline,demand:v.demand,
      requiredPaths:freeze(sorted(required)),bytes:stats(required,encodedSizes),heaviest:freeze(heaviest),
      missingPrecache:missing===null?null:freeze(sorted(missing)),
      observedOutsideClosure:unexpected===null?null:freeze(sorted(unexpected)),
      observedOutsideClosureBytes:unexpected===null?null:stats(unexpected,encodedSizes),
      requiredNotObserved:unobserved===null?null:freeze(sorted(unobserved)),
      observedOutsideBuild:unknownObserved===null?null:freeze(sorted(unknownObserved))}));
  }
  const missing=existing===null?null:difference(allOffline,existing);
  const outside=existing===null?null:difference(existing,allOffline);
  const stale=existing&&inventory?difference(existing,inventory):null;
  const status=allOffline.size===0?'not-applicable':existing===null?'not-checked':missing.size?'missing-required':stale?.size?'unknown-build-files':'declared-closure-covered';
  return freeze({schema:'pulse-build-delivery/v1',buildId,encoding,routes:freeze(result),
    offline:freeze({status,requiredPaths:freeze(sorted(allOffline)),bytes:stats(allOffline,encodedSizes),
      missingPrecache:missing===null?null:freeze(sorted(missing)),
      existingOutsideDeclaredPlan:outside===null?null:freeze(sorted(outside)),
      existingOutsideBuild:stale===null?null:freeze(sorted(stale)),
      currentPrecacheBytes:existing===null?null:stats(existing,encodedSizes)})});
}
