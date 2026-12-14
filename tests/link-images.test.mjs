import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
const require = createRequire(import.meta.url);
const ts = require('typescript');
function png(w, h) {
  const b = Buffer.alloc(32); b.set([137,80,78,71,13,10,26,10]); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return `data:image/png;base64,${b.toString('base64')}`;
}
async function fixture(t, tryRenderer = async () => false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyi-link-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let handler;
  const http = { createServer: (fn) => { handler = fn; return { once() {}, listen(port, addr, cb) { cb(); }, close() {} }; } };
  const electron = { app: { getPath: () => dir }, nativeImage: { createFromDataURL: (url) => {
    const b = Buffer.from(url.split(',')[1], 'base64'); return { getSize: () => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) }) };
  } } };
  const exports = {};
  vm.runInNewContext(fs.readFileSync(new URL('../dist-electron/linkServer.js', import.meta.url), 'utf8'), {
    exports, require: (name) => name === 'electron' ? electron : name === 'node:http' ? http : require(name), Buffer, URL, console,
  });
  const info = await exports.startLinkServer({ version: '1.1.8', recentBoards: () => [], addRecent() {}, getWindow: () => null, tryRenderer });
  function send(payload) {
    return new Promise(resolve => {
      const req = new EventEmitter(); Object.assign(req, { method: 'POST', url: '/image', headers: { 'x-yuyi-token': info.token } });
      const res = { setHeader() {}, writeHead(code) { this.code = code; }, end(text) { resolve({ status: this.code, ...JSON.parse(text) }); } };
      handler(req, res); req.emit('data', Buffer.from(JSON.stringify(payload))); req.emit('end');
    });
  }
  return { dir, send };
}
test('new and existing boards return stable node IDs, HD changes pixels only', async t => {
  const { send } = await fixture(t);
  const created = await send({ newBoardName: 'Test', dataUrl: png(200, 300) });
  assert.equal(created.status, 200); assert.ok(created.nodeId);
  const file = created.target.path;
  const doc = JSON.parse(fs.readFileSync(file)); const old = doc.nodes[0];
  Object.assign(old, { x: 127, y: -38, w: 400, h: 600, rotation: 37, crop: { x: .1, y: .1, w: .8, h: .8 }, starred: true, flipH: true, opacity: .6 });
  fs.writeFileSync(file, JSON.stringify(doc));
  const r = await send({ boardPath: file, replaceNodeId: created.nodeId, dataUrl: png(800, 1200) });
  assert.equal(r.status, 200); assert.equal(r.nodeId, created.nodeId);
  const after = JSON.parse(fs.readFileSync(file)); assert.equal(after.nodes.length, 1);
  const { src, naturalW, naturalH, ...geometry } = after.nodes[0];
  const { src: _, naturalW: _w, naturalH: _h, ...oldGeometry } = old;
  assert.deepEqual(geometry, oldGeometry); assert.equal(naturalW, 800); assert.equal(naturalH, 1200);
  const added = await send({ boardPath: file, dataUrl: png(100, 100) });
  assert.equal(added.status, 200); assert.notEqual(added.nodeId, created.nodeId);
  assert.equal(JSON.parse(fs.readFileSync(file)).nodes.length, 2);
});
test('HD smaller image, wrong ratio or deleted target leaves file untouched', async t => {
  const { send } = await fixture(t); const created = await send({ newBoardName: 'Test', dataUrl: png(200, 300) });
  const file = created.target.path, original = fs.readFileSync(file, 'utf8');
  for (const [id, data] of [[created.nodeId, png(100, 150)], [created.nodeId, png(900, 900)], ['deleted-node', png(800, 1200)]]) {
    const r = await send({ boardPath: file, replaceNodeId: id, dataUrl: data });
    assert.equal(r.ok, false); assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
});
test('active board renderer error never falls back to modifying its on-disk snapshot', async t => {
  const { dir, send } = await fixture(t, async () => { throw new Error('render save failure'); });
  const file = path.join(dir, 'open.YUYI'), original = JSON.stringify({ nodes: [] }); fs.writeFileSync(file, original);
  const r = await send({ boardPath: file, dataUrl: png(100, 100) });
  assert.equal(r.ok, false); assert.match(r.error, /render save failure/); assert.equal(fs.readFileSync(file, 'utf8'), original);
});
test('parallel incoming saves are serialized without losing nodes', async t => {
  let active = 0, max = 0;
  const { dir, send } = await fixture(t, async () => { active++; max = Math.max(max, active); await new Promise(r => setTimeout(r, 10)); active--; return false; });
  const file = path.join(dir, 'many.YUYI'); fs.writeFileSync(file, JSON.stringify({ nodes: [] }));
  const result = await Promise.all(Array.from({ length: 5 }, () => send({ boardPath: file, dataUrl: png(100, 100) })));
  assert.ok(result.every(r => r.ok)); assert.equal(max, 1); assert.equal(JSON.parse(fs.readFileSync(file)).nodes.length, 5);
});
// Exercise the actual renderer callback with a delayed decode and a controlled React state mirror.
function renderer(initial, decode = async () => ({ dataUrl: png(800, 1200), naturalW: 800, naturalH: 1200 })) {
  const source = fs.readFileSync(new URL('../src/store.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('    const off = window.pureRefAPI.onLinkImage(async (msg) => {');
  const end = source.indexOf('    return off;', start);
  const callback = source.slice(start, end) + '\nglobalThis.handler = handler;';
  const saved = [], replies = [], commits = [];
  const context = vm.createContext({ handler: null, stateRef: { current: initial }, containerSizeRef: { current: { w: 1280, h: 800 } },
    loadImageInfo: decode, normPath: p => (p || '').replaceAll('\\', '/').toLowerCase(),
    isImageNode: n => n.type === 'image', commitNodes: next => commits.push(next), serializeBoard: JSON.stringify,
    setDirty() {}, showToast() {},
    window: { pureRefAPI: { onLinkImage: fn => { context.handler = fn; }, saveBoard: async (path, data) => saved.push({ path, doc: JSON.parse(data) }),
      replyLinkImage: (...args) => replies.push(args) } } });
  vm.runInContext(ts.transpile(callback, { target: ts.ScriptTarget.ES2022 }), context);
  return { context, saved, replies, commits, handle: msg => context.handler(msg) };
}
test('open board writes the new node in the same request, not the prior React frame', async () => {
  const f = renderer({ filePath: 'open.YUYI', nodes: [], viewport: { x: 0, y: 0, scale: 1 }, boardName: 'Open' });
  await f.handle({ id: 'req', boardPath: 'open.YUYI', name: 'Image', nodeId: 'stable', dataUrl: png(800, 1200), replace: false });
  assert.equal(f.saved[0].doc.nodes[0].id, 'stable'); assert.equal(f.replies[0][1], true);
});
test('open board HD preserves node identity, layout, crop and transforms', async () => {
  const old = { id: 'stable', type: 'image', src: png(200, 300), naturalW: 200, naturalH: 300,
    x: 12, y: 34, w: 60, h: 90, rotation: 15, crop: { x: .1, y: .1, w: .8, h: .8 }, starred: true };
  const f = renderer({ filePath: 'open.YUYI', nodes: [old], viewport: { x: 0, y: 0, scale: 1 }, boardName: 'Open' });
  await f.handle({ id: 'req', boardPath: 'open.YUYI', name: 'HD', nodeId: 'stable', replace: true });
  const node = f.saved[0].doc.nodes[0];
  assert.deepEqual(node, { ...old, src: png(800, 1200), naturalW: 800, naturalH: 1200 }); assert.equal(f.saved[0].doc.nodes.length, 1);
});
test('switching boards while decoding never writes image into the new active board', async () => {
  let done; const f = renderer({ filePath: 'open.YUYI', nodes: [], viewport: { x: 0, y: 0, scale: 1 }, boardName: 'Open' }, () => new Promise(r => done = r));
  const op = f.handle({ id: 'req', boardPath: 'open.YUYI', nodeId: 'stable', replace: false });
  f.context.stateRef.current.filePath = 'other.YUYI'; done({ dataUrl: png(100, 100), naturalW: 100, naturalH: 100 }); await op;
  assert.equal(f.saved.length, 0); assert.equal(f.commits.length, 0); assert.equal(f.replies[0][1], false); assert.match(f.replies[0][2], /切换/);
});
