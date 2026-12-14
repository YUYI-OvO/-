import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {trashRecentBoard, withBoardFileLock, assertBoardWritable, allowBoardWrite}=require('../dist-electron/archive.js');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuyi-archive-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.YUYI');fs.writeFileSync(file,JSON.stringify({app:'pureref-clone',version:1,nodes:[]}));
  let items=[{path:file,name:'Test board'}];let confirms=0,trashes=0;
  const deps={list:()=>items, remove:p=>items=items.filter(i=>i.path!==p),
    confirm:async()=>{confirms++;return true;}, trash:async p=>{trashes++;fs.renameSync(p,path.join(dir,'mock-recycle.YUYI'));}};
  return {dir,file,deps,items:()=>items,confirms:()=>confirms,trashes:()=>trashes};
}
test('archive is moved to recycle dependency before removing recent record',async t=>{
 const f=fixture(t);const r=await trashRecentBoard(f.file,f.deps);
 assert.equal(r.ok,true);assert.equal(r.deleted,true);assert.equal(f.confirms(),1);assert.equal(f.trashes(),1);
 assert.equal(fs.existsSync(f.file),false);assert.equal(fs.existsSync(path.join(f.dir,'mock-recycle.YUYI')),true);assert.equal(f.items().length,0);
 assert.throws(()=>assertBoardWritable(f.file),/另存为/);
});
test('cancel keeps file and recent list intact',async t=>{
 const f=fixture(t);f.deps.confirm=async()=>false;const r=await trashRecentBoard(f.file,f.deps);
 assert.equal(r.deleted,false);assert.ok(fs.existsSync(f.file));assert.equal(f.items().length,1);assert.equal(f.trashes(),0);assert.doesNotThrow(()=>assertBoardWritable(f.file));
});
test('trash failure never removes recent item or falls back to permanent deletion',async t=>{
 const f=fixture(t);f.deps.trash=async()=>{throw new Error('access denied');};const r=await trashRecentBoard(f.file,f.deps);
 assert.equal(r.ok,false);assert.match(r.error,/access denied/);assert.ok(fs.existsSync(f.file));assert.equal(f.items().length,1);assert.doesNotThrow(()=>assertBoardWritable(f.file));
});
test('unknown paths, wrong extensions and directories are rejected',async t=>{
 const f=fixture(t);for(const p of [null,'relative.YUYI',path.join(f.dir,'unknown.YUYI'),path.join(f.dir,'other.txt')])assert.equal((await trashRecentBoard(p,f.deps)).ok,false);
 const directory=path.join(f.dir,'folder.YUYI');fs.mkdirSync(directory);f.deps.list=()=>[{path:directory,name:'Folder'}];
 assert.equal((await trashRecentBoard(directory,f.deps)).ok,false);assert.equal(f.trashes(),0);
});
test('missing archive removes stale record without trashing another file',async t=>{
 const f=fixture(t);fs.unlinkSync(f.file);const r=await trashRecentBoard(f.file,f.deps);
 assert.equal(r.missing,true);assert.equal(f.items().length,0);assert.equal(f.trashes(),0);
});
test('pending save finishes before trash and later automatic save cannot resurrect it',async t=>{
 const f=fixture(t);let release;const events=[];
 const save=withBoardFileLock(f.file,async()=>{await new Promise(r=>release=r);fs.writeFileSync(f.file,'saved');events.push('saved');});
 await new Promise(r=>setImmediate(r));const trash=f.deps.trash;f.deps.trash=async p=>{events.push('trash');await trash(p);};
 const deletion=trashRecentBoard(f.file,f.deps);await new Promise(r=>setImmediate(r));release();await save;await deletion;
 assert.deepEqual(events,['saved','trash']);await assert.rejects(withBoardFileLock(f.file,async()=>{assertBoardWritable(f.file);fs.writeFileSync(f.file,'resurrected');}),/另存为/);
 assert.equal(fs.existsSync(f.file),false);
});
test('explicit restore/save-as can re-enable future writes',async t=>{
 const f=fixture(t);await trashRecentBoard(f.file,f.deps);assert.throws(()=>assertBoardWritable(f.file));allowBoardWrite(f.file);assert.doesNotThrow(()=>assertBoardWritable(f.file));
});
