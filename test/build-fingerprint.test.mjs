import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hashPulseBuild} from '../src/build-fingerprint.mjs';
test('exact bytes including empty file bind deterministic ordered manifest, no content or root path',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pulse-build-'));
 try{
  await mkdir(join(root,'assets'));await writeFile(join(root,'assets','app.js'),'abc');await writeFile(join(root,'empty.txt'),'');
  const a=await hashPulseBuild({root,buildId:'build1',paths:['empty.txt','assets/app.js']});
  const b=await hashPulseBuild({root,buildId:'build1',paths:['assets/app.js','empty.txt']});
  assert.deepEqual(a,b);assert.equal(a.totalBytes,3);assert.equal(a.files[0].sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert(!JSON.stringify(a).includes(root));assert(Object.isFrozen(a.files[0]));
  await writeFile(join(root,'assets','app.js'),'abd');const c=await hashPulseBuild({root,buildId:'build1',paths:['assets/app.js','empty.txt']});assert.notEqual(c.buildDigest,a.buildDigest);
  const d=await hashPulseBuild({root,buildId:'build2',paths:['assets/app.js','empty.txt']});assert.notEqual(d.buildDigest,c.buildDigest);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('rejects traversal, Windows aliases, duplicates, directory, missing file and unlisted input',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pulse-build-'));
 try{
  await writeFile(join(root,'a.js'),'a');await mkdir(join(root,'assets'));
  for(const paths of [['../a.js'],['C:/file'],['a.js','A.js'],['a.js.'],['a.js:stream'],['NUL.txt'],['assets'],['missing.js'],[]])
   await assert.rejects(hashPulseBuild({root,buildId:'build1',paths}));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('rejects symlink escape and local symlink when OS permits creating symlinks',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pulse-build-'));
 try{
  await writeFile(join(root,'a.js'),'a');
  try{await symlink(join(root,'a.js'),join(root,'link.js'),'file');}catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('OS does not permit symlink creation');return;}throw e;}
  await assert.rejects(hashPulseBuild({root,buildId:'build1',paths:['link.js']}),/SYMLINK_OR_OUTSIDE_ROOT/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('rejects directory junction that resolves a whitelisted path through an alias',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pulse-build-'));
 try{
  await mkdir(join(root,'assets'));await writeFile(join(root,'assets','a.js'),'a');
  try{await symlink(join(root,'assets'),join(root,'alias'),process.platform==='win32'?'junction':'dir');}
  catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('OS does not permit junction/symlink creation');return;}throw e;}
  await assert.rejects(hashPulseBuild({root,buildId:'build1',paths:['alias/a.js']}),/SYMLINK_OR_OUTSIDE_ROOT/);
 }finally{await rm(root,{recursive:true,force:true});}
});
