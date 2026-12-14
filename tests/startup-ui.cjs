const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const output=process.argv[2],profile=process.argv[3];app.setPath('userData',profile);
app.whenReady().then(async()=>{
 fs.mkdirSync(profile,{recursive:true});
 const preloadPath=path.join(profile,'mock-startup-preload.cjs');
 const names=[...fs.readFileSync(path.join(__dirname,'../electron/preload.ts'),'utf8').matchAll(/^  (\w+):/gm)].map(m=>m[1]);
 fs.writeFileSync(preloadPath,`const {contextBridge,ipcRenderer}=require('electron');const api={};for(const name of ${JSON.stringify(names)})api[name]=name.startsWith('on')?()=>()=>{}:async()=>null;api.recentList=async()=>[];api.readAutosave=()=>ipcRenderer.invoke('test:autosave');api.startupBoard=()=>ipcRenderer.invoke('test:startup');contextBridge.exposeInMainWorld('pureRefAPI',api);`);
 let slow=false,calls=0;const checks=[];let win;
 ipcMain.handle('test:autosave',()=>slow?new Promise(r=>setTimeout(()=>r(null),6000)):null);
 ipcMain.handle('test:startup',()=>{calls++;return null;});
 async function create(reduced=false){
  const w=new BrowserWindow({show:false,width:1120,height:740,webPreferences:{contextIsolation:true,nodeIntegration:false,preload:preloadPath}});
  if(reduced){w.webContents.debugger.attach('1.3');await w.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});}
  await w.loadFile(path.join(__dirname,'../dist/index.html'));w.showInactive();return w;
 }
 async function swap(reduced=false){
  if(!win){win=await create(reduced);return;}
  if(reduced){win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});}
  await Promise.race([win.loadFile(path.join(__dirname,'../dist/index.html')),new Promise((_,reject)=>setTimeout(()=>reject(Error('test page reload timed out')),4000))]);
  win.showInactive();
 }
 const execute=code=>win.webContents.executeJavaScript('(async()=>{return eval('+JSON.stringify(code)+');})()');
 const visible=()=>execute(`!!document.querySelector('[data-testid="startup-animation"]')`);
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const absent=async(ms)=>{const end=Date.now()+ms;while(await visible()){if(Date.now()>end)throw Error('startup overlay did not finish');await wait(40);}};
 try{
  await swap();
  for(let i=0;i<30&&!await visible();i++)await wait(15);
  assert.equal(await visible(),true);checks.push('animation visible on initial launch');
  const frames=path.join(path.dirname(output),'startup-preview-frames');fs.mkdirSync(frames,{recursive:true});
  const start=Date.now();let written=0;
  for(let i=0;i<19;i++){
    await wait(Math.max(0,start+i*100-Date.now()));
    const shot=await win.webContents.capturePage();
    if(!shot.isEmpty()){fs.writeFileSync(path.join(frames,`frame-${String(written++).padStart(3,'0')}.png`),shot.toPNG());}
  }
  await absent(1000);checks.push('automatic transition into home');assert.equal(calls,1);checks.push('startup file is requested only once');
  await execute(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('新建空白画布')).click()`);await wait(70);
  await execute(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='首页').click()`);await wait(80);
  assert.equal(await visible(),false);checks.push('returning home does not replay animation');
  fs.writeFileSync(output,JSON.stringify({ok:null,stage:'testing skip'}));
  slow=true;await swap();await wait(120);await execute(`document.querySelector('.startup-skip').click()`);await absent(650);checks.push('skip button works during slow loading');
  await swap();await wait(120);await execute(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);await absent(650);checks.push('Escape skips animation');
  await swap();await absent(4300);checks.push('slow startup cannot trap user behind animation');
  slow=false;await swap(true);await absent(900);checks.push('reduced motion bypasses movement and long delay');
  fs.writeFileSync(output,JSON.stringify({ok:true,checks,previewFrames:written},null,2));
 }catch(err){fs.writeFileSync(output,JSON.stringify({ok:false,error:err.stack,checks},null,2));}
 finally{if(win&&!win.isDestroyed())win.destroy();app.quit();}
});
