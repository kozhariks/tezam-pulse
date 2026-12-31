import test from 'node:test';
import assert from 'node:assert/strict';
import {packPublicTable,unpackPublicTable,hashPublicTable,createPublicTableDelta,applyPublicTableDelta,createPublicSnapshotStore} from '../src/public-packet.mjs';
const a={classification:'public-static',schemaId:'catalog-v1',scopeId:'demo-public',revision:'r1',key:'id',fields:[
 {name:'id',type:'integer',nullable:false},{name:'name',type:'string',nullable:false},{name:'price',type:'number',nullable:false},
 {name:'color',type:'string',nullable:true},{name:'available',type:'boolean',nullable:false}
]},b={...a,revision:'r2'};
const rows=Array.from({length:300},(_,i)=>({id:i+1,name:'product '+i,price:5+i/100,color:i%2?'red':'blue',available:true}));
const clone=x=>JSON.parse(JSON.stringify(x));
test('exact flat roundtrip with sequential integer and low-cardinality/RLE columns',()=>{
 const p=packPublicTable({contract:a,rows});assert.equal(p.columns[0].kind,'delta-rle');assert.equal(p.columns[4].kind,'rle');
 assert.deepEqual(unpackPublicTable({contract:a,packet:p}),rows);assert(Object.isFrozen(p.columns));
 assert(JSON.stringify(p).length<JSON.stringify(rows).length);
});
test('empty arrays, nullable Unicode, finite floats and unsafe integer delta fallback',()=>{
 const input=[{id:-Number.MAX_SAFE_INTEGER,name:'цветы 🌷',price:1.123456789,color:null,available:false},{id:Number.MAX_SAFE_INTEGER,name:'测试',price:0,color:'💐',available:true}];
 assert.deepEqual(unpackPublicTable({contract:a,packet:packPublicTable({contract:a,rows:input})}),input);
 assert.deepEqual(unpackPublicTable({contract:a,packet:packPublicTable({contract:a,rows:[]})}),[]);
});
test('private classification, unexpected/secret fields, duplicates, incorrect type fail closed',()=>{
 for(const patch of [{contract:{...a,classification:'personal'}},{rows:[{...rows[0],extra:'value'}]},{rows:[rows[0],rows[0]]},
 {rows:[{...rows[0],id:1.5}]},{contract:{...a,key:'price'}},{contract:{...a,fields:[...a.fields,{name:'token',type:'string',nullable:false}]}}])
  assert.throws(()=>packPublicTable({contract:a,rows,...patch}));
});
test('bad packet identity, unknown modes, expansion count and type mismatches are rejected',()=>{
 const p=packPublicTable({contract:a,rows});
 for(const mutate of [x=>x.revision='bad',x=>x.scopeId='other',x=>x.count=999999,x=>x.columns[0].runs[0][1]=100000,
 x=>x.columns[1]={kind:'raw',values:[]},x=>x.columns[4]={kind:'unknown'},x=>x.columns[4].runs[0][0]='false']){
  const q=clone(p);mutate(q);assert.throws(()=>unpackPublicTable({contract:a,packet:q}));
 }
});
test('versioned delta handles deletion, update, insertion and exact order without mutating base',async()=>{
 const target=rows.filter(r=>r.id!==2).map(r=>r.id===5?{...r,price:42.75}:r);target.push({id:900,name:'new',price:3,color:null,available:false});
 const before=clone(rows),d=await createPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,targetRows:target});
 assert.equal(d.order,null);assert.equal(d.upserts.count,2);assert.deepEqual(d.removed,[2]);
 const out=await applyPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,delta:d});
 assert.deepEqual(out.rows,target);assert.equal(out.digest,await hashPublicTable({contract:b,rows:target}));assert.deepEqual(rows,before);
 const reordered=[...target].reverse(),d2=await createPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,targetRows:reordered});
 assert.equal(d2.order.length,reordered.length);assert.deepEqual((await applyPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,delta:d2})).rows,reordered);
});
test('stale base and wrong scope, corrupted target, removal and order never produce new snapshot',async()=>{
 const target=rows.slice(1),d=await createPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,targetRows:target});
 await assert.rejects(applyPublicTableDelta({baseContract:a,targetContract:b,baseRows:[{...rows[0],price:100},...rows.slice(1)],delta:d}),/STALE_BASE/);
 for(const mutate of [x=>x.targetDigest='f'.repeat(64),x=>x.removed=[9999],x=>x.order=Array(target.length).fill(2),x=>x.scopeId='other']){
  const bad=clone(d);mutate(bad);await assert.rejects(applyPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,delta:bad}));
 }
 await assert.rejects(applyPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,delta:d,expectedTargetDigest:'b'.repeat(64)}),/DELTA_MISMATCH/);
 await assert.rejects(createPublicTableDelta({baseContract:a,targetContract:{...b,scopeId:'other'},baseRows:rows,targetRows:target}),/INCOMPATIBLE_REVISION/);
});
test('deterministic mixed scalar and integer sequences roundtrip for 100 generated cases',()=>{
 let seed=5;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let trial=0;trial<100;trial++){
  const r=Array.from({length:rand(100)},(_,i)=>({id:i*3,name:'x'+rand(13)+'Ω',price:rand(999)/100,color:rand(2)?null:'red',available:!!rand(2)}));
  assert.deepEqual(unpackPublicTable({contract:a,packet:packPublicTable({contract:a,rows:r})}),r);
 }
});

test('native serialization after strict schema normalization preserves canonical digest exactly',async()=>{
 const {canonicalJSON}=await import('../src/verify.mjs');
 const {createHash}=await import('node:crypto');
 const expected=createHash('sha256').update(canonicalJSON({contract:a,rows})).digest('hex');
 assert.equal(await hashPublicTable({contract:a,rows}),expected);
});
test('strict faster validator rejects accessors and hidden fields without invoking getter',()=>{
 let called=0;const r={...rows[0]};Object.defineProperty(r,'price',{get(){called++;return 5;},enumerable:true});
 assert.throws(()=>packPublicTable({contract:a,rows:[r]}));assert.equal(called,0);
 const extra={...rows[0]};Object.defineProperty(extra,'hidden',{value:1,enumerable:false});assert.throws(()=>packPublicTable({contract:a,rows:[extra]}));
});

test('snapshot store rejects response races, supports atomic full fallback and immutable version updates',async()=>{
 const store=createPublicSnapshotStore({contract:a}),aDigest=await hashPublicTable({contract:a,rows});
 const initial=store.beginUpdate();assert.equal(initial.baseHint,null);
 assert.equal((await initial.acceptFull({contract:a,rows,expectedDigest:aDigest})).applied,true);
 const target=rows.slice(1),d=await createPublicTableDelta({baseContract:a,targetContract:b,baseRows:rows,targetRows:target});
 const older=store.beginUpdate(),newer=store.beginUpdate();
 assert.equal(older.baseHint.digest,aDigest);
 assert.equal((await older.acceptDelta({targetContract:b,delta:d,expectedTargetDigest:d.targetDigest})).reason,'SUPERSEDED');
 const corrupt=clone(d);corrupt.targetDigest='f'.repeat(64);
 assert.equal((await newer.acceptDelta({targetContract:b,delta:corrupt,expectedTargetDigest:d.targetDigest})).reason,'FULL_REQUIRED');
 assert.equal(store.snapshot().revision,'r1');
 assert.equal((await newer.acceptFull({contract:b,rows:target,expectedDigest:d.targetDigest})).applied,true);
 assert.deepEqual(store.snapshot().rows,target);assert(Object.isFrozen(store.snapshot().rows[0]));
});
test('superseding an async digest or resetting while in flight cannot overwrite newer snapshot',async()=>{
 const store=createPublicSnapshotStore({contract:a}),expectedDigest=await hashPublicTable({contract:a,rows});
 const t=store.beginUpdate(),pending=t.acceptFull({contract:a,rows,expectedDigest});store.reset();
 assert.equal((await pending).reason,'SUPERSEDED');assert.equal(store.snapshot(),null);
 const next=store.beginUpdate();assert.equal((await next.acceptFull({contract:a,rows,expectedDigest:'f'.repeat(64)})).reason,'INVALID_FULL');assert.equal(store.snapshot(),null);
 next.abort();assert.equal((await next.acceptFull({contract:a,rows,expectedDigest})).reason,'SUPERSEDED');
});

test('snapshot store rejects reuse of immutable revision for different content',async()=>{
 const store=createPublicSnapshotStore({contract:a}),expectedDigest=await hashPublicTable({contract:a,rows});
 await store.beginUpdate().acceptFull({contract:a,rows,expectedDigest});
 const changed=[{...rows[0],price:100},...rows.slice(1)],different=await hashPublicTable({contract:a,rows:changed});
 const result=await store.beginUpdate().acceptFull({contract:a,rows:changed,expectedDigest:different});
 assert.equal(result.reason,'REVISION_REUSE');assert.equal(store.snapshot().digest,expectedDigest);
});
