import type { JourneyTrace, JourneyStep } from './journey.mjs';
import type { JourneySelectorCase, JourneyReplayInput, JourneyReplayResult, JourneySelection } from './journey-selector.mjs';

export interface JourneyGraphNode {
  id:string; effect:'asset'|'read'|'local'; deferable:boolean; baselineStage:number;
  latestStage:number; encodedBytes:number; deps:readonly string[];
}
export interface JourneyPlanStage {readonly checkpoint:string; readonly index:number; readonly taskIds:readonly string[]; readonly encodedBytes:number}
export interface JourneyReleasePlan {readonly id:string; readonly stages:readonly JourneyPlanStage[]; readonly shiftedIds:readonly string[]; readonly totalEncodedBytes:number}
export interface JourneyGraphInput {journeyId:string;buildId:string;contractId:string;checkpoints:readonly string[];nodes:readonly JourneyGraphNode[];maxPlans?:number;trainingRuns?:readonly JourneyTrace[]}
export interface JourneyPlanSet {
  readonly schema:'pulse-journey-plans/v1';readonly journeyId:string;readonly buildId:string;readonly contractId:string;
  readonly graphSignature:string;readonly checkpoints:readonly string[];readonly baseline:JourneyReleasePlan;
  readonly candidates:readonly JourneyReleasePlan[];readonly nominatedIds:readonly string[];readonly evidence:string;
}
export interface JourneyGraphSearch {
  readonly schema:'pulse-journey-graph-search/v1';readonly journeyId:string;readonly buildId:string;readonly contractId:string;
  readonly graphSignature:string;readonly status:'blocked'|'unchanged'|'eligible';readonly reason:string;
  readonly candidates:readonly JourneyReleasePlan[];readonly baseline:JourneyReleasePlan;
  readonly selectedPlan:JourneyReleasePlan|null;readonly decision:JourneySelection|null;readonly evidence:string;
}
export interface JourneyGraphSearchInput extends JourneyGraphInput {
  isolation:'test-fixtures-only'; cases:readonly JourneySelectorCase[];
  replay:(input:JourneyReplayInput & {plan:JourneyReleasePlan})=>JourneyReplayResult|Promise<JourneyReplayResult>;
  check:(outcome:unknown,context:{caseId:string;profileId:string;fixture:unknown})=>boolean;
  trainPairs?:number;confirmationPairs?:number;minGainPercent?:number;maxP95RegressionPercent?:number;
  maxP95RegressionMs?:number;maxReplays?:number;replayTimeoutMs?:number;signal?:AbortSignal;
}
export function generateJourneyPlans(input:JourneyGraphInput):JourneyPlanSet;
export function searchJourneyGraph(input:JourneyGraphSearchInput):Promise<JourneyGraphSearch>;

export function createJourneyStageRunner(input:{graph:JourneyGraphInput;plan:JourneyReleasePlan;
  runTask:(node:Readonly<JourneyGraphNode>,context:{dependency:(id:string)=>unknown;signal:AbortSignal})=>unknown|Promise<unknown>;
  concurrency?:number;signal?:AbortSignal}):Readonly<{runStage:(checkpoint:string)=>Promise<Readonly<{checkpoint:string;completed:true;remainingStages:number}>>;read:(id:string)=>unknown;dispose:()=>void}>;

export function resolveJourneyReleasePlan(input:{graph:JourneyGraphInput;selection?:JourneyGraphSearch|null;enabled?:boolean}):Readonly<{applied:boolean;reason:string;plan:JourneyReleasePlan}>;
