import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAssetFrontier, isSafeAssetPath, AssetFrontierError } from '../src/asset-frontier.mjs';

// Synthetic but Vite-format fixture: source entry keys, underscored common
// chunk keys, dynamic import keys, attached css/assets and standalone assets.
// This is not a captured live TEZAM build; all fixture sizes are stipulated.
const manifest = {
  '_shared-B7PI925R.js': { file:'assets/shared-B7PI925R.js', name:'shared', assets:['assets/logo-A.png'] },
  '_calendar-LH12.js': { file:'assets/calendar-LH12.js', name:'calendar', imports:['_shared-B7PI925R.js'], css:['assets/calendar-D.css'], assets:['assets/calendar-C.svg'] },
  'index.html': { file:'assets/index-BRBmoGS9.js', name:'index', src:'index.html', isEntry:true, imports:['_shared-B7PI925R.js'], dynamicImports:['src/reports.js','src/booking.js'], css:['assets/index-5U7fxlDa.css'], assets:['assets/logo-A.png','assets/app-F.woff2'] },
  'src/booking.js': { file:'assets/booking-B1u4PFWe.js', name:'booking', src:'src/booking.js', isDynamicEntry:true, imports:['_calendar-LH12.js','_shared-B7PI925R.js'], dynamicImports:['src/details.js'], css:['assets/booking-Q.css'], assets:['assets/logo-A.png'] },
  'src/details.js': { file:'assets/details-T.js', src:'src/details.js', isDynamicEntry:true, imports:['_shared-B7PI925R.js'], assets:['assets/details-I.webp'] },
  'src/reports.js': { file:'assets/reports-J.js', src:'src/reports.js', isDynamicEntry:true, imports:['_chart-X.js'], assets:['assets/logo-A.png'] },
  '_chart-X.js': { file:'assets/chart-X.js', assets:['assets/chart-C.svg'] },
  'admin.html': { file:'assets/admin-L.js', src:'admin.html', isEntry:true, imports:['_shared-B7PI925R.js'], css:['assets/admin-X.css'], assets:['assets/logo-A.png'] },
  'src/logo.png': { file:'assets/logo-A.png', src:'src/logo.png' },
};
const sizes = Object.fromEntries([...new Set(Object.values(manifest).flatMap(m=>[m.file,...(m.css??[]),...(m.assets??[])]))].map((path,i)=>[path,100+i*10]));
const opts = { manifest,entryKeys:['index.html'],actionRoots:['src/booking.js'],encodedSizes:sizes,budgetBytes:10000 };
const paths = records => records.map(record=>record.path);
const byPath = (report,path) => report.required.find(a=>a.path===path)??report.deferred.find(a=>a.path===path);
const err = code => e => e instanceof AssetFrontierError && e.code===code;

test('selected entry/action roots include complete static closure, CSS/assets, dedup and explanation', () => {
  const r=analyzeAssetFrontier(opts);
  assert.deepEqual(r.modules.required,['_shared-B7PI925R.js','index.html','_calendar-LH12.js','src/booking.js']);
  assert.equal(r.required.length,10);
  assert.equal(new Set(paths(r.required)).size,r.required.length);
  assert(paths(r.required).includes('assets/calendar-D.css'));
  assert(paths(r.required).includes('assets/calendar-C.svg'));
  assert(paths(r.required).includes('assets/app-F.woff2'));
  assert(!paths(r.required).includes('assets/reports-J.js'));
  assert(!paths(r.deferred).includes('assets/logo-A.png'));
  assert.equal(byPath(r,'assets/logo-A.png').reasons.filter(x=>x.type==='module-asset').length,3);
  assert(byPath(r,'assets/booking-B1u4PFWe.js').reasons.some(x=>x.type==='action-root'&&x.module==='src/booking.js'));
  assert(byPath(r,'assets/shared-B7PI925R.js').reasons.some(x=>x.type==='static-import'&&x.from==='src/booking.js'));
  assert.equal(r.bytes.required.totalEncodedBytes,r.required.reduce((n,a)=>n+sizes[a.path],0));
  assert.equal(r.bytes.all.totalEncodedBytes,Object.values(sizes).reduce((a,b)=>a+b,0));
  assert.equal(r.bytes.required.unknownFileCount,0);
  assert.equal(r.budget.status,'within');
  assert.deepEqual(r.preload,[
    {path:'assets/index-5U7fxlDa.css',rel:'preload',as:'style'},
    {path:'assets/calendar-D.css',rel:'preload',as:'style'},
    {path:'assets/booking-Q.css',rel:'preload',as:'style'},
    {path:'assets/shared-B7PI925R.js',rel:'modulepreload'},
    {path:'assets/index-BRBmoGS9.js',rel:'modulepreload'},
    {path:'assets/calendar-LH12.js',rel:'modulepreload'},
    {path:'assets/booking-B1u4PFWe.js',rel:'modulepreload'},
  ]);
  assert(Object.isFrozen(r));assert(Object.isFrozen(r.required));assert(Object.isFrozen(r.required[0].reasons));
});

test('deferred classification is candidate-only dynamic closure or unrelated; shared static files stay required', () => {
  const r=analyzeAssetFrontier(opts);
  const c=Object.fromEntries(r.modules.deferred.map(m=>[m.key,m.classification]));
  assert.deepEqual(c,{'_chart-X.js':'dynamic','admin.html':'unrelated','src/details.js':'dynamic','src/logo.png':'unrelated','src/reports.js':'dynamic'});
  assert.equal(byPath(r,'assets/chart-X.js').classification,'dynamic');
  assert.equal(byPath(r,'assets/admin-L.js').classification,'unrelated');
  assert(byPath(r,'assets/reports-J.js').reasons.some(x=>x.type==='dynamic-import'&&x.from==='index.html'));
  assert(byPath(r,'assets/chart-X.js').reasons.some(x=>x.type==='static-import'&&x.from==='src/reports.js'));
  const all=analyzeAssetFrontier({manifest});
  assert.deepEqual(all.modules.entryRoots,['admin.html','index.html']);
  assert(all.modules.required.includes('admin.html'));
  assert(!all.modules.required.includes('src/booking.js'));
});

test('equivalent JSON key/list order and duplicate roots produce deterministic output', () => {
  const reversed=Object.fromEntries(Object.entries(manifest).reverse().map(([k,v])=>[k,Object.fromEntries(Object.entries(v).reverse().map(([attr,value])=>[attr,Array.isArray(value)?[...value].reverse():value]))]));
  const a=analyzeAssetFrontier(opts);
  const b=analyzeAssetFrontier({...opts,manifest:reversed,entryKeys:['index.html','index.html'],actionRoots:['src/booking.js','src/booking.js'],encodedSizes:new Map(Object.entries(sizes).reverse())});
  assert.deepEqual(a,b);
});

test('budget uncertainty is explicit and static dependencies are never silently trimmed', () => {
  const r=analyzeAssetFrontier({...opts,encodedSizes:{'assets/shared-B7PI925R.js':12,'assets/index-BRBmoGS9.js':0},budgetBytes:100});
  assert.equal(byPath(r,'assets/index-BRBmoGS9.js').encodedBytes,0);
  assert.equal(byPath(r,'assets/app-F.woff2').encodedBytes,null);
  assert.equal(r.bytes.required.knownEncodedBytes,12);
  assert.equal(r.bytes.required.unknownFileCount,r.required.length-2);
  assert.equal(r.bytes.required.totalEncodedBytes,null);
  assert.equal(r.bytes.all.totalEncodedBytes,null);
  assert.equal(r.budget.status,'unknown');
  const over=analyzeAssetFrontier({...opts,budgetBytes:1});
  assert.equal(over.budget.status,'exceeded');
  assert.deepEqual(paths(over.required),paths(r.required));
  const partialOver=analyzeAssetFrontier({...opts,encodedSizes:{'assets/shared-B7PI925R.js':12},budgetBytes:10});
  assert.equal(partialOver.budget.status,'exceeded');
  assert.throws(()=>analyzeAssetFrontier({...opts,budgetBytes:-1}),err('INVALID_BUDGET'));
  assert.throws(()=>analyzeAssetFrontier({...opts,encodedSizes:{'assets/shared-B7PI925R.js':-1}}),err('INVALID_ENCODED_SIZE'));
  assert.throws(()=>analyzeAssetFrontier({...opts,encodedSizes:{'assets/shared-B7PI925R.js':1.5}}),err('INVALID_ENCODED_SIZE'));
  assert.throws(()=>analyzeAssetFrontier({...opts,encodedSizes:{'assets/shared-B7PI925R.js':Number.MAX_SAFE_INTEGER,'assets/index-BRBmoGS9.js':1}}),err('SIZE_OVERFLOW'));
});

test('static cycles are reported without hanging or classifying reachable members as deferred', () => {
  const manifest={
    'index.html':{file:'index.js',isEntry:true,imports:['a']},
    a:{file:'a.js',imports:['b']},
    b:{file:'b.js',imports:['a','b'],dynamicImports:['d']},
    d:{file:'d.js',imports:['e']},
    e:{file:'e.js',imports:['d']},
  };
  const r=analyzeAssetFrontier({manifest});
  assert.deepEqual(r.modules.required,['b','a','index.html']);
  assert.deepEqual(r.modules.staticCycleEdges,[{from:'b',to:'a'},{from:'b',to:'b'},{from:'e',to:'d'}]);
  assert.deepEqual(paths(r.required),['b.js','a.js','index.js']);
  assert.equal(r.modules.deferred.length,2);
  const promoted=analyzeAssetFrontier({manifest,actionRoots:['d']});
  assert.deepEqual(promoted.modules.required,['b','a','index.html','e','d']);
  assert.equal(promoted.deferred.length,0);
});

test('missing static and dynamic references fail even in unselected modules; no path fallback', () => {
  const a={file:'a.js',isEntry:true};
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:{...a,imports:['missing']}}}),e=>err('MISSING_IMPORT')(e)&&e.details.type==='static');
  assert.throws(()=>analyzeAssetFrontier({manifest:{a,b:{file:'b.js',dynamicImports:['missing']}},entryKeys:['a']}),e=>err('MISSING_IMPORT')(e)&&e.details.type==='dynamic');
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:{...a,imports:['b.js']},b:{file:'b.js'}}}),err('MISSING_IMPORT'));
  assert.throws(()=>analyzeAssetFrontier({manifest:{a},actionRoots:['missing']}),err('UNKNOWN_ROOT'));
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:{file:'a.js'}}}),err('NO_ROOTS'));
  assert.deepEqual(analyzeAssetFrontier({manifest:{a:{file:'a.js'}},entryKeys:[],actionRoots:['a']}).modules.required,['a']);
});

test('unsafe traversal and URLs rejected at every trust boundary; safe Vite relative keys accepted', () => {
  const unsafe=['../a.js','assets/../a.js','assets/./a.js','/root/a.js','//evil.com/a','https://evil.com/a','http:a','C:/file.js','a\\b.js','a%2f..%2fb.js','%2e%2e/a.js','a.js?token=abc','a.js#', 'assets//x.js','a/','a\u0000.js','a/ .. /b.js','a\u202e.js'];
  for (const bad of unsafe) {
    assert.equal(isSafeAssetPath(bad),false,bad);
    assert.throws(()=>analyzeAssetFrontier({manifest:{a:{file:bad,isEntry:true}}}),err('UNSAFE_PATH'));
  }
  for (const good of ['assets/chunk-B7PI925R.js','src/Foo Bar.jsx','src/фото.png','_workbox-ABC.js','.vite/manifest.json']) assert(isSafeAssetPath(good),good);
  const goodManifest={a:{file:'a.js',isEntry:true}};
  assert.throws(()=>analyzeAssetFrontier({manifest:{'../a':{file:'a.js',isEntry:true}}}),err('UNSAFE_PATH'));
  for (const attr of ['imports','dynamicImports','css','assets']) assert.throws(()=>analyzeAssetFrontier({manifest:{a:{file:'a.js',isEntry:true,[attr]:['../x']}}}),err('UNSAFE_PATH'));
  assert.throws(()=>analyzeAssetFrontier({manifest:goodManifest,entryKeys:['https://evil.com/a']}),err('UNSAFE_PATH'));
  assert.throws(()=>analyzeAssetFrontier({manifest:goodManifest,encodedSizes:{'../../private':6}}),err('UNSAFE_PATH'));
  let accessed=0;
  const raw={};Object.defineProperty(raw,'file',{enumerable:true,get(){accessed++;return'a.js';}});
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:raw}}),err('INVALID_MODULE'));
  assert.equal(accessed,0);
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:{file:'a.js',isEntry:true,imports:new Array(1)}}}),err('INVALID_STATIC_IMPORTS'));
});

test('standalone/repeated same outputs counted once; opaque asset not automatically modulepreloaded', () => {
  const r=analyzeAssetFrontier({manifest:{
    a:{file:'a.js',isEntry:true,imports:['b','c'],assets:['download.js','print.css','shared.svg']},
    b:{file:'common.js',css:['common.css'],assets:['shared.svg']},
    c:{file:'common.js'},
    d:{file:'download.js'},
    e:{file:'shared.svg'},
  },encodedSizes:{'a.js':2,'common.js':3,'common.css':4,'shared.svg':5,'download.js':6,'print.css':7}});
  assert.equal(r.required.length,6);
  assert.equal(r.deferred.length,0);
  assert.equal(r.bytes.required.totalEncodedBytes,27);
  assert(!r.preload.some(h=>h.path==='download.js'));
  assert(!r.preload.some(h=>h.path==='print.css'));
  assert.equal(r.preload.filter(h=>h.path==='common.js').length,1);
  assert(byPath(r,'common.js').reasons.some(x=>x.type==='module-file'&&x.module==='b'));
  assert(byPath(r,'common.js').reasons.some(x=>x.type==='module-file'&&x.module==='c'));
  assert.throws(()=>analyzeAssetFrontier({manifest:{a:{file:'a.js',isEntry:true,css:['b.js']},b:{file:'b.js'}}}),err('CONFLICTING_ASSET_KIND'));
});

test('iterative static traversal handles deep graph without recursion overflow', () => {
  const manifest={};
  for(let i=0;i<2000;i++)manifest[`m${i}`]={file:`m${i}.js`,isEntry:i===0,imports:i+1<2000?[`m${i+1}`]:[]};
  const r=analyzeAssetFrontier({manifest});
  assert.equal(r.required.length,2000);
  assert.equal(r.modules.required[0],'m1999');
  assert.equal(r.modules.required.at(-1),'m0');
  assert.equal(r.bytes.required.unknownFileCount,2000);
});

test('offline audit measures the chosen profile without mixing sizes; CLI emits a real JSON report', async t => {
  const {mkdtemp,mkdir,writeFile,rm,symlink}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {execFile}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const {promisify}=await import('node:util');
  const {gzipSync,brotliCompressSync}=await import('node:zlib');
  const {auditAssetFiles}=await import('../bench/asset-audit.mjs');
  const run=promisify(execFile);
  const fixture=await mkdtemp(join(tmpdir(),'pulse-asset-audit-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  const root=join(fixture,'dist');await mkdir(root);await mkdir(join(root,'assets'));
  const manifestPath=join(fixture,'manifest.json');
  const manifest={
    'index.html':{file:'assets/main.js',isEntry:true,css:['assets/main.css'],dynamicImports:['src/action.js']},
    'src/action.js':{file:'assets/action.js',isDynamicEntry:true},
  };
  await writeFile(manifestPath,JSON.stringify(manifest));
  const main=Buffer.from('console.log("hello world");'.repeat(100));
  const css=Buffer.from('body{background:#fff;}');
  const action=Buffer.from('export const action=1;');
  await writeFile(join(root,'assets/main.js'),main);
  await writeFile(join(root,'assets/main.css'),css);
  await writeFile(join(root,'assets/action.js'),action);
  const br=brotliCompressSync(main),gz=gzipSync(main);
  await writeFile(join(root,'assets/main.js.br'),br);
  await writeFile(join(root,'assets/main.js.gz'),gz);
  const params={manifestPath,assetRoot:root};
  const identity=await auditAssetFiles(params);
  assert.equal(identity.report.bytes.required.totalEncodedBytes,main.length+css.length);
  assert.equal(identity.report.bytes.deferred.totalEncodedBytes,action.length);
  const brotli=await auditAssetFiles({...params,encoding:'br',actionRoots:['src/action.js'],budgetBytes:10000});
  assert.equal(brotli.report.bytes.required.knownEncodedBytes,br.length);
  assert.equal(brotli.report.bytes.required.totalEncodedBytes,null);
  assert.deepEqual(brotli.measurement.unknownPaths,['assets/action.js','assets/main.css']);
  assert.equal(brotli.report.budget.status,'unknown');
  const gzip=await auditAssetFiles({...params,encoding:'gzip'});
  assert.equal(gzip.report.bytes.required.knownEncodedBytes,gz.length);
  assert.equal(gzip.report.bytes.required.totalEncodedBytes,null);
  const script=new URL('../bench/asset-audit.mjs',import.meta.url);
  const {stdout}=await run(process.execPath,[fileURLToPath(script),'--manifest',manifestPath,'--asset-root',root,'--encoding','br','--entry','index.html','--action','src/action.js']);
  const cli=JSON.parse(stdout);assert.equal(cli.report.bytes.required.knownEncodedBytes,br.length);
  assert.equal(cli.measurement.encoding,'br');
  // An existing symlink target outside the given root must not be measured.
  const outside=join(fixture,'outside');await writeFile(outside,'outside bytes');
  try { await symlink(outside,join(root,'assets/escape.js')); }
  catch(e) { if(e?.code==='EPERM'||e?.code==='EACCES'||e?.code==='ENOSYS')return;throw e; }
  await writeFile(manifestPath,JSON.stringify({a:{file:'assets/escape.js',isEntry:true}}));
  await assert.rejects(auditAssetFiles(params),e=>e.code==='ASSET_ESCAPE');
});

test('current Vite documented worker/standalone CSS shape: no window modulepreload for worker bundle', () => {
  // Shape from https://vite.dev/guide/backend-integration (worker flags,
  // separate CSS/asset manifest entries); renamed minimal fixture.
  const manifest={
    'views/foo.js':{file:'assets/foo-1.js',src:'views/foo.js',isEntry:true,imports:['_shared-1.js'],css:['assets/foo-1.css'],dynamicImports:['_worker_entry.js']},
    '_shared-1.js':{file:'assets/shared-1.js',css:['assets/shared-1.css']},
    '_shared-1.css':{file:'assets/shared-1.css',src:'_shared-1.css'},
    '_worker_entry.js':{file:'assets/worker-1.js',isWorker:true,isWorkerEntry:true,imports:['_worker_shared.js']},
    '_worker_shared.js':{file:'assets/worker-shared-1.js',isWorker:true},
  };
  const r=analyzeAssetFrontier({manifest,actionRoots:['_worker_entry.js']});
  assert(r.required.some(a=>a.path==='assets/worker-1.js'));
  assert(r.required.some(a=>a.path==='assets/worker-shared-1.js'));
  assert(!r.preload.some(a=>a.path.includes('worker')));
  assert.equal(r.required.filter(a=>a.path==='assets/shared-1.css').length,1);
  assert(!r.deferred.some(a=>a.path==='assets/shared-1.css'));
});
