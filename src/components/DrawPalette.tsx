import { useBoard } from '../store';
import type { DrawMode } from '../types';
import { Icon } from './Icon';

const TOOLS: { k: DrawMode; label: string; title: string }[] = [
  { k: 'pen', label: '画笔', title: '自由画线' },
  { k: 'highlight', label: '荧光笔', title: '半透明粗线，用来压重点' },
  { k: 'arrow', label: '箭头', title: '拖一条箭头' },
  { k: 'rect', label: '方框', title: '框住一块' },
  { k: 'ellipse', label: '圆圈', title: '圈出重点' },
  { k: 'eraser', label: '橡皮', title: '点一下删掉那条标注' },
  { k: 'pick', label: '吸管', title: '点一下取色，色值直接进剪贴板' },
];

const COLORS = ['#ff3b30', '#ffcc00', '#34c759', '#38bdf8', '#ffffff', '#000000'];

/** 标注工具面板：选工具、颜色、粗细，清空标注。 */
export function DrawPalette() {
  const board = useBoard();
  return (
    <div className="yy-panel yy-pop absolute left-3 top-3 z-40 w-[224px] p-2.5">
      <div className="mb-2.5 flex items-center justify-between px-0.5">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--yy-text)]">
          <Icon name="pen" size={14} className="text-sky-300" />
          标注
        </span>
        <button
          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--yy-text-3)] hover:bg-[var(--yy-surface-2)] hover:text-white"
          aria-label="关闭标注"
          title="关闭"
          onClick={() => board.setDrawMode(null)}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1">
        {TOOLS.map((t) => (
          <button
            key={t.k}
            title={t.title}
            onClick={() => board.setDrawMode(board.drawMode === t.k ? null : t.k)}
            className={`h-7 rounded-md px-2 text-[12px] transition-colors ${
              board.drawMode === t.k
                ? 'bg-[var(--yy-brand-soft)] text-sky-200 ring-1 ring-inset ring-sky-400/40'
                : 'bg-[var(--yy-surface-2)] text-[var(--yy-text-2)] hover:bg-[var(--yy-surface-3)] hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-3 px-0.5 text-[10.5px] text-[var(--yy-text-3)]">颜色</div>
      <div className="mt-1.5 flex items-center gap-2 px-0.5">
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => board.setDrawColor(c)}
            aria-label={`颜色 ${c}`}
            className={`h-5 w-5 rounded-full border border-white/15 transition-transform hover:scale-110 ${
              board.drawColor === c ? 'ring-2 ring-sky-400 ring-offset-2 ring-offset-[#141b26]' : ''
            }`}
            style={{ background: c }}
          />
        ))}
      </div>
      <div className="mt-3 px-0.5 text-[10.5px] text-[var(--yy-text-3)]">粗细</div>
      <div className="mt-1.5 flex items-center gap-0.5 rounded-lg bg-[var(--yy-bg)] p-0.5 ring-1 ring-inset ring-[var(--yy-border)]">
        {[2, 4, 8].map((w) => (
          <button
            key={w}
            onClick={() => board.setDrawWidth(w)}
            className={`flex h-6 flex-1 items-center justify-center gap-1.5 rounded-md text-[11px] ${
              board.drawWidth === w
                ? 'bg-[var(--yy-surface-3)] text-white'
                : 'text-[var(--yy-text-3)] hover:text-[var(--yy-text-2)]'
            }`}
          >
            <span className="rounded-full bg-current" style={{ width: w + 2, height: w + 2 }} />
            {w}px
          </button>
        ))}
      </div>
      <button
        onClick={() => board.clearStrokes()}
        className="yy-btn yy-btn-sm yy-btn-danger mt-3 w-full"
      >
        <Icon name="trash" size={12} />
        清空所有标注
      </button>
    </div>
  );
}
