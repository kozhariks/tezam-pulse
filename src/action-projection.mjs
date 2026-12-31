import {compileActionGraph,applyActionGraph} from './action-compiler.mjs';
import {canonicalJSON} from './verify.mjs';
const fail=code=>{throw new Error('Pulse Action Projection: '+code);};
const keyOK=k=>typeof k==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(k)&&!['constructor','prototype'].includes(k);
function schema(fields){
  if(!Array.isArray(fields)||!fields.length||fields.length>128)fail('INVALID_SCHEMA');
  const seen=new Set(),rows=[];
  for(const f of fields){
    if(!f||!keyOK(f.key)||seen.has(f.key)||typeof f.required!=='boolean'||!Number.isSafeInteger(f.encodedBytes)||f.encodedBytes<0)fail('INVALID_FIELD');
    seen.add(f.key);rows.push({key:f.key,required:f.required,encodedBytes:f.encodedBytes});
  }
  rows.sort((a,b)=>a.key.localeCompare(b.key,'en'));
  const mandatoryRoots=rows.filter(f=>f.required).map(f=>'field.'+f.key);
  if(!mandatoryRoots.length)fail('NO_REQUIRED_FIELDS');
  const nodes=rows.map(f=>({id:'field.'+f.key,effect:'read',deferable:!f.required,encodedBytes:f.encodedBytes}));
  return {rows,nodes,mandatoryRoots};
}
/** Strict, closed top-level JSON schema. Array/object-valued fields are atomic;
 * never inspect arbitrary server state or expand a public DTO. */
function snapshot(dto,s){
  if(dto===null||typeof dto!=='object'||Array.isArray(dto))fail('INVALID_DTO');
  const clean=JSON.parse(canonicalJSON(dto));
  const keys=Object.keys(clean).sort(),expected=s.rows.map(f=>f.key).sort();
  if(keys.length!==expected.length||keys.some((k,i)=>k!==expected[i]))fail('DTO_SCHEMA_MISMATCH');
  return clean;
}
function pick(dto,ids){
  const out=Object.create(null);for(const id of ids){const key=id.slice(6);out[key]=dto[key];}
  return JSON.parse(canonicalJSON(out));
}
/** Search for a smaller view of an ALREADY AUTHORIZED DTO. The app supplies
 * schema, invariants, and isolated replays. No access control is inferred,
 * no nested-field splitting or arbitrary object traversal beyond strict JSON.
 * Field weights are additive cost hints, not actual compressed response sizes. */
export async function compileActionProjection({fields,cases,replay,...options}){
  if(typeof replay!=='function'||!Array.isArray(cases))fail('INVALID_CONFIG');
  const s=schema(fields);
  const wrapped=cases.map(c=>{
    if(!c||typeof c.check!=='function')fail('INVALID_CASE');
    const dto=snapshot(c.dto,s);
    return {id:c.id,split:c.split,fixture:{dto,context:c.context},check:(value,f)=>c.check(value,f.context)};
  });
  const plan=await compileActionGraph({...options,nodes:s.nodes,mandatoryRoots:s.mandatoryRoots,cases:wrapped,
    replay:async r=>{
      const projected=pick(r.fixture.dto,r.criticalIds);
      const ret=await replay({actionId:r.actionId,caseId:r.caseId,phase:r.phase,signal:r.signal,
        dto:projected,context:r.fixture.context});
      if(!ret||!Array.isArray(ret.observedKeys??[]))return {completed:false,observation:null,effects:null};
      return {completed:ret.completed,observation:ret.observation,effects:ret.effects,
        observedIds:(ret.observedKeys??[]).map(k=>'field.'+k)};
    }
  });
  return Object.freeze({schema:'pulse-action-projection/v1',graphPlan:plan,
    selectedKeys:Object.freeze(plan.criticalIds.map(id=>id.slice(6))),
    fieldCount:s.rows.length,eligible:plan.eligible});
}
/** Server-owned projection helper. On mismatch returns the existing authorized
 * DTO unchanged. The caller must NOT call this on an unrestricted entity or
 * modify ACL/validation; use existing authorization and public DTO generation
 * before invoking. Omitted fields must be fetched later only via normal
 * authorized APIs. */
export function projectActionDTO({plan,buildId,actionId,contractId,fields,authorizedDTO,enabled=false}){
  const fallback=reason=>({value:authorizedDTO,applied:false,reason});
  if(!enabled||plan?.schema!=='pulse-action-projection/v1'||plan.eligible!==true)return fallback('disabled-or-incompatible');
  try{
    const s=schema(fields),dto=snapshot(authorizedDTO,s);
    const match=applyActionGraph({plan:plan.graphPlan,buildId,actionId,contractId,nodes:s.nodes,
      mandatoryRoots:s.mandatoryRoots,tasks:s.nodes.map(n=>({id:n.id,run:()=>null})),enabled:true});
    if(!match.applied)return fallback(match.reason);
    if(plan.selectedKeys.join('|')!==plan.graphPlan.criticalIds.map(id=>id.slice(6)).join('|'))return fallback('invalid-plan');
    return {value:pick(dto,plan.graphPlan.criticalIds),applied:true,reason:'eligible-fixture-projection'};
  }catch{return fallback('invalid-dto-or-schema');}
}
