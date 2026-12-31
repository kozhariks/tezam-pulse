import { canonicalJSON } from './verify.mjs';

const fail=code=>{throw Error('Pulse Public Packet: '+code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(x);
const field=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(x)&&!['constructor','prototype'].includes(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===[...keys].sort().join('|');
const int=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const types=new Set(['string','integer','number','boolean']);
const MAX_ROWS=10000,MAX_CELLS=60000,MAX_FIELDS=32,MAX_STRING=4096,MAX_DICT=512;
const encoder=new TextEncoder();
const size=x=>encoder.encode(JSON.stringify(x)).length;
const snapshot=v=>JSON.parse(canonicalJSON(v));
const freeze=x=>{if(x&&typeof x==='object'){for(const v of Object.values(x))freeze(v);Object.freeze(x);}return x;};
const maxRows=c=>Math.min(MAX_ROWS,Math.floor(MAX_CELLS/c.fields.length));

/** Closed, stable public snapshot schema. Scope is an application-provided
 * public dataset alias, not a tenant authorization mechanism. Never use
 * this path for personalized/private/secret data or reflected user input. */
export function normalizePublicTableContract(input) {
 const c=snapshot(input);
 if(!exact(c,['classification','schemaId','scopeId','revision','fields','key'])||
    c.classification!=='public-static'||![c.schemaId,c.scopeId,c.revision].every(id)||
    !Array.isArray(c.fields)||!int(c.fields.length,1,MAX_FIELDS)||!field(c.key))fail('INVALID_CONTRACT');
 const names=new Set();
 for(const f of c.fields){
   if(!exact(f,['name','type','nullable'])||!field(f.name)||names.has(f.name)||!types.has(f.type)||typeof f.nullable!=='boolean')fail('INVALID_FIELD');
   canonicalJSON({[f.name]:null});names.add(f.name);
 }
 const k=c.fields.find(f=>f.name===c.key);
 if(!k||k.nullable||!['string','integer'].includes(k.type))fail('INVALID_KEY');
 return freeze(c);
}
function scalar(v,f) {
 if(v===null)return f.nullable;
 if(f.type==='integer')return Number.isSafeInteger(v);
 if(f.type==='number')return typeof v==='number'&&Number.isFinite(v);
 if(f.type==='string')return typeof v==='string'&&v.length<=MAX_STRING;
 return typeof v==='boolean';
}
const plain=x=>x!==null&&typeof x==='object'&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const sortedFields=c=>[...c.fields].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
function validateConstructedRows(c,rows) {
 // All cells were validated before construction. Native serialization is
 // safe here, and avoids a second JS canonical walk over large tables.
 if(rows.length>maxRows(c)||JSON.stringify(rows).length>4*1024*1024)fail('ROW_LIMIT');
 const seen=new Set();
 for(const r of rows){if(seen.has(r[c.key]))fail('DUPLICATE_KEY');seen.add(r[c.key]);}
 return rows;
}
function normalizeRows(c,raw) {
 if(!Array.isArray(raw)||raw.length>maxRows(c)||Reflect.ownKeys(raw).length!==raw.length+1)fail('ROW_LIMIT');
 const fields=sortedFields(c),rows=[];
 for(let i=0;i<raw.length;i++){
   const d=Object.getOwnPropertyDescriptor(raw,String(i)),r=d?.value;
   if(!d?.enumerable||!Object.hasOwn(d,'value')||!plain(r)||Reflect.ownKeys(r).length!==fields.length)fail('INVALID_ROW');
   const out={};
   for(const f of fields){
     const x=Object.getOwnPropertyDescriptor(r,f.name);
     if(!x?.enumerable||!Object.hasOwn(x,'value')||!scalar(x.value,f))fail('INVALID_ROW');
     // JSON normalizes -0 to 0; preserve that same JSON semantic.
     out[f.name]=x.value===0?0:x.value;
   }
   rows.push(out);
 }
 return validateConstructedRows(c,rows);
}
export function normalizePublicTable({contract,rows}) {
 const c=normalizePublicTableContract(contract);
 return freeze({contract:c,rows:freeze(normalizeRows(c,rows))});
}
function runs(values) {
 const out=[];
 for(const v of values){
   const last=out.at(-1);
   if(last&&last[0]===v)last[1]++;else out.push([v,1]);
 }
 return out;
}
function packColumn(values,f) {
 const candidates=[{kind:'raw',values}];
 if(values.length>1){
   const rs=runs(values);
   if(rs.length<values.length)candidates.push({kind:'rle',runs:rs});
   const dict=[],map=new Map(),indices=[];
   let fits=true;
   for(const v of values){
     if(!map.has(v)){if(dict.length>=MAX_DICT){fits=false;break;}map.set(v,dict.length);dict.push(v);}
     indices.push(map.get(v));
   }
   if(fits&&dict.length<values.length)candidates.push({kind:'dict',values:dict,indices});
   if(f.type==='integer'&&values.every(Number.isSafeInteger)){
     const deltas=values.slice(1).map((v,i)=>v-values[i]);
     if(deltas.every(Number.isSafeInteger))candidates.push({kind:'delta-rle',first:values[0],runs:runs(deltas)});
   }
 }
 // Prefer the original vector on a tie; real external compression selection
 // compares both the complete JSON and packed wire representations.
 return candidates.map((v,i)=>({v,i,bytes:size(v)})).sort((a,b)=>a.bytes-b.bytes||a.i-b.i)[0].v;
}
function pack(c,rows) {
 return freeze({schema:'pulse-public-table/v1',schemaId:c.schemaId,scopeId:c.scopeId,revision:c.revision,
  fields:c.fields.map(f=>f.name),count:rows.length,columns:c.fields.map(f=>packColumn(rows.map(r=>r[f.name]),f))});
}
export function packPublicTable({contract,rows}) {
 const t=normalizePublicTable({contract,rows});
 return pack(t.contract,t.rows);
}
function unpackColumn(col,n,f) {
 const out=[],push=v=>{if(!scalar(v,f)||out.length>=n)fail('INVALID_COLUMN');out.push(v);};
 if(!col||typeof col!=='object')fail('INVALID_COLUMN');
 if(col.kind==='raw'){
   if(!exact(col,['kind','values'])||!Array.isArray(col.values)||col.values.length!==n)fail('INVALID_COLUMN');
   col.values.forEach(push);
 }else if(col.kind==='dict'){
   if(!exact(col,['kind','values','indices'])||!Array.isArray(col.values)||!int(col.values.length,1,MAX_DICT)||
      new Set(col.values).size!==col.values.length||col.values.some(v=>!scalar(v,f))||
      !Array.isArray(col.indices)||col.indices.length!==n)fail('INVALID_COLUMN');
   for(const i of col.indices){if(!int(i,0,col.values.length-1))fail('INVALID_COLUMN');push(col.values[i]);}
 }else if(col.kind==='rle'){
   if(!exact(col,['kind','runs'])||!Array.isArray(col.runs)||col.runs.length>n)fail('INVALID_COLUMN');
   for(const r of col.runs){
     if(!Array.isArray(r)||r.length!==2||!int(r[1],1,n-out.length)||!scalar(r[0],f))fail('INVALID_COLUMN');
     for(let i=0;i<r[1];i++)push(r[0]);
   }
 }else if(col.kind==='delta-rle'){
   if(!exact(col,['kind','first','runs'])||f.type!=='integer'||!Number.isSafeInteger(col.first)||!Array.isArray(col.runs)||col.runs.length>n)fail('INVALID_COLUMN');
   push(col.first);let prev=col.first;
   for(const r of col.runs){
     if(!Array.isArray(r)||r.length!==2||!Number.isSafeInteger(r[0])||!int(r[1],1,n-out.length))fail('INVALID_COLUMN');
     for(let i=0;i<r[1];i++){prev+=r[0];push(prev);}
   }
 }else fail('INVALID_COLUMN');
 if(out.length!==n)fail('INVALID_COLUMN');
 return out;
}
export function unpackPublicTable({contract,packet}) {
 const c=normalizePublicTableContract(contract),p=snapshot(packet);
 if(!exact(p,['schema','schemaId','scopeId','revision','fields','count','columns'])||p.schema!=='pulse-public-table/v1'||
    p.schemaId!==c.schemaId||p.scopeId!==c.scopeId||p.revision!==c.revision||
    !Array.isArray(p.fields)||p.fields.length!==c.fields.length||p.fields.some((v,i)=>v!==c.fields[i].name)||
    !int(p.count,0,maxRows(c))||!Array.isArray(p.columns)||p.columns.length!==c.fields.length)fail('PACKET_MISMATCH');
 const cols=p.columns.map((col,i)=>unpackColumn(col,p.count,c.fields[i]));
 const indices=c.fields.map((f,i)=>({name:f.name,i})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 const rows=Array.from({length:p.count},(_,i)=>{const r={};for(const f of indices){const v=cols[f.i][i];r[f.name]=v===0?0:v;}return r;});
 // Enforce unique identity and exactly the same strict JSON policy on output;
 // decoded amplification is bounded even when a tiny packet expands heavily.
 return freeze(validateConstructedRows(c,rows));
}
const digest=async(c,rows)=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',
 encoder.encode(JSON.stringify({contract:c,rows})))),b=>b.toString(16).padStart(2,'0')).join('');
export async function hashPublicTable({contract,rows}) {
 const t=normalizePublicTable({contract,rows});return digest(t.contract,t.rows);
}
function compatible(a,b) {
 return a.revision!==b.revision&&canonicalJSON({...a,revision:b.revision})===canonicalJSON(b);
}
function equalKeys(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i]);}
/** Versioned, ordered row delta. Both datasets must be expressly public,
 * closed-schema snapshots with unique identity, not live mutable state. */
export async function createPublicTableDelta({baseContract,targetContract,baseRows,targetRows}) {
 const a=normalizePublicTable({contract:baseContract,rows:baseRows}),b=normalizePublicTable({contract:targetContract,rows:targetRows});
 if(!compatible(a.contract,b.contract))fail('INCOMPATIBLE_REVISION');
 const key=a.contract.key,old=new Map(a.rows.map(r=>[r[key],r])),next=new Map(b.rows.map(r=>[r[key],r]));
 const removed=a.rows.filter(r=>!next.has(r[key])).map(r=>r[key]);
 const upserts=b.rows.filter(r=>!old.has(r[key])||canonicalJSON(old.get(r[key]))!==canonicalJSON(r));
 const natural=[...a.rows.filter(r=>next.has(r[key])).map(r=>r[key]),...b.rows.filter(r=>!old.has(r[key])).map(r=>r[key])];
 const order=b.rows.map(r=>r[key]);
 return freeze({schema:'pulse-public-delta/v1',schemaId:b.contract.schemaId,scopeId:b.contract.scopeId,
  fromRevision:a.contract.revision,toRevision:b.contract.revision,baseDigest:await digest(a.contract,a.rows),
  targetDigest:await digest(b.contract,b.rows),targetCount:b.rows.length,removed,
  upserts:pack(b.contract,upserts),order:equalKeys(natural,order)?null:order});
}
/** Reconstruct into a new snapshot, never mutate base/cache. Reject stale or
 * corrupt input. Hashes bind content; the trusted origin still authenticates
 * the response. Caller falls back to a full snapshot on rejection. */
export async function applyPublicTableDelta({baseContract,targetContract,baseRows,delta,expectedTargetDigest}) {
 const a=normalizePublicTable({contract:baseContract,rows:baseRows}),b=normalizePublicTableContract(targetContract),d=snapshot(delta);
 if(!compatible(a.contract,b)||
    !exact(d,['schema','schemaId','scopeId','fromRevision','toRevision','baseDigest','targetDigest','targetCount','removed','upserts','order'])||
    d.schema!=='pulse-public-delta/v1'||d.schemaId!==b.schemaId||d.scopeId!==b.scopeId||
    d.fromRevision!==a.contract.revision||d.toRevision!==b.revision||!hex(d.baseDigest)||!hex(d.targetDigest)||
    (expectedTargetDigest!==undefined&&(!hex(expectedTargetDigest)||expectedTargetDigest!==d.targetDigest))||
    !int(d.targetCount,0,maxRows(b))||!Array.isArray(d.removed)||d.removed.length>a.rows.length)fail('DELTA_MISMATCH');
 if(await digest(a.contract,a.rows)!==d.baseDigest)fail('STALE_BASE');
 const key=b.key,map=new Map(a.rows.map(r=>[r[key],r])),removed=new Set();
 for(const k of d.removed){if(!map.has(k)||removed.has(k))fail('INVALID_REMOVE');removed.add(k);map.delete(k);}
 const upserts=unpackPublicTable({contract:b,packet:d.upserts});
 for(const r of upserts){if(removed.has(r[key]))fail('INVALID_UPSERT');map.set(r[key],r);}
 if(map.size!==d.targetCount)fail('COUNT_MISMATCH');
 let rows;
 if(d.order===null)rows=[...map.values()];
 else {
   if(!Array.isArray(d.order)||d.order.length!==map.size||new Set(d.order).size!==map.size||d.order.some(k=>!map.has(k)))fail('INVALID_ORDER');
   rows=d.order.map(k=>map.get(k));
 }
 const result=validateConstructedRows(b,rows);
 if(await digest(b,result)!==d.targetDigest)fail('TARGET_DIGEST_MISMATCH');
 return freeze({revision:b.revision,digest:d.targetDigest,rows:freeze(result)});
}

/** One public snapshot per application-owned store. Begin at network request
 * start, not response arrival: a later request or reset invalidates older
 * tickets. A delta failure leaves the prior immutable snapshot unchanged and
 * permits the SAME current ticket to request a full authoritative snapshot.
 * This is memory-only, not an auth/freshness or offline-order mechanism. */
export function createPublicSnapshotStore({contract}) {
 const schema=normalizePublicTableContract(contract);
 const matches=c=>canonicalJSON({...c,revision:schema.revision})===canonicalJSON(schema);
 let generation=0,current=null;
 const stopped=reason=>freeze({applied:false,reason});
 function beginUpdate(){
   const ticket=++generation,base=current;
   let busy=false,closed=false;
   const isCurrent=()=>!closed&&ticket===generation;
   const commit=(c,rows,d)=>{
     if(!isCurrent())return stopped('SUPERSEDED');
     if(current?.revision===c.revision&&current.digest!==d)return stopped('REVISION_REUSE');
     current=freeze({contract:c,revision:c.revision,digest:d,rows:freeze(rows)});
     closed=true;return freeze({applied:true,reason:'UPDATED',snapshot:current});
   };
   async function acceptFull({contract,rows,expectedDigest}){
     if(!isCurrent())return stopped('SUPERSEDED');
     if(busy)return stopped('BUSY');
     busy=true;
     try{
       const t=normalizePublicTable({contract,rows});
       if(!matches(t.contract)||!hex(expectedDigest))return stopped('INVALID_FULL');
       const d=await digest(t.contract,t.rows);
       if(!isCurrent())return stopped('SUPERSEDED');
       if(d!==expectedDigest)return stopped('INVALID_FULL');
       return commit(t.contract,t.rows,d);
     }catch{return stopped(isCurrent()?'INVALID_FULL':'SUPERSEDED');}
     finally{busy=false;}
   }
   async function acceptDelta({targetContract,delta,expectedTargetDigest}){
     if(!isCurrent())return stopped('SUPERSEDED');
     if(busy)return stopped('BUSY');
     if(!base)return stopped('FULL_REQUIRED');
     busy=true;
     try{
       const c=normalizePublicTableContract(targetContract);
       if(!matches(c)||!hex(expectedTargetDigest))return stopped('FULL_REQUIRED');
       const out=await applyPublicTableDelta({baseContract:base.contract,targetContract:c,baseRows:base.rows,delta,expectedTargetDigest});
       if(!isCurrent())return stopped('SUPERSEDED');
       return commit(c,out.rows,out.digest);
     }catch{return stopped(isCurrent()?'FULL_REQUIRED':'SUPERSEDED');}
     finally{busy=false;}
   }
   return freeze({baseHint:base?freeze({revision:base.revision,digest:base.digest}):null,
     acceptFull,acceptDelta,abort(){closed=true;}});
 }
 return freeze({beginUpdate,snapshot:()=>current,reset(){generation++;current=null;}});
}
