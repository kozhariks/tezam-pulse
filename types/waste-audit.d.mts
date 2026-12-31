import type { JourneyTrace } from './journey.mjs';
import type { JourneyGraphInput } from './journey-planner.mjs';

export interface WasteArtifact {
 readonly label:string;
 /** Digest of exact encoded artifact bytes, supplied by a trusted build adapter. */
 readonly sha256:string; readonly encoding:'identity'|'gzip'|'br';
 readonly resourceKind:'script'|'style'|'font'|'image'|'wasm'|'other';
 readonly comparisonDomain:string; readonly classification:'public-static'; readonly encodedBytes:number;
}
export interface WasteBudget {
 readonly caseId:string; readonly profileId:string; readonly checkpointId:string;
 readonly maxInitiatedRequests?:number; readonly maxInitiatedTransferBytes?:number; readonly maxReadyMs?:number;
}
export interface WasteAuditInput {
 readonly buildId:string; readonly journeyId:string; readonly runs:readonly JourneyTrace[];
 readonly artifacts?:readonly WasteArtifact[]; readonly budgets?:readonly WasteBudget[];
 readonly graph?:Omit<JourneyGraphInput,'maxPlans'|'trainingRuns'>;
 readonly workAliases?:readonly {readonly nodeId:string;readonly workAlias:string;readonly comparisonDomain:string}[];
 readonly minSamples?:number; readonly largeTransferBytes?:number;readonly maxFindingsPerCheckpoint?:number;
}
export interface WasteRange {readonly min:number;readonly median:number;readonly max:number}
export type WasteFindingKind='repeated-read-review'|'late-completion-review'|'large-transfer-review'|'duplicate-content-review'|'budget-breach-review';
export interface WasteFinding {
 readonly kind:WasteFindingKind;readonly labels:readonly string[];readonly samples:number;
 readonly evidence:'repeatable-observation';readonly unit:'requests'|'bytes'|'ms-after-ready'|'ms';
 readonly observed:WasteRange|null; readonly observedTransferBytes?:WasteRange|null;
 readonly encodedArtifactBytes?:number; readonly artifactCount?:number;
 readonly metric?:'readyMs'|'initiatedRequests'|'initiatedTransferBytes';readonly limit?:number;
}
export interface WasteAuditReport {
 readonly schema:'pulse-waste-audit/v1';readonly buildId:string;readonly journeyId:string;
 readonly mode:'review-only';readonly evidence:'observed-and-declared-review-not-ai-authorship-or-removal';
 readonly groups:readonly {
  readonly caseId:string;readonly profileId:string;readonly samples:number;readonly settledSuccessful:number;
  readonly status:'reviewable'|'incomplete-or-error'|'insufficient-samples';
  readonly steps:readonly {readonly checkpointId:string; readonly observed:Readonly<{readonly readyMs:WasteRange;readonly initiatedRequests:WasteRange;readonly initiatedTransferBytes:WasteRange|null;readonly unknownTransferSamples:number}>|null;
   readonly findings:readonly WasteFinding[];readonly omittedFindings:number}[];
 }[];
 readonly declaredGraphReviews:readonly {readonly kind:'same-declared-work-review';readonly nodes:readonly string[];
  readonly effect:'asset'|'read'|'local';readonly checkpointId:string;readonly evidence:'declaration-only'}[];
}
export function auditWaste(input:WasteAuditInput):WasteAuditReport;
