import type { BoardDoc, BoardNode, Viewport } from '../types';
import { isDrawNode, isImageNode, isTextNode } from '../types';
import { bboxOfNodes } from './geometry';
import { drawStroke } from './stroke';
import { seedBitmap } from './bitmapCache';
import { noteWrapWidth, NOTE_MIN_CHARS, NOTE_PAD_X } from './noteWidth';

/**
 * 看板文件格式 .YUYI（本复刻自己的格式，不是 PureRef 官方 .pur）。
 *
 * 选择：图片以 base64 data URL 内嵌进 JSON。
 *   优点：一个文件就是一整块看板，换电脑、发给别人、备份都直接拷走，不会丢图；
 *         打开不需要原图还在，行为和 PureRef 官方 .pur 一致。
 *   缺点：图片一多文件就大（比如 20 张 2MB 的图 ≈ 55MB 的 json），保存/打开会慢一点；
 *         想省空间可以改存“相对路径引用”模式：把 src 换成相对路径字符串，
 *         打开时再按路径读图——代价是移动文件就丢图。切换点只在 serializeBoard /
 *         parseBoard 这两个函数里，渲染层不用改。
 */
export function serializeBoard(doc: BoardDoc): string {
  return JSON.stringify(doc, null, 2);
}

export function parseBoard(text: string): BoardDoc {
  const raw = JSON.parse(text) as Partial<BoardDoc>;
  if (raw.app !== 'pureref-clone' || !Array.isArray(raw.nodes)) {
    throw new Error('不是有效的 .YUYI 看板文件');
  }
  const nodes: BoardNode[] = raw.nodes
    .filter(
      (n): n is BoardNode =>
        !!n &&
        (n.type === 'image' || n.type === 'text' || n.type === 'draw') &&
        typeof n.id === 'string',
    )
    // 旧文件里可能存着过小的折行宽度（会把备注挤成一字一列），打开时清掉让它自适宽；
    // 顺带把废弃的 vertical 标记一并去掉，备注只保留横排
    .map((n) => {
      if (n.type !== 'text') return n;
      const out = { ...n } as Record<string, unknown>;
      if (typeof out.w === 'number' && out.w < n.fontSize * NOTE_MIN_CHARS + NOTE_PAD_X) delete out.w;
      delete out.vertical;
      return out as unknown as BoardNode;
    });
  const viewport: Viewport =
    raw.viewport && typeof raw.viewport.scale === 'number'
      ? raw.viewport
      : { x: 0, y: 0, scale: 1 };
  return {
    app: 'pureref-clone',
    version: 1,
    name: typeof raw.name === 'string' ? raw.name : '未命名看板',
    viewport,
    nodes,
  };
}

export function emptyBoard(name = '未命名看板'): BoardDoc {
  return {
    app: 'pureref-clone',
    version: 1,
    name,
    viewport: { x: 0, y: 0, scale: 1 },
    nodes: [],
  };
}

export interface LoadedImage {
  name: string;
  dataUrl: string;
  naturalW: number;
  naturalH: number;
}

/** data URL -> 读出图片原始像素尺寸；超大图按 PureRef 的“自动优化”思路降采样，避免每次缩放都重解码巨图。 */
const LIMIT = 3200;

/** canvas 编码成 data URL：用异步的 toBlob 代替同步 toDataURL，避免导入大图时主线程被编码卡住。 */
function canvasToDataUrl(canvas: HTMLCanvasElement, type: string, quality: number): Promise<string> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (b) => {
        if (!b) {
          resolve('');
          return;
        }
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result));
        rd.onerror = () => resolve('');
        rd.readAsDataURL(b);
      },
      type,
      quality,
    );
  });
}

export async function loadImageInfo(dataUrl: string, name: string, preserveOriginal = false): Promise<LoadedImage> {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const maxSide = Math.max(bmp.width, bmp.height);
  if (preserveOriginal || maxSide <= LIMIT) {
    // 直接把这次解码出来的位图交给渲染缓存，渲染时就不用再解码一遍
    seedBitmap(dataUrl, bmp);
    return { name, dataUrl, naturalW: bmp.width, naturalH: bmp.height };
  }
  const k = LIMIT / maxSide;
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const nw = bmp.width;
    const nh = bmp.height;
    bmp.close();
    return { name, dataUrl, naturalW: nw, naturalH: nh };
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  // webp 支持透明通道，体积和画质都比 PNG 划算；只有确实更小时才替换
  const small = await canvasToDataUrl(canvas, 'image/webp', 0.92);
  if (small && small.length < dataUrl.length) {
    return { name, dataUrl: small, naturalW: w, naturalH: h };
  }
  return { name, dataUrl, naturalW: w, naturalH: h };
}

/**
 * 把整块看板拼合成一张 PNG（导出用）。
 * 按节点实际变换绘制：裁剪、旋转、翻转、灰度、文字都还原。
 * scale = 输出倍率（2 = 两倍清晰度）。
 */
export async function renderBoardToPng(
  nodes: BoardNode[],
  scale = 2,
): Promise<Blob> {
  const box = bboxOfNodes(nodes);
  if (!box) throw new Error('画布上没有内容可导出');
  const pad = 16;
  const outW = Math.max(1, Math.round((box.w + pad * 2) * scale));
  const outH = Math.max(1, Math.round((box.h + pad * 2) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布');
  ctx.fillStyle = '#1b1b1d';
  ctx.fillRect(0, 0, outW, outH);

  const load = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('导出时图片加载失败'));
      img.src = src;
    });

  for (const node of nodes) {
    const ox = (box.x - pad) * scale;
    const oy = (box.y - pad) * scale;
    if (isImageNode(node)) {
      const img = await load(node.src);
      ctx.save();
      // 移到节点中心再旋转 / 翻转
      const cx = (node.x + node.w / 2) * scale - ox;
      const cy = (node.y + node.h / 2) * scale - oy;
      ctx.translate(cx, cy);
      ctx.rotate((node.rotation * Math.PI) / 180);
      ctx.scale(node.flipH ? -1 : 1, node.flipV ? -1 : 1);
      ctx.globalAlpha = node.opacity ?? 1;
      if (node.grayscale) {
        try {
          ctx.filter = 'grayscale(1)';
        } catch {
          /* 旧内核不支持 filter 时直接跳过 */
        }
      }
      const dw = node.w * scale;
      const dh = node.h * scale;
      if (node.crop) {
        const sx = node.crop.x * img.naturalWidth;
        const sy = node.crop.y * img.naturalHeight;
        const sw = node.crop.w * img.naturalWidth;
        const sh = node.crop.h * img.naturalHeight;
        ctx.drawImage(img, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
      } else {
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      }
      ctx.restore();
    } else if (isTextNode(node)) {
      ctx.save();
      ctx.translate(node.x * scale - ox, node.y * scale - oy);
      ctx.rotate((node.rotation * Math.PI) / 180);
      ctx.fillStyle = node.color;
      const fs = node.fontSize * scale;
      ctx.font = `${fs}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      ctx.textBaseline = 'top';
      // 拉过宽度的备注要按宽度折行，否则导出的图和画布上看到的不一样
      const wrapPx = noteWrapWidth(node);
      const maxW = wrapPx ? (wrapPx - NOTE_PAD_X) * scale : 0;
      const lines: string[] = [];
      for (const para of node.text.split('\n')) {
        if (!maxW) {
          lines.push(para);
          continue;
        }
        let cur = '';
        for (const ch of para) {
          if (cur && ctx.measureText(cur + ch).width > maxW) {
            lines.push(cur);
            cur = ch;
          } else {
            cur += ch;
          }
        }
        lines.push(cur);
      }
      const offX = wrapPx ? (NOTE_PAD_X / 2) * scale : 0;
      const offY = wrapPx ? 8 * scale : 0;
      lines.forEach((line, i) => {
        ctx.fillText(line, offX, offY + i * fs * 1.4);
      });
      ctx.restore();
    }
  }

  // 标注单独一遍，保证盖在所有图片上面
  const ox2 = (box.x - pad) * scale;
  const oy2 = (box.y - pad) * scale;
  for (const node of nodes) {
    if (!isDrawNode(node)) continue;
    ctx.save();
    ctx.translate(-ox2, -oy2);
    ctx.scale(scale, scale);
    drawStroke(ctx, node);
    ctx.restore();
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))),
      'image/png',
    );
  });
}
