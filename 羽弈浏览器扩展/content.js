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
  const GRAB_TIMEOUT = 12000;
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
        const w = parseInt((bits[1] || '').replace(/\D/g, ''), 10) || 0;
        if (w >= bestW) {
          bestW = w;
          best = bits[0];
        }
      }
      if (best) push(abs(best));
    }
    // 4) 兜底：这张图此刻正在显示的地址——浏览器已经把它画出来了，一定能取到图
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
    return await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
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

  /**
   * 截图保存：把当前标签页画面截下来，再按那张图在页面里的位置裁出来。
   * 不下载原图，所见即所得，速度快；清晰度取决于屏幕分辨率。
   */
  let lastShotError = '';
  async function captureShot() {
    lastShotError = '';
    try {
      // 图片有部分在画面外时，先滚到能截得最完整的位置
      if (lastImgEl && lastImgEl.isConnected) {
        ensureVisible(lastImgEl);
        await new Promise((r) => window.setTimeout(r, 90));
      }
      // 位置优先按「元素此刻的位置」实时算，页面滚动过也能截准
      let rect = lastImgEl && lastImgEl.isConnected ? rectOf(lastImgEl) : null;
      if (!rect) rect = lastImgRect;
      // 拿不到位置也不放弃：退化成整屏截图，至少能把图存进去
      if (!rect) rect = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
      // 截图前先把面板藏起来，不然它自己也会被拍进去
      // 注意：root 是 ShadowRoot，没有 style，必须隐藏宿主节点 host
      const hid = host ? host.style.visibility : '';
      if (host) host.style.visibility = 'hidden';
      await new Promise((r) => window.setTimeout(r, 60));
      let shot = await send({ type: 'capture' });
      if (!shot || !shot.ok || !shot.dataUrl) {
        // 标签页刚切过来时偶发失败，稍等一下再补一次
        await new Promise((r) => window.setTimeout(r, 120));
        shot = await send({ type: 'capture' });
      }
      if (host) host.style.visibility = hid;
      if (!shot || !shot.ok || !shot.dataUrl) {
        lastShotError = `截图没成功：${(shot && shot.error) || '页面不允许截取'}`;
        return '';
      }
      const dpr = window.devicePixelRatio || 1;
      const bmp = await dataUrlToBitmap(shot.dataUrl);
      if (!bmp) {
        lastShotError = '截图数据解析失败';
        return '';
      }
      const sx = Math.max(0, Math.round(rect.x * dpr));
      const sy = Math.max(0, Math.round(rect.y * dpr));
      const sw = Math.min(Math.round(rect.w * dpr), bmp.width - sx);
      const sh = Math.min(Math.round(rect.h * dpr), bmp.height - sy);
      if (sw < 2 || sh < 2) {
        bmp.close();
        lastShotError = '截图区域超出画面：把图片滚到可见处再拖';
        return '';
      }
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        lastShotError = '画布不可用';
        return '';
      }
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      bmp.close();
      return canvas.toDataURL('image/png');
    } catch (err) {
      lastShotError = `截图失败：${(err && err.message) || err}`;
      return '';
    }
  }

  // ---------- 界面 ----------
  const CSS = `
    [hidden] { display: none !important; }
    .wrap { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%);
      z-index: 2147483647; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
      pointer-events: none; }
    .card { pointer-events: auto; color: #e8e8ec; background: rgba(23,24,27,.96);
      border: 1px solid rgba(255,255,255,.14); border-radius: 14px;
      box-shadow: 0 18px 48px rgba(0,0,0,.55); backdrop-filter: blur(6px); }
    .pill { width: 320px; height: 132px; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 8px; cursor: copy;
      border: 2px dashed rgba(56,189,248,.65); background: rgba(23,24,27,.9); }
    .pill .flame { width: 30px; height: 30px; border-radius: 8px;
      background: linear-gradient(135deg,#38bdf8,#0ea5e9);
      display: flex; align-items: center; justify-content: center; font-size: 17px; }
    .pill .t1 { font-size: 13px; color: #e8e8ec; }
    .pill .t2 { font-size: 11px; color: #8b8b95; }
    .pill.hot { border-color: #38bdf8; background: rgba(56,189,248,.16); }
    .panel { width: 372px; max-height: min(64vh, 540px); display: flex; flex-direction: column; overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px;
      border-bottom: 1px solid rgba(255,255,255,.08); font-size: 12.5px; }
    .head b { font-weight: 600; }
    .head .sp { flex: 1; }
    .x { cursor: pointer; color: #8b8b95; font-size: 16px; line-height: 1; padding: 0 2px; }
    .x:hover { color: #fff; }
    .pending { display: flex; align-items: center; gap: 10px; padding: 10px 12px;
      border-bottom: 1px solid rgba(255,255,255,.06); }
    .pending img { width: 44px; height: 44px; object-fit: cover; border-radius: 8px;
      background: #0f1012; border: 1px solid rgba(255,255,255,.1); }
    .pending .pname { font-size: 12px; color: #c9c9d1; max-width: 250px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pending .psub { font-size: 11px; color: #7c7c86; margin-top: 2px; }
    .list { overflow-y: auto; padding: 6px; }
    .row { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: 9px;
      cursor: pointer; font-size: 12.5px; }
    .row:hover { background: rgba(56,189,248,.14); }
    .row.drop { background: rgba(56,189,248,.28); outline: 1px solid #38bdf8; }
    .row img { width: 38px; height: 38px; border-radius: 7px; object-fit: cover;
      background: #0f1012; border: 1px solid rgba(255,255,255,.08); flex: none; }
    .row .ph { width: 38px; height: 38px; border-radius: 7px; flex: none;
      background: #0f1012; border: 1px dashed rgba(255,255,255,.16);
      display: flex; align-items: center; justify-content: center; color: #38bdf8; font-size: 16px; }
    .row .nm { flex: 1; min-width: 0; }
    .row .nm .n1 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row .nm .n2 { font-size: 10.5px; color: #7c7c86; margin-top: 2px; }
    .row.new .n1 { color: #7dd3fc; }
    .newbox { display: flex; gap: 6px; padding: 8px 10px 10px; }
    .newbox input { flex: 1; height: 28px; border-radius: 7px; padding: 0 8px; font-size: 12px;
      color: #e8e8ec; background: #0f1012; border: 1px solid rgba(255,255,255,.14); outline: none; }
    .newbox input:focus { border-color: #38bdf8; }
    .btn { height: 28px; padding: 0 12px; border-radius: 7px; font-size: 12px; cursor: pointer;
      border: none; background: #0284c7; color: #fff; }
    .btn:hover { background: #0ea5e9; }
    .status { padding: 8px 12px 10px; font-size: 11.5px; color: #8b8b95; min-height: 16px; }
    .status.ok { color: #4ade80; }
    .status.err { color: #f87171; }
    .foot { display: flex; align-items: center; gap: 8px; padding: 6px 12px;
      border-top: 1px solid rgba(255,255,255,.08); font-size: 11px; color: #7c7c86; }
    .foot a { color: #7dd3fc; text-decoration: none; cursor: pointer; }
  `;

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

    // 紧凑方框
    pill = document.createElement('div');
    pill.className = 'card pill';
    pill.hidden = true;
    pill.innerHTML =
      '<div class="flame">🔥</div>' +
      '<div class="t1">拖到这里保存到羽弈</div>' +
      '<div class="t2">停留一下可以直接选画布</div>';
    wrap.appendChild(pill);

    // 展开面板
    panel = document.createElement('div');
    panel.className = 'card panel';
    panel.hidden = true;
    panel.innerHTML =
      '<div class="head"><b>保存到羽弈</b><span class="sp"></span><span class="x" title="关闭 (Esc)">✕</span></div>' +
      '<div class="pending" hidden><img alt=""><div><div class="pname"></div><div class="psub"></div></div></div>' +
      '<div class="list"></div>' +
      '<div class="newbox" hidden><input type="text" placeholder="新画布名字"><button class="btn">创建</button></div>' +
      '<div class="status"></div>' +
      '<div class="foot">选中的画布会被追加这张图 · <a class="opts">设置服务地址和配对码</a></div>';
    wrap.appendChild(panel);

    listEl = panel.querySelector('.list');
    statusEl = panel.querySelector('.status');
    previewEl = panel.querySelector('.pending');
    newRow = panel.querySelector('.newbox');
    newInput = newRow.querySelector('input');

    panel.querySelector('.x').addEventListener('click', () => hideAll());
    panel.querySelector('.opts').addEventListener('click', () => {
      try {
        chrome.runtime.openOptionsPage();
      } catch (err) {
        setStatus('右键扩展图标 → 选项，就能改服务地址和配对码');
      }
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

  function showPill() {
    ensureUi();
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = 0;
    }
    if (panel && !panel.hidden) return;
    pill.hidden = false;
  }

  function hideAll() {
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
      if (looksImage) showPill();
    },
    true,
  );

  document.addEventListener(
    'dragend',
    () => {
      lastImg = null;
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
    const src = pickSource(e.dataTransfer);
    if (!src) {
      ensureUi();
      pill.hidden = true;
      panel.hidden = false;
      setStatus('没识别到图片：试试直接拖图片本身，而不是链接或文字', 'err');
      void renderBoards();
      return;
    }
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
    if (!dt) return lastImgUrls.length ? { kind: 'urls', urls: lastImgUrls.slice(), name: nameFromUrl(lastImgUrls[0]) } : null;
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
    return { kind: 'urls', urls, name: nameFromUrl(urls[0]) };
  }

  /** 立即开始抓图：用户点画布时通常已经抓好，点了就能存 */
  function adoptPending(src) {
    ensureUi();
    const name = src.name || '网页图片';
    let promise;
    if (src.kind === 'file') {
      promise = new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ dataUrl: String(reader.result || '') });
        reader.onerror = () => resolve({ url: '' });
        reader.readAsDataURL(src.file);
      });
    } else {
      // 一律用截图保存：不再尝试下载原图，直接把这张图此刻显示的那块画面截下来
      promise = captureShot().then((dataUrl) =>
        dataUrl ? { dataUrl } : { error: lastShotError || '截图失败：把图片滚到可见处再拖一次' },
      );
    }
    pending = {
      name,
      promise,
      previewUrl: src.kind === 'file' ? '' : src.urls ? src.urls[src.urls.length - 1] : src.url,
      referer: location.href,
    };
    previewEl.hidden = false;
    const img = previewEl.querySelector('img');
    img.src = pending.previewUrl || '';
    previewEl.querySelector('.pname').textContent = name;
    previewEl.querySelector('.psub').textContent = '正在截图…';
    void promise.then((got) => {
      if (!pending) return;
      previewEl.querySelector('.psub').textContent = got.dataUrl ? '已截图，选个画布吧' : '截图失败，点行保存时会显示原因';
      if (got.dataUrl) img.src = got.dataUrl;
    });
  }

  async function openPanel() {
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
    listEl.innerHTML = '';
    const newRowEl = document.createElement('div');
    newRowEl.className = 'row new';
    newRowEl.dataset.new = '1';
    newRowEl.innerHTML =
      '<div class="ph">＋</div><div class="nm"><div class="n1">新建画布</div>' +
      `<div class="n2">存到 文档\\羽弈画布</div></div>`;
    listEl.appendChild(newRowEl);

    if (boards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'row';
      empty.innerHTML = '<div class="nm"><div class="n2">还没有最近看板，先新建一块吧</div></div>';
      listEl.appendChild(empty);
    }
    for (const b of boards) {
      const row = document.createElement('div');
      row.className = 'row';
      row.dataset.path = b.path;
      const thumb = b.thumb
        ? `<img src="${b.thumb}" alt="">`
        : '<div class="ph">▧</div>';
      row.innerHTML =
        `${thumb}<div class="nm"><div class="n1"></div>` +
        `<div class="n2">${b.imageCount || 0} 个图像 · ${timeAgo(b.mtime)}</div></div>`;
      row.querySelector('.n1').textContent = b.name || '未命名看板';
      listEl.appendChild(row);
    }
    if (!pending) setStatus('先选画布；图片会在你丢图或点行时保存');
    else setStatus('点一个画布，图就存进去');
  }

  async function saveTo(target) {
    if (!pending || saving) return;
    saving = true;
    setStatus('正在保存…');
    const got = await pending.promise;
    const base = Object.assign({ type: 'save', name: pending.name }, target);
    if (!got.dataUrl) {
      saving = false;
      setStatus(got.error || '截图失败：把图片滚动到可见区域后再拖一次', 'err');
      return;
    }
    const r = await send(Object.assign({}, base, { dataUrl: got.dataUrl }));
    saving = false;
    if (r.ok) {
      const nm = (r.target && r.target.name) || '画布';
      setStatus(r.created ? `已新建并存入「${nm}」` : `已截图存入「${nm}」`, 'ok');
      pending = null;
      window.setTimeout(() => hideAll(), 1200);
      return;
    }
    if (r.offline) setStatus('羽弈没启动：先打开羽弈再试', 'err');
    else if (r.authFailed) setStatus('配对码不对：羽弈「帮助」里重新复制', 'err');
    else setStatus(r.error || '保存失败', 'err');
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
      const t = e.composedPath ? e.composedPath()[0] : e.target;
      const inside = root.host && (t === root.host || (root.host.contains && root.host.contains(t)));
      if (panel && !panel.hidden && inside) {
        e.stopPropagation();
        hideAll();
      }
    },
    true,
  );
})();
