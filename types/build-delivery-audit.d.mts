import type {AssetManifest,AssetByteSummary} from './asset-frontier.mjs';
import type {AssetCapsuleEncoding} from './asset-capsule.mjs';
export interface BuildDeliveryRouteInput {
  id:string; offline:boolean; entryKeys:readonly string[]; actionRoots?:readonly string[];
  criticalAssetPaths?:readonly string[]; extraPaths?:readonly string[]; observedPaths?:readonly string[];
}
export interface BuildDeliveryRouteReport {
  readonly id:string; readonly offline:boolean; readonly demand:'all-associated'|'static-and-declared';
  readonly requiredPaths:readonly string[]; readonly bytes:AssetByteSummary;
  readonly heaviest:readonly Readonly<{path:string;encodedBytes:number}>[];
  readonly missingPrecache:readonly string[]|null;
  readonly observedOutsideClosure:readonly string[]|null;
  readonly observedOutsideClosureBytes:AssetByteSummary|null;
  readonly requiredNotObserved:readonly string[]|null;
  readonly observedOutsideBuild:readonly string[]|null;
}
export interface BuildDeliveryAudit {
  readonly schema:'pulse-build-delivery/v1'; readonly buildId:string; readonly encoding:AssetCapsuleEncoding;
  readonly routes:readonly BuildDeliveryRouteReport[];
  readonly offline:Readonly<{status:'not-applicable'|'not-checked'|'missing-required'|'unknown-build-files'|'declared-closure-covered';
    requiredPaths:readonly string[]; bytes:AssetByteSummary; missingPrecache:readonly string[]|null;
    existingOutsideDeclaredPlan:readonly string[]|null; existingOutsideBuild:readonly string[]|null;
    currentPrecacheBytes:AssetByteSummary|null}>;
}
export function auditBuildDelivery(input:{manifest:AssetManifest;routes:readonly BuildDeliveryRouteInput[];
  encodedSizes?:Readonly<Record<string,number>>|ReadonlyMap<string,number>;
  encoding?:AssetCapsuleEncoding;buildId:string;precachePaths?:readonly string[];
  buildPaths?:readonly string[];mandatoryPaths?:readonly string[]}):BuildDeliveryAudit;
