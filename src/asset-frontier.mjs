/**
 * Pulse Asset Frontier — deterministic static analysis of Vite's output
 * manifest (also applicable to equivalent Rollup manifests whose import
 * references are manifest KEYS). This is a conservative build-time inventory,
 * not a bundler or a runtime loader. It never rewrites imports or fetches URLs.
 *
 * Required scope = user-selected entry roots + explicit action roots + every
 * transitive STATIC import and each module's declared css/assets. A dynamic
 * module not in that closure is only a deferred CANDIDATE. A runtime may call
 * import() before readiness; a developer must explicitly add such a root or
 * keep existing behavior. Unrelated entry roots are candidates only when the
 * caller explicitly narrows the entry scope. No source-level code splitting,
 * JS execution cost, network timing, tree-shaking or runtime asset discovery.
 * All references are checked, including the deferred graph. Import cycles
 * (valid in ESM) are handled by finite visitation; cycle edges are reported,
 * and no static member of a reachable cycle is deferred. Preload hints are a
 * deterministic plan for ESM JS and CSS only; they don't change stylesheet
 * application/order, execution, or browser request priorities. Worker bundles
 * are excluded from window preload hints. Other assets remain in the closure,
 * but need consumer-specific preload decisions. The consumer must correctly
 * encode relative path segments and retain existing HTML, import maps and loader.
 *
 * Sizes are explicit measured encoded body byte counts supplied by the caller
 * for one encoding profile. No estimates, compression guesses or header/RTT
 * assumptions. Missing sizes remain unknown. A shared file is counted once.
 */
const MAX_PATH = 1024;
const MAX_MODULES = 50_000;
const MAX_EDGES = 500_000;
const MAX_FILES = 200_000;
const MAX_SIZE_ENTRIES = 200_000;
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const isRecord = x => x !== null && typeof x === 'object' &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const sorted = iterable => [...iterable].sort();
const uniqueSorted = items => sorted(new Set(items));
const SAFE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\%?#:<>"`]/u;

/** A relative manifest key / output path, NOT a URL. Reject percent escapes
 * to avoid path-normalization disagreements across browsers and file tools. */
export function isSafeAssetPath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH &&
    !SAFE_CONTROL.test(value) && !value.startsWith('/') &&
    value.split('/').every(part => part.length > 0 && part.trim() === part && part !== '.' && part !== '..' &&
      part !== '__proto__' && part !== 'prototype' && part !== 'constructor');
}

export class AssetFrontierError extends Error {
  constructor(code, details) {
    super(`Pulse Asset Frontier: ${code}`);
    this.name = 'AssetFrontierError';
    this.code = code;
    if (details) this.details = Object.freeze({ ...details });
  }
}
function fail(code, details) { throw new AssetFrontierError(code, details); }
function assertPath(path, code = 'UNSAFE_PATH') {
  if (!isSafeAssetPath(path)) fail(code);
  return path;
}
function recordEntries(record, code, limit) {
  if (!isRecord(record)) fail(code);
  const keys = Reflect.ownKeys(record);
  if (keys.length > limit || keys.some(k => typeof k !== 'string')) fail(code);
  return keys.sort().map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor || !own(descriptor, 'value') || !descriptor.enumerable) fail(code);
    return [key, descriptor.value];
  });
}
function pathList(value, code) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_EDGES || Reflect.ownKeys(value).length !== value.length+1) fail(code);
  const out = [];
  for (let i=0;i<value.length;i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value,String(i));
    if (!descriptor || !own(descriptor,'value') || !descriptor.enumerable) fail(code);
    out.push(assertPath(descriptor.value));
  }
  return uniqueSorted(out);
}
function readManifest(manifest) {
  const modules = new Map();
  let edgeCount = 0;
  for (const [key,raw] of recordEntries(manifest,'INVALID_MANIFEST',MAX_MODULES)) {
    assertPath(key);
    const data = Object.assign(Object.create(null), Object.fromEntries(recordEntries(raw,'INVALID_MODULE',64)));
    const file = assertPath(data.file);
    for(const flag of ['isEntry','isWorker','isWorkerEntry'])if(own(data,flag)&&typeof data[flag]!=='boolean')fail('INVALID_MODULE',{module:key});
    edgeCount += 1 + [data.imports,data.dynamicImports,data.css,data.assets].reduce((n,v)=>n+(Array.isArray(v)?v.length:0),0);
    if (edgeCount > MAX_EDGES) fail('MANIFEST_LIMIT');
    const imports = pathList(data.imports,'INVALID_STATIC_IMPORTS');
    const dynamicImports = pathList(data.dynamicImports,'INVALID_DYNAMIC_IMPORTS');
    const css = pathList(data.css,'INVALID_STYLESHEETS');
    const assets = pathList(data.assets,'INVALID_ASSETS');
    modules.set(key,{ key,file,imports,dynamicImports,css,assets,isEntry:data.isEntry===true,isWorker:data.isWorker===true||data.isWorkerEntry===true });
  }
  if (modules.size === 0) fail('INVALID_MANIFEST');
  // Validate ALL edges; never silently lose even an unselected module.
  for (const m of modules.values()) {
    for (const [type,refs] of [['static',m.imports],['dynamic',m.dynamicImports]]) {
      for (const ref of refs) if (!modules.has(ref)) fail('MISSING_IMPORT',{module:m.key,reference:ref,type});
    }
  }
  return modules;
}
function parseSizes(sizes) {
  if (sizes === undefined) return new Map();
  let entries;
  if (sizes instanceof Map) {
    if (sizes.size > MAX_SIZE_ENTRIES) fail('INVALID_ENCODED_SIZES');
    entries = sizes.entries();
  } else entries = recordEntries(sizes,'INVALID_ENCODED_SIZES',MAX_SIZE_ENTRIES);
  const result = new Map();
  for (const [path,bytes] of entries) {
    assertPath(path);
    if (!Number.isSafeInteger(bytes) || bytes < 0) fail('INVALID_ENCODED_SIZE',{path});
    result.set(path,bytes);
  }
  return result;
}
// Iterative deterministic dependency-first traversal; back edges record cycles,
// no recursion depth limit and no unsafe assumption of a DAG.
function visitStatics(modules, roots, visited = new Map(), order = [], cycles = []) {
  for (const root of roots) {
    if (visited.has(root)) continue;
    visited.set(root,1);
    const stack = [{key:root,next:0}];
    while (stack.length) {
      const top = stack[stack.length-1];
      const refs = modules.get(top.key).imports;
      if (top.next === refs.length) {
        visited.set(top.key,2);
        order.push(top.key);
        stack.pop();
        continue;
      }
      const child = refs[top.next++];
      const seen = visited.get(child);
      if (seen === 1) cycles.push(Object.freeze({ from:top.key,to:child }));
      else if (seen === undefined) {
        visited.set(child,1);
        stack.push({key:child,next:0});
      }
    }
  }
  return { visited,order,cycles };
}
function classifyDeferred(modules, required) {
  // A candidate is dynamic if reachable through at least one dynamic import
  // from the selected static closure. Everything else is unrelated to scope.
  const reachable = new Set(required);
  const stack = [...required];
  while (stack.length) {
    const m = modules.get(stack.pop());
    for (const target of [...m.imports,...m.dynamicImports]) {
      if (!reachable.has(target)) {
        reachable.add(target);
        stack.push(target);
      }
    }
  }
  return new Map([...modules.keys()].filter(k=>!required.has(k)).map(k=>[k,reachable.has(k)?'dynamic':'unrelated']));
}
function inferKind(path, role) {
  if (role === 'stylesheet') return 'style';
  const ext = path.slice(path.lastIndexOf('.')+1).toLowerCase();
  if (role === 'module-file' && (ext === 'js' || ext === 'mjs')) return 'script';
  if (ext === 'css') return 'style';
  if (['woff','woff2','ttf','otf','eot'].includes(ext)) return 'font';
  if (['png','jpg','jpeg','webp','avif','gif','svg','ico','bmp'].includes(ext)) return 'image';
  if (['mp4','webm','mov','wav','mp3','ogg','m4a','aac','flac'].includes(ext)) return 'media';
  if (ext === 'wasm') return 'wasm';
  return 'asset';
}
function roleKind(asset,kind) {
  if (asset.kind === kind) return;
  if (asset.kind === 'asset') { asset.kind = kind; return; }
  if (kind === 'asset') return;
  // Contradictory roles should not create a bad preload hint or byte estimate.
  fail('CONFLICTING_ASSET_KIND',{path:asset.path});
}
function addAsset(files,path,kind,reason,classification) {
  let record = files.get(path);
  if (!record) {
    if (files.size >= MAX_FILES) fail('ASSET_LIMIT');
    record = {path,kind,reasons:[],classification};
    files.set(path,record);
  } else {
    roleKind(record,kind);
    if (classification==='dynamic') record.classification='dynamic';
  }
  record.reasons.push(reason);
  return record;
}
function reason(type,module,from) {
  return from === undefined ? {type,module} : {type,module,from};
}
function addModuleFile(files,module,why,classification) {
  return addAsset(files,module.file,inferKind(module.file,'module-file'),why,classification);
}
function inventoryModules(modules, moduleOrder, classificationByModule) {
  const files = new Map();
  for (const key of moduleOrder) {
    const m = modules.get(key), classification = classificationByModule?.get(key);
    // CSS, then module, then other associated assets. Ordering is an inventory
    // order, not an instruction to alter how a module applies its CSS.
    for (const path of m.css) addAsset(files,path,'style',reason('stylesheet',key),classification);
    addModuleFile(files,m,reason('module-file',key),classification);
    for (const path of m.assets) addAsset(files,path,inferKind(path,'module-asset'),reason('module-asset',key),classification);
  }
  return files;
}
function sortedReasons(reasons) {
  const dedup = new Map();
  for (const r of reasons) dedup.set(JSON.stringify([r.type,r.module,r.from??null]),r);
  return Object.freeze(sorted(dedup.keys()).map(key=>Object.freeze(dedup.get(key))));
}
function finishFiles(files,sizes,isDeferred) {
  return Object.freeze([...files.values()].map(item => Object.freeze({
    path:item.path,kind:item.kind,encodedBytes:sizes.has(item.path)?sizes.get(item.path):null,
    reasons:sortedReasons(item.reasons),
    ...(isDeferred?{classification:item.classification}:{}),
  })));
}
function byteSummary(files) {
  let knownEncodedBytes=0,unknownFileCount=0;
  for (const file of files) {
    if (file.encodedBytes===null) unknownFileCount++;
    else {
      knownEncodedBytes+=file.encodedBytes;
      if (!Number.isSafeInteger(knownEncodedBytes)) fail('SIZE_OVERFLOW');
    }
  }
  return Object.freeze({fileCount:files.length, knownEncodedBytes, unknownFileCount, totalEncodedBytes:unknownFileCount===0?knownEncodedBytes:null});
}
function makeBudget(summary,budgetBytes) {
  if (budgetBytes===undefined) return null;
  if (!Number.isSafeInteger(budgetBytes)||budgetBytes<0) fail('INVALID_BUDGET');
  const status=summary.knownEncodedBytes>budgetBytes?'exceeded':summary.unknownFileCount>0?'unknown':'within';
  return Object.freeze({limitEncodedBytes:budgetBytes,status});
}
function preloadHints(required,modules,moduleOrder) {
  // Prioritize CSS hints, then JS in dependency-first traversal order. Keeping
  // the existing HTML/ESM loader is essential: this is metadata only.
  const styles=required.filter(a=>a.kind==='style' && a.reasons.some(r=>(r.type==='stylesheet'||r.type==='module-file')&&!modules.get(r.module).isWorker)).map(a=>Object.freeze({path:a.path,rel:'preload',as:'style'}));
  const kinds=new Map(required.map(a=>[a.path,a.kind]));
  const scriptPaths=[...new Set(moduleOrder.filter(key=>!modules.get(key).isWorker).map(key=>modules.get(key).file))].filter(path=>kinds.get(path)==='script');
  const scripts=scriptPaths.map(path=>Object.freeze({path,rel:'modulepreload'}));
  return Object.freeze([...styles,...scripts]);
}
/** Compute a conservative static route/action asset closure.
 * @param {object} config
 * @param {Record<string,{file:string,imports?:string[],dynamicImports?:string[],css?:string[],assets?:string[],isEntry?:boolean,isWorker?:boolean,isWorkerEntry?:boolean}>} config.manifest
 * @param {string[]} [config.entryKeys] defaults to all manifest isEntry=true
 * @param {string[]} [config.actionRoots] explicitly selected additional roots
 * @param {Record<string,number>|Map<string,number>} [config.encodedSizes] measured encoded body sizes for one profile
 * @param {number} [config.budgetBytes] optional encoded-body budget for required closure
 */
export function analyzeAssetFrontier(config) {
  if (!isRecord(config)) fail('INVALID_CONFIG');
  const opts=Object.assign(Object.create(null),Object.fromEntries(recordEntries(config,'INVALID_CONFIG',16)));
  if(opts.budgetBytes!==undefined&&(!Number.isSafeInteger(opts.budgetBytes)||opts.budgetBytes<0))fail('INVALID_BUDGET');
  const modules=readManifest(opts.manifest);
  const sizes=parseSizes(opts.encodedSizes);
  const entryRoots=opts.entryKeys===undefined?[...modules.values()].filter(m=>m.isEntry).map(m=>m.key):pathList(opts.entryKeys,'INVALID_ENTRY_ROOTS');
  const actionRoots=pathList(opts.actionRoots,'INVALID_ACTION_ROOTS');
  const roots=uniqueSorted([...entryRoots,...actionRoots]);
  if (!roots.length) fail('NO_ROOTS');
  for (const key of roots) if (!modules.has(key)) fail('UNKNOWN_ROOT',{module:key});
  // Entry roots first; explicit actions second; deterministic within each.
  const entrySet=new Set(entryRoots);
  const rootOrder=[...entryRoots,...actionRoots.filter(key=>!entrySet.has(key))];
  const criticalWalk=visitStatics(modules,rootOrder);
  const requiredKeys=new Set(criticalWalk.order);
  const classification=classifyDeferred(modules,requiredKeys);
  const deferredWalk=visitStatics(modules,sorted(classification.keys()),criticalWalk.visited,[],criticalWalk.cycles);

  const requiredMap=inventoryModules(modules,criticalWalk.order);
  for (const key of entryRoots) addModuleFile(requiredMap,modules.get(key),reason('entry-root',key));
  for (const key of actionRoots) addModuleFile(requiredMap,modules.get(key),reason('action-root',key));
  for (const key of criticalWalk.order) for (const ref of modules.get(key).imports) {
    addModuleFile(requiredMap,modules.get(ref),reason('static-import',ref,key));
  }
  const deferredMap=inventoryModules(modules,deferredWalk.order,classification);
  for (const m of modules.values()) {
    for (const ref of m.imports) if (classification.has(ref)) addModuleFile(deferredMap,modules.get(ref),reason('static-import',ref,m.key),classification.get(ref));
    for (const ref of m.dynamicImports) if (classification.has(ref)) addModuleFile(deferredMap,modules.get(ref),reason('dynamic-import',ref,m.key),classification.get(ref));
  }
  // A shared path is required if any selected static module needs it. Keep
  // the reason for the required selection, and ensure role consistency even
  // across selected vs unselected modules.
  for (const [path,asset] of deferredMap) if (requiredMap.has(path)) {
    // Preserve the actual required consumer's kind. A file first seen as an
    // opaque asset in that closure need not be modulepreloaded merely because
    // an unrelated dynamic chunk also uses it as a module file.
    const critical=requiredMap.get(path);
    if (critical.kind!=='asset' && asset.kind!=='asset' && critical.kind!==asset.kind) fail('CONFLICTING_ASSET_KIND',{path});
    deferredMap.delete(path);
  }
  if (requiredMap.size+deferredMap.size>MAX_FILES) fail('ASSET_LIMIT');
  const required=finishFiles(requiredMap,sizes,false);
  const deferred=finishFiles(deferredMap,sizes,true);
  const requiredBytes=byteSummary(required),deferredBytes=byteSummary(deferred);
  const allBytes=byteSummary([...required,...deferred]);
  const budget=makeBudget(requiredBytes,opts.budgetBytes);
  return Object.freeze({
    modules:Object.freeze({
      entryRoots:Object.freeze([...entryRoots]),actionRoots:Object.freeze([...actionRoots]),
      required:Object.freeze([...criticalWalk.order]),
      deferred:Object.freeze([...deferredWalk.order].map(key=>Object.freeze({key,classification:classification.get(key)}))),
      staticCycleEdges:Object.freeze([...criticalWalk.cycles]),
    }),
    required,deferred,preload:preloadHints(required,modules,criticalWalk.order),
    bytes:Object.freeze({required:requiredBytes,deferred:deferredBytes,all:allBytes}),budget,
  });
}
