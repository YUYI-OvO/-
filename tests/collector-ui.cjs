// Run with Electron: electron tests/collector-ui.cjs <output.json> <isolated-profile>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const output = process.argv[2];
app.setPath('userData', process.argv[3]);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 900,
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.showInactive();
  const errors = [];
  win.webContents.on('console-message', (event, level, message) => { if (level >= 2) errors.push(message); });
  const execute = (code) => win.webContents.executeJavaScript('(async () => { return eval(' + JSON.stringify(code) + '); })()');
  try {
    await win.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><html><body style="margin:0"><img id="target" style="width:200px;height:300px;margin:20px"><div id="dialog" style="display:none;position:fixed;left:100px;top:0;width:600px;height:600px;background:white;z-index:9999">Upload image</div></body></html>'));
    await execute(`
      window.testSaves = [];
      window.chrome = { runtime: { sendMessage: (msg, cb) => {
        if (msg.type === 'boards') cb({ok:true, boards:[{path:'test.YUYI',name:'文化与城市 · 视觉参考',imageCount:18,mtime:Date.now()}, {path:'other.YUYI',name:'角色与雕塑',imageCount:32,mtime:Date.now()-3600000}]});
        else if (msg.type === 'save') {testSaves.push(msg); cb({ok:true, target:{path:'test.YUYI',name:'Test board'},nodeId:'test-node'});}
        else cb({ok:false,error:'download blocked for test'});
      } } };
      document.getElementById('target').src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="royalblue"/><text x="20" y="200" fill="white" font-size="40">Target image</text></svg>');
      new Promise(resolve => {const img=document.getElementById('target');if(img.complete)resolve();else img.onload=resolve;});
    `);
    await execute(fs.readFileSync(path.join(__dirname,'../羽弈浏览器扩展/content.js'),'utf8'));
    const hover = await execute(`
      document.getElementById('target').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
      document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.hover-save').hidden;
    `);
    assert.equal(hover, false, 'hover button should be visible');
    await execute(`
      document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.hover-save').click();
      new Promise(resolve=>setTimeout(resolve,80));
    `);
    const preview = await execute(`
      const root=document.getElementById('__yuyi_collector_host__').shadowRoot;
      ({panel:root.querySelector('.panel').hidden,ready:root.querySelector('.psub').textContent,rows:root.querySelectorAll('.row').length});
    `);
    assert.equal(preview.panel,false); assert.match(preview.ready,/完整图片/); assert.equal(preview.rows,3);
    await execute(`
      const r=document.getElementById('__yuyi_collector_host__').shadowRoot;
      const input=r.querySelector('.searchbox input');input.value='角色';input.dispatchEvent(new Event('input'));
    `);
    const filtered=await execute(`Array.from(document.getElementById('__yuyi_collector_host__').shadowRoot.querySelectorAll('[data-path]')).filter(r=>!r.hidden).length`);
    assert.equal(filtered,1);
    await execute(`const input=document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.searchbox input');input.value='';input.dispatchEvent(new Event('input'));`);
    await new Promise(resolve=>setTimeout(resolve,200));
    fs.writeFileSync(output.replace(/\.json$/, '-panel.png'),(await win.webContents.capturePage()).toPNG());
    await execute(`
      document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('[data-path]').click();
      new Promise(resolve=>setTimeout(resolve,80));
    `);
    const saved = await execute(`({count:testSaves.length,data:testSaves[0]?.dataUrl, status:document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.status').textContent})`);
    assert.equal(saved.count,1); assert.match(saved.data,/^data:image\/png;base64,/); assert.match(saved.status,/已存入/);
    await new Promise(resolve=>setTimeout(resolve,1100));
    const autoHidden=await execute(`document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.panel').hidden`);
    assert.equal(autoHidden,true,'save success should auto-close the panel');
    // Drag starts on the image, then the site opens an upload dialog before drop.
    await execute(`
      document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.x').click();
      const img=document.getElementById('target');
      img.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:new DataTransfer(),clientX:30,clientY:30}));
      document.getElementById('dialog').style.display='block';
      const pill=document.getElementById('__yuyi_collector_host__').shadowRoot.querySelector('.pill');
      pill.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:new DataTransfer()}));
      new Promise(resolve=>setTimeout(resolve,80));
    `);
    const blocked = await execute(`
      const r=document.getElementById('__yuyi_collector_host__').shadowRoot;
      ({ready:r.querySelector('.psub').textContent, preview:r.querySelector('.pending img').src});
    `);
    assert.match(blocked.ready,/完整图片/); assert.equal(blocked.preview,saved.data);
    const bitmap = await win.webContents.capturePage();
    fs.writeFileSync(output.replace(/\.json$/,'.png'),bitmap.toPNG());
    // Settings page visual check uses the same HTML/CSS without executing extension APIs.
    let settings = fs.readFileSync(path.join(__dirname, '../羽弈浏览器扩展/options.html'), 'utf8');
    const logo = fs.readFileSync(path.join(__dirname, '../羽弈浏览器扩展/icons/icon128.png')).toString('base64');
    settings = settings.replace('<script src="options.js"></script>', '').replace('src="icons/icon128.png"', 'src="data:image/png;base64,' + logo + '"');
    await win.loadURL('data:text/html,' + encodeURIComponent(settings));
    win.showInactive();
    await new Promise(resolve=>setTimeout(resolve,350));
    fs.writeFileSync(output.replace(/\.json$/, '-settings.png'), (await win.webContents.capturePage()).toPNG());
    fs.writeFileSync(output,JSON.stringify({ok:true,checks:['hover button','board picker','board search','full image save','auto-close after successful save','drag with upload dialog preserves exact image pixels'],preview, saved:{count:saved.count,status:saved.status}},null,2));
  } catch(error) {fs.writeFileSync(output,JSON.stringify({ok:false,error:error.stack,errors},null,2)); process.exitCode=1;}
  finally {win.destroy();app.quit();}
});
