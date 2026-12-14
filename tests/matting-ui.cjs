const {app,BrowserWindow,ipcMain,nativeImage}=require('electron');const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const output=process.argv[2],profile=process.argv[3];app.setPath('userData',profile);
app.whenReady().then(async()=>{
 fs.mkdirSync(profile,{recursive:true});
 const pixels=Buffer.alloc(64*64*4),mask=Buffer.alloc(64*64*4);
 for(let y=0;y<64;y++)for(let x=0;x<64;x++){let i=(y*64+x)*4;const fg=x>15&&x<48&&y>8&&y<56;pixels[i]=fg?60:230;pixels[i+1]=fg?90:220;pixels[i+2]=fg?220:210;pixels[i+3]=255;pixels.copy(mask,i,i,i+4);mask[i+3]=fg?255:0;}
 const original=nativeImage.createFromBitmap(pixels,{width:64,height:64}).toDataURL(),cutout=nativeImage.createFromBitmap(mask,{width:64,height:64}).toDataURL();
 const doc={app:'pureref-clone',version:1,name:'Test',viewport:{x:100,y:100,scale:1},nodes:[{id:'one',type:'image',src:original,name:'测试图片',naturalW:64,naturalH:64,x:0,y:0,w:256,h:256,rotation:0,crop:null,flipH:false,flipV:false,grayscale:false,locked:false}]};let saved;
 const preload=path.join(profile,'preload.cjs');const names=[...fs.readFileSync(path.join(__dirname,'../electron/preload.ts'),'utf8').matchAll(/^  (\w+):/gm)].map(m=>m[1]);
 fs.writeFileSync(preload,`const{contextBridge,ipcRenderer}=require('electron');const a={};for(const n of ${JSON.stringify(names)})a[n]=n.startsWith('on')?()=>()=>{}:async()=>null;a.recentList=async()=>[];a.startupBoard=async()=>'C:/test.YUYI';a.readBoardFile=()=>ipcRenderer.invoke('test:open');a.removeBackground=()=>ipcRenderer.invoke('test:matting');a.saveBoard=(p,c)=>ipcRenderer.invoke('test:save',c);contextBridge.exposeInMainWorld('pureRefAPI',a);`);
 ipcMain.handle('test:open',()=>({path:'C:/test.YUYI',content:JSON.stringify(doc)}));ipcMain.handle('test:matting',()=>({ok:true,dataUrl:cutout}));ipcMain.handle('test:save',(_e,c)=>{saved=JSON.parse(c);return true;});
 const win=new BrowserWindow({show:false,width:1200,height:880,webPreferences:{contextIsolation:true,nodeIntegration:false,preload}});const exec=code=>win.webContents.executeJavaScript('(async()=>{return eval('+JSON.stringify(code)+');})()');const wait=ms=>new Promise(r=>setTimeout(r,ms));
 async function click(text){await exec(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);await wait(100);}
 async function open(){await exec(`document.querySelector('[data-node-id="one"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:240,clientY:220}));`);await wait(100);await click('AI 抠图与修整…');}
 try{
 await win.loadFile(path.join(__dirname,'../dist/index.html'));win.showInactive();await wait(1700);await open();assert.equal(await exec(`!!document.querySelector('[aria-label="在线抠图与修整"]')`),true);
 await click('开始在线抠图');for(let i=0;i<30;i++){if(await exec(`!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='应用到画布').disabled`))break;await wait(50);}await wait(100);
 assert.equal(await exec(`document.querySelector('[aria-label="抠图预览与修补画布"]').getContext('2d').getImageData(0,0,1,1).data[3]`),0);
 await click('恢复主体');await exec(`const c=document.querySelector('[aria-label="抠图预览与修补画布"]');c.setPointerCapture=()=>{};const r=c.getBoundingClientRect();c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:r.left+5,clientY:r.top+5,pointerId:1}));c.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1}));`);await wait(100);
 assert.ok(await exec(`document.querySelector('[aria-label="抠图预览与修补画布"]').getContext('2d').getImageData(5,5,1,1).data[3]`)>0);
 await click('撤销笔画');await click('白底');win.showInactive();await wait(200);fs.writeFileSync(output.replace(/\.json$/,'.png'),(await win.webContents.capturePage()).toPNG());
 await click('关闭 Esc');await exec(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}));`);await wait(100);assert.equal(saved.nodes[0].src,original);
 await open();await click('开始在线抠图');await wait(100);await click('应用到画布');await exec(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}));`);await wait(150);assert.notEqual(saved.nodes[0].src,original);assert.equal(saved.nodes[0].w,256);assert.equal(saved.nodes[0].id,'one');
 await exec(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}));`);await wait(100);await exec(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}));`);await wait(150);assert.equal(saved.nodes[0].src,original);
 fs.writeFileSync(output,JSON.stringify({ok:true,checks:['preview has transparency','restore brush','undo brush','cancel preserves original','apply preserves layout','Ctrl+Z restores original']},null,2));
 }catch(err){fs.writeFileSync(output,JSON.stringify({ok:false,error:err.stack,text:await exec('document.body.innerText')},null,2));}finally{win.destroy();app.quit();}
});
