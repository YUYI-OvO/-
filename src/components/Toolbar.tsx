import { useState } from 'react';
import { useBoard } from '../store';
import { loadImageInfo } from '../lib/fileformat';
import iconUrl from '../assets/yuyi-icon.png';

function ToolButton({
  label,
  title,
  onClick,
  disabled,
  active,
}: {
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      className={`no-drag rounded px-2 py-1 text-[12px] ${
        active
          ? 'bg-sky-600 text-white'
          : 'text-zinc-300 hover:bg-zinc-700 hover:text-white'
      } disabled:opacity-40`}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function Sep() {
  return <div className="mx-1 h-5 w-px bg-zinc-700" />;
}

export function TitleBar({ onShowHelp, home }: { onShowHelp: () => void; home?: boolean }) {
  const board = useBoard();
  const [max, setMax] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  const startRename = () => {
    setNameDraft(board.boardName);
    setEditingName(true);
  };

  const commitRename = () => {
    if (!editingName) return;
    board.renameBoard(nameDraft);
    setEditingName(false);
  };

  const toggleMax = async () => {
    await window.pureRefAPI.toggleMaximize();
    setMax(await window.pureRefAPI.isMaximized());
  };

  return (
    <div className="drag-region flex h-9 shrink-0 select-none items-center justify-between bg-zinc-900 px-2">
      <div className="flex min-w-0 items-center gap-2">
        <img
          src={iconUrl}
          alt="羽弈"
          draggable={false}
          className="h-5 w-5 shrink-0 rounded-[5px] object-contain"
        />
        <span className="shrink-0 text-[13px] font-medium text-zinc-200">羽弈</span>
        {home ? (
          <span className="truncate text-[12px] text-zinc-400">首页</span>
        ) : editingName ? (
          <input
            className="no-drag h-6 w-48 select-text rounded border border-sky-500 bg-zinc-800 px-1.5 text-[12px] text-zinc-100 outline-none"
            value={nameDraft}
            autoFocus
            placeholder="给看板起个名字"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') commitRename();
              else if (e.key === 'Escape') setEditingName(false);
            }}
          />
        ) : (
          <span
            className="no-drag cursor-text truncate text-[12px] text-zinc-500 hover:text-zinc-300"
            title="双击重命名看板"
            onDoubleClick={startRename}
          >
            {board.boardName}
            {board.dirty ? ' •' : ''}
            {board.filePath ? ` — ${board.filePath}` : ''}
          </span>
        )}
      </div>
      <div className="no-drag flex shrink-0 items-center gap-0.5">
        <button
          className={`rounded px-2 py-0.5 text-[11px] ${board.alwaysOnTop ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:bg-zinc-700'}`}
          title="始终置顶 (Ctrl+T)"
          onClick={() => board.toggleAlwaysOnTop()}
        >
          置顶{board.alwaysOnTop ? ' ✓' : ''}
        </button>
        <button
          className="rounded px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
          title="帮助、检查更新、关于"
          onClick={onShowHelp}
        >
          帮助
        </button>
        <button
          className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-700"
          title="最小化"
          onClick={() => void window.pureRefAPI.minimize()}
        >
          —
        </button>
        <button
          className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-700"
          title={max ? '还原' : '最大化'}
          onClick={() => void toggleMax()}
        >
          ▢
        </button>
        <button
          className="rounded px-2 py-0.5 text-zinc-300 hover:bg-red-600 hover:text-white"
          title="关闭"
          onClick={() => void window.pureRefAPI.close()}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

export function Toolbar({ onHome }: { onHome?: () => void }) {
  const board = useBoard();
  const [showOpacity, setShowOpacity] = useState(false);

  const addImagesViaDialog = async () => {
    const paths = await window.pureRefAPI.openImages();
    if (!paths) return;
    const images = [];
    for (const p of paths) {
      try {
        const r = await window.pureRefAPI.readImageFile(p);
        images.push(await loadImageInfo(r.dataUrl, r.name));
      } catch {
        /* 跳过坏图 */
      }
    }
    board.addImages(images);
  };

  const addImagesFromFolder = async () => {
    const dir = await window.pureRefAPI.openImageFolder();
    if (!dir) return;
    const paths = await window.pureRefAPI.listImagePaths(dir);
    if (paths.length === 0) {
      board.showToast('这个文件夹里没有找到图片');
      return;
    }
    const images = [];
    for (const p of paths) {
      try {
        const r = await window.pureRefAPI.readImageFile(p);
        images.push(await loadImageInfo(r.dataUrl, r.name));
      } catch {
        /* 跳过坏图 */
      }
    }
    board.addImages(images);
    board.showToast(`已导入 ${images.length} 张图片`);
  };

  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-zinc-800 bg-zinc-900/95 px-2">
      <ToolButton label="首页" title="返回首页（最近画布）" onClick={() => onHome?.()} />
      <ToolButton label="新建" title="新建空白看板 (Ctrl+N)" onClick={() => board.newBoard()} />
      <ToolButton label="打开" title="打开看板文件 (Ctrl+O)" onClick={() => void board.openBoard()} />
      <ToolButton label="保存" title="保存 (Ctrl+S)" onClick={() => void board.saveBoard()} />
      <ToolButton label="另存为" title="另存为 (Ctrl+Shift+S)" onClick={() => void board.saveBoardAs()} />
      <Sep />
      <ToolButton label="＋图片" title="从电脑添加图片" onClick={() => void addImagesViaDialog()} />
      <ToolButton
        label="＋文件夹"
        title="选一个文件夹，导入里面所有图片"
        onClick={() => void addImagesFromFolder()}
      />
      <ToolButton label="粘贴" title="粘贴剪贴板图片 (Ctrl+V)" onClick={() => void board.pasteFromClipboard()} />
      <ToolButton
        label="＋备注"
        title="在画布中央添加文字备注"
        onClick={() => {
          const size = board.containerSizeRef.current;
          board.addTextNote(
            (-board.viewport.x + size.w / 2) / board.viewport.scale,
            (-board.viewport.y + size.h / 2) / board.viewport.scale,
          );
        }}
      />
      <Sep />
      <ToolButton label="撤销" title="撤销 (Ctrl+Z)" disabled={!board.canUndo} onClick={() => board.undo()} />
      <ToolButton label="重做" title="重做 (Ctrl+Y)" disabled={!board.canRedo} onClick={() => board.redo()} />
      <Sep />
      <ToolButton label="适应窗口" title="适应窗口 (F)" onClick={() => board.fitToScreen()} />
      <ToolButton label="100%" title="实际大小 (Ctrl+1)" onClick={() => board.zoom100()} />
      <ToolButton label="放大 ＋" title="放大 (Ctrl+=)" onClick={() => board.zoomTo(1.25)} />
      <ToolButton label="缩小 －" title="缩小 (Ctrl+-)" onClick={() => board.zoomTo(0.8)} />
      <Sep />
      <ToolButton
        label="搜索"
        title="按名字找图，回车直接定位 (Ctrl+F)"
        active={board.searchOpen}
        onClick={() => board.setSearchOpen(!board.searchOpen)}
      />
      <ToolButton
        label="只看标星"
        title="只显示标星过的图片（右键图片可标星）"
        active={board.starOnly}
        onClick={() => board.setStarOnly(!board.starOnly)}
      />
      <ToolButton
        label="标注"
        title="在图上画箭头、圈重点、吸色"
        active={board.drawMode !== null}
        onClick={() => board.setDrawMode(board.drawMode ? null : 'pen')}
      />
      <Sep />
      <ToolButton
        label={board.alwaysOnTop ? '取消置顶' : '始终置顶'}
        title="窗口始终在最前面 (Ctrl+T)，画画时对照用"
        active={board.alwaysOnTop}
        onClick={() => board.toggleAlwaysOnTop()}
      />
      <div className="relative">
        <ToolButton
          label={`透明度 ${Math.round(board.opacity * 100)}%`}
          title="调节整个窗口的透明度"
          onClick={() => setShowOpacity((v) => !v)}
        />
        {showOpacity && (
          <div className="absolute left-0 top-9 z-50 w-52 rounded-lg border border-zinc-700 bg-zinc-800 p-3 shadow-2xl">
            <div className="mb-1 text-[12px] text-zinc-300">窗口透明度</div>
            <input
              type="range"
              min={30}
              max={100}
              value={Math.round(board.opacity * 100)}
              onChange={(e) => board.setOpacity(Number(e.target.value) / 100)}
              className="w-full"
            />
            <div className="mt-1 text-[11px] text-zinc-500">调低后可以透过窗口看到后面的绘图软件。</div>
            <button
              className="mt-2 rounded bg-zinc-700 px-2 py-1 text-[12px] text-zinc-200 hover:bg-zinc-600"
              onClick={() => setShowOpacity(false)}
            >
              完成
            </button>
          </div>
        )}
      </div>
      <ToolButton
        label="极简模式"
        title="隐藏工具栏和状态栏，只留画布 (Ctrl+M)"
        onClick={() => board.setMinimal(true)}
      />
      <Sep />
      <ToolButton label="导出 PNG" title="把整块看板拼成一张 PNG" onClick={() => void board.exportPng()} />
    </div>
  );
}

export function StatusBar() {
  const board = useBoard();
  const sel = board.selection.length;
  return (
    <div className="flex h-7 shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900 px-3 text-[12px] text-zinc-500">
      <div className="flex items-center gap-3">
        <span>缩放 {Math.round(board.viewport.scale * 100)}%</span>
        <span>{board.nodes.length} 个节点</span>
        {sel > 0 && <span className="text-sky-400">已选 {sel} 个</span>}
        {board.croppingId && <span className="text-amber-400">裁剪模式：拖动手柄调整，Enter 确认，Esc 取消</span>}
      </div>
      <div className="hidden sm:block">
        拖放图片进画布 · 滚轮缩放 · 空格+拖动平移 · 拖动自动吸附（按住 Ctrl 临时关闭） · 右键更多操作
      </div>
    </div>
  );
}
