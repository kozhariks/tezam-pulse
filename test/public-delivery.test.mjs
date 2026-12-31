import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync,brotliDecompressSync} from 'node:zlib';
import {preparePublicDelivery,choosePublicDelivery} from '../src/public-delivery.mjs';
import {unpackPublicTable,applyPublicTableDelta} from '../src/public-packet.mjs';
const baseContract={classification:'public-static',schemaId:'demo',scopeId:'public',revision:'r1',key:'id',fields:[
 {name:'id',type:'integer',nullable:false},{name:'name',type:'string',nullable:false},{name:'price',type:'number',nullable:false},
 {name:'category',type:'string',nullable:false},{name:'available',type:'boolean',nullable:false}
]},contract={...baseContract,revision:'r2'};
const base=Array.from({length:1000},(_,i)=>({id:i,name:'catalog item '+i,price:5+i/100,category:'cat'+(i%8),available:true}));
const rows=base.map((r,i)=>i%100===0?{...r,price:r.price+1}:r);
const prepared=await preparePublicDelivery({contract,rows,base:{contract:baseContract,rows:base}});
const decode=v=>JSON.parse((v.encoding==='gzip'?gunzipSync(v.body):v.encoding==='br'?brotliDecompressSync(v.body):v.body).toString('utf8'));
const decodeMs=Object.fromEntries(prepared.variants.map(v=>[v.id,5]));
const cfg={prepared,enabled:true,approvedVariantIds:prepared.variants.filter(v=>v.format!=='json').map(v=>v.id),acceptedEncodings:['identity','gzip','br'],acceptedFormats:['json','table','delta'],
 clientBase:{revision:prepared.baseRevision,digest:prepared.baseDigest},network:{downKbps:100},decodeMs};
test('materializes conventional, packed and delta with each actual codec and exact roundtrip',async()=>{
 assert.equal(prepared.variants.length,9);assert.equal(prepared.deltaStatus,'available');
 for(const v of prepared.variants){
  assert.equal(v.wireBytes,v.body.length);
  const x=decode(v),r=v.format==='json'?x:v.format==='table'?unpackPublicTable({contract,packet:x}):(await applyPublicTableDelta({baseContract,targetContract:contract,baseRows:base,delta:x})).rows;
  assert.deepEqual(r,rows);
 }
});
test('chooses real compressed delta only for proven base match and mobile profile net gain',()=>{
 const v=choosePublicDelivery(cfg);assert.equal(v.format,'delta');assert(v.gainBytes>0);assert(v.estimatedGainPercent>5);
 assert.notEqual(choosePublicDelivery({...cfg,clientBase:{revision:'r1',digest:'f'.repeat(64)}}).format,'delta');
});
test('unknown profile, missing device measurement, unsupported format, or slow decode fallback',()=>{
 for(const patch of [{enabled:false},{approvedVariantIds:[]},{network:undefined},{decodeMs:{}},{acceptedFormats:['json']},{decodeMs:{...decodeMs,'table:identity':10000,'table:gzip':10000,'table:br':10000,'delta:identity':10000,'delta:gzip':10000,'delta:br':10000}}]){
  const v=choosePublicDelivery({...cfg,...patch});assert.equal(v.format,'json');
 }
});
test('a conventional codec excluded by actual negotiation is never selected; no raw format rejects',()=>{
 const v=choosePublicDelivery({...cfg,acceptedEncodings:['gzip']});assert.equal(v.encoding,'gzip');
 assert.throws(()=>choosePublicDelivery({...cfg,acceptedEncodings:[]}),/INVALID_CONFIG/);
});
test('bad candidate base conservatively falls back to full representations',async()=>{
 const p=await preparePublicDelivery({contract,rows,base:{contract:{...baseContract,scopeId:'other'},rows:base}});
 assert.equal(p.deltaStatus,'unavailable');assert(!p.variants.some(v=>v.format==='delta'));
});
test('tiny table/fast connection cannot claim a gain merely by reducing raw uncompressed bytes',async()=>{
 const p=await preparePublicDelivery({contract,rows:rows.slice(0,1)});
 const v=choosePublicDelivery({prepared:p,acceptedEncodings:['identity','gzip','br'],acceptedFormats:['json','table'],network:{downKbps:100000},decodeMs:Object.fromEntries(p.variants.map(v=>[v.id,1]))});
 assert.equal(v.format,'json');
});
