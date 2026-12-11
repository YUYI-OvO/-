import type { BoardNode, Viewport } from '../types';
import { nodeBox } from '../types';

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function deg2rad(d: number): number {
  return (d * Math.PI) / 180;
}

/** 把点 (px,py) 绕中心 (cx,cy) 旋转 deg 度（顺时针为正）。 */
export function rotatePoint(
  px: number,
  py: number,
  cx: number,
  cy: number,
  deg: number,
): { x: number; y: number } {
  const r = deg2rad(deg);
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/** 屏幕坐标 -> 画布坐标。 */
export function screenToCanvas(
  sx: number,
  sy: number,
  vp: Viewport,
): { x: number; y: number } {
  return { x: (sx - vp.x) / vp.scale, y: (sy - vp.y) / vp.scale };
}

/** 画布坐标 -> 屏幕坐标。 */
export function canvasToScreen(
  cx: number,
  cy: number,
  vp: Viewport,
): { x: number; y: number } {
  return { x: cx * vp.scale + vp.x, y: cy * vp.scale + vp.y };
}

/** 以屏幕点 (cx,cy) 为锚点缩放视口，保持锚点下的画布内容不动。 */
export function zoomAt(
  vp: Viewport,
  cx: number,
  cy: number,
  factor: number,
): Viewport {
  const next = clamp(vp.scale * factor, 0.05, 20);
  const k = next / vp.scale;
  return {
    scale: next,
    x: cx - (cx - vp.x) * k,
    y: cy - (cy - vp.y) * k,
  };
}

/** 所有节点的外接框；空画布返回 null。 */
export function bboxOfNodes(
  nodes: BoardNode[],
): { x: number; y: number; w: number; h: number } | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const b = nodeBox(n);
    // 旋转节点按外接框近似（取旋转后四个角的最大范围）
    if (n.rotation % 360 !== 0) {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const corners = [
        rotatePoint(b.x, b.y, cx, cy, n.rotation),
        rotatePoint(b.x + b.w, b.y, cx, cy, n.rotation),
        rotatePoint(b.x, b.y + b.h, cx, cy, n.rotation),
        rotatePoint(b.x + b.w, b.y + b.h, cx, cy, n.rotation),
      ];
      for (const c of corners) {
        minX = Math.min(minX, c.x);
        minY = Math.min(minY, c.y);
        maxX = Math.max(maxX, c.x);
        maxY = Math.max(maxY, c.y);
      }
    } else {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** 计算“适应窗口”视口：让所有节点刚好放进容器。 */
export function fitViewport(
  nodes: BoardNode[],
  containerW: number,
  containerH: number,
  padding = 48,
): Viewport {
  const box = bboxOfNodes(nodes);
  if (!box || box.w <= 0 || box.h <= 0) {
    return { x: containerW / 2, y: containerH / 2, scale: 1 };
  }
  const scale = clamp(
    Math.min(
      (containerW - padding * 2) / box.w,
      (containerH - padding * 2) / box.h,
    ),
    0.05,
    4,
  );
  return {
    scale,
    x: (containerW - box.w * scale) / 2 - box.x * scale,
    y: (containerH - box.h * scale) / 2 - box.y * scale,
  };
}

/** 矩形相交（用于框选）。 */
export function rectsIntersect(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
