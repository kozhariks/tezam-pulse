import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { compileAssetCapsules, compactAssetDecision } from './asset-capsule.mjs';
import { isSafeAssetPath } from './asset-frontier.mjs';

/** Vite plugin. Keep normal HTML, entry points and module loader untouched.
 * Build emits a non-executable route/variant plan alongside the manifest.
 * Compression counts are local modeled encoded body sizes, not HTTP evidence. */
export function pulseAssetCapsuleVite({routes,buildId,encoding='gzip'}={}) {
  if(!['gzip','br','identity'].includes(encoding))throw new Error('Invalid Capsule encoding');
  return {
    name:'tezam-pulse-asset-capsule',
    apply:'build',
    enforce:'post',
    config(){return {build:{manifest:true}};},
    generateBundle:{order:'post',handler(_options,bundle){
      const matches=Object.values(bundle).filter(x=>x.type==='asset'&&x.fileName==='.vite/manifest.json');
      if(matches.length!==1)this.error('Pulse requires the default Vite manifest at .vite/manifest.json');
      let manifest;try{manifest=JSON.parse(Buffer.from(matches[0].source).toString('utf8'));}catch{this.error('Invalid Vite manifest JSON');}
      const sizes=Object.create(null);
      let totalMeasured=0;
      const paths=new Set();
      for(const m of Object.values(manifest)){
        for(const p of [m.file,...(m.css??[]),...(m.assets??[])])if(isSafeAssetPath(p))paths.add(p);
      }
      for(const p of [...paths].sort()){
        const a=Object.prototype.hasOwnProperty.call(bundle,p)?bundle[p]:null;
        if(!a)continue; // external/publicDir assets stay unknown
        const bytes=Buffer.from(a.type==='chunk'?a.code:a.source);
        if(bytes.length>16*1024*1024||totalMeasured+bytes.length>128*1024*1024)continue;
        totalMeasured+=bytes.length;
        sizes[p]=encoding==='identity'?bytes.length:encoding==='gzip'?gzipSync(bytes,{level:6}).length:
          brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}).length;
      }
      const plan=compileAssetCapsules({manifest,routes,encodedSizes:sizes,encoding,buildId});
      this.emitFile({type:'asset',fileName:'.vite/pulse-asset-capsules.json',
        source:JSON.stringify(plan,null,2)});
      this.emitFile({type:'asset',fileName:'.vite/pulse-asset-decision.json',
        source:JSON.stringify(compactAssetDecision(plan))});
    }}
  };
}
