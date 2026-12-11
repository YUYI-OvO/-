import { memo, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { TextNodeData } from '../types';
import { isDrawNode, nodeBox } from '../types';
import { useBoard } from '../store';
import { trackPointer } from '../lib/drag';
import { bboxOfNodes, clamp } from '../lib/geometry';
import { snapMove } from '../lib/snapping';
import { requestWorldDraw, setSnapGuides } from '../lib/worldRenderer';
import { noteWrapWidth, noteDefaultWidth, NOTE_MIN_CHARS, NOTE_PAD_X } from '../lib/noteWidth';

interface Props {
  node: TextNodeData;
  selected: boolean;
  onContextMenu: (e: React.MouseEvent, id: string) => void;
}

type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

// 和图片节点一样：百分比锚点 + 1/缩放 反向补偿，手柄在屏幕上大小恒定
const HANDLE_POS: Record<HandleKind, { left: string; top: string; cursor: string }> = {
  nw: { left: '0%', top: '0%', cursor: 'nwse-resize' },
  n: { left: '50%', top: '0%', cursor: 'ns-resize' },
  ne: { left: '100%', top: '0%', cursor: 'nesw-resize' },
  e: { left: '100%', top: '50%', cursor: 'ew-resize' },
  se: { left: '100%', top: '100%', cursor: 'nwse-resize' },
  s: { left: '50%', top: '100%', cursor: 'ns-resize' },
  sw: { left: '0%', top: '100%', cursor: 'nesw-resize' },
  w: { left: '0%', top: '50%', cursor: 'ew-resize' },
};

// 缩放只放四角和上下边：左右边会单独改宽度，和「比例锁定」冲突
const TEXT_HANDLES: HandleKind[] = ['nw', 'n', 'ne', 'se', 's', 'sw'];

function TextNoteViewInner({ node, selected, onContextMenu }: Props) {
  const board = useBoard();
  const elRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLDivElement>(null);
  const editing = board.editingTextId === node.id;
  // 手柄的反向缩放倍率：画布缩得越小，手柄在画布坐标里就越大，屏幕上尺寸恒定
  const inv = Math.min(1 / (board.viewport.scale || 1), 6);
  const wrapW = noteWrapWidth(node);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    board.nodeEls.current.set(node.id, el);
    return () => {
      board.nodeEls.current.delete(node.id);
    };
  }, [node.id, board.nodeEls]);

  // 进入编辑时聚焦并把光标放到末尾
  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }, [editing]);

  const commitEdit = () => {
    const el = editRef.current;
    const text = el ? el.innerText.replace(/\n+$/, '') : node.text;
    board.setEditingTextId(null);
    if (text !== node.text) {
      board.updateNode(node.id, { text: text || '备注' });
    }
  };

  const onBodyPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || editing) return;
    e.stopPropagation();
    if (!board.selection.includes(node.id)) board.selectNode(node.id, e.shiftKey);
    if (node.locked) return;
    const movedIds = board.selection.includes(node.id)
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
    // 和图片一样：整组外接框去对齐其他节点的边与中线
    const hitIds = new Set(starts.keys());
    const union = bboxOfNodes(board.nodes.filter((n) => hitIds.has(n.id))) ?? {
      x: node.x,
      y: node.y,
      w: 1,
      h: 1,
    };
    const targets = board.nodes
      .filter((n) => !hitIds.has(n.id) && !isDrawNode(n) && !(board.starOnly && !n.starred))
      .map((n) => nodeBox(n));
    const snapThreshold = 8 / scale;
    const resolve = (dx: number, dy: number, ev: { ctrlKey: boolean; metaKey: boolean }) => {
      if (ev.ctrlKey || ev.metaKey) return { cx: dx / scale, cy: dy / scale };
      const s = snapMove(
        { x: union.x + dx / scale, y: union.y + dy / scale, w: union.w, h: union.h },
        targets,
        snapThreshold,
      );
      setSnapGuides(s.guides);
      return { cx: dx / scale + s.dx, cy: dy / scale + s.dy };
    };
    const startClient = { x: e.clientX, y: e.clientY };
    trackPointer(
      e,
      (dx, dy, ev) => {
        const { cx, cy } = resolve(dx, dy, ev);
        for (const [id, s] of starts) {
          const el = els.get(id);
          const n = board.nodes.find((x) => x.id === id);
          if (!el || !n) continue;
          el.style.transform = `translate(${s.x + cx}px, ${s.y + cy}px) rotate(${n.rotation}deg)`;
        }
        // 辅助线画在世界画布上，文字拖动时也要跟着重绘
        requestWorldDraw('fast');
      },
      (ev) => {
        const rdx = ev.clientX - startClient.x;
        const rdy = ev.clientY - startClient.y;
        if (Math.abs(rdx) < 0.5 && Math.abs(rdy) < 0.5) {
          setSnapGuides([]);
          for (const [id] of starts) {
            const el = els.get(id);
            const n = board.nodes.find((x) => x.id === id);
            if (el && n) el.style.transform = `translate(${n.x}px, ${n.y}px) rotate(${n.rotation}deg)`;
          }
          requestWorldDraw('sharp');
          return;
        }
        const { cx, cy } = resolve(rdx, rdy, ev);
        setSnapGuides([]);
        board.updateNodes(
          [...starts].map(([id, s]) => ({ id, patch: { x: s.x + cx, y: s.y + cy } })),
        );
      },
    );
  };

  /**
   * 缩放手柄：比例锁定——字号和宽度始终按同一系数缩放。
   * 上下拖=按高度换算比例，角拖=取变化更大的一边，都不会让备注变形。
   */
  const onHandlePointerDown = (e: ReactPointerEvent, kind: HandleKind) => {
    e.stopPropagation();
    e.preventDefault();
    if (node.locked) return;
    const el = elRef.current;
    const inner = innerRef.current;
    if (!el || !inner) return;
    const scale = board.viewport.scale;
    const startX = node.x;
    const startY = node.y;
    // 以「眼下的实际宽度」为起点：备注是贴着文字排的，存下来的 w 只是折行上限
    // 必须量内层（真正带背景的盒子），外层是绝对定位容器，宽度不可靠
    const startW = inner.offsetWidth || el.offsetWidth;
    const startH = inner.offsetHeight || el.offsetHeight;
    const startFont = node.fontSize;
    const dirX = kind.includes('e') ? 1 : kind.includes('w') ? -1 : 0;
    const dirY = kind.includes('s') ? 1 : kind.includes('n') ? -1 : 0;
    const MIN_W = 40;
    const MAX_W = 20000;
    const MIN_FONT = 8;
    const MAX_FONT = 2000;
    const kMin = Math.max(MIN_FONT / startFont, MIN_W / startW);
    const kMax = Math.min(MAX_FONT / startFont, MAX_W / startW);
    let last = { x: startX, y: startY, w: startW, font: startFont };
    const startClient = { x: e.clientX, y: e.clientY };

    const apply = (dx: number, dy: number) => {
      const lx = dx / scale;
      const ly = dy / scale;
      const kw = dirX ? (startW + lx * dirX) / startW : 1;
      const kh = dirY ? (startH + ly * dirY) / startH : 1;
      // 比例锁定：横竖都拖时取变化更大的一边作为统一系数
      let k = dirX && dirY ? (Math.abs(kw - 1) >= Math.abs(kh - 1) ? kw : kh) : dirX ? kw : kh;
      k = clamp(k, kMin, kMax);
      const font = startFont * k;
      // 宽度下限：至少放得下 6 个字，避免放大后折成一字一列的竖排
      const w = Math.max(startW * k, font * NOTE_MIN_CHARS + NOTE_PAD_X);
      // 先把尺寸写到 DOM 上再量高度：宽度变了折行就变，高度只能实测
      // 同样用 max-content + maxWidth，避免 fit-content 被外层窄容器压成一字一列
      inner.style.width = 'max-content';
      inner.style.maxWidth = `${w}px`;
      inner.style.fontSize = `${font}px`;
      const newH = inner.offsetHeight || el.offsetHeight;
      // 拖左/上边时，对边保持不动
      const x = dirX < 0 ? startX + startW - w : startX;
      const y = dirY < 0 ? startY + startH - newH : startY;
      el.style.transform = `translate(${x}px, ${y}px) rotate(${node.rotation}deg)`;
      last = { x, y, w, font };
    };

    trackPointer(
      e,
      (dx, dy) => apply(dx, dy),
      (ev) => {
        const moved =
          Math.abs(ev.clientX - startClient.x) >= 1 || Math.abs(ev.clientY - startClient.y) >= 1;
        if (!moved) {
          // 只是点了一下：把直写的样式还原，别留下半截尺寸
          inner.style.width = 'max-content';
          inner.style.maxWidth = `${wrapW || noteDefaultWidth(node)}px`;
          inner.style.fontSize = `${node.fontSize}px`;
          el.style.transform = `translate(${node.x}px, ${node.y}px) rotate(${node.rotation}deg)`;
          return;
        }
        board.updateNode(node.id, {
          x: last.x,
          y: last.y,
          fontSize: last.font,
          // w 是折行宽度上限，跟着字号同比例缩放
          w: Math.round(last.w),
        });
      },
    );
  };

  return (
    <div
      ref={elRef}
      data-node-id={node.id}
      className="absolute left-0 top-0"
      style={{
        transform: `translate(${node.x}px, ${node.y}px) rotate(${node.rotation}deg)`,
        transformOrigin: 'center center',
        zIndex: 1,
      }}
      onPointerDown={onBodyPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!node.locked) board.setEditingTextId(node.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(e, node.id);
      }}
    >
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
      <div
        ref={innerRef}
        className="rounded-lg px-3 py-2"
        style={{
          fontSize: node.fontSize,
          lineHeight: 1.4,
          color: node.color,
          background: selected ? 'rgba(56,189,248,0.12)' : 'rgba(0,0,0,0.35)',
          outline: selected ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.16)',
          minWidth: 40,
          // 用 max-content + maxWidth：文字短时边框贴字，超过上限才在 maxWidth 处折行。
          // 不能用 fit-content——外层是绝对定位容器，可用宽度只有 1 个字，会被挤成一字一列
          width: 'max-content',
          maxWidth: wrapW || noteDefaultWidth(node),
        }}
      >
        {editing ? (
          <div
            ref={editRef}
            className="note-editable"
            contentEditable
            suppressContentEditableWarning
            onBlur={commitEdit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                commitEdit();
              } else if (e.key === 'Escape') {
                board.setEditingTextId(null);
              }
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {node.text}
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words">{node.text}</div>
        )}
      </div>

      {/* 缩放手柄：单选中且不在编辑/锁定时出现，和图片节点一致 */}
      {selected && board.selection.length <= 1 && !node.locked && !editing && (
        <>
          {TEXT_HANDLES.map((k) => (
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
              title="拖动缩放（比例锁定：字号和宽度一起变）"
            >
              <div className="h-2.5 w-2.5 rounded-[2px] border border-sky-300 bg-white" />
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export const TextNoteView = memo(TextNoteViewInner);
