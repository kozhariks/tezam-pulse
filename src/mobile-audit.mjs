import {canonicalJSON} from './verify.mjs';
const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(x);
const px=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=100000;
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===[...fields].sort().join('|');
const fail=code=>{throw Error('Pulse Mobile Audit: '+code);};
const freeze=x=>{if(x&&typeof x==='object'){for(const v of Object.values(x))freeze(v);Object.freeze(x);}return x;};
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const range=xs=>({min:Math.min(...xs),max:Math.max(...xs)});

/** Collect read-only measurements from explicitly designated actionable
 * controls in the current layout viewport. No DOM text, IDs, selectors,
 * screenshots, URLs or content leave the capture. The app supplies actual
 * hit-area elements, not the inner icon. No click or traversal is performed. */
export function captureMobileViewport({screenId,profileId,sampleId,controls,doc=globalThis.document}) {
 if(![screenId,profileId,sampleId].every(id)||!Array.isArray(controls)||controls.length>128||!doc?.documentElement||!doc.defaultView)fail('INVALID_CAPTURE');
 const vw=doc.documentElement.clientWidth,vh=doc.documentElement.clientHeight;
 const aliases=new Set(),measured=[];
 for(const c of controls){
   if(!c||!id(c.alias)||aliases.has(c.alias)||!c.element||c.element.ownerDocument!==doc||typeof c.element.getBoundingClientRect!=='function')fail('INVALID_CONTROL');
   aliases.add(c.alias);const el=c.element,rect=el.getBoundingClientRect(),style=doc.defaultView.getComputedStyle(el);
   const rendered=el.isConnected&&rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'&&style.visibility!=='collapse'&&Number(style.opacity)>0;
   const enabled=el.disabled!==true&&el.getAttribute('aria-disabled')!=='true';
   const inViewport=rendered&&rect.left>=-1&&rect.top>=-1&&rect.right<=vw+1&&rect.bottom<=vh+1;
   let centerHit=null;
   if(rendered&&enabled&&inViewport){
     const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
     const hit=doc.elementFromPoint(x,y);centerHit=!!hit&&(hit===el||el.contains(hit));
   }
   measured.push({alias:c.alias,widthPx:Math.round(rect.width*100)/100,heightPx:Math.round(rect.height*100)/100,
     rendered,enabled,inViewport,centerHit});
 }
 return freeze({screenId,profileId,sampleId,viewportWidth:vw,viewportHeight:vh,
   documentScrollWidth:Math.max(doc.documentElement.scrollWidth,doc.body?.scrollWidth??0),
   captureComplete:true,controls:measured.sort((a,b)=>cmp(a.alias,b.alias))});
}

/** Repeated, report-only mobile audit. Controls must be expected actionable
 * AND visible at the declared screen state (exclude offscreen lists, inactive
 * steps, inline text links). The threshold is product policy, not a legal
 * accessibility claim. Review center-hit mismatches, including shadow DOM.
 */
export function auditMobileUsability({screens,minSamples=3,minTouchPx=44,overflowTolerancePx=2}) {
 const runs=JSON.parse(canonicalJSON(screens));
 if(!Array.isArray(runs)||runs.length<1||runs.length>128||!Number.isInteger(minSamples)||minSamples<2||minSamples>128||
    !px(minTouchPx)||minTouchPx<=0||!px(overflowTolerancePx)||overflowTolerancePx>20)fail('INVALID_CONFIG');
 const groups=new Map(),seen=new Set();
 for(const s of runs){
   if(!exact(s,['screenId','profileId','sampleId','viewportWidth','viewportHeight','documentScrollWidth','captureComplete','controls'])||
      ![s.screenId,s.profileId,s.sampleId].every(id)||!px(s.viewportWidth)||s.viewportWidth<1||!px(s.viewportHeight)||s.viewportHeight<1||
      !px(s.documentScrollWidth)||typeof s.captureComplete!=='boolean'||!Array.isArray(s.controls)||s.controls.length>128)fail('INVALID_SCREEN');
   const key=s.screenId+'|'+s.profileId,k=key+'|'+s.sampleId;if(seen.has(k))fail('DUPLICATE_SAMPLE');seen.add(k);
   const aliases=new Set();
   for(const c of s.controls){
     if(!exact(c,['alias','widthPx','heightPx','rendered','enabled','inViewport','centerHit'])||!id(c.alias)||aliases.has(c.alias)||
        !px(c.widthPx)||!px(c.heightPx)||typeof c.rendered!=='boolean'||typeof c.enabled!=='boolean'||typeof c.inViewport!=='boolean'||
        !(c.centerHit===null||typeof c.centerHit==='boolean')||(c.inViewport&&!c.rendered)||
        (c.centerHit!==null&&(!c.rendered||!c.enabled||!c.inViewport)))fail('INVALID_CONTROL');
     aliases.add(c.alias);
   }
   if(!groups.has(key))groups.set(key,[]);groups.get(key).push(s);
 }
 const reports=[];
 for(const [key,rs] of [...groups.entries()].sort((a,b)=>cmp(a[0],b[0]))){
   const first=rs[0],aliases=first.controls.map(c=>c.alias).sort(cmp),findings=[];
   const complete=rs.every(s=>s.captureComplete&&s.viewportWidth===first.viewportWidth&&s.viewportHeight===first.viewportHeight&&
     s.controls.map(c=>c.alias).sort(cmp).join('|')===aliases.join('|'));
   const status=!complete?'INCOMPARABLE_OR_INCOMPLETE':rs.length<minSamples?'INSUFFICIENT_SAMPLES':'REVIEWABLE';
   if(status==='REVIEWABLE'){
     const over=rs.map(s=>Math.max(0,s.documentScrollWidth-s.viewportWidth));
     if(over.every(x=>x>overflowTolerancePx))findings.push({kind:'horizontal-overflow-review',alias:null,overflowPx:range(over),samples:rs.length});
     for(const alias of aliases){
       const cs=rs.map(s=>s.controls.find(c=>c.alias===alias));
       if(cs.every(c=>!c.rendered))findings.push({kind:'missing-action-review',alias,samples:rs.length});
       if(cs.every(c=>c.rendered&&!c.enabled))findings.push({kind:'disabled-action-review',alias,samples:rs.length});
       if(cs.every(c=>c.rendered&&c.enabled&&!c.inViewport))findings.push({kind:'outside-viewport-review',alias,samples:rs.length});
       if(cs.every(c=>c.rendered&&c.enabled&&c.inViewport&&(c.widthPx<minTouchPx||c.heightPx<minTouchPx)))
         findings.push({kind:'small-touch-target-review',alias,widthPx:range(cs.map(c=>c.widthPx)),heightPx:range(cs.map(c=>c.heightPx)),minTouchPx,samples:rs.length});
       if(cs.every(c=>c.centerHit===false))findings.push({kind:'center-hit-unconfirmed-review',alias,samples:rs.length});
     }
   }
   reports.push({screenId:first.screenId,profileId:first.profileId,status,samples:rs.length,findings});
 }
 return freeze({schema:'pulse-mobile-audit/v1',mode:'review-only',evidence:'repeatable-layout-observation-not-accessibility-certification',groups:reports});
}
