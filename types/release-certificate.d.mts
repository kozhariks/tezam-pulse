import type { JourneyGraphInput, JourneyGraphSearch, JourneyReleasePlan } from './journey-planner.mjs';
import type { ExecutionEvidence } from './execution-witness.mjs';
export interface SignedJourneyRelease {
 readonly schema:'pulse-signed-release/v1';
 readonly payload:Readonly<{schema:'pulse-release-payload/v1';policy:'witnessed-paired-v1';buildDigest:string;scopeId:string;keyId:string;issuedAtMs:number;expiresAtMs:number;executionEvidence:ExecutionEvidence;selection:unknown}>;
 readonly signature:string;
}
export function signJourneyRelease(input:{graph:JourneyGraphInput;selection:JourneyGraphSearch & {readonly witnessed:true;readonly executionEvidence:ExecutionEvidence};buildDigest:string;scopeId:string;keyId:string;privateKey:CryptoKey;issuedAtMs?:number;expiresAtMs:number}):Promise<SignedJourneyRelease>;
export function verifyJourneyRelease(input:{graph:JourneyGraphInput;certificate?:unknown;enabled?:boolean;expectedBuildDigest:string;expectedScopeId:string;expectedKeyId:string;publicKey:CryptoKey;nowMs?:number;minIssuedAtMs?:number}):Promise<Readonly<{applied:boolean;reason:string;plan:JourneyReleasePlan}>>;
