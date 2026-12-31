import {auditBuildDelivery,type BuildDeliveryAudit} from '@tezam/pulse';
const a:BuildDeliveryAudit=auditBuildDelivery({buildId:'a',manifest:{'index.html':{file:'main.js',isEntry:true}},routes:[{id:'screen',offline:true,entryKeys:['index.html'],criticalAssetPaths:[]}],mandatoryPaths:['index.html']});
const state:'not-applicable'|'not-checked'|'missing-required'|'unknown-build-files'|'declared-closure-covered'=a.offline.status;
void state;
