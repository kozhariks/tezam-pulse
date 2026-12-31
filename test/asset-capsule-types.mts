import {compileAssetCapsules,selectAssetCapsule} from '@tezam/pulse';
import {pulseAssetCapsuleVite} from '@tezam/pulse/vite-asset-capsule';
const routes=[{id:'catalog',baseline:'base',variants:[{id:'base',verified:true,entryKeys:['a']}]}];
const plan=compileAssetCapsules({manifest:{a:{file:'a.js'}},routes,buildId:'build'});
const selected=selectAssetCapsule({plan,routeId:'catalog',buildId:'build'});
const name:string=selected.variantId;void name;
const plugin=pulseAssetCapsuleVite({routes,buildId:'build'});void plugin;
