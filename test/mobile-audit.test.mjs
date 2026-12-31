import test from 'node:test';
import assert from 'node:assert/strict';
import {auditMobileUsability} from '../src/mobile-audit.mjs';
const ctrl=(alias,patch={})=>({alias,widthPx:48,heightPx:48,rendered:true,enabled:true,inViewport:true,centerHit:true,...patch});
const screens=Array.from({length:3},(_,i)=>({screenId:'catalog',profileId:'small-phone',sampleId:'s'+i,viewportWidth:390,viewportHeight:844,documentScrollWidth:420,captureComplete:true,controls:[
 ctrl('buy',{widthPx:30}),ctrl('checkout',{centerHit:false}),ctrl('hidden',{rendered:false,inViewport:false,centerHit:null}),ctrl('disabled',{enabled:false,centerHit:null}),ctrl('offscreen',{inViewport:false,centerHit:null}),ctrl('ok')]}));
test('repeated mobile overflow, small actual target, outside/hidden/disabled and hit-test issues only',()=>{
 const g=auditMobileUsability({screens}).groups[0];assert.equal(g.status,'REVIEWABLE');
 assert.deepEqual(g.findings.map(x=>x.kind).sort(),['center-hit-unconfirmed-review','disabled-action-review','horizontal-overflow-review','missing-action-review','outside-viewport-review','small-touch-target-review'].sort());
 assert(!g.findings.some(x=>x.alias==='ok'));
});
test('incomplete or changed viewport/controls cannot generate claims',()=>{
 for(const patch of [{captureComplete:false},{viewportWidth:400},{controls:[]}]) {
  const x=[...screens.slice(0,2),{...screens[2],...patch}];const g=auditMobileUsability({screens:x}).groups[0];assert.equal(g.status,'INCOMPARABLE_OR_INCOMPLETE');assert.equal(g.findings.length,0);
 }
 assert.equal(auditMobileUsability({screens:screens.slice(0,2)}).groups[0].status,'INSUFFICIENT_SAMPLES');
});
test('single transient issue does not create repeatable finding, raw DOM data rejected',()=>{
 const x=screens.map((s,i)=>({...s,documentScrollWidth:i===0?420:390,controls:[ctrl('buy',{widthPx:i===0?30:48})]}));
 assert.equal(auditMobileUsability({screens:x}).groups[0].findings.length,0);
 assert.throws(()=>auditMobileUsability({screens:[{...screens[0],url:'https://example.test'}]}),/INVALID_SCREEN/);
 assert.throws(()=>auditMobileUsability({screens:[screens[0],screens[0]]}),/DUPLICATE_SAMPLE/);
});
