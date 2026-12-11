import { useCallback, useEffect, useRef } from 'react';
import type { ImageNodeData } from '../types';
import { useBoard } from '../store';
import { getBitmap } from '../lib/bitmapCache';

interface Props {
  node: ImageNodeData;
  onClose: () => void;
}

/** 按当前节点的裁剪/翻转/灰度，把源图画进指定 canvas（目标像素尺寸由调用方决定）。 */
function paint(node: ImageNodeData, canvas: HTMLCanvasElement, cw: number, ch: number) {
  void getBitmap(node.src).then((bmp) => {
    const c = node.crop;
    const sx = c ? c.x * bmp.width : 0;
    const sy = c ? c.y * bmp.height : 0;
    const sw = c ? Math.max(1, c.w * bmp.width) : bmp.width;
    const sh = c ? Math.max(1, c.h * bmp.height) : bmp.height;
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    if (node.grayscale) ctx.filter = 'grayscale(1)';
    if (node.flipH || node.flipV) {
      ctx.translate(cw / 2, ch / 2);
      ctx.scale(node.flipH ? -1 : 1, node.flipV ? -1 : 1);
      ctx.translate(-cw / 2, -ch / 2);
    }
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, cw, ch);
  });
}

/**
 * 双击图片后的单图查看层：固定「适应窗口」显示，不支持缩放/平移，可复制图片到剪贴板。
 * 点击遮罩 / 关闭按钮 / Esc 退出；Ctrl+C 复制。
 * 这一层会把滚轮事件吃掉，画布不会跟着缩放。
 */
export function ImageViewer({ node, onClose }: Props) {
  const board = useBoard();
  const overlayRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 适应窗口绘制：窗口尺寸变化时重算，目标像素不超过源图像素
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const draw = async () => {
      const bmp = await getBitmap(node.src);
      if (cancelled) return;
      const c = node.crop;
      const sw = c ? Math.max(1, c.w * bmp.width) : bmp.width;
      const sh = c ? Math.max(1, c.h * bmp.height) : bmp.height;
      // 直接按窗口尺寸算可用空间（不读容器尺寸，避免 canvas 撑开容器导致的循环计算）
      const availW = Math.max(200, Math.floor(window.innerWidth * 0.9) - 32);
      const availH = Math.max(200, Math.floor(window.innerHeight * 0.9) - 96);
      const k = Math.min(availW / sw, availH / sh);
      const cssW = Math.max(1, Math.floor(sw * k));
      const cssH = Math.max(1, Math.floor(sh * k));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.min(Math.round(cssW * dpr), Math.round(sw)));
      const ch = Math.max(1, Math.min(Math.round(cssH * dpr), Math.round(sh)));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      paint(node, canvas, cw, ch);
    };
    void draw();
    window.addEventListener('resize', draw);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', draw);
    };
  }, [node.src, node.crop, node.flipH, node.flipV, node.grayscale]);

  // 滚轮：这一层不缩放，也不能让滚轮漏到画布去缩放背景
  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const blockWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener('wheel', blockWheel, { passive: false, capture: true });
    return () => el.removeEventListener('wheel', blockWheel, true);
  }, []);

  const copyImage = useCallback(async () => {
    try {
      // 统一在渲染进程用 canvas 按原图像素重绘成 PNG：
      // 既保留裁剪/灰度/翻转后的视觉效果，也避开 WebP 等格式在 nativeImage 里解码失败的问题
      const bmp = await getBitmap(node.src);
      const c = node.crop;
      const sx = c ? c.x * bmp.width : 0;
      const sy = c ? c.y * bmp.height : 0;
      const sw = c ? Math.max(1, Math.round(c.w * bmp.width)) : bmp.width;
      const sh = c ? Math.max(1, Math.round(c.h * bmp.height)) : bmp.height;
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建画布');
      ctx.imageSmoothingQuality = 'high';
      if (node.grayscale) ctx.filter = 'grayscale(1)';
      if (node.flipH || node.flipV) {
        ctx.translate(sw / 2, sh / 2);
        ctx.scale(node.flipH ? -1 : 1, node.flipV ? -1 : 1);
        ctx.translate(-sw / 2, -sh / 2);
      }
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png'),
      );
      const ok = await window.pureRefAPI.writeClipboardImage(await blob.arrayBuffer());
      board.showToast(ok ? `图片已复制到剪贴板（${sw}×${sh}）` : '复制失败：剪贴板写入被系统拒绝');
    } catch (e) {
      board.showToast(`复制失败：${(e as Error).message}`);
    }
  }, [node, board]);

  // 捕获阶段接管按键，避免 Ctrl+C 同时触发画布的裁剪快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        e.stopPropagation();
        void copyImage();
        return;
      }
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, copyImage]);

  return (
    <div
      ref={overlayRef}
      data-yuyi-viewer="1"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] max-w-[94vw] flex-col overflow-hidden rounded-lg border border-zinc-700 bg-[#161618] shadow-2xl">
        {/* 标题栏：文件名 + 关闭 */}
        <div className="flex shrink-0 items-center justify-between gap-6 border-b border-zinc-700/80 px-3 py-1.5">
          <span className="truncate text-[12px] text-zinc-300">{node.name}</span>
          <button
            className="shrink-0 rounded px-1.5 text-lg leading-none text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {/* 图片区：固定适应窗口显示，不缩放 */}
        <div className="flex min-h-0 flex-1 items-center justify-center p-3">
          <canvas ref={canvasRef} className="canvas-img block" />
        </div>

        {/* 操作栏 */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-zinc-700/80 px-3 py-2">
          <button
            className="rounded bg-sky-600 px-3 py-1 text-[12px] text-white hover:bg-sky-500"
            onClick={() => void copyImage()}
            title="复制图片到剪贴板 (Ctrl+C)"
          >
            复制图片
          </button>
          <button
            className="rounded bg-zinc-700 px-3 py-1 text-[12px] text-zinc-200 hover:bg-zinc-600"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
