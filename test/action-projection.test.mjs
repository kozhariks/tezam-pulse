import test from 'node:test';
import assert from 'node:assert/strict';
import {compileActionProjection,projectActionDTO} from '../src/action-projection.mjs';
const fields=[{key:'sku',required:true,encodedBytes:10},{key:'price',required:false,encodedBytes:20},
 {key:'stock',required:false,encodedBytes:10},{key:'reviews',required:false,encodedBytes:4000},
 {key:'gallery',required:false,encodedBytes:20000},{key:'description',required:false,encodedBytes:1000}];
const dto={sku:'demo',price:12,stock:1,reviews:[{rating:5}],gallery:['image1'],description:'example'};
const cases=[{id:'one',split:'train',dto,context:12,check:(x,c)=>x.observation.price===c&&x.effects.count===1},
 {id:'two',split:'holdout',dto:{...dto,price:7},context:7,check:(x,c)=>x.observation.price===c&&x.effects.count===1}];
const replay=({dto})=>({completed:!!dto.sku,observation:{sku:dto.sku,price:dto.price??null},effects:{count:dto.stock>0?1:0},observedKeys:['sku','price']});
const config={buildId:'build1',actionId:'cart',contractId:'v1',fields,cases,replay};
test('compiler reduces already-authorized payload to minimal tested field projection',async()=>{
 const p=await compileActionProjection(config);assert.equal(p.eligible,true);assert.deepEqual(p.selectedKeys,['price','sku','stock']);
 const projected=projectActionDTO({...config,plan:p,authorizedDTO:dto,enabled:true});
 assert.equal(projected.applied,true);assert.deepEqual(projected.value,{sku:'demo',price:12,stock:1});
 assert.deepEqual(dto.gallery,['image1']);
});
test('incomplete use trace does not remove stock receipt dependency',async()=>assert.ok((await compileActionProjection(config)).graphPlan.rejected>0));
test('holdout-dependent extra field blocks projection',async()=>{
 const p=await compileActionProjection({...config,replay:r=>{
  const o=replay(r);if(r.context===7&&!Object.hasOwn(r.dto,'gallery'))o.effects.count=0;return o;
 }});
 assert.equal(p.eligible,false);assert.equal(p.graphPlan.reason,'FINAL_COUNTEREXAMPLE');
});
test('closed schema refuses missing/extra or secret-like source fields',async()=>{
 await assert.rejects(compileActionProjection({...config,cases:[{...cases[0],dto:{...dto,extra:'x'}},cases[1]]}));
 await assert.rejects(compileActionProjection({...config,fields:[...fields,{key:'token',required:false,encodedBytes:10}],cases:cases.map(c=>({...c,dto:{...c.dto,token:'x'}}))}));
});
test('runtime mismatch keeps existing authorized DTO (never grants access)',async()=>{
 const p=await compileActionProjection(config);
 for(const args of [{buildId:'old'},{enabled:false},{fields:fields.slice(1)},{authorizedDTO:{...dto,extra:1}},
 {plan:{...p,selectedKeys:['sku']}}]){
  const r=projectActionDTO({...config,plan:p,authorizedDTO:dto,enabled:true,...args});assert.equal(r.applied,false);
 }
});
