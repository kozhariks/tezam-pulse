import type {AssetManifest,AssetKind,AssetByteSummary,PreloadHint} from './asset-frontier.mjs';
export interface AssetCapsuleVariantInput { id:string; verified:boolean; entryKeys:readonly string[]; actionRoots?:readonly string[]; criticalAssetPaths?:readonly string[]; }
export interface AssetCapsuleRouteInput { id:string; baseline:string; variants:readonly AssetCapsuleVariantInput[]; budgetBytes?:number; }
export type AssetCapsuleEncoding='gzip'|'br'|'identity';
export interface AssetCapsuleVariant { readonly id:string; readonly verified:boolean; readonly demand:"all-associated"|"static-and-declared"; readonly inventoryBytes:AssetByteSummary; readonly associatedCandidateCount:number; readonly required:readonly Readonly<{path:string;kind:AssetKind;encodedBytes:number|null}>[]; readonly preload:readonly PreloadHint[]; readonly bytes:AssetByteSummary; readonly budget:Readonly<{limitEncodedBytes:number;status:'within'|'exceeded'|'unknown'}>|null; readonly deferredCandidateCount:number; }
export interface AssetCapsulePlan { readonly schema:'pulse-asset-capsule/v1'; readonly buildId:string; readonly encoding:AssetCapsuleEncoding; readonly routes:readonly Readonly<{id:string;baseline:string;variants:readonly AssetCapsuleVariant[]}>[]; }
export function normalizeViteGraph(manifest:AssetManifest):{manifest:AssetManifest;sourceToId:Map<string,string>};
export function compileAssetCapsules(config:{manifest:AssetManifest;routes:readonly AssetCapsuleRouteInput[];encodedSizes?:Readonly<Record<string,number>>|ReadonlyMap<string,number>;encoding?:AssetCapsuleEncoding;buildId:string}):AssetCapsulePlan;
export function selectAssetCapsule(config:{plan:AssetCapsulePlan|AssetDecisionPlan;routeId:string;buildId:string;enabled?:boolean;coldStart?:boolean;network?:{downKbps:number;rttMs:number};cachedPaths?:readonly string[];cacheBuildId?:string;cacheEncoding?:AssetCapsuleEncoding;minSavingsMs?:number;minSavingsRatio?:number}):Readonly<{variantId:string;reason:string;baselineBytes:number|null;selectedBytes:number|null;estimatedSavingsMs:number}>;


export interface AssetDecisionPlan { readonly schema:'pulse-asset-decision/v1';readonly buildId:string;readonly encoding:AssetCapsuleEncoding;readonly routes:readonly Readonly<{id:string;baseline:string;variants:readonly Pick<AssetCapsuleVariant,'id'|'verified'|'demand'|'bytes'>[]}>[]; }
export function compactAssetDecision(plan:AssetCapsulePlan):AssetDecisionPlan;
