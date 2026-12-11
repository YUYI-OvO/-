import { memo, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { CropRect, ImageNodeData } from '../types';
import { isDrawNode, nodeBox } from '../types';
import { useBoard } from '../store';
import { trackPointer } from '../lib/drag';
import { bboxOfNodes, clamp, rotatePoint } from '../lib/geometry';
import { snapMove, snapUniformResize } from '../lib/snapping';
import {
  clearLiveBox,
  getReadyBitmap,
  requestWorldDraw,
  setLiveBox,
  setSnapGuides,
} from '../lib/worldRenderer';

interface Props {
  node: ImageNodeData;
  selected: boolean;
  onContextMenu: (e: React.MouseEvent, id: string) => void;
  onOpenViewer: (id: string) => void;
}

type HandleKind =
  | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
  | 'rotate';

// 锚点用百分比：手柄元素自身以中心对准这些点，再按 1/缩放 反向补偿，
// 这样不管画布缩到多小，手柄在屏幕上都是同样大小、同样好点。
const HANDLE_POS: Record<Exclude<HandleKind, 'rotate'>, { left: string; top: string; cursor: string }> = {
  nw: { left: '0%', top: '0%', cursor: 'nwse-resize' },
  n: { left: '50%', top: '0%', cursor: 'ns-resize' },
  ne: { left: '100%', top: '0%', cursor: 'nesw-resize' },
  e: { left: '100%', top: '50%', cursor: 'ew-resize' },
  se: { left: '100%', top: '100%', cursor: 'nwse-resize' },
  s: { left: '50%', top: '100%', cursor: 'ns-resize' },
  sw: { left: '0%', top: '100%', cursor: 'nesw-resize' },
  w: { left: '0%', top: '50%', cursor: 'ew-resize' },
};

// 缩放用的手柄：只留四个角。边上的手柄只能单独改一个方向，
// 和「比例锁定」冲突，看着也乱，所以都不放出来。
const RESIZE_HANDLES: Exclude<HandleKind, 'rotate'>[] = ['nw', 'ne', 'se', 'sw'];

/**
 * 拖出前先生成当前可见内容的 data URL：裁剪/翻转要体现在拖出去的文件里。
 * 全同步完成（拖拽必须在 dragstart 当帧启动），位图没准备好就退回原图。
 */
function dragOutDataUrl(node: ImageNodeData): string {
  if (!node.crop && !node.flipH && !node.flipV) return node.src;
  const bmp = getReadyBitmap(node.src);
  if (!bmp) return node.src;
  const c = node.crop;
  const sx = c ? c.x * bmp.width : 0;
  const sy = c ? c.y * bmp.height : 0;
  const sw = c ? Math.max(1, c.w * bmp.width) : bmp.width;
  const sh = c ? Math.max(1, c.h * bmp.height) : bmp.height;
  const cw = Math.max(1, Math.round(sw));
  const ch = Math.max(1, Math.round(sh));
  // 太大的图转 PNG 会卡住界面，这种情况宁可拖原图
  if (cw * ch > 16_000_000) return node.src;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return node.src;
  if (node.flipH || node.flipV) {
    ctx.translate(cw / 2, ch / 2);
    ctx.scale(node.flipH ? -1 : 1, node.flipV ? -1 : 1);
    ctx.translate(-cw / 2, -ch / 2);
  }
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, cw, ch);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return node.src;
  }
}

function ImageNodeViewInner({ node, selected, onContextMenu, onOpenViewer }: Props) {
  const board = useBoard();
  const elRef = useRef<HTMLDivElement>(null);
  // 当前这次按下是否是「Alt + 拖出到外部软件」
  const dragOutRef = useRef(false);
  const cropping = board.croppingId === node.id;
  const [cropDraft, setCropDraft] = useState<CropRect | null>(null);
  // 手柄的反向缩放倍率：画布缩得越小，手柄在画布坐标里就越大，屏幕上尺寸恒定
  const inv = Math.min(1 / (board.viewport.scale || 1), 6);

  // 注册/注销元素引用（拖动时直接改 DOM 用）
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    board.nodeEls.current.set(node.id, el);
    return () => {
      board.nodeEls.current.delete(node.id);
    };
  }, [node.id, board.nodeEls]);

  // 进入裁剪模式时从「当前可见内容」整块开始：已经裁过的图，草稿铺满节点框，
  // 确认时再按比例叠加到已有裁剪上（裁剪分数始终相对原图）
  useEffect(() => {
    if (cropping) setCropDraft({ x: 0, y: 0, w: 1, h: 1 });
    else setCropDraft(null);
  }, [cropping]);

  const nodeTransform = (x: number, y: number, rot: number) =>
    `translate(${x}px, ${y}px) rotate(${rot}deg)`;

  /** 节点主体 pointerdown：选中 + 拖动（transform 直写，不走 React 重渲染）。 */
  const onBodyPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    if (board.editingTextId) return;
    if (cropping) return; // 裁剪模式下主体不拖动
    e.stopPropagation();

    // Alt + 拖拽 = 把图片拖到 Photoshop / 微信等外部软件。
    // 只在按住 Alt 的这一下临时把元素标成 draggable，普通拖动完全不受影响。
    if (e.altKey) {
      const el = elRef.current;
      if (el) {
        if (!board.selection.includes(node.id)) board.selectNode(node.id, false);
        el.draggable = true;
        dragOutRef.current = true;
        const reset = () => {
          el.draggable = false;
          dragOutRef.current = false;
          window.removeEventListener('pointerup', reset);
          window.removeEventListener('pointercancel', reset);
        };
        window.addEventListener('pointerup', reset);
        window.addEventListener('pointercancel', reset);
      }
      return;
    }

    const isMulti = board.selection.includes(node.id);
    if (!isMulti) board.selectNode(node.id, e.shiftKey);
    if (node.locked) return;

    // 拖动范围：多选时整组拖动；单击命中的是分组节点时也带上整组
    const movedIds = isMulti
      ? board.selection
      : node.groupId
        ? board.nodes.filter((n) => n.groupId === node.groupId).map((n) => n.id)
        : [node.id];
    const starts = new Map<string, { x: number; y: number }>();
    for (const n of board.nodes) {
      if (movedIds.includes(n.id) && !n.locked) starts.set(n.id, { x: n.x, y: n.y });
    }
    const scale = board.viewport.scale;
    const els = new Map<string, HTMLDivElement>();
    for (const id of starts.keys()) {
      const el = board.nodeEls.current.get(id);
      if (el) els.set(id, el);
    }

    // 吸附：以整组（多选/分组）的外接框去对齐其他节点的边与中线
    const hitIds = new Set(starts.keys());
    const moving = board.nodes.filter((n) => hitIds.has(n.id));
    const union = bboxOfNodes(moving) ?? { x: node.x, y: node.y, w: node.w, h: node.h };
    const targets = board.nodes
      .filter((n) => !hitIds.has(n.id) && !isDrawNode(n) && !(board.starOnly && !n.starred))
      .map((n) => nodeBox(n));
    const snapThreshold = 8 / scale; // 屏幕 8px 以内吸附
    const resolve = (dx: number, dy: number, ev: { ctrlKey: boolean; metaKey: boolean }) => {
      // 按住 Ctrl / Cmd 临时关闭吸附（和 PS 一致）
      if (ev.ctrlKey || ev.metaKey) {
        return { cx: dx / scale, cy: dy / scale, guides: [] };
      }
      const s = snapMove(
        { x: union.x + dx / scale, y: union.y + dy / scale, w: union.w, h: union.h },
        targets,
        snapThreshold,
      );
      return { cx: dx / scale + s.dx, cy: dy / scale + s.dy, guides: s.guides };
    };

    trackPointer(
      e,
      (dx, dy, ev) => {
        const { cx, cy, guides } = resolve(dx, dy, ev);
        setSnapGuides(guides);
        for (const [id, s] of starts) {
          const el = els.get(id);
          const n = board.nodes.find((x) => x.id === id);
          if (!el || !n) continue;
          el.style.transform = nodeTransform(s.x + cx, s.y + cy, n.rotation);
          setLiveBox(id, { x: s.x + cx, y: s.y + cy });
        }
        // 图片本身在共享画布上，必须跟着实时几何重绘（低质量，优先跟手）
        requestWorldDraw('fast');
      },
      (ev) => {
        const rdx = ev.clientX - e.clientX;
        const rdy = ev.clientY - e.clientY;
        // 只是点了一下没有拖动：不做吸附，避免图片被“吸”走
        if (Math.abs(rdx) < 0.5 && Math.abs(rdy) < 0.5) {
          setSnapGuides([]);
          clearLiveBox();
          // 没动过：把直写样式复位，避免残留
          for (const [id] of starts) {
            const el = els.get(id);
            const n = board.nodes.find((x) => x.id === id);
            if (el && n) el.style.transform = nodeTransform(n.x, n.y, n.rotation);
          }
          requestWorldDraw('sharp');
          return;
        }
        const { cx, cy } = resolve(rdx, rdy, ev);
        const updates: { id: string; patch: Partial<typeof node> }[] = [];
        for (const [id, s] of starts) {
          updates.push({ id, patch: { x: s.x + cx, y: s.y + cy } });
        }
        setSnapGuides([]);
        board.updateNodes(updates);
      },
    );
  };

  /** 缩放手柄拖动。角手柄等比，边手柄自由拉伸。 */
  const onHandlePointerDown = (e: ReactPointerEvent, kind: HandleKind) => {
    e.stopPropagation();
    e.preventDefault();
    if (node.locked) return;
    const el = elRef.current;
    if (!el) return;
    const scale = board.viewport.scale;
    const startBox = { x: node.x, y: node.y, w: node.w, h: node.h };
    const startRot = node.rotation;

    if (kind === 'rotate') {
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      trackPointer(
        e,
        (_dx, _dy, ev) => {
          let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
          if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
          el.style.transform = nodeTransform(node.x, node.y, deg);
          setLiveBox(node.id, { rotation: deg });
          requestWorldDraw('fast');
        },
        (ev) => {
          let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
          if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
          // 不在这里清 live：等 board.nodes 落地后由画布层统一清，
          // 避免清掉后、新坐标生效前画出「回弹一帧」
          board.updateNode(node.id, { rotation: Math.round(deg * 10) / 10 });
        },
      );
      return;
    }

    // 缩放吸附目标：旋转过的节点局部坐标和世界轴不一致，不做吸附
    const targets =
      startRot === 0
        ? board.nodes
            .filter((n) => n.id !== node.id && !isDrawNode(n) && !(board.starOnly && !n.starred))
            .map((n) => nodeBox(n))
        : [];
    trackPointer(
      e,
      (dx, dy, ev) => {
        // 屏幕位移 -> 画布位移 -> 反向旋转到节点局部坐标
        const cdx = dx / scale;
        const cdy = dy / scale;
        const local = rotatePoint(cdx, cdy, 0, 0, -startRot);
        let { w, h } = startBox;
        const min = 20;
        // 以对角为锚点：拖动角时，锚点不动
        if (kind.includes('e')) {
          w = Math.max(min, startBox.w + local.x);
        }
        if (kind.includes('w')) {
          w = Math.max(min, startBox.w - local.x);
        }
        if (kind.includes('s')) {
          h = Math.max(min, startBox.h + local.y);
        }
        if (kind.includes('n')) {
          h = Math.max(min, startBox.h - local.y);
        }
        // 比例锁死：取变化更大的一边当统一系数，任何手柄都不会把图拉变形
        const kw = w / startBox.w;
        const kh = h / startBox.h;
        let k = Math.abs(kw - 1) >= Math.abs(kh - 1) ? kw : kh;
        k = Math.max(k, min / Math.min(startBox.w, startBox.h));
        // 吸附：按比例反解新系数，让正在拖的那条边正好压到辅助线上
        // （按住 Ctrl / Cmd 临时关闭）
        if (startRot === 0 && !ev.ctrlKey && !ev.metaKey) {
          const s = snapUniformResize(startBox, kind, k, targets, 8 / scale, min);
          k = Math.max(s.k, min / Math.min(startBox.w, startBox.h));
          setSnapGuides(s.guides);
        } else {
          setSnapGuides([]);
        }
        w = startBox.w * k;
        h = startBox.h * k;
        const x = kind.includes('w') ? startBox.x + startBox.w - w : startBox.x;
        const y = kind.includes('n') ? startBox.y + startBox.h - h : startBox.y;
        el.style.width = `${w}px`;
        el.style.height = `${h}px`;
        el.style.transform = nodeTransform(x, y, startRot);
        el.dataset.tmpBox = JSON.stringify({ x, y, w, h });
        setLiveBox(node.id, { x, y, w, h });
        requestWorldDraw('fast');
      },
      () => {
        const tmp = el.dataset.tmpBox ? JSON.parse(el.dataset.tmpBox) : null;
        delete el.dataset.tmpBox;
        setSnapGuides([]);
        if (!tmp) {
          clearLiveBox(node.id);
          el.style.width = `${startBox.w}px`;
          el.style.height = `${startBox.h}px`;
          el.style.transform = nodeTransform(startBox.x, startBox.y, startRot);
          requestWorldDraw('sharp');
          return;
        }
        board.updateNode(node.id, {
          x: tmp.x,
          y: tmp.y,
          w: tmp.w,
          h: tmp.h,
        });
      },
    );
  };

  /** 裁剪手柄拖动（在节点局部坐标里改 fractions）。 */
  const onCropHandlePointerDown = (e: ReactPointerEvent, kind: Exclude<HandleKind, 'rotate'>) => {
    e.stopPropagation();
    e.preventDefault();
    const draft = cropDraft ?? { x: 0, y: 0, w: 1, h: 1 };
    const scale = board.viewport.scale;
    trackPointer(
      e,
      (dx, dy) => {
        const local = rotatePoint(dx / scale, dy / scale, 0, 0, -node.rotation);
        const fx = local.x / node.w;
        const fy = local.y / node.h;
        let c = { ...draft };
        if (kind.includes('e')) c.w = clamp(draft.w + fx, 0.05, 1 - draft.x);
        if (kind.includes('w')) {
          const nx = clamp(draft.x + fx, 0, draft.x + draft.w - 0.05);
          c.w = draft.x + draft.w - nx;
          c.x = nx;
        }
        if (kind.includes('s')) c.h = clamp(draft.h + fy, 0.05, 1 - draft.y);
        if (kind.includes('n')) {
          const ny = clamp(draft.y + fy, 0, draft.y + draft.h - 0.05);
          c.h = draft.y + draft.h - ny;
          c.y = ny;
        }
        setCropDraft(c);
      },
      () => undefined,
    );
  };

  const confirmCrop = useCallback(() => {
    if (!cropDraft) return;
    const d = cropDraft;
    const full = d.x <= 0.001 && d.y <= 0.001 && d.w >= 0.999 && d.h >= 0.999;
    board.setCroppingId(null);
    if (full) {
      board.showToast('已取消裁剪');
      return;
    }
    // 裁剪分数始终相对原图：二次裁剪时叠加到已有裁剪上
    const base = node.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const crop = {
      x: base.x + d.x * base.w,
      y: base.y + d.y * base.h,
      w: base.w * d.w,
      h: base.h * d.h,
    };
    // 节点框同步缩到裁剪后的比例：裁掉多少就小多少，画面里被裁内容的像素尺度不变
    const newW = Math.max(8, node.w * d.w);
    const newH = Math.max(8, node.h * d.h);
    // 位置跟着裁剪区的中心走（旋转过的节点按旋转后的方向平移）
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const off = rotatePoint(
      (d.x + d.w / 2 - 0.5) * node.w,
      (d.y + d.h / 2 - 0.5) * node.h,
      0,
      0,
      node.rotation,
    );
    board.updateNode(node.id, {
      crop,
      x: cx + off.x - newW / 2,
      y: cy + off.y - newH / 2,
      w: newW,
      h: newH,
    });
    board.showToast('已裁剪');
  }, [
    cropDraft,
    node.id,
    node.crop,
    node.w,
    node.h,
    node.x,
    node.y,
    node.rotation,
    board.updateNode,
    board.setCroppingId,
    board.showToast,
  ]);

  const cancelCrop = () => {
    board.setCroppingId(null);
  };

  // 裁剪模式下 Enter 确认（Esc 由画布层处理）
  useEffect(() => {
    if (!cropping) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmCrop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cropping, confirmCrop]);

  const showCrop = cropping && cropDraft;

  return (
    <div
      ref={elRef}
      data-node-id={node.id}
      className="absolute left-0 top-0"
      style={{
        width: node.w,
        height: node.h,
        transform: nodeTransform(node.x, node.y, node.rotation),
        transformOrigin: 'center center',
        zIndex: 1,
        // 这里只是透明交互层：图片本体由世界画布统一绘制，
        // 没有背景/合成层，指针事件、描边、手柄仍然由 DOM 负责
        outline: selected
          ? `${Math.min(2 * inv, 6)}px solid #38bdf8`
          : `${Math.min(inv, 4)}px solid rgba(255,255,255,0.14)`,
        outlineOffset: 0,
      }}
      onPointerDown={onBodyPointerDown}
      onDragStart={(e) => {
        if (!dragOutRef.current) {
          // 不是 Alt 触发的，一律走自己的指针拖动逻辑，不要启动浏览器原生拖拽
          e.preventDefault();
          return;
        }
        e.preventDefault();
        dragOutRef.current = false;
        if (elRef.current) elRef.current.draggable = false;
        window.pureRefAPI.startDragImage(dragOutDataUrl(node), node.name);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (board.drawMode) return; // 标注时不弹大图
        onOpenViewer(node.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(e, node.id);
      }}
    >
      {/* 图片本体由世界画布绘制（见 lib/worldRenderer.ts），这里不再有 canvas */}

      {/* 标星标记：按视口缩放反向补偿，保持屏幕上恒定大小 */}
      {node.starred && (
        <div
          className="pointer-events-none absolute left-0 top-0 z-10 select-none text-amber-400"
          style={{
            transform: `scale(${1 / (board.viewport.scale || 1)})`,
            transformOrigin: '0 0',
            fontSize: 12,
            lineHeight: 1,
            textShadow: '0 0 3px rgba(0,0,0,0.9)',
          }}
        >
          ★
        </div>
      )}

      {selected && board.selection.length <= 1 && !node.locked && !cropping && (
        <>
          {/* 旋转手柄：屏幕尺寸恒定，可点区域比圆点大一圈 */}
          <div
            className="absolute z-10 flex items-center justify-center"
            style={{
              left: '50%',
              top: -30 * inv,
              width: 28,
              height: 28,
              marginLeft: -14,
              marginTop: -14,
              transform: `scale(${inv})`,
              cursor: 'grab',
            }}
            onPointerDown={(e) => onHandlePointerDown(e, 'rotate')}
            title="拖动旋转（按住 Shift 按 15° 吸附）"
          >
            <div className="h-3 w-3 rounded-full border border-sky-300 bg-sky-500" />
          </div>
          <div
            className="absolute z-10 bg-sky-400/70"
            style={{
              left: '50%',
              top: -28 * inv,
              width: inv,
              height: 28 * inv,
              marginLeft: -inv / 2,
            }}
          />
          {RESIZE_HANDLES.map((k) => (
            <div
              key={k}
              className="absolute z-10 flex items-center justify-center"
              style={{
                left: HANDLE_POS[k].left,
                top: HANDLE_POS[k].top,
                width: 26,
                height: 26,
                marginLeft: -13,
                marginTop: -13,
                transform: `scale(${inv})`,
                cursor: HANDLE_POS[k].cursor,
              }}
              onPointerDown={(e) => onHandlePointerDown(e, k)}
              title="拖动缩放（比例锁定，按住 Ctrl 临时关闭吸附）"
            >
              <div className="h-2.5 w-2.5 rounded-[2px] border border-sky-300 bg-white" />
            </div>
          ))}
        </>
      )}

      {node.locked && selected && (
        <div className="absolute -top-7 left-0 z-10 rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-amber-300">
          已锁定
        </div>
      )}

      {/* 裁剪模式 */}
      {showCrop && cropDraft && (
        <div className="absolute inset-0 z-20">
          {/* 遮罩：裁剪区外变暗 */}
          <div className="absolute bg-black/60" style={{ left: 0, top: 0, width: '100%', height: `${cropDraft.y * 100}%` }} />
          <div className="absolute bg-black/60" style={{ left: 0, top: `${(cropDraft.y + cropDraft.h) * 100}%`, width: '100%', height: `${(1 - cropDraft.y - cropDraft.h) * 100}%` }} />
          <div className="absolute bg-black/60" style={{ left: 0, top: `${cropDraft.y * 100}%`, width: `${cropDraft.x * 100}%`, height: `${cropDraft.h * 100}%` }} />
          <div className="absolute bg-black/60" style={{ left: `${(cropDraft.x + cropDraft.w) * 100}%`, top: `${cropDraft.y * 100}%`, width: `${(1 - cropDraft.x - cropDraft.w) * 100}%`, height: `${cropDraft.h * 100}%` }} />
          {/* 裁剪框 */}
          <div
            className="absolute border-2 border-sky-400"
            style={{
              left: `${cropDraft.x * 100}%`,
              top: `${cropDraft.y * 100}%`,
              width: `${cropDraft.w * 100}%`,
              height: `${cropDraft.h * 100}%`,
            }}
          >
            {(Object.keys(HANDLE_POS) as Exclude<HandleKind, 'rotate'>[]).map((k) => (
              <div
                key={k}
                className="absolute z-10 h-3 w-3 rounded-[2px] border border-sky-300 bg-white"
                style={{ ...HANDLE_POS[k], left: k.includes('w') ? '-6px' : k.includes('e') ? 'calc(100% - 6px)' : 'calc(50% - 6px)', top: k.includes('n') ? '-6px' : k.includes('s') ? 'calc(100% - 6px)' : 'calc(50% - 6px)' }}
                onPointerDown={(e) => onCropHandlePointerDown(e, k)}
              />
            ))}
          </div>
          <div className="absolute -bottom-9 left-1/2 flex -translate-x-1/2 gap-1 whitespace-nowrap">
            <button
              className="rounded bg-sky-600 px-2 py-1 text-xs text-white hover:bg-sky-500"
              onClick={confirmCrop}
            >
              确认裁剪 (Enter)
            </button>
            <button
              className="rounded bg-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-600"
              onClick={cancelCrop}
            >
              取消 (Esc)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export const ImageNodeView = memo(ImageNodeViewInner);
