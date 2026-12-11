/**
 * 节点吸附：拖动/缩放时把「左/中/右」与「上/中/下」六条线对齐到其他节点的同位置线。
 * 阈值按屏幕像素传入（内部已换算到画布坐标），命中后返回补偿位移与用于绘制辅助线的位置。
 */

export interface SnapBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** axis: 'x' = 竖直辅助线（对齐 x 坐标）；'y' = 水平辅助线（对齐 y 坐标） */
export interface SnapGuide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

export interface SnapMoveResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

const EPS = 0.01;

const xs = (b: SnapBox) => [b.x, b.x + b.w / 2, b.x + b.w];
const ys = (b: SnapBox) => [b.y, b.y + b.h / 2, b.y + b.h];

/** 相邻两条线里挑最近的一条命中（阈值内），返回目标线坐标。 */
function nearestLine(moving: number[], targets: SnapBox[], threshold: number, axis: 'x' | 'y') {
  let bestValue: number | null = null;
  let bestDist = Infinity;
  for (const t of targets) {
    const lines = axis === 'x' ? xs(t) : ys(t);
    for (const m of moving) {
      for (const v of lines) {
        const d = Math.abs(v - m);
        if (d <= threshold && d < bestDist) {
          bestDist = d;
          bestValue = v;
        }
      }
    }
  }
  return bestValue;
}

/** 拖动整体吸附：传入移动后的外接框，返回需要补上的位移。 */
export function snapMove(box: SnapBox, targets: SnapBox[], threshold: number): SnapMoveResult {
  if (targets.length === 0) return { dx: 0, dy: 0, guides: [] };

  let dx = 0;
  let dy = 0;
  const bx = nearestLine(xs(box), targets, threshold, 'x');
  if (bx !== null) dx = bx - nearestSelfLine(box, bx, 'x');
  const by = nearestLine(ys(box), targets, threshold, 'y');
  if (by !== null) dy = by - nearestSelfLine(box, by, 'y');

  // 补齐辅助线：把所有和命中线重合的目标节点都连起来
  const moved: SnapBox = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
  const guides: SnapGuide[] = [];
  if (bx !== null) {
    for (const t of targets) {
      if (xs(t).some((v) => Math.abs(v - bx) <= EPS)) {
        guides.push({
          axis: 'x',
          at: bx,
          from: Math.min(moved.y, t.y),
          to: Math.max(moved.y + moved.h, t.y + t.h),
        });
      }
    }
  }
  if (by !== null) {
    for (const t of targets) {
      if (ys(t).some((v) => Math.abs(v - by) <= EPS)) {
        guides.push({
          axis: 'y',
          at: by,
          from: Math.min(moved.x, t.x),
          to: Math.max(moved.x + moved.w, t.x + t.w),
        });
      }
    }
  }
  return { dx, dy, guides };
}

/** 找出移动框里最靠近目标线的那条自线，用于算补偿量。 */
function nearestSelfLine(box: SnapBox, target: number, axis: 'x' | 'y') {
  const lines = axis === 'x' ? xs(box) : ys(box);
  let best = lines[0];
  for (const v of lines) if (Math.abs(target - v) < Math.abs(target - best)) best = v;
  return best;
}

/**
 * 等比缩放的吸附：比例是锁死的，所以不能单独挪一条边，
 * 反解出新的等比系数 k，让正在拖的那条边正好落在目标线上（横竖各算一次，取更近的）。
 */
export function snapUniformResize(
  start: SnapBox,
  kind: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw',
  k: number,
  targets: SnapBox[],
  threshold: number,
  minSize = 20,
): { k: number; guides: SnapGuide[] } {
  if (targets.length === 0) return { k, guides: [] };
  const w = start.w * k;
  const h = start.h * k;
  const left = start.x + start.w - w;
  const top = start.y + start.h - h;
  const right = start.x + w;
  const bottom = start.y + h;

  let bestK = k;
  let bestDist = Infinity;
  let bestAxis: 'x' | 'y' = 'x';
  let bestAt = 0;

  const consider = (axis: 'x' | 'y', edge: number, at: number, size: number, base: number) => {
    if (size < minSize) return;
    const dist = Math.abs(at - edge);
    if (dist > threshold || dist >= bestDist) return;
    bestDist = dist;
    bestAxis = axis;
    bestAt = at;
    bestK = size / base;
  };

  for (const t of targets) {
    if (kind.includes('e')) for (const v of xs(t)) consider('x', right, v, v - start.x, start.w);
    if (kind.includes('w')) for (const v of xs(t)) consider('x', left, v, start.x + start.w - v, start.w);
    if (kind.includes('s')) for (const v of ys(t)) consider('y', bottom, v, v - start.y, start.h);
    if (kind.includes('n')) for (const v of ys(t)) consider('y', top, v, start.y + start.h - v, start.h);
  }
  if (bestDist === Infinity) return { k, guides: [] };

  // 辅助线：把所有和这条线重合的目标节点都连起来
  const box: SnapBox = {
    x: kind.includes('w') ? start.x + start.w - start.w * bestK : start.x,
    y: kind.includes('n') ? start.y + start.h - start.h * bestK : start.y,
    w: start.w * bestK,
    h: start.h * bestK,
  };
  const guides: SnapGuide[] = [];
  for (const t of targets) {
    if (bestAxis === 'x') {
      if (!xs(t).some((v) => Math.abs(v - bestAt) <= EPS)) continue;
      guides.push({
        axis: 'x',
        at: bestAt,
        from: Math.min(box.y, t.y),
        to: Math.max(box.y + box.h, t.y + t.h),
      });
    } else {
      if (!ys(t).some((v) => Math.abs(v - bestAt) <= EPS)) continue;
      guides.push({
        axis: 'y',
        at: bestAt,
        from: Math.min(box.x, t.x),
        to: Math.max(box.x + box.w, t.x + t.w),
      });
    }
  }
  return { k: bestK, guides };
}

/**
 * 单边缩放吸附：只让正在拖的那条边去对齐目标线，锚点边保持不动。
 * kind 是手柄方向：e/w 改宽，n/s 改高；角手柄（ne/nw/se/sw）两条边分别吸。
 */
export function snapResize(
  box: SnapBox,
  kind: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw',
  targets: SnapBox[],
  threshold: number,
  minSize = 20,
): { box: SnapBox; guides: SnapGuide[] } {
  let out: SnapBox = { ...box };
  const guides: SnapGuide[] = [];
  if (targets.length === 0) return { box: out, guides };

  // 角手柄：横竖两条边各吸一次，互不影响
  if (kind.includes('e') || kind.includes('w')) {
    const r = snapEdge(out, kind.includes('e') ? 'e' : 'w', targets, threshold, minSize);
    out = r.box;
    guides.push(...r.guides);
  }
  if (kind.includes('n') || kind.includes('s')) {
    const r = snapEdge(out, kind.includes('s') ? 's' : 'n', targets, threshold, minSize);
    out = r.box;
    guides.push(...r.guides);
  }
  return { box: out, guides };
}

/** 单条边的吸附：把一个方向的手柄对齐到最近的目标线。 */
function snapEdge(
  box: SnapBox,
  kind: 'n' | 's' | 'e' | 'w',
  targets: SnapBox[],
  threshold: number,
  minSize: number,
): { box: SnapBox; guides: SnapGuide[] } {
  const out: SnapBox = { ...box };
  const guides: SnapGuide[] = [];

  const horiz = kind === 'e' || kind === 'w';
  const movingEdge = horiz
    ? kind === 'e'
      ? box.x + box.w
      : box.x
    : kind === 's'
      ? box.y + box.h
      : box.y;

  let at: number | null = null;
  let bestDist = Infinity;
  for (const t of targets) {
    const lines = horiz ? xs(t) : ys(t);
    for (const v of lines) {
      const d = Math.abs(v - movingEdge);
      if (d <= threshold && d < bestDist) {
        bestDist = d;
        at = v;
      }
    }
  }
  if (at === null) return { box: out, guides };

  if (kind === 'e') {
    if (at - box.x < minSize) return { box: out, guides };
    out.w = at - box.x;
  } else if (kind === 'w') {
    if (box.x + box.w - at < minSize) return { box: out, guides };
    out.x = at;
    out.w = box.x + box.w - at;
  } else if (kind === 's') {
    if (at - box.y < minSize) return { box: out, guides };
    out.h = at - box.y;
  } else {
    if (box.y + box.h - at < minSize) return { box: out, guides };
    out.y = at;
    out.h = box.y + box.h - at;
  }

  for (const t of targets) {
    const lines = horiz ? xs(t) : ys(t);
    if (!lines.some((v) => Math.abs(v - at) <= EPS)) continue;
    guides.push(
      horiz
        ? {
            axis: 'x',
            at,
            from: Math.min(out.y, t.y),
            to: Math.max(out.y + out.h, t.y + t.h),
          }
        : {
            axis: 'y',
            at,
            from: Math.min(out.x, t.x),
            to: Math.max(out.x + out.w, t.x + t.w),
          },
    );
  }
  return { box: out, guides };
}
