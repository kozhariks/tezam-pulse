/** Node-only delivery preparation. Use HTTPS Content-Encoding negotiation
 * at the transport adapter. These are HTTP representation bytes, not IP
 * packets, not a new codec. Public snapshot data only. */
import {gzipSync,brotliCompressSync,constants} from 'node:zlib';
import {normalizePublicTable,packPublicTable,unpackPublicTable,createPublicTableDelta,applyPublicTableDelta,hashPublicTable} from './public-packet.mjs';
import {verifyEquivalent} from './verify.mjs';
const fail=code=>{throw Error('Pulse Public Delivery: '+code);};
const validMs=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=3600000;
const formats=['json','table','delta'],encodings=['identity','gzip','br'];
const elapsed=t=>performance.now()-t;
function compress(buf,encoding,mode){
 if(encoding==='identity')return Buffer.from(buf);
 if(encoding==='gzip')return gzipSync(buf,{level:6});
 return brotliCompressSync(buf,{params:{[constants.BROTLI_PARAM_QUALITY]:mode==='precomputed'?8:4}});
}
const compare=(a,b)=>a.wireBytes-b.wireBytes||a.format.localeCompare(b.format,'en')||a.encoding.localeCompare(b.encoding,'en');

/** Materialize concrete alternatives; validate round trips against exact
 * normalized rows before exposing them. This function never contacts a
 * remote app or bypasses its ACL. Store public immutable variants separately.
 * Treat returned Buffers as caller-owned immutable bytes. */
export async function preparePublicDelivery({contract,rows,base,mode='precomputed',allowedEncodings=encodings}) {
 if(!['precomputed','dynamic'].includes(mode)||!Array.isArray(allowedEncodings)||!allowedEncodings.length||
    allowedEncodings.some(e=>!encodings.includes(e))||new Set(allowedEncodings).size!==allowedEncodings.length)fail('INVALID_CONFIG');
 const start=performance.now(),t=normalizePublicTable({contract,rows}),representations=[];const normalizeMs=elapsed(start);
 const add=(format,value,prepMs)=>{const s=performance.now(),raw=Buffer.from(JSON.stringify(value),'utf8');representations.push({format,raw,prepMs:prepMs+elapsed(s)});};
 add('json',t.rows,normalizeMs);
 let tableStatus='unavailable',deltaStatus='not-requested',baseRevision=null,baseDigest=null;
 // Failure to pack or produce a delta may not stop conventional delivery.
 try{
   const s=performance.now(),p=packPublicTable(t);
   if(!verifyEquivalent(t.rows,unpackPublicTable({contract:t.contract,packet:p})).ok)fail('PACK_ROUNDTRIP_FAILED');
   add('table',p,elapsed(s)+normalizeMs);tableStatus='available';
 }catch{ /* baseline remains available */ }
 if(base!==undefined){
   try{
     const s=performance.now(),d=await createPublicTableDelta({baseContract:base.contract,targetContract:t.contract,baseRows:base.rows,targetRows:t.rows});
     const decoded=await applyPublicTableDelta({baseContract:base.contract,targetContract:t.contract,baseRows:base.rows,delta:d});
     if(!verifyEquivalent(t.rows,decoded.rows).ok)fail('DELTA_ROUNDTRIP_FAILED');
     add('delta',d,elapsed(s)+normalizeMs);baseRevision=d.fromRevision;baseDigest=d.baseDigest;deltaStatus='available';
   }catch{deltaStatus='unavailable';}
 }
 const variants=[];
 for(const r of representations)for(const e of allowedEncodings){
   const s=performance.now(),body=compress(r.raw,e,mode);
   variants.push(Object.freeze({id:r.format+':'+e,format:r.format,encoding:e,wireBytes:body.length,
     jsonBytes:r.raw.length,encodeMs:r.prepMs+elapsed(s),body}));
 }
 const targetDigest=await hashPublicTable(t),preparationMs=elapsed(start);
 return Object.freeze({schema:'pulse-public-delivery/v1',schemaId:t.contract.schemaId,scopeId:t.contract.scopeId,revision:t.contract.revision,
   mode,targetDigest,preparationMs,baseRevision,baseDigest,tableStatus,deltaStatus,variants:Object.freeze(variants)});
}

/** Cost decision compares actual representation bytes with conventional JSON
 * already compressed by the same allowed codecs. No measured profile or
 * unknown decoding cost => ordinary JSON; no cache match => no delta.
 * decodeMs entries must include parse, dictionary/delta reconstruction and
 * actual target-device decoding overhead from isolated measurements. */
export function choosePublicDelivery({prepared,acceptedEncodings=['identity'],acceptedFormats=['json'],enabled=false,approvedVariantIds=[],clientBase,
 network,decodeMs,minGainMs=15,minGainPercent=5}) {
 if(prepared?.schema!=='pulse-public-delivery/v1'||!Array.isArray(prepared.variants)||!prepared.variants.length||
    !Array.isArray(acceptedEncodings)||!acceptedEncodings.length||acceptedEncodings.some(e=>!encodings.includes(e))||
    !Array.isArray(acceptedFormats)||acceptedFormats.some(f=>!formats.includes(f))||!acceptedFormats.includes('json')||
    typeof enabled!=='boolean'||!Array.isArray(approvedVariantIds)||approvedVariantIds.length>9||approvedVariantIds.some(x=>typeof x!=='string'||! /^(table|delta):(identity|gzip|br)$/.test(x))||
    !validMs(minGainMs)||!Number.isFinite(minGainPercent)||minGainPercent<0||minGainPercent>100)fail('INVALID_CONFIG');
 const eligible=prepared.variants.filter(v=>acceptedEncodings.includes(v.encoding)&&acceptedFormats.includes(v.format)&&
   (v.format==='json'||enabled&&approvedVariantIds.includes(v.id))&&
   (v.format!=='delta'||prepared.baseRevision!==null&&clientBase?.revision===prepared.baseRevision&&clientBase?.digest===prepared.baseDigest));
 const raw=eligible.filter(v=>v.format==='json').sort(compare);
 if(!raw.length)fail('NO_ACCEPTED_BASELINE');
 const profile=network&&typeof network.downKbps==='number'&&Number.isFinite(network.downKbps)&&network.downKbps>0&&network.downKbps<=1e9;
 const cost=v=>profile&&validMs(decodeMs?.[v.id])?v.wireBytes*8/network.downKbps+decodeMs[v.id]+(prepared.mode==='dynamic'?(v.format==='json'?v.encodeMs:prepared.preparationMs):0):null;
 const ranked=xs=>xs.filter(v=>cost(v)!==null).sort((a,b)=>cost(a)-cost(b)||compare(a,b));
 const hasProfile=profile&&raw.every(v=>cost(v)!==null);
 const baseline=hasProfile?ranked(raw)[0]:raw[0],baselineMs=hasProfile?cost(baseline):null;
 const answer=(variant,reason,eligibleGain=null)=>Object.freeze({format:variant.format,encoding:variant.encoding,id:variant.id,
   reason,wireBytes:variant.wireBytes,baselineWireBytes:baseline.wireBytes,gainBytes:baseline.wireBytes-variant.wireBytes,
   estimatedMs:hasProfile?cost(variant):null,baselineEstimatedMs:baselineMs,estimatedGainPercent:eligibleGain,body:Buffer.from(variant.body)});
 // Require a decode measurement for each supported conventional variant,
 // otherwise a claimed Pulse win could be against the wrong baseline.
 if(!enabled)return answer(baseline,'CONVENTIONAL_DISABLED');
 if(!approvedVariantIds.length)return answer(baseline,'CONVENTIONAL_NOT_APPROVED');
 if(!hasProfile)return answer(baseline,'CONVENTIONAL_UNKNOWN_PROFILE');
 const possible=ranked(eligible.filter(v=>v.format!=='json'));
 if(!possible.length)return answer(baseline,'CONVENTIONAL_NO_COMPATIBLE_CANDIDATE');
 const winner=possible[0],gainMs=baselineMs-cost(winner),gainPercent=baselineMs===0?0:gainMs/baselineMs*100;
 if(gainMs<minGainMs||gainPercent<minGainPercent||gainMs<=0)return answer(baseline,'CONVENTIONAL_NO_NET_GAIN');
 return answer(winner,'LOWEST_MEASURED_PROFILE_COST',gainPercent);
}
