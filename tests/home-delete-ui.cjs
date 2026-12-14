const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');
const output=process.argv[2], profile=process.argv[3];app.setPath('userData',profile);
app.whenReady().then(async()=>{
 fs.mkdirSync(profile,{recursive:true});
 const preloadPath=path.join(profile,'mock-home-preload.cjs');
 const names=[...fs.readFileSync(path.join(__dirname,'../electron/preload.ts'),'utf8').matchAll(/^  (\w+):/gm)].map(m=>m[1]);
 fs.writeFileSync(preloadPath,`const {contextBridge,ipcRenderer}=require('electron');const api={};for(const name of ${JSON.stringify(names)})api[name]=name.startsWith('on')?()=>()=>{}:async()=>null;api.recentList=()=>ipcRenderer.invoke('test:list');api.recentDelete=p=>ipcRenderer.invoke('test:delete',p);api.readBoardFile=p=>ipcRenderer.invoke('test:open',p);contextBridge.exposeInMainWorld('pureRefAPI',api);`);
 let items=[{path:'C:\\YuyiTest\\one.YUYI',name:'测试存档一',imageCount:2,mtime:Date.now(),thumb:null},{path:'C:\\YuyiTest\\two.YUYI',name:'测试存档二',imageCount:7,mtime:Date.now(),thumb:null}];
 let deletes=0,opens=0;
 ipcMain.handle('test:list',()=>items);
 ipcMain.handle('test:delete',(_e,p)=>{deletes++;if(deletes===1)return{ok:true,deleted:false};if(deletes===2)return{ok:false,error:'测试：文件正在使用'};items=items.filter(i=>i.path!==p);return{ok:true,deleted:true};});
 ipcMain.handle('test:open',()=>{opens++;return null;});
 const win=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{contextIsolation:true,nodeIntegration:false,preload:preloadPath}});win.showInactive();
 const execute=code=>win.webContents.executeJavaScript('(async()=>{return eval('+JSON.stringify(code)+');})()');
 const count=()=>execute(`document.querySelectorAll('button[title="删除画布文件（移到回收站）"]').length`);
 const click=()=>execute(`document.querySelector('button[title="删除画布文件（移到回收站）"]').click();new Promise(r=>setTimeout(r,140));`);
 try{
   await win.loadFile(path.join(__dirname,'../dist/index.html'));
   win.showInactive();
   for(let i=0;i<30 && await count()!==2;i++)await new Promise(r=>setTimeout(r,80));
   assert.equal(await count(),2);
   await new Promise(r=>setTimeout(r,300));fs.writeFileSync(output.replace(/\.json$/,'-before.png'),(await win.webContents.capturePage()).toPNG());
   await click();assert.equal(await count(),2,'cancel must preserve list');assert.equal(opens,0,'delete must not open board');
   await click();assert.equal(await count(),2,'failure must preserve list');
   assert.match(await execute(`document.body.innerText`),/删除失败/);
   await click();assert.equal(await count(),1,'success must remove only selected row');assert.equal(opens,0);
   const text=await execute(`document.body.innerText`);assert.match(text,/回收站/);assert.match(text,/测试存档二/);assert.doesNotMatch(text,/测试存档一/);
   fs.writeFileSync(output,JSON.stringify({ok:true,checks:['delete button present per row','cancel preserves archive','failure preserves archive and shows error','success removes selected row','delete never triggers open']},null,2));
 }catch(err){fs.writeFileSync(output,JSON.stringify({ok:false,error:err.stack},null,2));}
 finally{win.destroy();app.quit();}
});
