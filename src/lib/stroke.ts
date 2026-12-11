import type { DrawNodeData } from '../types';

/** 单点/多点描边：把点连成路径（不负责 stroke，调用方统一处理）。 */
function pathOf(ctx: CanvasRenderingContext2D, n: Pick<DrawNodeData, 'tool' | 'points'>) {
  const p = n.points;
  ctx.beginPath();
  if (n.tool === 'pen' || n.tool === 'highlight') {
    if (p.length < 2) return false;
    ctx.moveTo(p[0], p[1]);
    if (p.length === 2) {
      // 点了一下：画个小圆点，否则什么都看不见
      ctx.lineTo(p[0] + 0.01, p[1]);
    }
    for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    return true;
  }
  const x0 = p[0];
  const y0 = p[1];
  const x1 = p[2] ?? x0;
  const y1 = p[3] ?? y0;
  if (n.tool === 'rect') {
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
  } else if (n.tool === 'ellipse') {
    ctx.ellipse(
      (x0 + x1) / 2,
      (y0 + y1) / 2,
      Math.abs(x1 - x0) / 2,
      Math.abs(y1 - y0) / 2,
      0,
      0,
      Math.PI * 2,
    );
  } else {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  }
  return true;
}

/** 把一条标注画到上下文里（世界画布和导出 PNG 共用）。 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  n: Pick<DrawNodeData, 'tool' | 'points' | 'color' | 'width'>,
) {
  const p = n.points;
  if (p.length < 2) return;
  ctx.save();
  ctx.strokeStyle = n.color;
  ctx.fillStyle = n.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = n.tool === 'highlight' ? n.width * 4 : n.width;
  if (n.tool === 'highlight') ctx.globalAlpha *= 0.3;
  if (!pathOf(ctx, n)) {
    ctx.restore();
    return;
  }
  ctx.stroke();

  // 箭头：在线段末端补一个实心三角头
  if (n.tool === 'arrow') {
    const x0 = p[0];
    const y0 = p[1];
    const x1 = p[2] ?? x0;
    const y1 = p[3] ?? y0;
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const len = Math.max(12, n.width * 5);
    const a1 = ang - Math.PI / 7;
    const a2 = ang + Math.PI / 7;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - len * Math.cos(a1), y1 - len * Math.sin(a1));
    ctx.lineTo(x1 - len * Math.cos(a2), y1 - len * Math.sin(a2));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function distToSeg(px: number, py: number, x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x0, py - y0);
  let t = ((px - x0) * dx + (py - y0) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

/** 橡皮：判断点击位置是否落在某条标注上。 */
export function strokeHit(n: DrawNodeData, x: number, y: number): boolean {
  const tol = Math.max(8, n.width * 1.5);
  const p = n.points;
  if (p.length < 2) return false;
  if (n.tool === 'pen' || n.tool === 'highlight' || n.tool === 'arrow') {
    if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= tol;
    for (let i = 0; i + 3 < p.length; i += 2) {
      if (distToSeg(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= tol) return true;
    }
    return false;
  }
  // 方框/圆圈：靠近边框或落在内部都算命中，擦起来更省事
  const x0 = Math.min(p[0], p[2] ?? p[0]);
  const x1 = Math.max(p[0], p[2] ?? p[0]);
  const y0 = Math.min(p[1], p[3] ?? p[1]);
  const y1 = Math.max(p[1], p[3] ?? p[1]);
  return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol;
}
