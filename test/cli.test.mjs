import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {generateJourneyPlans} from '../src/journey-planner.mjs';
import {canonicalJSON} from '../src/verify.mjs';
const cli=fileURLToPath(new URL('../bin/pulse.mjs',import.meta.url));
const graph={journeyId:'checkout',buildId:'build1',contractId:'contract1',checkpoints:['open','cart'],nodes:[
 {id:'auth',effect:'read',deferable:false,baselineStage:0,latestStage:0,encodedBytes:200,deps:[]},
 {id:'hero',effect:'asset',deferable:true,baselineStage:0,latestStage:1,encodedBytes:70000,deps:[]}]};
const run=(cmd,input)=>spawnSync(process.execPath,[cli,cmd],{input,encoding:'utf8',timeout:5000});
test('portable CLI returns same deterministic plans as native API',()=>{
 const r=run('plan',JSON.stringify(graph));assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),canonicalJSON(generateJourneyPlans(graph)));
});
test('invalid input, command and incomplete execution fail with sanitized output',()=>{
 const a=run('plan','{"user":"private-value"}');assert.equal(a.status,1);assert(!a.stderr.includes('private-value'));
 assert.equal(run('not-a-command','{}').status,2);
 const r=run('verify-execution',JSON.stringify({graph,plan:generateJourneyPlans(graph).baseline,receipt:{}}));assert.equal(r.status,1);assert.equal(JSON.parse(r.stdout).ok,false);
});
test('input size is bounded without emitting source data',()=>{
 const r=run('plan','x'.repeat(2*1024*1024+1));assert.equal(r.status,1);assert.match(r.stderr,/INPUT_LIMIT/);assert(r.stderr.length<100);
});

test('CLI roundtrips portable public packets and rejects private classification',()=>{
 const contract={classification:'public-static',schemaId:'catalog',scopeId:'fixture',revision:'r1',key:'id',fields:[{name:'id',type:'integer',nullable:false}]};
 const rows=[{id:1},{id:2}];
 const p=run('pack-public',JSON.stringify({contract,rows}));assert.equal(p.status,0,p.stderr);
 const u=run('unpack-public',JSON.stringify({contract,packet:JSON.parse(p.stdout)}));assert.equal(u.status,0,u.stderr);assert.deepEqual(JSON.parse(u.stdout),rows);
 const bad=run('pack-public',JSON.stringify({contract:{...contract,classification:'personal'},rows}));assert.equal(bad.status,1);
});
