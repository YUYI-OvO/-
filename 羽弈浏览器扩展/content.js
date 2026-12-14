/**
 * 羽弈 · 网页图片收集：页面里注入一个拖放面板。
 *
 * 交互（和 Eagle 一样）：
 *   1. 在网页里拖起一张图 → 页面底部浮出「拖到这里保存到羽弈」的方框
 *   2. 直接把图丢进方框，或在方框上停留一下 → 展开画布列表
 *   3. 点某个画布（或把图丢到那一行）→ 图片就存进那块 .YUYI
 *   4. 也可以「＋ 新建画布」，输入名字后在 文档\羽弈画布 里新建一块
 *
 * 全部界面放在 shadow DOM 里，不受网页自己的 CSS 影响。
 */
(() => {
  if (window.__yuyiCollectorReady) return;
  window.__yuyiCollectorReady = true;

  const HOVER_DELAY = 500;
  let hoverButton = null;
  let hoveredImage = null;
  let lastSaved = null;
  let upgrading = false;
  let shotBusy = false;
  let lastImg = null;
  let lastImgUrls = [];
  // 拖拽开始时那张图（元素本身 + 它在视口里的位置），取不到原图时用来截屏兜底
  let lastImgEl = null;
  let lastImgRect = null;
  let host = null;
  let root = null;
  let pill = null;
  let panel = null;
  let listEl = null;
  let statusEl = null;
  let previewEl = null;
  let newRow = null;
  let newInput = null;
  let pending = null;
  let hoverTimer = 0;
  let hideTimer = 0;
  let saving = false;
  let closeTimer = 0;
  let boardSearch = null;

  // ---------- 工具 ----------

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(r || { ok: false, error: '扩展后台没有响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: '扩展已更新，刷新一下页面再试' });
      }
    });
  }

  function timeAgo(ms) {
    const d = Date.now() - (ms || 0);
    const min = Math.floor(d / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min} 分钟前`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h} 小时前`;
    const day = Math.floor(h / 24);
    if (day < 30) return `${day} 天前`;
    return new Date(ms).toLocaleDateString('zh-CN');
  }

  function nameFromUrl(url) {
    if (!/^https?:/i.test(url || '')) return '网页图片';
    try {
      const u = new URL(url);
      const base = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      return base || u.hostname;
    } catch {
      return '网页图片';
    }
  }

  /**
   * 这张图所有可能的地址，按「越像原图越靠前」排好，最后一定带上 <img> 自己正在显示的地址。
   * 为什么要有候选列表：搜索结果页里 mediaurl 有时指向的是「图片所在的网页」而不是图本身，
   * 只试一个就会失败；后台会依次去取，第一个真正是图片的胜出。
   */
  function bestImageUrls(img) {
    if (!img) return [];
    const out = [];
    const push = (v) => {
      if (!v) return;
      const s = String(v).trim();
      if (!s || !/^(https?:|data:image\/)/i.test(s)) return;
      if (!out.includes(s)) out.push(s);
    };
    const abs = (v) => {
      try {
        return new URL(v, location.href).toString();
      } catch (err) {
        return '';
      }
    };
    // 1) 外层链接里的原图参数（必应 mediaurl、谷歌 imgurl 等）
    const a = img.closest ? img.closest('a') : null;
    if (a) {
      const href = a.getAttribute('href') || '';
      try {
        const u = new URL(href, location.href);
        const media =
          u.searchParams.get('mediaurl') ||
          u.searchParams.get('imgurl') ||
          u.searchParams.get('media') ||
          u.searchParams.get('url');
        if (media && /^https?:\/\//i.test(media)) push(media);
      } catch (err) {
        /* 忽略 */
      }
      if (/\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(href)) push(abs(href));
    }
    // 2) 懒加载属性里常见的大图地址
    for (const attr of ['data-original', 'data-src', 'data-full', 'data-large', 'data-image', 'data-url']) {
      const v = img.getAttribute(attr);
      if (v && /^(https?:)?\/\//i.test(v)) push(abs(v));
    }
    // 3) srcset 里挑宽度最大的一张
    const srcset = img.getAttribute('srcset') || '';
    if (srcset) {
      let best = '';
      let bestW = -1;
      for (const part of srcset.split(',')) {
        const bits = part.trim().split(/\s+/);
        if (!bits[0]) continue;
        const w = parseFloat(bits[1] || '') || 0;
        if (w >= bestW) {
          bestW = w;
          best = bits[0];
        }
      }
      if (best) push(abs(best));
    }
    // 4) 当前显示地址；跨域或防盗链限制仍可能导致重新取图失败
    push(img.currentSrc || img.src || '');
    return out;
  }

  /** 元素在视口里的矩形（裁掉超出视口的部分） */
  function rectOf(el) {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const w = Math.min(window.innerWidth, r.right) - x;
    const h = Math.min(window.innerHeight, r.bottom) - y;
    if (w < 8 || h < 8) return null;
    return { x, y, w: Math.round(w), h: Math.round(h) };
  }

  /** 把 dataURL 直接解成位图：不能用 fetch(data:)，网页 CSP 会拦掉 */
  async function dataUrlToBitmap(dataUrl) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const meta = dataUrl.slice(0, comma);
    if (!/;base64/i.test(meta)) return null;
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return await createImageBitmap(new Blob([bytes], { type: (meta.match(/^data:([^;]+)/) || [])[1] || 'image/png' }));
  }

  /** 把目标图片滚到尽量完整可见的位置：只在它有一部分在画面外时才动页面 */
  function ensureVisible(el) {
    try {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      if (r.top >= 0 && r.bottom <= vh) return;
      let dy = 0;
      if (r.top < 0) dy = r.top - 8;
      else dy = Math.max(0, Math.min(r.bottom - vh + 8, r.top - 8));
      if (dy) window.scrollBy(0, dy);
    } catch {
      /* 忽略：滚不动就按当前位置截 */
    }
  }

  // 截图只接受完整可见、采样点未被其他元素覆盖的目标，避免误存弹窗或整屏。
  function screenshotProblem(el) {
    if (!el || !el.isConnected) return '目标图片已离开页面，请重新选择';
    if (!['IMG', 'CANVAS', 'VIDEO'].includes(el.tagName)) return '无法确定图片边界，请用图片上的悬停按钮收集';
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return '目标图片不可见';
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) {
      return '图片没有完整显示，无法安全截图；请调整页面后重试';
    }
    for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (top !== el && !el.contains(top)) return '图片被弹窗或按钮遮挡，请关闭遮挡后重试，或使用悬停收集';
      }
    }
    return '';
  }

  async function captureShot(el) {
    if (shotBusy) return { error: '正在截图，请稍后重试' };
    shotBusy = true;
    const hid = host ? host.style.visibility : '';
    try {
      if (host) host.style.visibility = 'hidden';
      if (el && el.isConnected) ensureVisible(el);
      await new Promise((r) => setTimeout(r, 100));
      let problem = screenshotProblem(el);
      if (problem) return { error: problem };
      const rect = rectOf(el);
      const shot = await send({ type: 'capture' });
      if (!shot.ok || !shot.dataUrl) return { error: shot.error || '截图失败' };
      problem = screenshotProblem(el);
      const now = rectOf(el);
      if (problem || !now || ['x', 'y', 'w', 'h'].some((k) => Math.abs(now[k] - rect[k]) > 1)) {
        return { error: problem || '截图时页面发生移动，请重试' };
      }
      const bmp = await dataUrlToBitmap(shot.dataUrl);
      if (!bmp) return { error: '截图解析失败' };
      try {
        const scaleX = bmp.width / innerWidth;
        const scaleY = bmp.height / innerHeight;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(rect.w * scaleX);
        canvas.height = Math.round(rect.h * scaleY);
        const ctx = canvas.getContext('2d');
        if (!ctx) return { error: '无法创建截图' };
        ctx.drawImage(bmp, Math.round(rect.x * scaleX), Math.round(rect.y * scaleY),
          canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
        return { dataUrl: canvas.toDataURL('image/png'), mode: 'screenshot' };
      } finally { bmp.close(); }
    } catch (err) {
      return { error: `截图失败：${err.message || err}` };
    } finally {
      if (host) host.style.visibility = hid;
      shotBusy = false;
    }
  }

  // 同源或允许跨域的已加载图片可以直接导出；跨域污染时交给扩展后台。
  function loadedPixels(img) {
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return '';
    if (img.naturalWidth * img.naturalHeight > 24000000) return '';
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1; canvas.height = 1;
      canvas.getContext('2d').drawImage(img, 0, 0, 1, 1);
      canvas.toDataURL('image/png'); // 先用 1px 检查跨域污染，避免无效的大图编码。
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas.toDataURL('image/png');
    } catch { return ''; }
  }

  async function collectSource(src) {
    if (src.kind === 'file') {
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ dataUrl: String(reader.result || ''), mode: 'file' });
        reader.onerror = () => resolve({ error: '读取图片文件失败，请重试' });
        reader.readAsDataURL(src.file);
      });
    }
    const pixels = loadedPixels(src.image);
    if (pixels) return { dataUrl: pixels, mode: 'image' };
    const current = src.currentUrl || src.urls?.[0];
    if (current) {
      const got = await send({ type: 'grab', urls: [current], quality: 'quick' });
      if (got.ok && got.dataUrl) return { dataUrl: got.dataUrl, mode: 'image' };
    }
    if (src.image && (src.image.currentSrc || src.image.src) !== src.currentUrl) return { error: '页面图片已变化，请重新选择' };
    return await captureShot(src.element);
  }

  function imageSource(img) {
    const currentUrl = img.currentSrc || img.src || '';
    const urls = bestImageUrls(img);
    // Pinterest 的展示图与 originals 使用同一图片标识；仅按需尝试，不影响普通收集。
    try {
      const u = new URL(currentUrl);
      if (/(^|\.)pinimg\.com$/i.test(u.hostname) && /^\/\d+x\//.test(u.pathname)) {
        u.pathname = u.pathname.replace(/^\/\d+x\//, '/originals/');
        urls.unshift(u.href);
      }
    } catch { /* 非普通网址 */ }
    return { kind: 'urls', currentUrl, urls: [...new Set(urls)], image: img, element: img,
      name: img.alt?.trim().slice(0, 100) || nameFromUrl(currentUrl) };
  }

  async function upgradeImage() {
    if (upgrading || saving) return;
    const item = pending || lastSaved;
    if (!item) return;
    cancelAutoClose();
    upgrading = true;
    const previous = await item.promise;
    if (item !== pending && item !== lastSaved) { upgrading = false; return; }
    if (!previous.dataUrl) { upgrading = false; setStatus(previous.error || '先完成普通收集', 'err'); return; }
    const urls = (item.source.urls || []).filter((u) => u !== item.source.currentUrl);
    if (!urls.length) { upgrading = false; setStatus('页面没有提供更高清的图片地址', 'err'); return; }
    upgrading = true;
    setStatus('正在获取高清图片，已有图片可以继续使用…');
    try {
      const baseline = await dataUrlToBitmap(previous.dataUrl);
      if (!baseline) throw new Error('无法读取当前图片尺寸');
      const minimum = { width: baseline.width, height: baseline.height };
      baseline.close();
      const got = await send({ type: 'grab', urls, quality: 'hd', minimum });
      if (!got.ok || !got.dataUrl) throw new Error(got.error || '高清图片暂时取不到');
      const [oldBmp, newBmp] = await Promise.all([dataUrlToBitmap(previous.dataUrl), dataUrlToBitmap(got.dataUrl)]);
      if (!oldBmp || !newBmp) { oldBmp?.close(); newBmp?.close(); throw new Error('高清图片格式暂不支持'); }
      const better = newBmp.width > oldBmp.width && newBmp.height > oldBmp.height;
      const sameRatio = Math.abs(newBmp.width / newBmp.height / (oldBmp.width / oldBmp.height) - 1) < 0.02;
      oldBmp.close(); newBmp.close();
      if (!better || !sameRatio) throw new Error('没有找到尺寸更大且比例一致的图片，保留现有图片');
      // 面板换图或关闭后，丢弃旧请求，不替换另一张图。
      if (item !== pending && item !== lastSaved) return;
      if (item.saved) {
        if (!item.saved.nodeId) throw new Error('当前羽弈版本不支持存入后替换，请更新桌面程序');
        const r = await send({ type: 'save', boardPath: item.saved.target.path,
          replaceNodeId: item.saved.nodeId, dataUrl: got.dataUrl, name: item.name });
        if (!r.ok) throw new Error(r.error || '高清替换失败');
      }
      item.promise = Promise.resolve({ dataUrl: got.dataUrl, mode: 'hd' });
      previewEl.querySelector('img').src = got.dataUrl;
      previewEl.querySelector('.psub').textContent = item.saved ? '已原位替换高清图片' : '高清已就绪，选个画布吧';
      setStatus(item.saved ? '已换成高清，位置、大小和裁剪保持不变' : '已换成高清图片', 'ok');
      if (item.saved) scheduleAutoClose(item);
    } catch (err) {
      if (item === pending || item === lastSaved) setStatus(err.message || '高清获取失败，已保留原图', 'err');
    } finally { upgrading = false; }
  }

  // ---------- 界面 ----------
  const CSS = `
    :host { color-scheme: dark; }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    button, input { font: inherit; }
    button { -webkit-tap-highlight-color: transparent; }
    button:focus-visible, .row:focus-visible { outline: 2px solid #9fcbff; outline-offset: 3px; }
    .wrap { position: fixed; right: 24px; bottom: 24px; z-index: 2147483647;
      font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; font-size: 13px;
      line-height: 1.5; pointer-events: none; color: #eef5ff; }
    .card { pointer-events: auto; background: linear-gradient(155deg, #19273e, #10192a 68%); border: 1px solid #5877a5;
      border-radius: 24px; box-shadow: 0 28px 90px #070d1980, 0 5px 18px #070d194d, 0 0 0 1px #0a142b1a;
      backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px); }
    svg { display: block; width: 18px; height: 18px; fill: none; stroke: currentColor;
      stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    .mark { display: grid; place-items: center; width: 38px; height: 38px; flex: none;
      border-radius: 12px; background: linear-gradient(145deg, #203451, #23466e); border: 1px solid #567ca5; }
    .brand-logo { width: 26px; height: 30px; object-fit: contain; display: block; }
    .pill { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%);
      width: min(330px, calc(100vw - 32px)); display: flex; align-items: center; gap: 14px;
      padding: 18px 20px; cursor: copy; border-radius: 20px; border-color: #6697d9; }
    .pill .mark { width: 44px; height: 44px; border-radius: 14px; }
    .pill .t1 { font-size: 14px; font-weight: 600; color: #f2f7ff; }
    .pill .t2 { font-size: 11px; color: #b5c9e6; margin-top: 3px; }
    .pill.hot { background: #254873; border-color: #9ecaff; }
    .panel { width: min(420px, calc(100vw - 32px)); max-height: min(730px, calc(100vh - 48px));
      display: flex; flex-direction: column; overflow: hidden; animation: appear .2s cubic-bezier(.2,.7,.3,1); }
    @keyframes appear { from { opacity: 0; transform: translateY(10px) scale(.99); } to { opacity: 1; transform: none; } }
    .head { display: flex; align-items: center; gap: 11px; padding: 22px 22px 18px; flex: none; }
    .head b { display: block; font-size: 16px; font-weight: 650; letter-spacing: .2px; color: #f3f8ff; }
    .head .hint { color: #b5c9e6; font-size: 11px; margin-top: 2px; }
    .head .sp { flex: 1; }
    .x { display: grid; place-items: center; border: 1px solid #547095; border-radius: 50%; width: 29px; height: 29px;
      cursor: pointer; color: #c7daf2; background: #253754; flex: none; transition: background .15s, color .15s; }
    .x:hover { color: #ffffff; background: #354e70; }
    .x svg { width: 14px; height: 14px; }
    .pending { display: flex; align-items: center; gap: 15px; padding: 12px; margin: 0 20px 20px;
      background: linear-gradient(120deg, #1c2d48, #233654); border: 1px solid #47648a; border-radius: 16px; flex: none; }
    .preview-art { width: 80px; height: 90px; display: grid; place-items: center; overflow: hidden; flex: none;
      border-radius: 10px; background: #111e31; }
    .pending img { width: 100%; height: 100%; object-fit: contain; }
    .pdetails { flex: 1; min-width: 0; }
    .eyebrow { font-size: 9px; letter-spacing: 1.2px; color: #b2c9e8; font-weight: 600; margin-bottom: 5px; }
    .pending .pname { font-size: 12.5px; font-weight: 600; color: #f2f7ff;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pending .psub { font-size: 10.5px; color: #c0d1e9; margin-top: 4px; overflow-wrap: anywhere; }
    .quality { display: inline-flex; align-items: center; gap: 4px; margin-top: 9px; color: #b9dbff; background: #253754;
      border: 1px solid #6a97d4; padding: 3px 8px; border-radius: 6px; font-size: 10px; cursor: pointer; transition: background .15s; }
    .quality:hover { color: #f2f8ff; background: #23466e; }
    .section-title { display: flex; align-items: center; padding: 0 22px 11px; gap: 7px;
      font-size: 12px; font-weight: 600; color: #e9f2ff; flex: none; }
    .count { color: #d4e6ff; background: #304a6e; border-radius: 5px; padding: 1px 6px;
      font-size: 10px; font-weight: 500; font-variant-numeric: tabular-nums; }
    .section-title .section-hint { margin-left: auto; font-size: 10px; font-weight: 400; color: #aabfdb; }
    .searchbox { display: flex; align-items: center; gap: 8px; margin: 0 20px 12px; padding: 9px 11px;
      background: #1c2d48; border: 1px solid #48648a; border-radius: 10px; color: #aabfdb; flex: none;
      transition: border-color .15s, background .15s; }
    .searchbox:focus-within { border-color: #9fcbff; background: #253754; }
    .searchbox svg { width: 14px; height: 14px; flex: none; }
    .searchbox input { width: 100%; min-width: 0; border: 0; padding: 0; outline: none; color: #f0f6ff;
      font-size: 11.5px; background: transparent; }
    .searchbox input::placeholder { color: #aabfdb; }
    .list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-content: start;
      overflow-y: auto; overscroll-behavior: contain; padding: 1px 20px 5px; min-height: 0;
      scrollbar-width: thin; scrollbar-color: #597aa5 transparent; }
    .list::-webkit-scrollbar { width: 4px; }
    .list::-webkit-scrollbar-thumb { background: #597aa5; border-radius: 4px; }
    .row { position: relative; display: flex; flex-direction: column; align-items: stretch; gap: 0; min-width: 0;
      padding: 6px; border-radius: 13px; cursor: pointer; font-size: 12px; background: #223451;
      border: 1px solid #48648a; transition: background .15s, border-color .15s, box-shadow .15s, transform .15s; }
    .row:hover, .row:focus-visible { background: #294467; border-color: #86bcff; box-shadow: 0 3px 12px #040b263b; transform: translateY(-1px); }
    .row::after { content: '↗'; position: absolute; right: 11px; bottom: 16px; color: #b0d7ff; font-size: 15px;
      opacity: .78; transition: opacity .15s; }
    .row:hover::after, .row:focus-visible::after { opacity: 1; }
    .row.drop { background: #29476e; border-color: #9bccff; }
    .board-cover { position: relative; height: 64px; overflow: hidden; display: grid; place-items: center;
      border-radius: 8px; background: linear-gradient(130deg, #29415f, #1b2c44); color: #a5c9ef; }
    .board-cover img { width: 100%; height: 100%; object-fit: cover; }
    .board-cover svg { width: 26px; height: 26px; stroke-width: 1.2; }
    .row:nth-child(3n) .board-cover { background: linear-gradient(130deg, #29405e, #1c2e47); }
    .row .nm { min-width: 0; padding: 9px 5px 4px; }
    .row .nm .n1 { font-weight: 550; font-size: 11.5px; color: #f0f5ff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 10px; }
    .row .nm .n2 { font-size: 9.5px; color: #bbcee8; margin-top: 3px; }
    .row.new { grid-column: 1 / -1; flex-direction: row; align-items: center; gap: 10px; padding: 10px 12px;
      border: 1px dashed #6d9cdf; background: #273e5e; min-height: 53px; }
    .row.new::after { display: none; }
    .row.new:hover { border-color: #a3cfff; background: #31557f; }
    .row .ph { width: 31px; height: 31px; border-radius: 9px; flex: none; background: #386193;
      display: grid; place-items: center; color: #e6f2ff; font-size: 19px; font-weight: 300; }
    .row.new .nm { padding: 0; }
    .row.new .n1 { font-size: 11.5px; color: #e1efff; }
    .row.empty { grid-column: 1 / -1; border: 0; background: none; cursor: default; }
    .row.empty::after { display: none; }
    .newbox { display: flex; gap: 7px; padding: 12px 20px; flex: none; }
    .newbox input { flex: 1; min-width: 0; height: 35px; border-radius: 9px; padding: 0 11px; font-size: 12px;
      color: #f0f6ff; background: #233654; border: 1px solid #52719b; outline: none; }
    .newbox input:focus { border-color: #9fcbff; }
    .btn { min-height: 33px; padding: 0 14px; border-radius: 9px; font-size: 11.5px; font-weight: 600;
      cursor: pointer; border: 1px solid #8ec5ff; background: linear-gradient(#79b6ff, #5599fb); color: #102344;
      box-shadow: 0 2px 5px #347dfd50; transition: filter .15s, transform .15s; }
    .btn:hover { filter: brightness(1.06); transform: translateY(-1px); }
    .status { display: flex; align-items: center; gap: 7px; padding: 11px 22px; min-height: 37px;
      font-size: 10.5px; color: #b5c9e6; overflow-wrap: anywhere; flex: none; }
    .no-match { grid-column: 1 / -1; padding: 22px 10px; color: #b5c9e6; font-size: 11px; text-align: center; }
    .status.ok { color: #86e6ba; }
    .status.ok::before { content: '✓'; display: grid; place-items: center; width: 17px; height: 17px;
      flex: none; border-radius: 50%; background: #214938; font-size: 11px; }
    .status.err { color: #ffaaa6; }
    .foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 22px;
      border-top: 1px solid #385174; font-size: 10px; color: #b5c9e6; background: #162339; flex: none; }
    .foot .opts { display: flex; align-items: center; gap: 4px; color: #c0d9fc; background: none; border: 0;
      padding: 0; cursor: pointer; font-size: 10px; }
    .foot .opts svg { width: 12px; height: 12px; }
    .foot .opts:hover { color: #ffffff; }
    .foot kbd { border: 1px solid #516b8d; background: #253754; padding: 1px 4px; border-radius: 4px;
      font-family: inherit; font-size: 9px; color: #c3d7f1; margin-right: 4px; }
    .hover-save { position: fixed; z-index: 2147483647; font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
      font-size: 11px; min-height: 30px; box-shadow: 0 3px 12px #08122c80; }
    .panel.saved .head .hint { color: #86e6ba; }
    @media (max-width: 480px) { .wrap { right: 16px; bottom: 16px; } .panel { max-height: calc(100vh - 32px); } }
    @media (max-height: 600px) { .head { padding: 13px 20px; } .pending { margin-bottom: 12px; padding: 9px; }
      .preview-art { width: 54px; height: 60px; } .eyebrow { display: none; } .searchbox { margin-bottom: 8px; }
      .board-cover { height: 46px; } .status { padding-top: 7px; padding-bottom: 7px; } }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
  `;
  // 沿用用户原有蓝色火焰头；内嵌原图，网页 CSP 或扩展资源访问设置不影响显示。
  const LOGO = '<img class="brand-logo" alt="" aria-hidden="true" src="data:image/png;base64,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">';

  function ensureUi() {
    if (host) return;
    host = document.createElement('div');
    host.id = '__yuyi_collector_host__';
    host.style.cssText = 'all: initial; position: static;';
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    root.appendChild(wrap);
    hoverButton = document.createElement('button');
    hoverButton.className = 'btn hover-save';
    hoverButton.textContent = '存入羽弈';
    hoverButton.title = '收集这张图片，不用拖动';
    hoverButton.hidden = true;
    root.appendChild(hoverButton);
    hoverButton.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!hoveredImage?.isConnected || saving || upgrading) return;
      adoptPending(imageSource(hoveredImage));
      hoverButton.hidden = true;
      void openPanel();
    });

    // 紧凑方框
    pill = document.createElement('div');
    pill.className = 'card pill';
    pill.hidden = true;
    pill.innerHTML =
      `<div class="mark">${LOGO}</div>` +
      '<div><div class="t1">松手，收进灵感</div>' +
      '<div class="t2">拖到这里 · 停留选择画布</div></div>';
    wrap.appendChild(pill);

    // 展开面板
    panel = document.createElement('div');
    panel.className = 'card panel';
    panel.hidden = true;
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', '存入羽弈');
    panel.innerHTML =
      `<div class="head"><div class="mark">${LOGO}</div><div><b>收进画布</b><div class="hint">羽弈 · 网页图片收集</div></div><span class="sp"></span>` +
      '<button type="button" class="x" aria-label="关闭收集面板" title="关闭 (Esc)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>' +
      '<div class="pending" hidden><div class="preview-art"><img alt="待收集图片预览"></div><div class="pdetails"><div class="eyebrow">本次收集</div><div class="pname"></div><div class="psub"></div><button class="quality" type="button">获取高清 ↗</button></div></div>' +
      '<div class="section-title">保存到画布 <span class="count">0</span><span class="section-hint">点击卡片即可保存</span></div>' +
      '<label class="searchbox"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input type="search" aria-label="搜索画布" placeholder="搜索画布名称" autocomplete="off"></label>' +
      '<div class="list"></div>' +
      '<div class="newbox" hidden><input type="text" aria-label="新画布名字" placeholder="给画布起个名字"><button class="btn" type="button">创建</button></div>' +
      '<div class="status" role="status" aria-live="polite"></div>' +
      '<div class="foot"><span><kbd>Esc</kbd>关闭 · 保存后自动收起</span><button type="button" class="opts"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v5m8-5v5M6 9h12v4a6 6 0 0 1-12 0V9Zm6 10v3"/></svg>连接设置</button></div>';
    wrap.appendChild(panel);

    listEl = panel.querySelector('.list');
    statusEl = panel.querySelector('.status');
    boardSearch = panel.querySelector('.searchbox input');
    boardSearch.addEventListener('input', filterBoards);
    boardSearch.addEventListener('keydown', (e) => e.stopPropagation());
    previewEl = panel.querySelector('.pending');
    previewEl.querySelector('.quality').addEventListener('click', () => void upgradeImage());
    newRow = panel.querySelector('.newbox');
    newInput = newRow.querySelector('input');

    panel.querySelector('.x').addEventListener('click', () => hideAll());
    panel.querySelector('.opts').addEventListener('click', async () => {
      const result = await send({ type: 'open-options' });
      if (!result.ok) setStatus('右键扩展图标 → 选项，就能改服务地址和配对码', 'err');
    });
    newRow.querySelector('.btn').addEventListener('click', () => createAndSave());
    newInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') createAndSave();
      if (e.key === 'Escape') newRow.hidden = true;
    });
    newInput.addEventListener('pointerdown', (e) => e.stopPropagation());

    // 拖放：方框和面板都接
    for (const el of [pill, panel]) {
      el.addEventListener('dragenter', onDragOver);
      el.addEventListener('dragover', onDragOver);
      el.addEventListener('dragleave', onDragLeave);
      el.addEventListener('drop', onDrop);
    }
    // 点已有画布
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      if (row.dataset.new === '1') {
        newRow.hidden = false;
        newInput.focus();
        return;
      }
      if (!pending) {
        setStatus('先把图片拖进面板，再选画布', 'err');
        return;
      }
      void saveTo({ boardPath: row.dataset.path });
    });

    document.documentElement.appendChild(host);
  }

  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.className = `status${kind ? ` ${kind}` : ''}`;
  }

  function cancelAutoClose() {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = 0;
  }

  function scheduleAutoClose(item) {
    cancelAutoClose();
    closeTimer = window.setTimeout(() => {
      closeTimer = 0;
      if (!saving && !upgrading && !pending && lastSaved === item) hideAll();
    }, 900);
  }

  function filterBoards() {
    const query = (boardSearch?.value || '').trim().toLocaleLowerCase();
    if (!listEl) return;
    let count = 0;
    for (const row of listEl.querySelectorAll('[data-path]')) {
      row.hidden = !row.querySelector('.n1').textContent.toLocaleLowerCase().includes(query);
      if (!row.hidden) count += 1;
    }
    const badge = panel?.querySelector('.count');
    if (badge) badge.textContent = String(count);
    let empty = listEl.querySelector('.no-match');
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'no-match';
      empty.textContent = '没有找到这块画布，换个名字试试';
      listEl.appendChild(empty);
    }
    empty.hidden = !query || count > 0;
  }

  function showPill() {
    cancelAutoClose();
    ensureUi();
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = 0;
    }
    if (panel && !panel.hidden) return;
    pill.hidden = false;
  }

  function hideAll() {
    cancelAutoClose();
    if (host) {
      if (pill) pill.hidden = true;
      if (panel) panel.hidden = true;
      const rows = listEl ? listEl.querySelectorAll('.row.drop') : [];
      rows.forEach((r) => r.classList.remove('drop'));
    }
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = 0;
    }
    pending = null;
    lastSaved = null;
    if (panel) { panel.classList.remove('saved'); panel.querySelector('.hint').textContent = '羽弈 · 网页图片收集'; }
    if (hoverButton) hoverButton.hidden = true;
    if (previewEl) previewEl.hidden = true;
    if (newRow) newRow.hidden = true;
    setStatus('');
  }

  // ---------- 拖拽事件 ----------

  document.addEventListener(
    'dragstart',
    (e) => {
      const t = e.target;
      let img = t && t.tagName === 'IMG' ? t : t && t.closest ? t.closest('img') : null;
      // 很多站点（小红书这类）拖的是外层卡片而不是 <img> 本身：
      // 用鼠标位置和卡片内部再找一次，否则截屏兜底不知道要裁哪一块
      if (!img) {
        const under = document.elementFromPoint(e.clientX, e.clientY);
        img = under && under.closest ? under.closest('img') : null;
      }
      if (!img && t && t.querySelector) img = t.querySelector('img');
      lastImg = img || null;
      // 裁剪区域：优先用 <img>；找不到就用鼠标下的卡片，避免退化成整屏截图
      let boxEl = img || null;
      if (!boxEl) {
        const under = document.elementFromPoint(e.clientX, e.clientY);
        const cand = under && under.closest ? under.closest('a,figure,li,div,section') || under : null;
        if (cand && cand.getBoundingClientRect) {
          const r = cand.getBoundingClientRect();
          const area = Math.max(1, r.width * r.height);
          const viewArea = Math.max(1, window.innerWidth * window.innerHeight);
          if (r.width >= 40 && r.height >= 40 && area < viewArea * 0.92) boxEl = cand;
        }
      }
      lastImgEl = boxEl;
      lastImgUrls = img ? bestImageUrls(img) : [];
      lastImgRect = boxEl ? rectOf(boxEl) : null;
      const types = Array.from((e.dataTransfer && e.dataTransfer.types) || []);
      const looksImage = !!img || types.includes('Files') || types.includes('text/uri-list');
      if (hoverButton) hoverButton.hidden = true;
      if (looksImage) showPill();
    },
    true,
  );

  document.addEventListener(
    'dragend',
    () => {
      lastImg = null;
      lastImgEl = null;
      lastImgUrls = [];
      hideTimer = window.setTimeout(() => {
        // 已经丢到面板上了（pending 有图）就别把面板关了
        if (saving || pending) return;
        hideAll();
      }, 180);
    },
    true,
  );

  function onDragOver(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (pill) pill.classList.add('hot');
    // 在方框上停留一下（或者把图拖到面板上）→ 直接展开画布列表
    if (hoverTimer || (panel && !panel.hidden)) return;
    hoverTimer = window.setTimeout(() => {
      hoverTimer = 0;
      void openPanel();
    }, HOVER_DELAY);
  }

  function onDragLeave(e) {
    if (pill) pill.classList.remove('hot');
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = 0;
    }
    // 面板已经展开时不要因为离开一下就关掉
    if (panel && !panel.hidden) return;
    listEl && listEl.querySelectorAll('.row.drop').forEach((r) => r.classList.remove('drop'));
  }

  function onDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = 0;
    }
    if (pill) pill.classList.remove('hot');

    const row = e.target.closest ? e.target.closest('.row') : null;
    if (saving || upgrading) return;
    const src = pickSource(e.dataTransfer);
    if (!src) {
      ensureUi();
      pill.hidden = true;
      panel.hidden = false;
      setStatus('没识别到图片：试试直接拖图片本身，而不是链接或文字', 'err');
      void renderBoards();
      return;
    }
    if (saving || upgrading) return;
    adoptPending(src);

    if (row && !row.dataset.new) {
      void saveTo({ boardPath: row.dataset.path });
      return;
    }
    if (row && row.dataset.new === '1') {
      ensureUi();
      pill.hidden = true;
      panel.hidden = false;
      newRow.hidden = false;
      newInput.focus();
      void renderBoards();
      return;
    }
    void openPanel();
  }

  /** 从 dataTransfer 里把图片来源抠出来（drop 时才能读到内容） */
  /**
   * 这个网址看起来是不是图片。
   * 有些站点（必应图片搜索结果）拖拽带的 uri-list 是「搜索结果页」而不是图，
   * 直接发给羽弈就会存进一个坏图（画布上显示黑框），所以要先挡掉。
   */
  function looksLikeImageUrl(u) {
    try {
      const x = new URL(u, location.href);
      if (/\.(png|jpe?g|webp|gif|bmp|avif)(\?|#|$)/i.test(x.pathname)) return true;
      if (/(^|\.)(mm\.bing\.net|gstatic\.com|ggpht\.com|pinimg\.com|alicdn\.com)$/i.test(x.hostname)) {
        return true;
      }
      if (/\/(image|images|img|photo|photos|pic|picture)\//i.test(x.pathname)) return true;
      return /(?:^|&)(?:mediaurl|imgurl|imageurl|src)=/i.test(x.search.replace(/^\?/, ''));
    } catch (err) {
      return false;
    }
  }

  function pickSource(dt) {
    if (lastImgEl?.tagName === 'IMG' && lastImgEl.isConnected) return imageSource(lastImgEl);
    if (!dt) return null;
    try {
      if (dt.files && dt.files.length) {
        const f = dt.files[0];
        if (f.type && f.type.indexOf('image/') === 0) {
          return { kind: 'file', file: f, name: f.name || '网页图片' };
        }
      }
    } catch (err) {
      /* 某些站点读 files 会抛错 */
    }
    let url = '';
    try {
      url = dt.getData('text/uri-list') || '';
    } catch (err) {
      /* 忽略 */
    }
    if (!url) {
      try {
        url = dt.getData('text/plain') || '';
      } catch (err) {
        /* 忽略 */
      }
    }
    url = (url || '')
      .split('\n')
      .map((s) => s.trim())
      .find((s) => /^https?:\/\//i.test(s)) || '';
    if (!url) {
      try {
        const html = dt.getData('text/html') || '';
        const m = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
        if (m) url = m[1];
      } catch (err) {
        /* 忽略 */
      }
    }
    // 候选取址顺序：拖拽数据里像图片的地址 → 指针下那张图的各个候选 → 拖拽数据里的任意地址
    const urls = [];
    const add = (v) => {
      if (v && /^(https?:|data:image\/)/i.test(v) && !urls.includes(v)) urls.push(v);
    };
    if (url && looksLikeImageUrl(url)) add(url);
    for (const v of lastImgUrls) add(v);
    add(url);
    if (!urls.length) return null;
    return { kind: 'urls', urls, currentUrl: urls[0], element: lastImgEl, name: nameFromUrl(urls[0]) };
  }

  /** 用户选图即开始取当前显示版本，不自动寻找原图。 */
  function adoptPending(src) {
    ensureUi();
    if (saving || upgrading) return;
    cancelAutoClose();
    panel.classList.remove('saved');
    panel.querySelector('.hint').textContent = '羽弈 · 网页图片收集';
    lastSaved = null;
    const item = { name: src.name || '网页图片', source: src, promise: collectSource(src), referer: location.href };
    pending = item;
    previewEl.hidden = false;
    const img = previewEl.querySelector('img');
    img.src = src.currentUrl || '';
    previewEl.querySelector('.pname').textContent = item.name;
    previewEl.querySelector('.psub').textContent = '正在收集图片…';
    previewEl.querySelector('.quality').hidden = src.kind === 'file';
    void item.promise.then((got) => {
      if (pending !== item) return;
      previewEl.querySelector('.psub').textContent = got.dataUrl
        ? (got.mode === 'screenshot' ? '截图已就绪，选个画布吧' : '完整图片已就绪，选个画布吧')
        : (got.error || '收集失败，请重试');
      if (got.dataUrl) img.src = got.dataUrl;
    });
  }

  // 悬停按钮独立于网站拖动流程，不触发 Pinterest 的上传窗口。
  document.addEventListener('pointerover', (e) => {
    if (saving || upgrading || (panel && !panel.hidden) || e.composedPath().includes(host)) return;
    const img = e.target?.closest?.('img');
    if (!img) { if (hoverButton) hoverButton.hidden = true; return; }
    const r = img.getBoundingClientRect();
    if (r.width < 80 || r.height < 80) return;
    ensureUi();
    hoveredImage = img;
    hoverButton.style.left = `${Math.max(4, Math.min(innerWidth - 100, r.right - 96))}px`;
    hoverButton.style.top = `${Math.max(4, Math.min(innerHeight - 34, r.top + 8))}px`;
    hoverButton.hidden = false;
  }, true);
  for (const event of ['scroll', 'resize', 'blur']) {
    window.addEventListener(event, () => { if (hoverButton) hoverButton.hidden = true; }, true);
  }

  async function openPanel() {
    cancelAutoClose();
    ensureUi();
    pill.hidden = true;
    panel.hidden = false;
    void renderBoards();
  }

  let rendering = false;

  async function renderBoards() {
    if (!listEl || rendering) return;
    rendering = true;
    if (!pending) setStatus('在方框上停留展开后，把图丢到某一行也可以直接保存');
    listEl.innerHTML = '<div class="row"><div class="ph">…</div><div class="nm"><div class="n1">正在读取羽弈的画布…</div></div></div>';
    const r = await send({ type: 'boards' });
    rendering = false;
    if (!listEl) return;
    if (!r.ok) {
      listEl.innerHTML = '';
      if (r.offline) setStatus('羽弈没启动：先打开羽弈，再回来点一下这里', 'err');
      else if (r.authFailed) setStatus('配对码不对：羽弈菜单「帮助 → 浏览器扩展配对…」里重新复制', 'err');
      else setStatus(r.error || '读取画布失败', 'err');
      return;
    }
    const boards = r.boards || [];
    panel.querySelector('.count').textContent = String(boards.length);
    listEl.innerHTML = '';
    const newRowEl = document.createElement('div');
    newRowEl.className = 'row new';
    newRowEl.dataset.new = '1';
    newRowEl.tabIndex = 0;
    newRowEl.setAttribute('role', 'button');
    newRowEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); newRowEl.click(); }
    });
    newRowEl.innerHTML =
      '<div class="ph">＋</div><div class="nm"><div class="n1">新建画布</div>' +
      `<div class="n2">存到 文档\\羽弈画布</div></div>`;
    listEl.appendChild(newRowEl);

    if (boards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'row empty';
      empty.innerHTML = '<div class="nm"><div class="n2">还没有最近看板，先新建一块吧</div></div>';
      listEl.appendChild(empty);
    }
    for (const b of boards) {
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.path = b.path;
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); row.click(); }
      });
      const thumb = b.thumb ? '<img alt="" loading="lazy">' :
        '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3 15 5-5 5 5 3-3 5 5"/><circle cx="16" cy="8" r="1"/></svg>';
      row.innerHTML =
        `<div class="board-cover">${thumb}</div><div class="nm"><div class="n1"></div>` +
        `<div class="n2">${b.imageCount || 0} 张图片 · ${timeAgo(b.mtime)}</div></div>`;
      if (b.thumb) row.querySelector('.board-cover img').src = b.thumb;
      row.querySelector('.n1').textContent = b.name || '未命名看板';
      listEl.appendChild(row);
    }
    filterBoards();
    if (lastSaved) return;
    if (!pending) setStatus('把图片拖入面板，即可选择画布');
    else setStatus('选择画布，即刻收好这张图片');
  }

  async function saveTo(target) {
    if (!pending || saving || upgrading) return;
    const item = pending;
    saving = true;
    setStatus('正在保存…');
    try {
      const got = await item.promise;
      if (!got.dataUrl) throw new Error(got.error || '收集失败，请重新选择图片');
      const r = await send({ type: 'save', name: item.name, ...target, dataUrl: got.dataUrl });
      if (!r.ok) throw new Error(r.error || '保存失败');
      item.saved = r;
      if (pending === item) {
        lastSaved = item;
        pending = null;
        const nm = r.target?.name || '画布';
        setStatus(`已存入「${nm}」`, 'ok');
        previewEl.querySelector('.psub').textContent = '已保存到画布，即将自动收起';
        panel?.classList.add('saved');
        if (panel) panel.querySelector('.hint').textContent = '灵感已收好';
        scheduleAutoClose(item);
        // 高清仍可在保存前主动获取；成功保存默认自动收起。
        if (!r.nodeId) previewEl.querySelector('.quality').hidden = true;
      }
    } catch (err) {
      if (pending === item) setStatus(err.message || '保存失败', 'err');
    } finally { saving = false; }
  }

  function createAndSave() {
    const name = (newInput.value || '').trim();
    if (!name) {
      setStatus('先给新画布起个名字', 'err');
      newInput.focus();
      return;
    }
    if (!pending) {
      setStatus('先把图片拖进面板', 'err');
      return;
    }
    void saveTo({ newBoardName: name });
  }

  // 点页面别处就收起面板（点面板内部不算）
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!root || !panel || panel.hidden) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.includes(host)) return;
      hideAll();
    },
    true,
  );

  // Esc：关掉面板（别让网页自己也收到）
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') return;
      if (!root) return;
      if (panel && !panel.hidden) {
        e.stopPropagation();
        hideAll();
      }
    },
    true,
  );
})();
