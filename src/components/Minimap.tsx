import { useRef } from 'react';
import { useBoard } from '../store';
import { nodeBox } from '../types';
import { bboxOfNodes, screenToCanvas } from '../lib/geometry';
import { trackPointer } from '../lib/drag';

/** 右下角小地图：节点分布 + 当前视口框，点击/拖动跳转。 */
export function Minimap() {
  const board = useBoard();
  const boxRef = useRef<HTMLDivElement>(null);
  const W = 180;
  const H = 120;

  const box = bboxOfNodes(board.nodes);
  if (!box || board.nodes.length === 0) return null;

  const pad = 24;
  const scale = Math.min((W - pad * 2) / box.w, (H - pad * 2) / box.h, 1);
  const toMini = (x: number, y: number) => ({
    x: (x - box.x) * scale + pad,
    y: (y - box.y) * scale + pad,
  });

  // 当前视口在画布坐标里的可见矩形
  const size = board.containerSizeRef.current;
  const vp = board.viewport;
  const visTL = screenToCanvas(0, 0, vp);
  const visBR = screenToCanvas(size.w, size.h, vp);
  const vis = {
    x: visTL.x,
    y: visTL.y,
    w: visBR.x - visTL.x,
    h: visBR.y - visTL.y,
  };
  const visMini = toMini(vis.x, vis.y);
  const visMiniBR = toMini(vis.x + vis.w, vis.y + vis.h);

  const jumpTo = (clientX: number, clientY: number) => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const canvasX = box.x + (mx - pad) / scale;
    const canvasY = box.y + (my - pad) / scale;
    board.setViewport({
      ...vp,
      x: size.w / 2 - canvasX * vp.scale,
      y: size.h / 2 - canvasY * vp.scale,
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    jumpTo(e.clientX, e.clientY);
    trackPointer(
      e,
      (_dx, _dy, ev) => jumpTo(ev.clientX, ev.clientY),
      () => undefined,
    );
  };

  return (
    <div
      ref={boxRef}
      className="yy-panel absolute bottom-3 right-3 z-30 cursor-crosshair overflow-hidden rounded-xl opacity-80 transition-opacity hover:opacity-100"
      style={{ width: W, height: H }}
      onPointerDown={onPointerDown}
      title="小地图：点击跳转，拖动平移"
    >
      {board.nodes
        .filter((_, i) => i % Math.max(1, Math.ceil(board.nodes.length / 400)) === 0)
        .map((n) => {
        const b = nodeBox(n);
        const p = toMini(b.x, b.y);
        return (
          <div
            key={n.id}
            className="absolute rounded-[1px] bg-[#4a5b74]"
            style={{
              left: p.x,
              top: p.y,
              width: Math.max(2, b.w * scale),
              height: Math.max(2, b.h * scale),
            }}
          />
        );
      })}
      <div
        className="absolute rounded-[3px] border border-sky-400 bg-sky-400/10 shadow-[0_0_0_9999px_rgba(5,9,15,0.25)]"
        style={{
          left: visMini.x,
          top: visMini.y,
          width: visMiniBR.x - visMini.x,
          height: visMiniBR.y - visMini.y,
        }}
      />
    </div>
  );
}
