import type {AssetCapsuleRouteInput,AssetCapsuleEncoding} from './asset-capsule.mjs';
/** Vite-compatible build plugin; intentionally no direct Vite dependency. */
export function pulseAssetCapsuleVite(config:{routes:readonly AssetCapsuleRouteInput[];buildId:string;encoding?:AssetCapsuleEncoding}):{
  name:string;apply:'build';enforce:'post';config():{build:{manifest:true}};
  generateBundle:{order:'post';handler(this:{error(message:string):never;emitFile(asset:{type:'asset';fileName:string;source:string}):string},options:unknown,bundle:Record<string,{type:'chunk';fileName:string;code:string}|{type:'asset';fileName:string;source:string|Uint8Array}>):void};
};
