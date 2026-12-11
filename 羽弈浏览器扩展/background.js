/**
 * 羽弈扩展的后台：所有跟羽弈本机服务（127.0.0.1）的通信都放在这里，
 * 因为扩展的后台有 host_permissions，不受网页的 CORS 限制，
 * 能直接把图片字节取下来（登录态图库、防盗链站点都能拿）。
 */

const DEFAULT_SERVER = 'http://127.0.0.1:43110';

async function readConfig() {
  const c = await chrome.storage.local.get(['server', 'token']);
  return {
    server: (c.server || DEFAULT_SERVER).replace(/\/+$/, ''),
    token: c.token || '',
  };
}

function normalizeServer(raw) {
  let s = (raw || '').trim();
  if (!s) return DEFAULT_SERVER;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s.replace(/\/+$/, '');
}

async function call(pathname, init) {
  const { server, token } = await readConfig();
  const headers = Object.assign({}, (init && init.headers) || {}, { 'X-Yuyi-Token': token });
  let res;
  try {
    res = await fetch(`${server}${pathname}`, Object.assign({}, init, { headers }));
  } catch (e) {
    return { ok: false, error: '羽弈未启动（或服务地址填错了）', offline: true };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    return { ok: false, error: `羽弈返回了看不懂的内容（HTTP ${res.status}）` };
  }
  if (!res.ok || !data || data.ok === false) {
    return {
      ok: false,
      status: res.status,
      error: (data && data.error) || `请求失败（HTTP ${res.status}）`,
      authFailed: res.status === 401,
    };
  }
  return Object.assign({ ok: true }, data);
}

function bytesToDataUrl(buf, mime) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return `data:${mime || 'image/png'};base64,${btoa(binary)}`;
}

/**
 * 依次试候选地址，返回第一个「确实是图片」的。
 * 只试一个地址会出现「有的图能存、有的存不了」：搜索结果页给的第一个地址
 * 常常是图片所在的网页而不是图片本身。
 */
async function grabFirstImage(urls, referer) {
  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean).slice(0, 6);
  if (list.length === 0) return { ok: false, error: '没拿到图片地址' };
  let lastError = '';
  let sawPage = false;
  for (const u of list) {
    const r = await grabImage(u, referer);
    if (r.ok && r.dataUrl) return r;
    if (r.notImage) sawPage = true;
    lastError = r.error || lastError;
  }
  if (sawPage) return { ok: false, notImage: true, error: '这个地址返回的不是图片（可能是网页地址）' };
  return { ok: false, error: lastError || '取图失败' };
}

/** 看字节头，确认拿到的确实是图片（网页 HTML 绝不能当图片存进去） */
function sniffImageMime(buf) {
  const b = new Uint8Array(buf);
  if (b.length < 12) return '';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'image/webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  // avif / heic：第 4-8 字节是 ftyp
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand.startsWith('avi') || brand.startsWith('hei') || brand.startsWith('mif')) {
      return 'image/avif';
    }
  }
  // svg 是文本，看开头有没有尖括号
  const head = String.fromCharCode.apply(null, b.slice(0, 64)).trim();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.indexOf('<svg') >= 0)) {
    return 'image/svg+xml';
  }
  return '';
}

/** 在后台把图片下载成 data URL：比起只给羽弈一个 URL，这样更不容易被防盗链挡 */
async function grabImage(url, referer) {
  if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) {
    return { ok: false, error: '这张图不是普通网址，取不到原图' };
  }
  if (/^data:image\//i.test(url)) return { ok: true, dataUrl: url };
  // 慢 CDN / 被墙的地址不能一直挂着：12 秒就拿网址让羽弈自己下
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12000);
  try {
    // 注意：不能在这里塞 referrer，浏览器只允许同源 referrer，跨域会直接抛错，
    // 结果就是「有的图能存、有的报不是图片」。来源页统一交给羽弈那边下载时带上。
    const res = await fetch(url, { credentials: 'include', signal: ac.signal });
    if (!res.ok) return { ok: false, error: `取图失败（HTTP ${res.status}）` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return { ok: false, error: '取到的图是空的' };
    const sniffed = sniffImageMime(buf);
    if (!sniffed) {
      // 拿到的是网页/接口数据，不是图
      return { ok: false, notImage: true, error: '这个地址返回的不是图片（可能是网页地址）' };
    }
    return { ok: true, dataUrl: bytesToDataUrl(buf, sniffed) };
  } catch (e) {
    return { ok: false, error: `取图失败：${e && e.message ? e.message : e}` };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (!msg || !msg.type) {
      sendResponse({ ok: false, error: '无效请求' });
      return;
    }
    if (msg.type === 'config') {
      const cfg = await readConfig();
      sendResponse({ ok: true, server: cfg.server, token: cfg.token });
      return;
    }
    if (msg.type === 'save-config') {
      const server = normalizeServer(msg.server);
      await chrome.storage.local.set({ server, token: (msg.token || '').trim() });
      sendResponse({ ok: true, server });
      return;
    }
    if (msg.type === 'ping') {
      const { server } = await readConfig();
      try {
        const res = await fetch(`${server}/ping`);
        const data = await res.json();
        sendResponse({ ok: !!data.ok, version: data.version || '' });
      } catch (e) {
        sendResponse({ ok: false, error: '连不上羽弈' });
      }
      return;
    }
    if (msg.type === 'boards') {
      sendResponse(await call('/boards', { method: 'GET' }));
      return;
    }
    if (msg.type === 'grab') {
      const ref = (sender && sender.tab && sender.tab.url) || msg.referer || '';
      sendResponse(await grabFirstImage(msg.urls || msg.url, ref));
      return;
    }
    // 截图兜底：原图取不到时，把当前可见画面拍下来，由内容脚本裁到图片区域
    if (msg.type === 'capture') {
      try {
        const winId = sender && sender.tab ? sender.tab.windowId : undefined;
        const dataUrl = await chrome.tabs.captureVisibleTab(winId, { format: 'png' });
        sendResponse({ ok: !!dataUrl, dataUrl });
      } catch (e) {
        sendResponse({ ok: false, error: (e && e.message) || '截图失败' });
      }
      return;
    }
    if (msg.type === 'save') {
      const body = {
        boardPath: msg.boardPath || undefined,
        newBoardName: msg.newBoardName || undefined,
        name: msg.name || undefined,
        dataUrl: msg.dataUrl || undefined,
        url: msg.url || undefined,
        referer: msg.referer || undefined,
      };
      sendResponse(
        await call('/image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      return;
    }
    sendResponse({ ok: false, error: '未知请求' });
  })();
  // 异步回包
  return true;
});
