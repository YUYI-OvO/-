/**
 * 图片解码缓存：每张图只解码一次成 ImageBitmap 并缓存，缩放/平移时从缓存 blit，
 * 避免软件渲染下 transform scale 变化导致 <img> 按新 raster scale 重复解码大图。
 *
 * 内存控制：LRU 淘汰，超过预算时关闭最久未用的位图（bitmap.close()）。
 * 解码时最长边封顶 MAX_SIDE，防止几千像素的大图把内存撑爆。
 */

const MAX_SIDE = 4096;
const BUDGET_BYTES = 768 * 1024 * 1024;

interface Entry {
  bitmap: ImageBitmap;
  bytes: number;
  lastUsed: number;
}

const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<ImageBitmap>>();
let totalBytes = 0;

/**
 * 解码并发上限：一次导入几十张图时，如果全部同时 decode，
 * 内存和 CPU 会在同一瞬间被抢满，界面就卡住一下。
 * 限成 3 个并发，解码依然是全速的（解码本身在别的线程），但不会把主线程/内存打爆。
 */
const MAX_CONCURRENT_DECODE = 3;
let decoding = 0;
const decodeQueue: (() => void)[] = [];

function limitedDecode(src: string): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    const start = () => {
      decoding++;
      decode(src)
        .then((bmp) => {
          decoding--;
          const n = decodeQueue.shift();
          if (n) n();
          resolve(bmp);
        })
        .catch((e) => {
          decoding--;
          const n = decodeQueue.shift();
          if (n) n();
          reject(e);
        });
    };
    if (decoding < MAX_CONCURRENT_DECODE) start();
    else decodeQueue.push(start);
  });
}

async function decode(src: string): Promise<ImageBitmap> {
  const blob = await (await fetch(src)).blob();
  const bmp0 = await createImageBitmap(blob);
  const maxSide = Math.max(bmp0.width, bmp0.height);
  if (maxSide <= MAX_SIDE) return bmp0;
  const k = MAX_SIDE / maxSide;
  const w = Math.max(1, Math.round(bmp0.width * k));
  const h = Math.max(1, Math.round(bmp0.height * k));
  const bmp1 = await createImageBitmap(bmp0, {
    resizeWidth: w,
    resizeHeight: h,
    resizeQuality: 'high',
  });
  bmp0.close();
  return bmp1;
}

/**
 * 淘汰保护：渲染器把「当前屏幕上正在画的图」注册进来，这些位图不允许被淘汰。
 * 否则 LRU 可能把正在显示的图关掉，下一帧 drawImage 直接抛错 → 重新解码 → 卡一下、
 * 图还会闪一下（图多 + 大图时最容易踩到）。
 */
let evictGuard: ((src: string) => boolean) | null = null;

export function setEvictGuard(fn: ((src: string) => boolean) | null) {
  evictGuard = fn;
}

function evictIfNeeded() {
  if (totalBytes <= BUDGET_BYTES) return;
  const entries = [...cache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [src, e] of entries) {
    if (totalBytes <= BUDGET_BYTES * 0.8) break;
    if (evictGuard && evictGuard(src)) continue;
    cache.delete(src);
    totalBytes -= e.bytes;
    e.bitmap.close();
  }
}

/**
 * 把外部已经解码好的位图直接塞进缓存（导入图片时复用那次解码，避免再解码一遍）。
 * 同一 src 已有内容或正在解码时不覆盖。
 */
export function seedBitmap(src: string, bitmap: ImageBitmap) {
  if (cache.has(src) || pending.has(src)) return;
  const bytes = bitmap.width * bitmap.height * 4;
  cache.set(src, { bitmap, bytes, lastUsed: performance.now() });
  totalBytes += bytes;
  evictIfNeeded();
}

/** 取缓存的解码位图；未缓存则解码后入缓存。同一 src 并发只解码一次。 */
export function getBitmap(src: string): Promise<ImageBitmap> {
  const hit = cache.get(src);
  if (hit) {
    hit.lastUsed = performance.now();
    return Promise.resolve(hit.bitmap);
  }
  let p = pending.get(src);
  if (!p) {
    p = limitedDecode(src).then((bitmap) => {
      const bytes = bitmap.width * bitmap.height * 4;
      cache.set(src, { bitmap, bytes, lastUsed: performance.now() });
      totalBytes += bytes;
      pending.delete(src);
      evictIfNeeded();
      return bitmap;
    });
    // 解码失败也要把 pending 清掉，否则这张图永远等不到结果
    p.catch(() => pending.delete(src));
    pending.set(src, p);
  }
  return p;
}

/**
 * 原分辨率位图：只在放大到需要超过 MAX_SIDE 的细节时才用。
 * 只保留一张（最近请求的那张），避免几张大图把内存吃穿。
 */
const fullCache = new Map<string, ImageBitmap>();

export async function getFullBitmap(src: string): Promise<ImageBitmap> {
  const hit = fullCache.get(src);
  if (hit) return hit;
  const blob = await (await fetch(src)).blob();
  const bmp = await createImageBitmap(blob);
  for (const [k, v] of [...fullCache]) {
    fullCache.delete(k);
    v.close();
  }
  fullCache.set(src, bmp);
  return bmp;
}
