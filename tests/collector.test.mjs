import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../羽弈浏览器扩展/', import.meta.url);
const png = new Uint8Array(32); png.set([137,80,78,71,13,10,26,10]);
const data = 'data:image/png;base64,' + Buffer.from(png).toString('base64');
function content(overrides = {}) {
  const messages = [], events = {};
  const canvas = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => data });
  const document = { addEventListener: (name, fn) => { events[name] = fn; },
    createElement: () => canvas(), elementFromPoint: () => null };
  const context = vm.createContext({ console, URL, Blob, Uint8Array, atob, innerWidth: 1000, innerHeight: 800,
    location: { href: 'https://www.pinterest.com/' }, document,
    window: { addEventListener() {}, setTimeout, innerWidth: 1000, innerHeight: 800, scrollBy() {} },
    setTimeout: (cb) => { queueMicrotask(cb); return 1; }, clearTimeout,
    chrome: { runtime: { sendMessage: (msg, cb) => { messages.push(msg); cb({ ok: true, dataUrl: data }); } } },
    createImageBitmap: async () => ({ width: 1000, height: 800, close() {} }), ...overrides });
  let source = fs.readFileSync(new URL('content.js', root), 'utf8');
  source = source.replace(/\}\)\(\);\s*$/, `globalThis.api = { collectSource, imageSource, screenshotProblem, captureShot, saveTo, upgradeImage,
    setHost: (x) => host = x, setPanel: (x) => panel = x, setPending: (x) => pending = x, getPending: () => pending,
    setPreview: (x) => previewEl = x, setSaved: (x) => lastSaved = x, setStatusEl: (x) => statusEl = x }; })();`);
  vm.runInContext(source, context);
  return { api: context.api, context, document, messages, events };
}
function image(rect = {}) {
  const r = { left: 10, top: 10, right: 210, bottom: 310, width: 200, height: 300, ...rect };
  return { tagName: 'IMG', currentSrc: 'https://i.pinimg.com/236x/ab/test.jpg', src: '', alt: 'Test image',
    complete: false, isConnected: true, contains: () => false, closest: () => null,
    getAttribute: () => '', getBoundingClientRect: () => r };
}
test('quick collect requests current display URL only, even when higher resolution candidates exist', async () => {
  const { api, messages } = content(); const src = api.imageSource(image());
  assert.match(src.urls[0], /\/originals\//);
  const got = await api.collectSource(src);
  assert.equal(got.mode, 'image'); assert.equal(messages.length, 1);
  assert.deepEqual(Array.from(messages[0].urls), [src.currentUrl]);
});
test('an overlay does not contaminate direct image collection', async () => {
  const { api, document, messages } = content(); document.elementFromPoint = () => ({ id: 'upload-dialog' });
  const got = await api.collectSource(api.imageSource(image()));
  assert.equal(got.dataUrl, data); assert.equal(messages.some(m => m.type === 'capture'), false);
});
test('loaded readable pixels avoid network and screenshot', async () => {
  const { api, messages } = content(); const img = image(); Object.assign(img, { complete: true, naturalWidth: 200, naturalHeight: 300 });
  assert.equal((await api.collectSource(api.imageSource(img))).dataUrl, data); assert.equal(messages.length, 0);
});
test('failed direct download with obstructed target refuses screenshot and restores collector UI', async () => {
  const { api, document, context, messages } = content();
  context.chrome.runtime.sendMessage = (msg, cb) => { messages.push(msg); cb({ ok: false, error: '403' }); };
  document.elementFromPoint = () => ({ id: 'upload-dialog' });
  const host = { style: { visibility: 'visible' } }; api.setHost(host);
  const got = await api.collectSource(api.imageSource(image()));
  assert.match(got.error, /遮挡/); assert.equal(messages.some(m => m.type === 'capture'), false);
  assert.equal(host.style.visibility, 'visible');
});
test('fallback screenshot works only for fully visible unobstructed target', async () => {
  const { api, document, messages } = content(); const img = image(); document.elementFromPoint = () => img;
  assert.equal((await api.captureShot(img)).mode, 'screenshot'); assert.equal(messages[0].type, 'capture');
  assert.match(api.screenshotProblem(image({ bottom: 900 })), /完整显示/);
  assert.match(api.screenshotProblem(null), /离开页面/);
});
test('target motion during capture is rejected', async () => {
  const { api, document, context } = content(); const img = image(); document.elementFromPoint = () => img;
  context.chrome.runtime.sendMessage = (msg, cb) => { img.getBoundingClientRect = () => ({ left: 10, top: 30, right: 210, bottom: 330, width: 200, height: 300 }); cb({ ok: true, dataUrl: data }); };
  assert.match((await api.captureShot(img)).error, /移动/);
});
test('switching pending image during a save cannot save another image or clear its preview', async () => {
  const { api, messages } = content(); let resolve;
  const first = { name: 'first', promise: new Promise(r => resolve = r) };
  const second = { name: 'second', promise: Promise.resolve({ dataUrl: 'other' }) };
  api.setPending(first); const saving = api.saveTo({ boardPath: 'one.YUYI' }); api.setPending(second);
  resolve({ dataUrl: data }); await saving;
  assert.equal(messages[0].name, 'first'); assert.equal(messages[0].dataUrl, data); assert.equal(api.getPending(), second);
});
function background(fetchImpl, options = {}) {
  const messages = [], timeouts = []; let listener;
  const context = vm.createContext({ URL, console, Uint8Array, AbortController, FormData, Blob, btoa, atob, createImageBitmap: async () => ({width: 800, height: 1200, close() {}}),
    setTimeout: (cb, ms) => { timeouts.push(ms); return setTimeout(cb, options.fastTimeout ? 10 : ms); }, clearTimeout,
    fetch: fetchImpl, chrome: { storage: { local: { get: async () => ({}) } },
      tabs: { query: async () => [{ id: 2 }], captureVisibleTab: async () => { messages.push('capture'); return data; } },
      runtime: { onMessage: { addListener: (fn) => listener = fn } } } });
  vm.runInContext(fs.readFileSync(new URL('background.js', root), 'utf8'), context);
  return { context, messages, timeouts, send: (msg, sender = { tab: { id: 1, windowId: 1 } }) => new Promise(resolve => listener(msg, sender, resolve)) };
}
test('quick fetch uses a single bounded budget and aborts stalled requests', async () => {
  const bg = background((url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), { fastTimeout: true });
  const r = await bg.send({ type: 'grab', urls: ['https://example.com/a.png'] });
  assert.equal(r.ok, false); assert.ok(bg.timeouts[0] <= 2500);
});
test('HTML response is rejected instead of saving a broken image', async () => {
  const bg = background(async () => new Response('<html>not an image</html>'));
  assert.equal((await bg.send({ type: 'grab', urls: ['https://example.com/a.png'] })).notImage, true);
});
test('oversize response is rejected', async () => {
  const bg = background(async () => new Response(png, { headers: { 'content-length': String(41 * 1024 * 1024) } }));
  assert.match((await bg.send({ type: 'grab', urls: ['https://example.com/a.png'] })).error, /40MB/);
});
test('background refuses to screenshot a different active tab', async () => {
  const bg = background(async () => {});
  assert.equal((await bg.send({ type: 'capture' })).ok, false); assert.equal(bg.messages.length, 0);
});

test('HD skips candidates that are not larger and continues to the next image', async () => {
  const bg = background(async () => new Response(png)); let count = 0;
  bg.context.createImageBitmap = async () => { const large = ++count > 1; return { width: large ? 800 : 100, height: large ? 1200 : 150, close() {} }; };
  const result = await bg.send({ type: 'grab', quality: 'hd', minimum: { width: 200, height: 300 }, urls: ['https://example.com/small.png', 'https://example.com/large.png'] });
  assert.equal(result.ok, true); assert.equal(count, 2);
});
test('HD failure leaves the saved image untouched', async () => {
  const { api, context, messages } = content();
  const promise = Promise.resolve({ dataUrl: data });
  api.setSaved({ name: 'saved', promise, source: { urls: ['https://example.com/hd.png'] }, saved: { nodeId: 'node', target: { path: 'board.YUYI' } } });
  context.chrome.runtime.sendMessage = (msg, cb) => { messages.push(msg); cb({ ok: false, error: '403' }); };
  await api.upgradeImage(); assert.equal(messages.filter(m => m.type === 'save').length, 0);
});
test('HD success targets the exact node in the already saved board', async () => {
  const { api, context, messages } = content(); let decode = 0;
  context.createImageBitmap = async () => { const large = ++decode === 3; return { width: large ? 800 : 200, height: large ? 1200 : 300, close() {} }; };
  const fields = {}; api.setPreview({ querySelector: s => fields[s] ||= {} });
  api.setSaved({ name: 'saved', promise: Promise.resolve({ dataUrl: data }), source: { urls: ['https://example.com/hd.png'] }, saved: { nodeId: 'node', target: { path: 'board.YUYI' } } });
  await api.upgradeImage(); const saved = messages.find(m => m.type === 'save');
  assert.equal(saved.replaceNodeId, 'node'); assert.equal(saved.boardPath, 'board.YUYI'); assert.equal(saved.dataUrl, data);
});

function autoCloseFixture() {
  const timers = [];
  const f = content({ window: { addEventListener() {}, setTimeout: (cb, ms) => {timers.push({cb,ms});return timers.length;}, scrollBy() {} } });
  const fields = {}; const panel = { hidden: false, classList: {add() {}, remove() {}}, querySelector: key => fields[key] ||= {} };
  f.api.setHost({style:{}}); f.api.setPanel(panel); f.api.setPreview({querySelector:key=>fields[key] ||= {}});
  f.context.chrome.runtime.sendMessage = (msg, cb) => cb({ok:true,target:{path:'test.YUYI',name:'Test'},nodeId:'node'});
  return {...f, timers, panel};
}
test('successful save shows confirmation then closes automatically after 900ms', async () => {
  const f = autoCloseFixture();f.api.setPending({name:'Image',source:{},promise:Promise.resolve({dataUrl:data})});
  await f.api.saveTo({boardPath:'test.YUYI'});
  assert.equal(f.panel.hidden,false);assert.equal(f.timers.length,1);assert.equal(f.timers[0].ms,900);
  f.timers[0].cb();assert.equal(f.panel.hidden,true);assert.equal(f.api.getPending(),null);
});
test('failed save stays open and retains the image for retry', async () => {
  const f=autoCloseFixture();const item={name:'Image',promise:Promise.resolve({dataUrl:data})};f.api.setPending(item);
  f.context.chrome.runtime.sendMessage=(msg,cb)=>cb({ok:false,error:'save failed'});
  await f.api.saveTo({boardPath:'test.YUYI'});assert.equal(f.panel.hidden,false);assert.equal(f.timers.length,0);assert.equal(f.api.getPending(),item);
});
test('previous save auto-close cannot hide a newly selected image', async () => {
  const f=autoCloseFixture();f.api.setPending({name:'First',promise:Promise.resolve({dataUrl:data})});
  await f.api.saveTo({boardPath:'test.YUYI'});const second={name:'Second'};f.api.setPending(second);
  f.timers[0].cb();assert.equal(f.panel.hidden,false);assert.equal(f.api.getPending(),second);
});
