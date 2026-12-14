/**
 * 浏览器扩展通道：一个只监听本机回环地址的小 HTTP 服务。
 *
 * 为什么需要它：浏览器里的图片没法直接写进 .YUYI 文件，扩展只能通过
 * 一个「本地服务」把图片交给羽弈。为了别的东西也能安全地用，这个服务
 *  - 只监听 127.0.0.1（外网、局域网都连不上）
 *  - 所有写入请求都要带配对码（在羽弈菜单「浏览器扩展配对…」里看）
 *  - 只接受图片，且有大小上限
 *
 * 接口：
 *   GET  /ping                                  探活（不需要配对码）
 *   GET  /boards                                最近看板列表
 *   POST /image  { boardPath | newBoardName, dataUrl | url, name }   存图
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import { app, BrowserWindow, nativeImage } from 'electron';

export interface LinkRecentItem {
  path: string;
  name: string;
  imageCount: number;
  mtime: number;
  thumb: string | null;
}

/** 主进程提供给这个服务的能力（避免循环 import） */
export interface LinkHost {
  getWindow: () => BrowserWindow | null;
  recentBoards: () => LinkRecentItem[];
  addRecent: (filePath: string, content: string) => void;
  /** 目标看板正开在羽弈里时，交给渲染层在这块画布上追加（返回 false 表示不是当前打开的看板） */
  tryRenderer: (boardPath: string, dataUrl: string, name: string, nodeId: string, replace: boolean) => Promise<boolean>;
  version: string;
}

interface LinkConfig {
  port: number;
  token: string;
}

const PORT_START = 43110;
const PORT_TRIES = 20;
const MAX_BODY = 80 * 1024 * 1024;

let config: LinkConfig | null = null;
let server: http.Server | null = null;
let host: LinkHost | null = null;
let imageQueue: Promise<void> = Promise.resolve();

function configFile(): string {
  return path.join(app.getPath('userData'), 'link-server.json');
}

function loadConfig(): LinkConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile(), 'utf-8')) as Partial<LinkConfig>;
    if (typeof raw.port === 'number' && typeof raw.token === 'string' && raw.token.length >= 6) {
      return { port: raw.port, token: raw.token };
    }
  } catch {
    /* 第一次运行或文件损坏：重建 */
  }
  const fresh: LinkConfig = {
    port: PORT_START,
    token: crypto.randomBytes(4).toString('hex').toUpperCase(),
  };
  try {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(fresh), 'utf-8');
  } catch {
    /* 忽略 */
  }
  return fresh;
}

export function getLinkInfo(): { port: number; token: string; boardsDir: string } {
  const c = config ?? loadConfig();
  return { port: c.port, token: c.token, boardsDir: boardsDir() };
}

/** 插件新建的画布统一放这里，好找也好备份 */
export function boardsDir(): string {
  return path.join(app.getPath('documents'), '羽弈画布');
}

// ---------- 图片写入 ----------

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/** 估算一块看板的内容外接框（只用于决定新图的落点） */
function contentBox(nodes: Record<string, unknown>[]): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let any = false;
  for (const n of nodes) {
    const x = Number(n.x);
    const y = Number(n.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    any = true;
    let w = Number(n.w);
    let h = Number(n.h);
    if (!Number.isFinite(w) || !Number.isFinite(h)) {
      // 文字节点没有宽高：按字号估一个
      const fs2 = Number(n.fontSize) || 20;
      const text = typeof n.text === 'string' ? n.text : '';
      const lines = text.split('\n');
      const maxLen = Math.max(1, ...lines.map((l) => l.length));
      w = maxLen * fs2 * 0.6 + 24;
      h = lines.length * fs2 * 1.4 + 16;
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }
  if (!any) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** 由 data URL 造一个图片节点：尺寸按看板里默认的 800 上限缩好，落在内容右侧 */
function makeImageNode(
  dataUrl: string,
  name: string,
  nodes: Record<string, unknown>[],
  nodeId = uid(),
): Record<string, unknown> {
  let naturalW = 800;
  let naturalH = 600;
  try {
    const size = nativeImage.createFromDataURL(dataUrl).getSize();
    if (size.width > 0 && size.height > 0) {
      naturalW = size.width;
      naturalH = size.height;
    }
  } catch {
    /* 解码失败就用默认尺寸，至少图不会丢 */
  }
  const maxSide = 800;
  const k = Math.min(1, maxSide / Math.max(naturalW, naturalH));
  const w = Math.max(1, Math.round(naturalW * k));
  const h = Math.max(1, Math.round(naturalH * k));
  const box = contentBox(nodes);
  const gap = 24;
  return {
    id: nodeId,
    type: 'image',
    src: dataUrl,
    name: name || '网页图片',
    naturalW,
    naturalH,
    x: box ? Math.round(box.x + box.w + gap) : 0,
    y: box ? Math.round(box.y) : 0,
    w,
    h,
    rotation: 0,
    flipH: false,
    flipV: false,
    grayscale: false,
    locked: false,
    crop: null,
    opacity: 1,
  };
}

function sanitizeName(raw: string): string {
  const n = raw.trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return n || '未命名看板';
}

/** 存进一个已经存在的 .YUYI 文件（改文件本身，不需要打开它） */
function appendToBoardFile(filePath: string, dataUrl: string, name: string, nodeId: string, replace: boolean): void {
  const content = fs.readFileSync(filePath, 'utf-8');
  const doc = JSON.parse(content) as Record<string, unknown> & { nodes?: unknown };
  const nodes = Array.isArray(doc.nodes) ? (doc.nodes as Record<string, unknown>[]) : [];
  if (replace) {
    const index = nodes.findIndex((n) => n.id === nodeId && n.type === 'image');
    if (index < 0) throw new Error('原图片已删除，无法替换高清');
    const old = nodes[index];
    const size = nativeImage.createFromDataURL(dataUrl).getSize();
    if (!size.width || !size.height) throw new Error('无法解码高清图片');
    const oldW = Number(old.naturalW), oldH = Number(old.naturalH);
    if (!(size.width > oldW && size.height > oldH) || Math.abs(size.width / size.height / (oldW / oldH) - 1) >= 0.02) {
      throw new Error('高清图片尺寸或比例不符合，保留原图');
    }
    nodes[index] = { ...old, src: dataUrl, naturalW: size.width, naturalH: size.height };
  } else {
    nodes.push(makeImageNode(dataUrl, name, nodes, nodeId));
  }
  doc.nodes = nodes;
  const plain = JSON.stringify(doc, null, 2);
  fs.writeFileSync(filePath, plain, 'utf-8');
  host?.addRecent(filePath, plain);
}

/** 新建一块只含这张图的看板 */
function createBoardWithImage(rawName: string, dataUrl: string, name: string, nodeId: string): { path: string; name: string } {
  const dir = boardsDir();
  fs.mkdirSync(dir, { recursive: true });
  const base = sanitizeName(rawName);
  let filePath = path.join(dir, `${base}.YUYI`);
  let i = 2;
  while (fs.existsSync(filePath)) {
    filePath = path.join(dir, `${base} (${i}).YUYI`);
    i += 1;
  }
  const doc = {
    app: 'pureref-clone',
    version: 1,
    name: path.basename(filePath).replace(/\.YUYI$/i, ''),
    viewport: { x: 0, y: 0, scale: 1 },
    nodes: [makeImageNode(dataUrl, name, [], nodeId)],
  };
  const plain = JSON.stringify(doc, null, 2);
  fs.writeFileSync(filePath, plain, 'utf-8');
  host?.addRecent(filePath, plain);
  return { path: filePath, name: doc.name };
}

/** 扩展没拿到图片字节时，退回「给个 URL 让羽弈自己下」 */
function downloadUrl(url: string, referer = ''): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Sec-Fetch-Dest': 'image',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'cross-site',
    };
    // 带上来源页：不少图床/搜索站只认带了 Referer 的请求
    if (referer && /^https?:\/\//i.test(referer)) headers.Referer = referer;
    const req = client.get(
      url,
      { headers, timeout: 20000 },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          const loc = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          res.resume();
          downloadUrl(loc, referer).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

/** 按字节头认图片格式；认不出来说明下回来的不是图（通常是网页），不能当图存 */
function sniffImageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  // avif / heic
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (/^(avi|hei|mif)/.test(brand)) return 'image/avif';
  }
  // svg 是文本
  const head = buf.toString('utf-8', 0, Math.min(buf.length, 128)).trim();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return null;
}

async function toDataUrl(payload: { dataUrl?: unknown; url?: unknown; referer?: unknown }): Promise<string> {
  if (typeof payload.dataUrl === 'string' && payload.dataUrl.startsWith('data:image/')) {
    // 扩展那边已经校验过；这里再抽查字节头，避免别的调用方塞进来网页数据变成黑框
    if (!payload.dataUrl.startsWith('data:image/svg')) {
      const comma = payload.dataUrl.indexOf(',');
      const head = Buffer.from(payload.dataUrl.slice(comma + 1, comma + 48), 'base64');
      if (!sniffImageMime(head)) throw new Error('拿到的不是图片数据');
    }
    return payload.dataUrl;
  }
  if (typeof payload.url === 'string' && /^https?:\/\//i.test(payload.url)) {
    const referer = typeof payload.referer === 'string' ? payload.referer : '';
    const buf = await downloadUrl(payload.url, referer);
    if (buf.length === 0) throw new Error('下载到的内容为空');
    const mime = sniffImageMime(buf);
    if (!mime) throw new Error('这个地址返回的不是图片（可能是网页地址）');
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
  throw new Error('没有拿到图片数据');
}

// ---------- HTTP 服务 ----------

function cors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Yuyi-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function send(res: http.ServerResponse, code: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('图片太大（超过 80MB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, body: Promise<string> | null = null): Promise<void> {
  cors(res);
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = `${req.method} ${url.pathname}`;

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (route === 'GET /ping') {
    send(res, 200, { ok: true, app: 'yuyi', version: host?.version ?? '' });
    return;
  }

  const token = String(req.headers['x-yuyi-token'] ?? '');
  if (!config || token !== config.token) {
    send(res, 401, { ok: false, error: '配对码不对，请在羽弈「浏览器扩展配对…」里重新复制' });
    return;
  }

  if (route === 'GET /boards') {
    const boards = (host?.recentBoards() ?? []).map((b) => ({
      path: b.path,
      name: b.name,
      imageCount: b.imageCount,
      mtime: b.mtime,
      thumb: b.thumb,
    }));
    send(res, 200, { ok: true, boards, boardsDir: boardsDir() });
    return;
  }

  if (route === 'POST /image') {
    try {
      const payload = JSON.parse(await (body ?? readBody(req))) as {
        boardPath?: unknown;
        newBoardName?: unknown;
        name?: unknown;
        dataUrl?: unknown;
        url?: unknown;
        referer?: unknown;
        replaceNodeId?: unknown;
      };
      const replace = typeof payload.replaceNodeId === 'string' && payload.replaceNodeId.length > 0;
      const nodeId = replace ? String(payload.replaceNodeId) : uid();
      if (replace && typeof payload.newBoardName === 'string') throw new Error('高清替换需要已有画布');
      const dataUrl = await toDataUrl(payload);
      const imgName = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : '网页图片';

      // 1) 新建画布
      if (typeof payload.newBoardName === 'string') {
        const created = createBoardWithImage(payload.newBoardName, dataUrl, imgName, nodeId);
        send(res, 200, { ok: true, target: created, created: true, nodeId });
        return;
      }

      // 2) 存进已有看板
      const boardPath = typeof payload.boardPath === 'string' ? payload.boardPath : '';
      if (!boardPath || !/\.(yuyi|pureref\.json)$/i.test(boardPath)) {
        send(res, 400, { ok: false, error: '没有指定目标看板' });
        return;
      }
      if (!fs.existsSync(boardPath)) {
        send(res, 404, { ok: false, error: '目标看板文件不存在了，刷新一下列表' });
        return;
      }

      // 正开在羽弈里的看板：交给渲染层进内存并保存，避免之后的保存把这张图覆盖掉
      const handled = await (host?.tryRenderer(boardPath, dataUrl, imgName, nodeId, replace) ?? Promise.resolve(false));
      if (!handled) appendToBoardFile(boardPath, dataUrl, imgName, nodeId, replace);
      send(res, 200, {
        ok: true,
        target: { path: boardPath, name: path.basename(boardPath).replace(/\.(YUYI|yuyi|pureref\.json)$/i, '') },
        created: false,
        nodeId,
        replaced: replace,
      });
    } catch (e) {
      send(res, 500, { ok: false, error: (e as Error).message || '保存失败' });
    }
    return;
  }

  send(res, 404, { ok: false, error: '未知接口' });
}

/** 端口被占用时顺延，直到找到一个能监听的 */
function listen(port: number, triesLeft: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => {
      // 开始接收 body，再排写入队列，避免等候时丢失 HTTP data 事件。
      const body = req.method === 'POST' && req.url?.split('?')[0] === '/image' ? readBody(req) : null;
      if (body) void body.catch(() => {});
      const run = () => handle(req, res, body).catch(() => {
        try {
          send(res, 500, { ok: false, error: '内部错误' });
        } catch {
          /* 响应已经发出去过 */
        }
      });
      if (body) imageQueue = imageQueue.then(run, run);
      else void run();
    });
    s.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && triesLeft > 0) {
        s.close();
        listen(port + 1, triesLeft - 1).then(resolve, reject);
        return;
      }
      reject(err);
    });
    s.listen(port, '127.0.0.1', () => {
      server = s;
      resolve(port);
    });
  });
}

export async function startLinkServer(h: LinkHost): Promise<{ port: number; token: string }> {
  host = h;
  config = loadConfig();
  try {
    const port = await listen(config.port, PORT_TRIES);
    if (port !== config.port) {
      config.port = port;
      try {
        fs.writeFileSync(configFile(), JSON.stringify(config), 'utf-8');
      } catch {
        /* 忽略 */
      }
    }
    return { port: config.port, token: config.token };
  } catch (e) {
    // 起不来不影响主程序使用，只是扩展连不上
    console.error('[link] 本地服务启动失败', e);
    return { port: 0, token: config.token };
  }
}

export function stopLinkServer(): void {
  server?.close();
  server = null;
}
