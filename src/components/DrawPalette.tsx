import { useBoard } from '../store';
import type { DrawMode } from '../types';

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
    <div className="absolute left-3 top-3 z-40 w-[212px] rounded-lg border border-zinc-700 bg-zinc-900/95 p-2 shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-[11px] text-zinc-400">标注</span>
        <button
          className="text-[11px] text-zinc-500 hover:text-zinc-300"
          onClick={() => board.setDrawMode(null)}
        >
          关闭
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1">
        {TOOLS.map((t) => (
          <button
            key={t.k}
            title={t.title}
            onClick={() => board.setDrawMode(board.drawMode === t.k ? null : t.k)}
            className={`rounded px-2 py-1 text-[12px] ${
              board.drawMode === t.k
                ? 'bg-sky-600 text-white'
                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1 px-1">
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => board.setDrawColor(c)}
            className={`h-4 w-4 rounded-full border ${
              board.drawColor === c ? 'border-sky-400 ring-1 ring-sky-400' : 'border-zinc-600'
            }`}
            style={{ background: c }}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1 px-1">
        {[2, 4, 8].map((w) => (
          <button
            key={w}
            onClick={() => board.setDrawWidth(w)}
            className={`flex-1 rounded px-1 py-0.5 text-[11px] ${
              board.drawWidth === w
                ? 'bg-zinc-600 text-zinc-100'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
            }`}
          >
            {w}px
          </button>
        ))}
      </div>
      <button
        onClick={() => board.clearStrokes()}
        className="mt-2 w-full rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:bg-red-900/60 hover:text-red-200"
      >
        清空所有标注
      </button>
    </div>
  );
}
