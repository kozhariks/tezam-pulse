/** Actual Chromium layout measurements; fixed synthetic issues, not TEZAM. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {auditMobileUsability} from '../src/mobile-audit.mjs';
const [playwrightPath,executablePath]=process.argv.slice(2);
if(!playwrightPath||!executablePath)throw Error('Usage: node bench/mobile-layout-browser.mjs <playwright index.mjs> <Chromium executable>');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const modules=new Map(await Promise.all(['mobile-audit.mjs','verify.mjs'].map(async n=>['/'+n,await readFile(new URL('../src/'+n,import.meta.url))])));
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}.wide{width:440px;height:20px}button{display:block;width:48px;height:48px;margin:12px}#tiny{width:25px;height:25px}#cover{position:absolute;left:12px;top:69px;width:48px;height:48px;background:red;z-index:3;pointer-events:auto}</style><div class="wide"></div><button id="tiny">A</button><button id="blocked">B</button><button id="ok">C</button><div id="cover"></div>';
const server=createServer((req,res)=>{if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});return res.end(html);}if(modules.has(req.url)){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(modules.get(req.url));}res.writeHead(404);res.end();});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await chromium.launch({executablePath,headless:true});const screens=[];
 for(let i=0;i<3;i++){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  try{const page=await context.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
   screens.push(await page.evaluate(async i=>{
    const {captureMobileViewport}=await import('/mobile-audit.mjs');
    return captureMobileViewport({screenId:'fixture',profileId:'phone',sampleId:'sample'+i,controls:['tiny','blocked','ok'].map(alias=>({alias,element:document.getElementById(alias)}))});
   },i));
  }finally{await context.close();}
 }
 const report=auditMobileUsability({screens});
 assert(report.groups[0].findings.some(x=>x.kind==='horizontal-overflow-review'));
 assert(report.groups[0].findings.some(x=>x.kind==='small-touch-target-review'&&x.alias==='tiny'));
 assert(report.groups[0].findings.some(x=>x.kind==='center-hit-unconfirmed-review'&&x.alias==='blocked'));
 console.log(JSON.stringify({fixture:'synthetic browser layout, not TEZAM',report},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
