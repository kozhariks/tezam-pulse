export type JourneyRequest = {label:string;kind:'asset'|'read'|'write'|'other';startMs:number;endMs:number|null;transferBytes:number|null;result:'ok'|'failed'|'pending'};
export interface JourneyStep {id:string;startMs:number;readyMs:number}
export interface JourneyTraceStep extends JourneyStep {captureComplete:true;requests:readonly JourneyRequest[]}
export interface JourneyRun {pairId:string;caseId:string;profileId:string;elapsedMs:number;errors:number;completed:boolean;steps:readonly JourneyStep[]}
export interface JourneyTrace extends JourneyRun {steps:readonly JourneyTraceStep[]}
export interface JourneyOutcomeRun extends JourneyRun {outcome:unknown}
export interface JourneyStats {p50:number;p95:number;min:number;max:number}
export interface JourneyCandidate {label:string;kind:'asset'|'read';reason:'repeated-read-review'|'late-completion-review'|'large-transfer-review';support:number;samples:number;medianKnownBytes:number|null}
export interface JourneyAudit {schema:'pulse-journey-audit/v1';journeyId:string;evidence:string;groups:{caseId:string;profileId:string;samples:number;successful:number;elapsedMs:JourneyStats|null;steps:{id:string;readyMs:JourneyStats|null;requestCount:JourneyStats|null;transferredBytes:{known:number;unknown:number;total:number|null};candidates:JourneyCandidate[]}[]}[]}
export interface JourneyGate {schema:'pulse-journey-gate/v1';journeyId:string;referenceBuild:string;candidateBuild:string;contractId:string;eligible:boolean;evidence:string;reason:string;groups:{caseId:string;profileId:string;pairs:number;reference:JourneyStats;candidate:JourneyStats;gainPercent:number|null;medianPairedGain:number|null;p95Regressed:boolean;reason:string;steps:{id:string;reference:JourneyStats;candidate:JourneyStats;gainPercent:number|null;p95Regressed:boolean}[]}[]}
export function auditJourney(input:{journeyId:string;runs:readonly JourneyTrace[];minSamples?:number;minBytes?:number}):JourneyAudit;
export function compareJourneyRuns(input:{journeyId:string;referenceBuild:string;candidateBuild:string;contractId:string;requiredGroups:readonly {caseId:string;profileId:string}[];reference:readonly JourneyOutcomeRun[];candidate:readonly JourneyOutcomeRun[];check:(outcome:unknown,context:{caseId:string;profileId:string})=>boolean;minPairs?:number;minGainPercent?:number;maxP95RegressionPercent?:number;maxP95RegressionMs?:number}):JourneyGate;
