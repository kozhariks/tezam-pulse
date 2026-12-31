import type { JourneyGraphInput, JourneyReleasePlan, JourneyGraphSearch, JourneyGraphSearchInput, JourneyGraphNode } from './journey-planner.mjs';
import type { JourneyReplayInput, JourneyReplayResult } from './journey-selector.mjs';
import type { JourneyStep } from './journey.mjs';
export interface WitnessInterval {readonly startedMs:number;readonly finishedMs:number|null;readonly status:'running'|'ok'|'failed'|'aborted'}
export interface ExecutionWitness {
 readonly schema:'pulse-execution-witness/v1';readonly journeyId:string;readonly buildId:string;readonly contractId:string;
 readonly graphSignature:string;readonly planSignature:string;readonly status:'complete'|'failed'|'aborted'|'incomplete';readonly elapsedMs:number;
 readonly stages:readonly (WitnessInterval & {readonly id:string;readonly index:number})[];
 readonly tasks:readonly (WitnessInterval & {readonly id:string;readonly stage:number})[];
}
export function createWitnessedJourneyRunner(input:{graph:JourneyGraphInput;plan:JourneyReleasePlan;
 runTask:(node:Readonly<JourneyGraphNode>,context:{dependency:(id:string)=>unknown;signal:AbortSignal})=>unknown|Promise<unknown>;
 concurrency?:number;signal?:AbortSignal}):Readonly<{runStage:(checkpoint:string)=>Promise<Readonly<{checkpoint:string;completed:true;remainingStages:number}>>;read:(id:string)=>unknown;receipt:()=>ExecutionWitness;dispose:()=>void}>;
export function verifyJourneyExecution(input:{graph:JourneyGraphInput;plan:JourneyReleasePlan;receipt:unknown;steps?:readonly JourneyStep[]}):Readonly<{ok:boolean;reason:string;taskCount:number;stageCount:number}>;
export interface WitnessedSearchInput extends Omit<JourneyGraphSearchInput,'replay'> {
 replay:(input:JourneyReplayInput & {plan:JourneyReleasePlan})=>(JourneyReplayResult & {execution:ExecutionWitness})|Promise<JourneyReplayResult & {execution:ExecutionWitness}>;
}
export interface ExecutionEvidence {readonly schema:'pulse-witness-transcript/v1';readonly trainingVerified:number;readonly confirmationVerified:number;readonly rejected:number;readonly transcriptDigest:string}
export function searchWitnessedJourneyGraph(input:WitnessedSearchInput):Promise<JourneyGraphSearch & {readonly witnessed:true;readonly executionEvidence:ExecutionEvidence}>;
