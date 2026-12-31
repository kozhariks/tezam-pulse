#!/usr/bin/env node
/** Language-neutral, offline JSON entry point. No network, app execution,
 * source modifications, credential handling or automatic activation. */
import {generateJourneyPlans} from '../src/journey-planner.mjs';
import {verifyJourneyExecution} from '../src/execution-witness.mjs';
import {hashPulseBuild} from '../src/build-fingerprint.mjs';
import {canonicalJSON} from '../src/verify.mjs';
import {auditWaste} from '../src/waste-audit.mjs';
import {auditMobileUsability} from '../src/mobile-audit.mjs';
import {packPublicTable,unpackPublicTable,createPublicTableDelta,applyPublicTableDelta,hashPublicTable} from '../src/public-packet.mjs';

const commands={plan:generateJourneyPlans,'verify-execution':verifyJourneyExecution,'fingerprint-build':hashPulseBuild,'waste-audit':auditWaste,'mobile-audit':auditMobileUsability,'pack-public':packPublicTable,'unpack-public':unpackPublicTable,'delta-public':createPublicTableDelta,'apply-public-delta':applyPublicTableDelta,'hash-public':hashPublicTable};
const usage='pulse <plan|verify-execution|fingerprint-build|waste-audit|mobile-audit|pack-public|unpack-public|delta-public|apply-public-delta|hash-public> < input.json\nOutputs one JSON document; errors use stderr and nonzero exit status.\n';
const [name,...args]=process.argv.slice(2);
if(name==='--help'||name==='-h'){process.stdout.write(usage);}
else if(!Object.hasOwn(commands,name)||args.length){process.stderr.write(usage);process.exitCode=2;}
else {
 try {
  let size=0;const chunks=[];
  for await(const chunk of process.stdin){
   size+=chunk.length;if(size>2*1024*1024)throw Error('INPUT_LIMIT');chunks.push(chunk);
  }
  const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('INVALID_INPUT');
  const result=await commands[name](input);
  process.stdout.write(canonicalJSON(result)+'\n');
  if(name==='verify-execution'&&!result.ok)process.exitCode=1;
 }catch(e){
  // Never emit paths, JSON, content, stack traces or arbitrary errors.
  const reason=typeof e?.message==='string'&&/^(?:Pulse [A-Za-z ]+: )?[A-Z_]{1,60}$/.test(e.message)?e.message:'INVALID_REQUEST';
  process.stderr.write(JSON.stringify({ok:false,reason})+'\n');process.exitCode=1;
 }
}
