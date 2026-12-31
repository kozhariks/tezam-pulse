import { canonicalJSON } from './verify.mjs';
import { resolveJourneyReleasePlan } from './journey-planner.mjs';

const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const maxTTL=30*24*60*60*1000;
const fail=code=>{throw Error('Pulse Release Certificate: '+code);};
const encoder=new TextEncoder();
const algo={name:'ECDSA',hash:'SHA-256'};
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).sort().join('|')===[...fields].sort().join('|');
const goodKey=(key,type)=>key?.type===type&&key.algorithm?.name==='ECDSA'&&key.algorithm?.namedCurve==='P-256'&&
 key.usages?.includes(type==='private'?'sign':'verify');
const encode=b=>btoa(String.fromCharCode(...b)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
function decode(s){
 if(typeof s!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(s))fail('INVALID_SIGNATURE');
 const b=Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')+'=='),x=>x.charCodeAt(0));
 if(b.length!==64||encode(b)!==s)fail('INVALID_SIGNATURE');return b;
}
const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=3600000;
const frozen=x=>{if(x&&typeof x==='object'){for(const v of Object.values(x))frozen(v);Object.freeze(x);}return x;};
const compactStats=s=>({p50:s.p50,p95:s.p95});
const validExecutionEvidence=(e,groups)=>exact(e,['schema','trainingVerified','confirmationVerified','rejected','transcriptDigest'])&&
 e.schema==='pulse-witness-transcript/v1'&&Number.isSafeInteger(e.trainingVerified)&&e.trainingVerified>0&&e.trainingVerified<=4096&&
 Number.isSafeInteger(e.confirmationVerified)&&e.confirmationVerified===2*groups.reduce((n,g)=>n+g.pairs,0)&&
 Number.isSafeInteger(e.rejected)&&e.rejected>=0&&e.rejected<=4096&&digest(e.transcriptDigest);

/** Extract only inert numeric evidence/aliases. No callbacks, fixture data,
 * raw receipts, secrets or unrelated candidate plans enter the certificate. */
function compactSelection(s,resolved) {
 const d=s.decision,c=d.confirmation,p=resolved.plan;
 const groups=c.groups.map(g=>{
   if(!id(g.caseId)||!id(g.profileId)||!finite(g.reference.p50)||!finite(g.reference.p95)||
      !finite(g.candidate.p50)||!finite(g.candidate.p95))fail('INVALID_EVIDENCE');
   return {caseId:g.caseId,profileId:g.profileId,pairs:g.pairs,reason:g.reason,p95Regressed:g.p95Regressed,
     gainPercent:g.gainPercent,medianPairedGain:g.medianPairedGain,reference:compactStats(g.reference),candidate:compactStats(g.candidate),
     steps:g.steps.map(t=>{if(!id(t.id)||!finite(t.reference.p95)||!finite(t.candidate.p95))fail('INVALID_EVIDENCE');
       return {id:t.id,reference:{p95:t.reference.p95},candidate:{p95:t.candidate.p95}};})};
 });
 return {schema:s.schema,journeyId:s.journeyId,buildId:s.buildId,contractId:s.contractId,
   graphSignature:s.graphSignature,status:s.status,reason:s.reason,candidates:[p],selectedPlan:p,
   decision:{status:d.status,reason:d.reason,journeyId:d.journeyId,buildId:d.buildId,contractId:d.contractId,
     selectedPlanId:d.selectedPlanId,trainReports:[{planId:p.id,gate:{eligible:true}}],
     confirmation:{eligible:c.eligible,reason:c.reason,journeyId:c.journeyId,contractId:c.contractId,
       referenceBuild:c.referenceBuild,candidateBuild:c.candidateBuild,groups}}};
}

/** Run only in trusted CI after independent witnessed replay. Private key
 * stays in the signing service. No network or key storage here. */
export async function signJourneyRelease({graph,selection,buildDigest,scopeId,keyId,privateKey,issuedAtMs=Date.now(),expiresAtMs}) {
 if(!digest(buildDigest)||!id(scopeId)||!id(keyId)||!goodKey(privateKey,'private')||
    !time(issuedAtMs)||!time(expiresAtMs)||expiresAtMs<=issuedAtMs||expiresAtMs-issuedAtMs>maxTTL)fail('INVALID_SIGNING_CONFIG');
 if(selection?.witnessed!==true||selection.evidence!=='bounded-witnessed-execution-and-independent-outcome-oracle')
   fail('WITNESSED_SELECTION_REQUIRED');
 const resolved=resolveJourneyReleasePlan({graph,selection,enabled:true});
 if(!resolved.applied)fail('UNCONFIRMED_SELECTION');
 if(!validExecutionEvidence(selection.executionEvidence,selection.decision.confirmation.groups))fail('INCOMPLETE_WITNESS_TRANSCRIPT');
 const payload={schema:'pulse-release-payload/v1',policy:'witnessed-paired-v1',buildDigest,scopeId,keyId,issuedAtMs,expiresAtMs,
   executionEvidence:{...selection.executionEvidence},selection:compactSelection(selection,resolved)};
 // Recheck the exact projection that the consumer will receive.
 if(!resolveJourneyReleasePlan({graph,selection:payload.selection,enabled:true}).applied)fail('INVALID_PROJECTION');
 const bytes=encoder.encode(canonicalJSON(payload));
 const sig=new Uint8Array(await globalThis.crypto.subtle.sign(algo,privateKey,bytes));
 if(sig.length!==64)fail('INVALID_SIGNER_OUTPUT');
 return frozen({schema:'pulse-signed-release/v1',payload,signature:encode(sig)});
}

/** Browser/Node activation. Signature binds exact graph, build content
 * digest, scoped audience, key ID, lifetime and selected plan. The expected
 * digest and public key must come from the trusted app/CI, not the certificate.
 * Missing WebCrypto, bad signature, stale key/build or expired certificate
 * all select the original baseline. Does not grant authorization. */
export async function verifyJourneyRelease({graph,certificate,enabled=false,expectedBuildDigest,expectedScopeId,
 expectedKeyId,publicKey,nowMs=Date.now(),minIssuedAtMs=0}) {
 const baseline=resolveJourneyReleasePlan({graph,enabled:false}).plan;
 const fallback=reason=>Object.freeze({applied:false,reason,plan:baseline});
 if(!enabled)return fallback('DISABLED');
 try {
   if(!digest(expectedBuildDigest)||!id(expectedScopeId)||!id(expectedKeyId)||!goodKey(publicKey,'public')||
      !time(nowMs)||!time(minIssuedAtMs))return fallback('MISSING_TRUST_CONFIGURATION');
   // Copy strict JSON before inspecting fields: no accessors, prototypes,
   // shared mutable objects or asynchronous changes to the signed bytes.
   const c=JSON.parse(canonicalJSON(certificate));
   if(!exact(c,['schema','payload','signature'])||c.schema!=='pulse-signed-release/v1'||
      !exact(c.payload,['schema','policy','buildDigest','scopeId','keyId','issuedAtMs','expiresAtMs','executionEvidence','selection']))
       return fallback('INVALID_CERTIFICATE');
   const p=c.payload;
   if(p.schema!=='pulse-release-payload/v1'||p.policy!=='witnessed-paired-v1')return fallback('INVALID_CERTIFICATE');
   if(p.buildDigest!==expectedBuildDigest||p.scopeId!==expectedScopeId||p.keyId!==expectedKeyId)
     return fallback('TRUST_BINDING_MISMATCH');
   if(!time(p.issuedAtMs)||!time(p.expiresAtMs)||p.expiresAtMs<=p.issuedAtMs||p.expiresAtMs-p.issuedAtMs>maxTTL||
      p.issuedAtMs<minIssuedAtMs||p.issuedAtMs>nowMs||p.expiresAtMs<=nowMs)return fallback('EXPIRED_OR_NOT_YET_VALID');
   const sig=decode(c.signature),bytes=encoder.encode(canonicalJSON(p));
   if(!await globalThis.crypto.subtle.verify(algo,publicKey,sig,bytes))return fallback('SIGNATURE_INVALID');
   const result=resolveJourneyReleasePlan({graph,selection:p.selection,enabled:true});
   if(!result.applied)return fallback(result.reason);
   if(!validExecutionEvidence(p.executionEvidence,p.selection.decision.confirmation.groups))return fallback('INCOMPLETE_WITNESS_TRANSCRIPT');
   return Object.freeze({applied:true,reason:'SIGNED_WITNESSED_RELEASE',plan:result.plan});
 }catch{return fallback('INVALID_CERTIFICATE');}
}
