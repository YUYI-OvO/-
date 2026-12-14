import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardNode, Viewport } from '../types';
import { isDrawNode, isImageNode, isTextNode, nodeBox } from '../types';
import { useBoard } from '../store';
import { trackPointer } from '../lib/drag';
import { snapUniformResize } from '../lib/snapping';
import { bboxOfNodes, rectsIntersect, screenToCanvas, zoomAt } from '../lib/geometry';
import { loadImageInfo, type LoadedImage } from '../lib/fileformat';
import { findDroppedBoardFile, readDroppedImages } from '../lib/dropFiles';
import {
  attachWorldCanvas,
  clearLiveBox,
  detachWorldCanvas,
  drawWorldNow,
  requestWorldDraw,
  resizeWorldCanvas,
  setPreviewStroke,
  setWorldStarOnly,
  setSnapGuides,
  worldDrawStats,
} from '../lib/worldRenderer';
import { ImageNodeView } from './ImageNodeView';
import { SearchPanel } from './SearchPanel';
import { DrawPalette } from './DrawPalette';
import { TextNoteView } from './TextNoteView';
import { ContextMenu } from './ContextMenu';
import { ImageViewer } from './ImageViewer';

interface Rubber {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 事件是否发生在大图查看层里：那一层的滚轮/拖动/双击都由它自己处理，画布不响应 */
function isInViewer(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && typeof el.closest === 'function' && !!el.closest('[data-yuyi-viewer]');
}

export function CanvasView() {
  const board = useBoard();
  const boardRef = useRef(board);
  boardRef.current = board;
  const rootRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const vpRef = useRef<Viewport>(board.viewport);
  const [rubber, setRubber] = useState<Rubber | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; nodeId: string | null } | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelAcc = useRef({ factor: 1, cx: 0, cy: 0, raf: 0 });
  // 缩放帧率自检（结果打印到主进程日志，用于定位卡顿）
  const zoomPerf = useRef({ frames: 0, last: 0, worst: 0, total: 0 });

  // 世界画布：所有图片都画在这一张 canvas 上
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    attachWorldCanvas(el, () => boardRef.current.nodes, () => vpRef.current);
    resizeWorldCanvas(el.clientWidth, el.clientHeight);
    return () => detachWorldCanvas();
  }, []);

  // 节点数据变化（新增/删除/拖动提交/改变尺寸/翻转/裁剪等）后：
  // 先丢掉拖动期间的实时几何（此时正式数据已是最终值，画面不会跳），再重绘一次
  useEffect(() => {
    clearLiveBox();
    setSnapGuides([]);
    requestWorldDraw('sharp');
  }, [board.nodes]);

  // 视口状态变化时同步到 world 的 transform（比如点“适应窗口”按钮）
  useEffect(() => {
    vpRef.current = board.viewport;
    applyWorld();
    requestWorldDraw('sharp');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.viewport]);

  // 「只看标星」切换：绘制层要跟着过滤，并立刻重画一次
  useEffect(() => {
    setWorldStarOnly(board.starOnly);
    requestWorldDraw('sharp');
  }, [board.starOnly]);

  const applyWorld = () => {
    const w = worldRef.current;
    const vp = vpRef.current;
    if (w) w.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.scale})`;
  };

  /**
   * 图片全部由一张世界画布绘制（见 lib/worldRenderer.ts）：
   * 软件渲染下「每个节点一个合成层」意味着每帧几十次全屏合成，多图必卡；
   * 单画布每帧只绘一次、按视口剔除，像素成本只与可见面积有关。
   * DOM 侧只保留透明交互层（描边/手柄/裁剪 UI），不再承载图片。
   */
  const setInteracting = (_on: boolean, _smooth = false) => {
    /* 保留调用点：单画布方案下不需要切换合成层 */
  };

  const commitVpSoon = () => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      requestWorldDraw('sharp');
      board.setViewport(vpRef.current);
      setInteracting(false);
      const p = zoomPerf.current;
      const d = worldDrawStats;
      if (p.frames >= 5) {
        console.log(
          `[ZOOM] frames=${p.frames} avg=${(p.total / p.frames).toFixed(1)}ms worst=${p.worst.toFixed(1)}ms | draw avg=${d.count ? (d.total / d.count).toFixed(2) : '-'}ms worst=${d.worst.toFixed(2)}ms nodes=${boardRef.current.nodes.length} scale=${vpRef.current.scale.toFixed(2)}`,
        );
      }
      zoomPerf.current = { frames: 0, last: 0, worst: 0, total: 0 };
      worldDrawStats.reset();
    }, 130);
  };
  const commitVpNow = () => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    requestWorldDraw('sharp');
    board.setViewport(vpRef.current);
    setInteracting(false);
  };

  // 滚轮缩放（必须用非 passive 监听才能 preventDefault）
  // 合并到每一帧只更新一次 transform，滚轮事件再密也不会重复写样式
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const acc = wheelAcc.current;
    const onWheel = (e: WheelEvent) => {
      // 大图查看层自己处理滚轮（缩放图片），画布不跟着放大缩小
      if (isInViewer(e.target)) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      acc.factor *= Math.exp(-e.deltaY * 0.0012);
      acc.cx = e.clientX - rect.left;
      acc.cy = e.clientY - rect.top;
      if (acc.raf) return;
      acc.raf = requestAnimationFrame(() => {
        acc.raf = 0;
        const f = acc.factor;
        acc.factor = 1;
        if (f === 1) return;
        const now = performance.now();
        const p = zoomPerf.current;
        if (p.last) {
          const dt = now - p.last;
          if (dt > p.worst) p.worst = dt;
          p.total += dt;
          p.frames++;
        }
        p.last = now;
        vpRef.current = zoomAt(vpRef.current, acc.cx, acc.cy, f);
        setInteracting(true, true);
        applyWorld();
        // 已经站在 rAF 里，直接按新视口重绘一帧（低质量插值，先跟上手）
        drawWorldNow('fast');
        commitVpSoon();
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (acc.raf) cancelAnimationFrame(acc.raf);
      acc.raf = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 记录容器尺寸（供适应窗口 / 100% 用）
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => {
      board.containerSizeRef.current = { w: el.clientWidth, h: el.clientHeight };
      resizeWorldCanvas(el.clientWidth, el.clientHeight);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [board.containerSizeRef]);

  // 空格键按住 = 临时平移模式
  useEffect(() => {
    const isEditableTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el || !el.tagName) return false;
      return ['INPUT', 'TEXTAREA', 'BUTTON'].includes(el.tagName) || el.isContentEditable;
    };
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !board.editingTextId && !isEditableTarget(e.target)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [board.editingTextId]);

  // 裁剪模式下的 Esc（Enter 确认在 ImageNodeView 里）
  useEffect(() => {
    if (!board.croppingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') board.setCroppingId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [board.croppingId]);

  // 吸管：从世界画布上读一个像素的 RGB，转成 HEX 放进剪贴板
  const pickColorAt = (sx: number, sy: number) => {
    const el = canvasRef.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const kx = el.width / Math.max(1, el.clientWidth);
    const ky = el.height / Math.max(1, el.clientHeight);
    let d: Uint8ClampedArray;
    try {
      d = ctx.getImageData(Math.floor(sx * kx), Math.floor(sy * ky), 1, 1).data;
    } catch {
      board.showToast('取色失败');
      return;
    }
    if (d[3] === 0) {
      board.showToast('这里没有图像，取不到颜色');
      return;
    }
    const hex =
      '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    void navigator.clipboard?.writeText(hex);
    board.showToast(`已复制颜色 ${hex}`);
  };

  // 按住空格时无论指针在空白处还是图片/文字上，都要平移画布：
  // 在捕获阶段先拦下事件，节点自己的拖动/选中逻辑就不会执行
  const onRootPointerDownCapture = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (isInViewer(e.target)) return; // 大图查看层内部的手势不归画布管
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;

    // 标注模式优先：在捕获阶段吃掉手势，图片节点就不会被拖动/选中
    if (board.drawMode && !spaceDown) {
      e.preventDefault();
      e.stopPropagation();
      setMenu(null);
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const p0 = screenToCanvas(sx, sy, vpRef.current);

      if (board.drawMode === 'pick') {
        pickColorAt(sx, sy);
        return;
      }
      if (board.drawMode === 'eraser') {
        board.eraseStrokeAt(p0);
        return;
      }

      const tool = board.drawMode;
      const color = board.drawColor;
      const width = board.drawWidth;
      const free = tool === 'pen' || tool === 'highlight';
      // 起点终点先都放在按下的位置，拖动时自由线不断追加、形状只改终点
      const pts = [p0.x, p0.y, p0.x, p0.y];
      setPreviewStroke({ tool, color, width, points: pts.slice() });
      requestWorldDraw('fast');
      trackPointer(
        e,
        (_dx, _dy, ev) => {
          const p = screenToCanvas(ev.clientX - rect.left, ev.clientY - rect.top, vpRef.current);
          if (free) pts.push(p.x, p.y);
          else {
            pts[2] = p.x;
            pts[3] = p.y;
          }
          setPreviewStroke({ tool, color, width, points: pts.slice() });
          requestWorldDraw('fast');
        },
        () => {
          setPreviewStroke(null);
          const ok = free ? pts.length >= 6 : Math.hypot(pts[2] - pts[0], pts[3] - pts[1]) > 4;
          if (ok) board.addStroke(tool, pts.slice(), color, width);
          requestWorldDraw('sharp');
        },
      );
      return;
    }

    if (!spaceDown) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    const startVp = { ...vpRef.current };
    setInteracting(true, false);
    trackPointer(
      e,
      (dx, dy) => {
        vpRef.current = { ...startVp, x: startVp.x + dx, y: startVp.y + dy };
        applyWorld();
        requestWorldDraw('fast');
      },
      () => commitVpNow(),
    );
  };

  const onRootPointerDown = (e: React.PointerEvent) => {
    if (board.editingTextId) return;
    if (e.button === 2) return;
    if (isInViewer(e.target)) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-node-id]')) return; // 节点自己处理
    setMenu(null);
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;

    // 中键或空格+左键：平移画布
    if (e.button === 1 || spaceDown) {
      e.preventDefault();
      const startVp = { ...vpRef.current };
      setInteracting(true, false);
      trackPointer(
        e,
        (dx, dy) => {
          vpRef.current = { ...startVp, x: startVp.x + dx, y: startVp.y + dy };
          applyWorld();
          requestWorldDraw('fast');
        },
        () => commitVpNow(),
      );
      return;
    }

    if (e.button !== 0) return;
    // 左键空白：框选
    const x0 = e.clientX - rect.left;
    const y0 = e.clientY - rect.top;
    let cur: Rubber = { x0, y0, x1: x0, y1: y0 };
    let moved = false;
    trackPointer(
      e,
      (dx, dy) => {
        moved = true;
        cur = { x0, y0, x1: x0 + dx, y1: y0 + dy };
        setRubber({ ...cur });
      },
      () => {
        setRubber(null);
        if (!moved) {
          board.setSelection([]);
          return;
        }
        const p0 = screenToCanvas(cur.x0, cur.y0, vpRef.current);
        const p1 = screenToCanvas(cur.x1, cur.y1, vpRef.current);
        const sel = {
          x: Math.min(p0.x, p1.x),
          y: Math.min(p0.y, p1.y),
          w: Math.abs(p1.x - p0.x),
          h: Math.abs(p1.y - p0.y),
        };
        const hit = board.nodes
          .filter((n) => {
            const b = bboxOfNodes([n]);
            return b ? rectsIntersect(sel, b) : false;
          })
          .map((n) => n.id);
        // 框选命中的节点若属于分组，则整组选中
        const hitSet = new Set(hit);
        const groupIds = new Set(
          board.nodes.filter((n) => hitSet.has(n.id) && n.groupId).map((n) => n.groupId as string),
        );
        if (groupIds.size > 0) {
          for (const n of board.nodes) {
            if (n.groupId && groupIds.has(n.groupId)) hitSet.add(n.id);
          }
        }
        board.setSelection([...hitSet]);
      },
    );
  };

  // 多选整体缩放：拖选区四角，等比缩放所有选中节点
  const onSelHandleDown = (e: React.PointerEvent, corner: 'nw' | 'ne' | 'se' | 'sw') => {
    e.stopPropagation();
    e.preventDefault();
    const b = boardRef.current;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const originals = b.nodes.filter((n) => b.selection.includes(n.id));
    if (originals.length < 2) return;
    const box = bboxOfNodes(originals);
    if (!box) return;
    // 锚点 = 对角点
    const anchor = {
      x: corner.includes('w') ? box.x + box.w : box.x,
      y: corner.includes('n') ? box.y + box.h : box.y,
    };
    const startPt = screenToCanvas(e.clientX - rect.left, e.clientY - rect.top, vpRef.current);
    const vx = startPt.x - anchor.x;
    const vy = startPt.y - anchor.y;
    const denom = vx * vx + vy * vy;
    if (denom < 1) return;

    // 吸附目标：本次不参与缩放的其它节点（画布标注节点不参与）
    const selIds = new Set(originals.map((n) => n.id));
    const targets = b.nodes
      .filter((n) => !selIds.has(n.id) && !isDrawNode(n) && !(b.starOnly && !n.starred))
      .map((n) => nodeBox(n));

    b.beginScale();
    let last = 1;
    trackPointer(
      e,
      (_dx, _dy, ev) => {
        const pt = screenToCanvas(ev.clientX - rect.left, ev.clientY - rect.top, vpRef.current);
        // 比例锁定：沿对角线方向投影出一个统一系数，整体不会变形
        let f = ((pt.x - anchor.x) * vx + (pt.y - anchor.y) * vy) / denom;
        f = Math.max(0.05, Math.min(20, f));
        // 辅助线吸附：反解等比系数，让正在拖的外框边贴到其它节点的边/中线上
        // （按住 Ctrl / Cmd 临时关闭，和单节点缩放一致）
        if (!ev.ctrlKey && !ev.metaKey) {
          const s = snapUniformResize(box, corner, f, targets, 8 / vpRef.current.scale, 20);
          f = s.k;
          setSnapGuides(s.guides);
        } else {
          setSnapGuides([]);
        }
        last = f;
        b.previewScale(originals, f, anchor);
        requestWorldDraw('fast');
      },
      () => {
        setSnapGuides([]);
        requestWorldDraw('fast');
        if (Math.abs(last - 1) > 0.005) {
          b.endScale();
        } else {
          // 没有实际缩放：还原预览，不写撤销历史
          b.previewScale(originals, 1, anchor);
        }
      },
    );
  };

  const onNodeContextMenu = useCallback((e: React.MouseEvent, id: string) => {
    const b = boardRef.current;
    // 右键分组内的节点时，整组一起选中（右键菜单按整组处理）
    if (!b.selection.includes(id)) b.selectNode(id, false);
    setMenu({ x: e.clientX, y: e.clientY, nodeId: id });
  }, []);

  const onOpenViewer = useCallback((id: string) => {
    setViewerId(id);
  }, []);

  const onRootContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isInViewer(e.target)) return;
    setMenu({ x: e.clientX, y: e.clientY, nodeId: null });
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (board.drawMode) return; // 标注模式下连点两下不要冒出文字节点
    if (isInViewer(e.target)) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-node-id]')) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const pt = screenToCanvas(e.clientX - rect.left, e.clientY - rect.top, vpRef.current);
    board.addTextNote(pt.x, pt.y);
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    // 拖入的是 .YUYI 看板文件：直接打开它，而不是当成图片
    const boardFile = findDroppedBoardFile(e.dataTransfer);
    if (boardFile) {
      const path = (boardFile as unknown as { path?: string }).path;
      if (path) await board.openBoardPath(path);
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const pt = screenToCanvas(e.clientX - rect.left, e.clientY - rect.top, vpRef.current);
    const images: LoadedImage[] = await readDroppedImages(e.dataTransfer);
    // 浏览器里直接拖图片进来（URL）
    const uriList = e.dataTransfer.getData('text/uri-list');
    if (uriList) {
      const url = uriList.split('\n').find((u) => u.trim().startsWith('http'));
      if (url) {
        try {
          const r = await window.pureRefAPI.downloadImage(url.trim());
          images.push(await loadImageInfo(r.dataUrl, r.name));
        } catch {
          board.showToast('网络图片下载失败（可能需要登录或防盗链）');
        }
      }
    }
    if (images.length > 0) board.addImages(images, pt);
  };

  const selSet = useMemo(() => new Set(board.selection), [board.selection]);
  // 视口裁剪：只渲染可见范围（外扩一大圈）内的节点，图片多时大幅减负
  const visibleNodes = useMemo(() => {
    // 「只看标星」时直接不挂载非标星节点，交互层和绘制层同时生效
    const base = board.starOnly ? board.nodes.filter((n) => !!n.starred) : board.nodes;
    const size = board.containerSizeRef.current;
    if (!size.w || !size.h) return base;
    const vp = board.viewport;
    const left = -vp.x / vp.scale;
    const top = -vp.y / vp.scale;
    const right = left + size.w / vp.scale;
    const bottom = top + size.h / vp.scale;
    // 外边距从 1500 收到 800：多图时能显著减少同时挂载/合成的图片数量
    const m = 800;
    return base.filter((n) => {
      const b = nodeBox(n);
      return b.x + b.w > left - m && b.x < right + m && b.y + b.h > top - m && b.y < bottom + m;
    });
  }, [board.nodes, board.viewport, board.containerSizeRef, board.starOnly]);
  const selNodes = useMemo(() => board.nodes.filter((n) => selSet.has(n.id)), [board.nodes, selSet]);
  const selBox = useMemo(
    () => (selNodes.length > 1 && !board.croppingId ? bboxOfNodes(selNodes) : null),
    [selNodes, board.croppingId],
  );

  return (
    <div
      ref={rootRef}
      className="relative min-h-0 flex-1 overflow-hidden"
      style={{
        cursor: board.drawMode ? 'crosshair' : spaceDown ? 'grab' : 'default',
        backgroundColor: '#0d1219',
        backgroundImage: 'radial-gradient(circle, #1f2a39 1.1px, transparent 1.1px)',
        backgroundSize: '24px 24px',
      }}
      onPointerDownCapture={onRootPointerDownCapture}
      onPointerDown={onRootPointerDown}
      onContextMenu={onRootContextMenu}
      onDoubleClick={onDoubleClick}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      {/* 世界画布：所有图片都绘制在这里（单层、每帧一次绘制） */}
      <canvas ref={canvasRef} className="pointer-events-none absolute left-0 top-0 h-full w-full" />

      {board.searchOpen && <SearchPanel />}
      {board.drawMode && <DrawPalette />}

      {/* 世界层：只承载交互层（描边/手柄/文字），transform 由视口驱动 */}
      <div
        ref={worldRef}
        className="absolute left-0 top-0"
        style={{
          transform: `translate(${board.viewport.x}px, ${board.viewport.y}px) scale(${board.viewport.scale})`,
          transformOrigin: '0 0',
        }}
      >
        {visibleNodes.map((n: BoardNode) => {
          if (isImageNode(n)) {
            return (
              <ImageNodeView
                key={n.id}
                node={n}
                selected={selSet.has(n.id)}
                onContextMenu={onNodeContextMenu}
                onOpenViewer={onOpenViewer}
              />
            );
          }
          if (isTextNode(n)) {
            return (
              <TextNoteView
                key={n.id}
                node={n}
                selected={selSet.has(n.id)}
                onContextMenu={onNodeContextMenu}
              />
            );
          }
          // 标注节点没有 DOM 交互层，全部由世界画布绘制
          return null;
        })}

        {/* 多选整体缩放：选区外框 + 四角手柄（保持屏幕尺寸恒定） */}
        {selBox && (
          <div
            className="pointer-events-none absolute"
            style={{
              left: selBox.x,
              top: selBox.y,
              width: selBox.w,
              height: selBox.h,
              border: `${1 / board.viewport.scale}px dashed rgba(56,189,248,0.9)`,
            }}
          >
            {(['nw', 'ne', 'se', 'sw'] as const).map((k) => {
              const hs = 11 / board.viewport.scale;
              return (
                <div
                  key={k}
                  className="pointer-events-auto absolute rounded-[2px] border border-sky-300 bg-white"
                  style={{
                    width: hs,
                    height: hs,
                    left: k.includes('w') ? -hs / 2 : selBox.w - hs / 2,
                    top: k.includes('n') ? -hs / 2 : selBox.h - hs / 2,
                    cursor: k === 'nw' || k === 'se' ? 'nwse-resize' : 'nesw-resize',
                  }}
                  onPointerDown={(e) => onSelHandleDown(e, k)}
                  title="拖动等比缩放选中的所有节点"
                />
              );
            })}
          </div>
        )}
      </div>

      {/* 框选矩形 */}
      {rubber && (
        <div
          className="pointer-events-none absolute z-40 border border-sky-400 bg-sky-400/10"
          style={{
            left: Math.min(rubber.x0, rubber.x1),
            top: Math.min(rubber.y0, rubber.y1),
            width: Math.abs(rubber.x1 - rubber.x0),
            height: Math.abs(rubber.y1 - rubber.y0),
          }}
        />
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} nodeId={menu.nodeId} onClose={() => setMenu(null)} />
      )}

      {/* 双击图片：单图大图查看 + 复制图片 */}
      {(() => {
        const vn = viewerId ? board.nodes.find((n) => n.id === viewerId) : null;
        return vn && isImageNode(vn) ? (
          <ImageViewer node={vn} onClose={() => setViewerId(null)} />
        ) : null;
      })()}
    </div>
  );
}
