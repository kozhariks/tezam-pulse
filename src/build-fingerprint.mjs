/** Node-only, explicit immutable build-file hashing for release certificates.
 * Never scan the project or read arbitrary URLs. The CI adapter supplies the
 * complete allowlist of public output files; no contents enter the manifest. */
import {createHash} from 'node:crypto';
import {realpath,lstat,open} from 'node:fs/promises';
import {resolve,relative,isAbsolute,sep} from 'node:path';
import {canonicalJSON} from './verify.mjs';

const fail=code=>{throw Error('Pulse Build Fingerprint: '+code);};
const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const safePath=x=>typeof x==='string'&&x.length>0&&x.length<=512&&x.split('/').every(s=>
 /^[A-Za-z0-9._-]+$/.test(s)&&s!=='.'&&s!=='..'&&!s.endsWith('.')&&
 !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const pathEqual=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const within=(root,file)=>{const r=relative(root,file);return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};

export async function hashPulseBuild({root,buildId,paths}) {
 if(typeof root!=='string'||!root||!id(buildId)||!Array.isArray(paths)||!paths.length||paths.length>8192||
    !paths.every(safePath)||new Set(paths.map(x=>x.toLowerCase())).size!==paths.length)fail('INVALID_MANIFEST');
 const base=await realpath(root),rootStat=await lstat(base);
 if(!rootStat.isDirectory())fail('INVALID_ROOT');
 const files=[];let totalBytes=0;
 const buffer=Buffer.allocUnsafe(128*1024);
 for(const path of [...paths].sort(cmp)) {
   const target=resolve(base,...path.split('/'));
   if(!within(base,target))fail('OUTSIDE_ROOT');
   const actual=await realpath(target);
   if(!within(base,actual)||!pathEqual(target,actual))fail('SYMLINK_OR_OUTSIDE_ROOT');
   const before=await lstat(target,{bigint:true});
   if(!before.isFile()||before.isSymbolicLink()||before.size>268435456n)fail('INVALID_BUILD_FILE');
   if(totalBytes+Number(before.size)>1073741824)fail('BUILD_LIMIT');
   const fd=await open(target,'r');
   try{
     const initial=await fd.stat({bigint:true});
     if(!initial.isFile()||!same(before,initial))fail('FILE_CHANGED');
     let position=0;const hash=createHash('sha256');
     while(position<Number(initial.size)){
       const {bytesRead}=await fd.read(buffer,0,Math.min(buffer.length,Number(initial.size)-position),position);
       if(bytesRead<=0)fail('FILE_CHANGED');
       hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;
     }
     if(!same(initial,await fd.stat({bigint:true}))||!same(initial,await lstat(target,{bigint:true}))||
        !pathEqual(target,await realpath(target)))fail('FILE_CHANGED');
     files.push(Object.freeze({path,bytes:position,sha256:hash.digest('hex')}));totalBytes+=position;
   }finally{await fd.close();}
 }
 const manifest=Object.freeze({schema:'pulse-build-manifest/v1',buildId,files:Object.freeze(files),totalBytes});
 return Object.freeze({...manifest,buildDigest:createHash('sha256').update(canonicalJSON(manifest)).digest('hex')});
}
