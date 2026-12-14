import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),base='https://not-lain-background-removal.hf.space';
function fixture(t,mode='ok'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuyi-matting-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let calls=0;
 const image=(label)=>({isEmpty:()=>false,getSize:()=>({width:mode==='size'&&label==='cutout'?3:2,height:2}),toBitmap:()=>Buffer.from(label==='cutout'&&mode!=='opaque'?[1,2,3,0,1,2,3,255]:[1,2,3,255,1,2,3,255]),toPNG:()=>Buffer.from('png')});
 const exports={};vm.runInNewContext(fs.readFileSync(new URL('../dist-electron/matting.js',import.meta.url),'utf8'),{exports,Buffer,AbortSignal,AbortController,URL,setInterval,clearInterval,console,require:name=>name==='electron'?{app:{getPath:()=>dir},nativeImage:{createFromDataURL:()=>image('original'),createFromBuffer:b=>image(b.toString())}}:require(name),fetch:async(url,opts)=>{calls++;assert.ok(opts.signal);
 if(mode==='http')return new Response('unavailable',{status:503});
 if(opts.method==='POST')return Response.json({event_id:'task'});
 if(url.endsWith('/task'))return new Response('event: complete\ndata: '+JSON.stringify([{url:base+'/original'},{url:base+'/cutout'}])+'\n');
 return new Response(url.endsWith('cutout')?'cutout':'original');
 }});return{api:exports,calls:()=>calls};
}
test('selects actual transparent result and returns PNG',async t=>{const f=fixture(t);const r=await f.api.removeBackground('data:image/png;base64,test','1');assert.equal(r.ok,true);assert.match(r.dataUrl,/data:image\/png/);assert.equal(f.calls(),3);});
test('does not accept fully opaque result even if format has alpha',async t=>{const f=fixture(t,'opaque');const r=await f.api.removeBackground('data:image/png;base64,test','1');assert.equal(r.ok,false);assert.match(r.error,/透明/);});
test('rejects unexpected output dimensions',async t=>{const f=fixture(t,'size');assert.equal((await f.api.removeBackground('data:image/png;base64,test','1')).ok,false);});
test('HTTP errors are surfaced instead of parsed as successful results',async t=>{const f=fixture(t,'http');assert.match((await f.api.removeBackground('data:image/png;base64,test','1')).error,/503/);});
test('queued cancellation prevents upload',async t=>{const f=fixture(t);const p=f.api.removeBackground('data:image/png;base64,test','1');f.api.cancelMatting('1');assert.match((await p).error,/取消/);assert.equal(f.calls(),0);});

