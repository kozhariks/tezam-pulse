import {compileActionGraph, applyActionGraph, type ActionGraphNode} from '@tezam/pulse';
const nodes:ActionGraphNode[]=[{id:'a',effect:'read',deferable:false,encodedBytes:1}];
const p=await compileActionGraph({buildId:'b',actionId:'a',contractId:'v1',nodes,mandatoryRoots:['a'],
 cases:[{id:'train',split:'train',fixture:'x',check:()=>true},{id:'holdout',split:'holdout',fixture:'y',check:()=>true}],
 replay:r=>({completed:true,observation:r.fixture,effects:[],observedIds:['a']})});
const result=applyActionGraph({plan:p,buildId:'b',actionId:'a',contractId:'v1',nodes,mandatoryRoots:['a'],tasks:[{id:'a',run:()=>1}]});void result;


import {compileActionProjection,projectActionDTO} from '@tezam/pulse';
const fields=[{key:'sku',required:true,encodedBytes:10}];
const dto={sku:'demo'};
const projection=await compileActionProjection({buildId:'b',actionId:'a',contractId:'v1',fields,
 cases:[{id:'one',split:'train',dto,context:'x',check:()=>true},{id:'two',split:'holdout',dto,context:'y',check:()=>true}],
 replay:r=>({completed:true,observation:r.dto,effects:[]})});
const projected=projectActionDTO({plan:projection,buildId:'b',actionId:'a',contractId:'v1',fields,authorizedDTO:dto});void projected;
