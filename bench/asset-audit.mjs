#!/usr/bin/env node
/** Offline measurement helper; no HTTP requests and no writes to the build.
 * Raw files are identity body sizes. For br/gzip use only matching companion
 * file sizes (.br/.gz); missing companions remain unknown, no mixed-encoding
 * fallback. This does not verify server negotiation or companion freshness.
 * The explicitly provided root bounds all asset measurements, including
 * symlink targets. Run on a stable build directory, not an adversarially
 * modified filesystem; this is a developer audit, not a filesystem sandbox.
 */
import { realpath, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeAssetFrontier, isSafeAssetPath } from '../src/asset-frontier.mjs';

const MAX_MANIFEST_BYTES=32*1024*1024;
const ENCODINGS=new Map([['identity',''],['br','.br'],['gzip','.gz']]);
class AssetAuditError extends Error {
  constructor(code,details) {
    super(`Pulse Asset Audit: ${code}`);this.name='AssetAuditError';this.code=code;
    if(details)this.details=details;
  }
}
const fail=(code,details)=>{throw new AssetAuditError(code,details);};
function isWithin(root,target) {
  const relative=path.relative(root,target);
  return relative!=='' && relative!=='..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
async function safelyReadManifest(location) {
  let info, bytes;
  try { info=await stat(location); } catch { fail('MANIFEST_ACCESS_FAILED'); }
  if(!info.isFile()||info.size>MAX_MANIFEST_BYTES)fail('MANIFEST_FILE_LIMIT');
  try { bytes=await readFile(location); } catch { fail('MANIFEST_ACCESS_FAILED'); }
  if(bytes.length>MAX_MANIFEST_BYTES)fail('MANIFEST_FILE_LIMIT');
  try { return JSON.parse(bytes.toString('utf8')); } catch { fail('INVALID_MANIFEST_JSON'); }
}
async function measure(root,assetPath,suffix) {
  const relative=assetPath+suffix;
  if(!isSafeAssetPath(relative))fail('UNSAFE_ASSET_PATH');
  const candidate=path.resolve(root,...relative.split('/'));
  if(!isWithin(root,candidate))fail('ASSET_ESCAPE',{path:assetPath});
  let resolved;
  try { resolved=await realpath(candidate); }
  catch(e) { if(e?.code==='ENOENT'||e?.code==='ENOTDIR') return null; fail('ASSET_ACCESS_FAILED',{path:assetPath}); }
  if(!isWithin(root,resolved))fail('ASSET_ESCAPE',{path:assetPath});
  let info;
  try { info=await stat(resolved,{bigint:true}); }
  catch(e) { if(e?.code==='ENOENT') return null; fail('ASSET_ACCESS_FAILED',{path:assetPath}); }
  if(!info.isFile())fail('ASSET_NOT_REGULAR_FILE',{path:assetPath});
  if(info.size>BigInt(Number.MAX_SAFE_INTEGER))fail('ASSET_SIZE_OVERFLOW',{path:assetPath});
  return Number(info.size);
}

/** Audit an explicitly supplied local build. Missing selected encoding files
 * stay unknown. Output is serialized analyzer report + measurement metadata. */
export async function auditAssetFiles({manifestPath,assetRoot,entryKeys,actionRoots,budgetBytes,encoding='identity'}) {
  if(typeof manifestPath!=='string'||!manifestPath||typeof assetRoot!=='string'||!assetRoot)fail('REQUIRED_ARGUMENTS');
  if(!ENCODINGS.has(encoding))fail('INVALID_ENCODING');
  let root;
  try { root=await realpath(assetRoot);if(!(await stat(root)).isDirectory())fail('INVALID_ASSET_ROOT'); }
  catch(e) { if(e instanceof AssetAuditError)throw e;fail('ASSET_ROOT_ACCESS_FAILED'); }
  const manifest=await safelyReadManifest(manifestPath);
  const config={manifest,entryKeys,actionRoots,budgetBytes};
  const inventory=analyzeAssetFrontier(config);
  const paths=[...inventory.required,...inventory.deferred].map(a=>a.path).sort();
  const suffix=ENCODINGS.get(encoding);
  const sizes=new Map(),unknownPaths=[];
  let cursor=0;
  // Bounded local FS concurrency, no arbitrary unbounded Promise.all.
  await Promise.all(Array.from({length:Math.min(8,paths.length)},async()=>{
    while(cursor<paths.length) {
      const p=paths[cursor++];
      const measured=await measure(root,p,suffix);
      if(measured===null)unknownPaths.push(p);else sizes.set(p,measured);
    }
  }));
  return {
    measurement:{
      encoding,
      source:suffix?'local-precompressed-companion-file-size':'local-raw-file-size',
      companionSuffix:suffix||null,
      note:'Local body-byte inventory only; server encoding, transfer metadata, companion freshness and runtime demand are not verified. Missing selected-encoding files are unknown; no fallback/mixed sizes.',
      measuredFileCount:sizes.size,
      unknownPaths:unknownPaths.sort(),
    },
    report:analyzeAssetFrontier({...config,encodedSizes:sizes}),
  };
}

const HELP=`Usage: node bench/asset-audit.mjs --manifest <dist/.vite/manifest.json> --asset-root <dist> [options]\n\nOptions:\n  --entry <manifest key>      select route entry (repeatable; default all isEntry)\n  --action <manifest key>     additional action root (repeatable)\n  --action-only               no default entry roots (requires --action)\n  --encoding identity|br|gzip size profile (default identity; br/gzip companion only)\n  --budget <bytes>            optional encoded-body budget for required closure\n  --help                      this help\n\nOutputs JSON; no network, no build changes. Deferred candidates are not safe-to-defer decisions.\n`;
function parseArgs(argv) {
  const opts={actionRoots:[]},entries=[];
  let actionOnly=false;
  const seen=new Set();
  for(let i=0;i<argv.length;i++) {
    const arg=argv[i];
    if(arg==='--help')return {help:true};
    if(arg==='--action-only'){if(actionOnly)fail('DUPLICATE_ARGUMENT');actionOnly=true;continue;}
    if(!['--manifest','--asset-root','--entry','--action','--encoding','--budget'].includes(arg))fail('UNKNOWN_ARGUMENT');
    if(i+1>=argv.length||argv[i+1].startsWith('--'))fail('MISSING_ARGUMENT_VALUE');
    const value=argv[++i];
    if(arg==='--entry'){entries.push(value);continue;}
    if(arg==='--action'){opts.actionRoots.push(value);continue;}
    if(seen.has(arg))fail('DUPLICATE_ARGUMENT');seen.add(arg);
    if(arg==='--manifest')opts.manifestPath=value;
    if(arg==='--asset-root')opts.assetRoot=value;
    if(arg==='--encoding')opts.encoding=value;
    if(arg==='--budget'){
      if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))fail('INVALID_BUDGET');
      opts.budgetBytes=Number(value);
    }
  }
  if(actionOnly&&entries.length)fail('CONFLICTING_ARGUMENTS');
  if(actionOnly||entries.length)opts.entryKeys=entries;
  return opts;
}
async function main(argv) {
  const opts=parseArgs(argv);
  if(opts.help){process.stdout.write(HELP);return;}
  const result=await auditAssetFiles(opts);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  main(process.argv.slice(2)).catch(e=>{
    process.stderr.write(JSON.stringify({error:e?.code??'AUDIT_FAILED',...(e?.details?{details:e.details}:{})})+'\n');
    process.exitCode=1;
  });
}
