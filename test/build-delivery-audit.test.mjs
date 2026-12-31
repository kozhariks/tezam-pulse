import test from 'node:test';
import assert from 'node:assert/strict';
import {auditBuildDelivery} from '../src/build-delivery-audit.mjs';

const manifest={
 'index.html':{file:'assets/index.js',isEntry:true,assets:['assets/unrelated.png'],dynamicImports:['../../core/kds','client']},
 '../../core/kds':{file:'assets/kds.js',imports:['shared'],css:['assets/kds.css'],dynamicImports:['print']},
 shared:{file:'assets/shared.js'},
 print:{file:'assets/print.js',imports:['shared']},
 client:{file:'assets/client.js',imports:['shared']}
};
const buildPaths=['index.html','assets/global.css','assets/index.js','assets/unrelated.png','assets/kds.js','assets/kds.css','assets/shared.js','assets/print.js','assets/client.js'];
const sizes=Object.fromEntries(buildPaths.map((p,i)=>[p,(i+1)*10]));
const input={manifest,buildId:'b1',buildPaths,encodedSizes:sizes,mandatoryPaths:['index.html','assets/global.css'],
 routes:[{id:'kds',offline:true,entryKeys:['index.html'],actionRoots:['../../core/kds','print'],criticalAssetPaths:[]},
 {id:'clients',offline:false,entryKeys:['index.html'],actionRoots:['client'],criticalAssetPaths:[],observedPaths:['assets/index.js','assets/client.js','assets/kds.js','assets/unknown.js']}],
 precachePaths:['index.html','assets/index.js','assets/kds.js','assets/unrelated.png']};
test('offline static dependency closure explicitly includes dynamic action roots and global CSS',()=>{
 const r=auditBuildDelivery(input);
 assert.equal(r.offline.status,'missing-required');
 assert.deepEqual(r.offline.missingPrecache,['assets/global.css','assets/kds.css','assets/print.js','assets/shared.js']);
 assert.deepEqual(r.offline.existingOutsideDeclaredPlan,['assets/unrelated.png']);
 assert(!r.offline.requiredPaths.includes('assets/client.js'));assert(!r.offline.requiredPaths.includes('assets/unrelated.png'));
 assert.equal(r.offline.bytes.totalEncodedBytes,320);
});
test('reported unexpected observed paths never imply safe removal',()=>{
 const x=auditBuildDelivery(input).routes[1];
 assert.deepEqual(x.observedOutsideClosure,['assets/kds.js']);
 assert.deepEqual(x.observedOutsideBuild,['assets/unknown.js']);
 assert.equal(x.observedOutsideClosureBytes.totalEncodedBytes,50);
 assert.equal(x.missingPrecache,null);
});
test('all-associated mode retains manifest media by default',()=>{
 const r=auditBuildDelivery({...input,routes:[{id:'kds',offline:true,entryKeys:['index.html'],actionRoots:['../../core/kds']}]});
 assert(r.offline.requiredPaths.includes('assets/unrelated.png'));
});
test('missing size does not become zero',()=>{
 const r=auditBuildDelivery({...input,encodedSizes:{}});
 assert.equal(r.offline.bytes.totalEncodedBytes,null);
 assert.equal(r.offline.bytes.unknownFileCount,r.offline.requiredPaths.length);
});
test('complete explicit coverage is not an offline functionality claim',()=>{
 const a=auditBuildDelivery(input);
 const r=auditBuildDelivery({...input,precachePaths:a.offline.requiredPaths});
 assert.equal(r.offline.status,'declared-closure-covered');
 assert.deepEqual(r.offline.missingPrecache,[]);
});
test('stale cache entry reported if complete closure covered',()=>{
 const a=auditBuildDelivery(input);
 const r=auditBuildDelivery({...input,precachePaths:[...a.offline.requiredPaths,'assets/stale.js']});
 assert.equal(r.offline.status,'unknown-build-files');
 assert.deepEqual(r.offline.existingOutsideBuild,['assets/stale.js']);
});
test('rejects unsafe output paths, missing build files and unknown roots',()=>{
 assert.throws(()=>auditBuildDelivery({...input,mandatoryPaths:['../bad']}),/INVALID_MANDATORY_PATHS/);
 assert.throws(()=>auditBuildDelivery({...input,mandatoryPaths:['assets/missing.js']}),/MISSING_BUILD_FILE/);
 assert.throws(()=>auditBuildDelivery({...input,routes:[{id:'kds',offline:true,entryKeys:['x']}]}),/UNKNOWN_ROOT/);
});
test('not checked when the actual precache list was not supplied',()=>{
 const r=auditBuildDelivery({...input,precachePaths:undefined});
 assert.equal(r.offline.status,'not-checked');
 assert.equal(r.offline.missingPrecache,null);
});


 test('non-offline route report never claims offline coverage',()=>{
 const r=auditBuildDelivery({...input,routes:[input.routes[1]]});
 assert.equal(r.offline.status,'not-applicable');
 });
