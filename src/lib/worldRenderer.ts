/**
 * 世界层单画布渲染器：整个看板的所有图片都绘制在同一张全屏 canvas 上，每帧一次绘制。
 *
 * 为什么这么做：软件渲染（无 GPU）下，浏览器的合成器要为每个独立图层付一遍全屏合成分，
 * 几十张图 = 几十次全屏 blit/缩采样，这才是「单图不卡、多图一缩放就卡」的根因。
 * 改成一张画布后，每帧只按视口裁剪绘制可见图片，像素成本与图片数量无关，
 * 只与屏幕上实际覆盖的面积有关。
 *
 * 交互（选中/拖拽/手柄/裁剪）仍由 DOM 节点负责，DOM 只画描边、不再画图。
 */
import type { BoardNode, DrawTool, Viewport } from '../types';
import { isDrawNode, isImageNode } from '../types';
import { drawStroke } from './stroke';
import { getBitmap, getFullBitmap, setEvictGuard } from './bitmapCache';
import type { SnapGuide } from './snapping';

export interface LiveBox {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rotation?: number;
}

/** 拖动/缩放/旋转过程中尚未提交到 store 的实时几何（避免每帧 setState）。 */
const live = new Map<string, LiveBox>();
/** 已解码、可直接同步 drawImage 的位图（避免每帧 await 一个 Promise）。 */
const ready = new Map<string, ImageBitmap>();
/** 正在解码中的 src，防止每帧重复发起请求造成无限 rAF 回调。 */
const waiting = new Set<string>();
/**
 * 每张图的 mip 链：[0]=原始解码位图（最多 3200 边），[1]=1/2，[2]=1/4，[3]=1/8。
 * 缩小时按目标像素选层级：既消掉大图直接缩小的闪烁/摩尔纹，也让采样源小到能进 CPU 缓存。
 */
const mips = new Map<string, (ImageBitmap | null)[]>();
/** 正在生成的 mip，key = src + 层级。 */
const mipBuilding = new Set<string>();
/** 上一帧真正画出来的图（用来禁止位图缓存淘汰它们）。 */
const hot = new Set<string>();

let canvasEl: HTMLCanvasElement | null = null;
let ctx2d: CanvasRenderingContext2D | null = null;
let dpr = 1;
let cssW = 0;
let cssH = 0;
let nodesGetter: () => BoardNode[] = () => [];
let vpGetter: () => Viewport = () => ({ x: 0, y: 0, scale: 1 });
let rafId = 0;
let pendingQuality: 'fast' | 'sharp' | null = null;
/** 只看标星：开启后非标星节点不参与绘制 */
let starOnly = false;

export function setWorldStarOnly(v: boolean) {
  starOnly = v;
}

/** 已经解码好的位图（供外部同步使用，比如拖出裁剪后的图）。 */
export function getReadyBitmap(src: string): ImageBitmap | undefined {
  return ready.get(src);
}

/** 拖动/缩放吸附时显示的辅助线（画布坐标） */
let snapGuides: SnapGuide[] = [];

export function setSnapGuides(guides: SnapGuide[]) {
  snapGuides = guides;
}

/** 正在拖动中的标注预览（还没提交成节点） */
let previewStroke: {
  tool: DrawTool;
  color: string;
  width: number;
  points: number[];
} | null = null;

export function setPreviewStroke(
  v: { tool: DrawTool; color: string; width: number; points: number[] } | null,
) {
  previewStroke = v;
}

export const worldDrawStats = {
  count: 0,
  total: 0,
  worst: 0,
  lastImages: 0,
  reset() {
    this.count = 0;
    this.total = 0;
    this.worst = 0;
    this.lastImages = 0;
  },
};

export function setLiveBox(id: string, patch: LiveBox) {
  const cur = live.get(id);
  if (cur) Object.assign(cur, patch);
  else live.set(id, { ...patch });
}

export function clearLiveBox(id?: string) {
  if (id) live.delete(id);
  else live.clear();
}

export function attachWorldCanvas(
  el: HTMLCanvasElement,
  getNodes: () => BoardNode[],
  getVp: () => Viewport,
) {
  canvasEl = el;
  // 色彩对齐：显示器支持广色域时，画布改用 display-p3 合成。
  // 这样 sRGB 图片会先转到 P3、再按显示器色彩配置输出，
  // 和系统看图软件（按 ICC 配置渲染）的观感更接近，不再整体偏暗。
  // 不支持时退回默认的 sRGB 画布，行为与之前完全一致。
  const supportsP3 =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('color', 'color(display-p3 1 0 0)');
  ctx2d = supportsP3
    ? (el.getContext('2d', { colorSpace: 'display-p3' }) ?? el.getContext('2d'))
    : el.getContext('2d');
  nodesGetter = getNodes;
  vpGetter = getVp;
  setEvictGuard((src) => hot.has(src));
}

export function detachWorldCanvas() {
  canvasEl = null;
  ctx2d = null;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  pendingQuality = null;
  hot.clear();
  setEvictGuard(null);
  for (const src of [...mips.keys()]) dropMips(src);
}

export function resizeWorldCanvas(w: number, h: number) {
  cssW = Math.max(1, Math.round(w));
  cssH = Math.max(1, Math.round(h));
  // 上限 1.5：软件光栅化的成本与物理像素数成正比，超过 1.5 倍的采样肉眼几乎无收益
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  if (!canvasEl) return;
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  if (canvasEl.width !== pw) canvasEl.width = pw;
  if (canvasEl.height !== ph) canvasEl.height = ph;
  drawWorldNow('sharp');
}

/**
 * 请求一次重绘。同一帧内多次请求只画一次。
 * 'fast' = 手势中（低质量插值，纯粹跟手）；'sharp' = 停手后（高质量，画一次）。
 */
export function requestWorldDraw(quality: 'fast' | 'sharp') {  // 手势中的 fast 优先级更高：即使已经排了一个 sharp，也要降级成 fast 先跟上手指
  if (pendingQuality !== 'fast') pendingQuality = quality;
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const q = pendingQuality ?? 'sharp';
    pendingQuality = null;
    draw(q);
  });
}

/** 立即绘制（调用方已经处在 rAF 里时用，省掉一帧延迟）。 */
export function drawWorldNow(quality: 'fast' | 'sharp') {
  pendingQuality = null;
  draw(quality);
}

function dropMips(src: string) {
  const chain = mips.get(src);
  if (!chain) return;
  for (let i = 1; i < chain.length; i++) {
    const b = chain[i];
    if (b) b.close();
  }
  mips.delete(src);
}

function requestBitmap(src: string): ImageBitmap | undefined {
  const hit = ready.get(src);
  if (hit) return hit;
  if (waiting.has(src)) return undefined;
  waiting.add(src);
  getBitmap(src)
    .then((bmp) => {
      waiting.delete(src);
      dropMips(src);
      ready.set(src, bmp);
      mips.set(src, [bmp, null, null, null]);
      requestWorldDraw('sharp');
    })
    .catch(() => {
      waiting.delete(src);
      // 失败也排一次重绘，避免占位块一直停在屏幕上
      requestWorldDraw('sharp');
    });
  return undefined;
}

/** 生成某一级 mip（异步、一次性），完成后自动重绘。 */
function buildMip(src: string, base: ImageBitmap, level: number) {
  const key = `${src}|${level}`;
  if (mipBuilding.has(key)) return;
  mipBuilding.add(key);
  const k = 1 << level;
  const w = Math.max(1, Math.round(base.width / k));
  const h = Math.max(1, Math.round(base.height / k));
  createImageBitmap(base, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })
    .then((bmp) => {
      mipBuilding.delete(key);
      const chain = mips.get(src);
      // 期间位图被 LRU 换掉了，就不要这条链了
      if (!chain || chain[0] !== base) {
        bmp.close();
        return;
      }
      chain[level] = bmp;
      requestWorldDraw('sharp');
    })
    .catch(() => mipBuilding.delete(key));
}

/**
 * 原分辨率位图：只有放大到超过缓存分辨率（MAX_SIDE）时才需要。
 * 停手后才触发（fast 时不请求），避免解码抢走手势的主线程。
 */
let fullSrc: string | null = null;
let fullBmp: ImageBitmap | null = null;
let fullLoading: string | null = null;

function requestFullBitmap(src: string): ImageBitmap | undefined {
  if (fullSrc === src && fullBmp) return fullBmp;
  if (fullLoading === src) return undefined;
  fullLoading = src;
  void getFullBitmap(src)
    .then((bmp) => {
      fullLoading = null;
      fullSrc = src;
      fullBmp = bmp;
      requestWorldDraw('sharp');
    })
    .catch(() => {
      fullLoading = null;
    });
  return undefined;
}

/**
 * 按需要的缩采样比例挑一层位图。
 * allowBuild=false（手势中）时只用已存在的层级，绝不在手势里做重活。
 */
function pickMip(src: string, base: ImageBitmap, ratio: number, allowBuild: boolean): ImageBitmap {
  let level = 0;
  if (ratio < 0.5) level = 1;
  if (ratio < 0.25) level = 2;
  if (ratio < 0.125) level = 3;
  if (level === 0) return base;
  const chain = mips.get(src);
  if (!chain) return base;
  const hit = chain[level];
  if (hit) return hit;
  if (allowBuild) buildMip(src, base, level);
  for (let i = level - 1; i >= 1; i--) {
    const b = chain[i];
    if (b) return b;
  }
  return base;
}

function draw(quality: 'fast' | 'sharp') {
  const ctx = ctx2d;
  if (!ctx || !canvasEl) return;
  if (cssW <= 0 || cssH <= 0) return;
  const t0 = performance.now();
  const vp = vpGetter();
  const s = vp.scale;
  const fast = quality === 'fast';

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.translate(vp.x, vp.y);
  ctx.scale(s, s);

  // 视口在世界坐标系里的矩形，用来剔除屏幕外图片（旋转节点用外接圆近似）
  const vx0 = -vp.x / s;
  const vy0 = -vp.y / s;
  const vx1 = vx0 + cssW / s;
  const vy1 = vy0 + cssH / s;

  const nodes = nodesGetter();
  hot.clear();
  let images = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!isImageNode(n)) continue;
    if (starOnly && !n.starred) continue;
    const l = live.get(n.id);
    const x = l?.x ?? n.x;
    const y = l?.y ?? n.y;
    const w = l?.w ?? n.w;
    const h = l?.h ?? n.h;
    const rot = l?.rotation ?? n.rotation;

    if (rot === 0) {
      if (x + w < vx0 || x > vx1 || y + h < vy0 || y > vy1) continue;
    } else {
      const cx = x + w / 2;
      const cy = y + h / 2;
      const r = Math.sqrt(w * w + h * h) / 2;
      if (cx + r < vx0 || cx - r > vx1 || cy + r < vy0 || cy - r > vy1) continue;
    }

    // 屏幕上不足 2 个物理像素的东西画了也看不见，直接跳过（缩到很远时能省掉大量 drawImage）
    const dstW = w * s * dpr;
    const dstH = h * s * dpr;
    if (dstW < 2 || dstH < 2) continue;

    // 标记为「热」：解码请求返回时若触发 LRU 淘汰，不能把这张正显示着的图关掉
    hot.add(n.src);

    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    if (n.flipH || n.flipV) ctx.scale(n.flipH ? -1 : 1, n.flipV ? -1 : 1);

    const base = requestBitmap(n.src);
    const alpha = n.opacity ?? 1;
    ctx.globalAlpha = alpha;
    if (!base) {
      // 还没解码完：先画个底色块，避免这块区域显示成网格背景
      ctx.fillStyle = '#262628';
      ctx.fillRect(-w / 2, -h / 2, w, h);
    } else {
      // 放大到超过缓存分辨率时，停手后取原图，拿到真正的 1:1 细节
      let src: ImageBitmap = base;
      if (!fast && dstW > base.width * 1.02 && n.naturalW > base.width + 8) {
        const full = requestFullBitmap(n.src);
        if (full) src = full;
      }
      const ratio = dstW / src.width;
      const bmp = src === base ? pickMip(n.src, base, ratio, !fast) : src;
      const c = n.crop;
      const sx = c ? c.x * bmp.width : 0;
      const sy = c ? c.y * bmp.height : 0;
      const sw = c ? Math.max(1, c.w * bmp.width) : bmp.width;
      const sh = c ? Math.max(1, c.h * bmp.height) : bmp.height;
      // 手势中一律 low（双线性，最省）；停手后只在放大/接近 1:1 时用 high（双三次），
      // 缩小已经有 mip 打底，medium 足够，能省掉停手那一帧的一大截双三次开销
      ctx.imageSmoothingQuality = fast ? 'low' : ratio >= 0.9 ? 'high' : 'medium';
      if (n.grayscale) ctx.filter = 'grayscale(1)';
      try {
        ctx.drawImage(bmp, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
        images++;
      } catch {
        if (src !== base) {
          // 原图位图被顶掉了：丢掉引用，下一帧退回缓存分辨率
          fullSrc = null;
          fullBmp = null;
        } else {
          // 位图可能已被位图缓存 LRU 关闭，丢掉引用后下一帧重新解码
          ready.delete(n.src);
          dropMips(n.src);
        }
      }
      if (n.grayscale) ctx.filter = 'none';
    }
    ctx.restore();
  }

  // 标注层：矢量描边直接在世界坐标系里画，缩放多少都清晰
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!isDrawNode(n)) continue;
    if (starOnly && !n.starred) continue;
    if (n.x + n.w < vx0 || n.x > vx1 || n.y + n.h < vy0 || n.y > vy1) continue;
    drawStroke(ctx, n);
  }
  if (previewStroke) drawStroke(ctx, previewStroke);

  // 吸附辅助线：线宽按视口反算，屏幕上恒为 1px，画在最上层
  if (snapGuides.length > 0) {
    ctx.strokeStyle = 'rgba(255,45,133,0.95)';
    ctx.lineWidth = 1 / s;
    ctx.beginPath();
    for (const g of snapGuides) {
      if (g.axis === 'x') {
        ctx.moveTo(g.at, g.from);
        ctx.lineTo(g.at, g.to);
      } else {
        ctx.moveTo(g.from, g.at);
        ctx.lineTo(g.to, g.at);
      }
    }
    ctx.stroke();
  }

  const dt = performance.now() - t0;
  const st = worldDrawStats;
  st.count++;
  st.total += dt;
  if (dt > st.worst) st.worst = dt;
  st.lastImages = images;
}
