import { useEffect, useRef, useState } from 'react';
import { useBoard } from '../store';
import { loadImageInfo } from '../lib/fileformat';
import iconUrl from '../assets/yuyi-icon.png';
import { Icon, type IconName } from './Icon';

function ToolButton({
  icon,
  label,
  title,
  onClick,
  disabled,
  active,
  showLabel = 'wide',
  tone = 'brand',
}: {
  icon: IconName;
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  /** always：始终显示文字；wide：宽窗口才显示；never：只显示图标 */
  showLabel?: 'always' | 'wide' | 'never';
  tone?: 'brand' | 'warn';
}) {
  const activeCls =
    tone === 'warn'
      ? 'bg-amber-400/15 text-amber-300 ring-1 ring-inset ring-amber-400/30'
      : 'bg-[var(--yy-brand-soft)] text-sky-300 ring-1 ring-inset ring-sky-400/30';
  return (
    <button
      className={`no-drag inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] transition-colors ${
        active ? activeCls : 'text-[var(--yy-text-2)] hover:bg-[var(--yy-surface-2)] hover:text-white'
      } disabled:pointer-events-none disabled:opacity-35`}
      title={title}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={16} fill={icon === 'star' && active ? 'currentColor' : 'none'} />
      {showLabel !== 'never' && (
        <span className={showLabel === 'wide' ? 'hidden min-[1360px]:inline' : ''}>{label}</span>
      )}
    </button>
  );
}

function Sep() {
  return <div className="mx-1.5 h-5 w-px shrink-0 bg-[var(--yy-border-2)]" />;
}

function WinButton({
  title,
  onClick,
  danger,
  children,
}: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`flex h-10 w-11 items-center justify-center text-[var(--yy-text-2)] transition-colors ${
        danger ? 'hover:bg-[#e5484d] hover:text-white' : 'hover:bg-white/[0.06] hover:text-white'
      }`}
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function TitleBar({ onShowHelp, home }: { onShowHelp: () => void; home?: boolean }) {
  const board = useBoard();
  const [max, setMax] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    void window.pureRefAPI.isMaximized().then(setMax);
  }, []);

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
    <div className="drag-region relative flex h-10 shrink-0 select-none items-center justify-between border-b border-[var(--yy-border)] bg-[var(--yy-surface)] pl-3">
      {/* 顶部一条极淡的品牌色高光 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/30 to-transparent" />
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
          <div className="absolute inset-0 rounded-full bg-sky-500/25 blur-md" />
          <img src={iconUrl} alt="羽弈" draggable={false} className="relative h-[22px] w-[22px] object-contain" />
        </div>
        <span className="shrink-0 text-[13px] font-semibold tracking-[0.18em] text-[var(--yy-text)]">羽弈</span>
        <span className="h-4 w-px shrink-0 bg-[var(--yy-border-2)]" />
        {home ? (
          <span className="truncate text-[12px] text-[var(--yy-text-3)]">参考图板</span>
        ) : editingName ? (
          <input
            className="no-drag yy-input h-7 w-56 select-text text-[12px]"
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
            className="no-drag flex min-w-0 cursor-text items-center gap-2 rounded-md px-1.5 py-0.5 text-[12px] hover:bg-white/[0.04]"
            title={board.filePath ? `${board.filePath}\n双击重命名看板` : '双击重命名看板'}
            onDoubleClick={startRename}
          >
            <span className="truncate font-medium text-[var(--yy-text)]">{board.boardName}</span>
            {board.dirty && (
              <span className="flex shrink-0 items-center gap-1 text-[11px] text-amber-300/90">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
                未保存
              </span>
            )}
            {board.filePath && (
              <span className="hidden truncate text-[11px] text-[var(--yy-text-3)] lg:inline">{board.filePath}</span>
            )}
          </span>
        )}
      </div>
      <div className="no-drag flex shrink-0 items-center">
        <button
          className={`mr-1 inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] transition-colors ${
            board.alwaysOnTop
              ? 'bg-amber-400/15 text-amber-300 ring-1 ring-inset ring-amber-400/35'
              : 'text-[var(--yy-text-3)] hover:bg-white/[0.05] hover:text-[var(--yy-text-2)]'
          }`}
          title="始终置顶 (Ctrl+T)"
          aria-pressed={board.alwaysOnTop}
          onClick={() => board.toggleAlwaysOnTop()}
        >
          <Icon name="pin" size={13} />
          {board.alwaysOnTop ? '已置顶' : '置顶'}
        </button>
        <button
          className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--yy-text-3)] transition-colors hover:bg-white/[0.05] hover:text-[var(--yy-text-2)]"
          title="帮助、浏览器扩展配对、检查更新"
          aria-label="帮助"
          onClick={onShowHelp}
        >
          <Icon name="help" size={15} />
        </button>
        <WinButton title="最小化" onClick={() => void window.pureRefAPI.minimize()}>
          <Icon name="minus" size={14} strokeWidth={1.5} />
        </WinButton>
        <WinButton title={max ? '还原' : '最大化'} onClick={() => void toggleMax()}>
          <Icon name={max ? 'restore' : 'square'} size={12} strokeWidth={1.5} />
        </WinButton>
        <WinButton title="关闭" danger onClick={() => void window.pureRefAPI.close()}>
          <Icon name="close" size={14} strokeWidth={1.5} />
        </WinButton>
      </div>
    </div>
  );
}

export function Toolbar({ onHome }: { onHome?: () => void }) {
  const board = useBoard();
  const [showOpacity, setShowOpacity] = useState(false);
  const opacityRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showOpacity) return;
    const close = (e: PointerEvent) => {
      if (!opacityRef.current?.contains(e.target as Node)) setShowOpacity(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [showOpacity]);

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

  const zoomPct = Math.round(board.viewport.scale * 100);

  return (
    <div className="relative z-40 flex h-11 shrink-0 items-center border-b border-[var(--yy-border)] bg-[var(--yy-surface)]/95 px-2">
      <div className="yy-scroll-x flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        <ToolButton icon="home" label="首页" title="返回首页（最近画布）" showLabel="always" onClick={() => onHome?.()} />
        <Sep />
        <ToolButton icon="file" label="新建" title="新建空白看板 (Ctrl+N)" onClick={() => board.newBoard()} />
        <ToolButton icon="folderOpen" label="打开" title="打开看板文件 (Ctrl+O)" onClick={() => void board.openBoard()} />
        <ToolButton icon="save" label="保存" title="保存 (Ctrl+S)" onClick={() => void board.saveBoard()} />
        <ToolButton icon="saveAs" label="另存为" title="另存为 (Ctrl+Shift+S)" showLabel="never" onClick={() => void board.saveBoardAs()} />
        <Sep />
        <ToolButton icon="image" label="图片" title="从电脑添加图片" onClick={() => void addImagesViaDialog()} />
        <ToolButton icon="folder" label="文件夹" title="选一个文件夹，导入里面所有图片" onClick={() => void addImagesFromFolder()} />
        <ToolButton icon="clipboard" label="粘贴" title="粘贴剪贴板图片 (Ctrl+V)" showLabel="never" onClick={() => void board.pasteFromClipboard()} />
        <ToolButton
          icon="note"
          label="备注"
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
        <ToolButton icon="undo" label="撤销" title="撤销 (Ctrl+Z)" showLabel="never" disabled={!board.canUndo} onClick={() => board.undo()} />
        <ToolButton icon="redo" label="重做" title="重做 (Ctrl+Y)" showLabel="never" disabled={!board.canRedo} onClick={() => board.redo()} />
        <Sep />
        <ToolButton
          icon="pen"
          label="标注"
          title="在图上画箭头、圈重点、吸色"
          showLabel="always"
          active={board.drawMode !== null}
          onClick={() => board.setDrawMode(board.drawMode ? null : 'pen')}
        />
        <ToolButton
          icon="search"
          label="搜索"
          title="按名字找图，回车直接定位 (Ctrl+F)"
          active={board.searchOpen}
          onClick={() => board.setSearchOpen(!board.searchOpen)}
        />
        <ToolButton
          icon="star"
          label="只看标星"
          title="只显示标星过的图片（右键图片可标星）"
          tone="warn"
          active={board.starOnly}
          onClick={() => board.setStarOnly(!board.starOnly)}
        />
      </div>

      <div className="ml-2 flex shrink-0 items-center gap-0.5">
        {/* 缩放分段控件 */}
        <div className="no-drag flex h-8 items-center rounded-lg bg-[var(--yy-bg)] p-0.5 ring-1 ring-inset ring-[var(--yy-border)]">
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--yy-text-2)] hover:bg-[var(--yy-surface-2)] hover:text-white"
            title="缩小 (Ctrl+-)"
            aria-label="缩小"
            onClick={() => board.zoomTo(0.8)}
          >
            <Icon name="minus" size={14} />
          </button>
          <button
            className="h-7 min-w-[52px] rounded-md px-1 text-[12px] tabular-nums text-[var(--yy-text)] hover:bg-[var(--yy-surface-2)]"
            title="实际大小 100% (Ctrl+1)"
            onClick={() => board.zoom100()}
          >
            {zoomPct}%
          </button>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--yy-text-2)] hover:bg-[var(--yy-surface-2)] hover:text-white"
            title="放大 (Ctrl+=)"
            aria-label="放大"
            onClick={() => board.zoomTo(1.25)}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        <ToolButton icon="fit" label="适应窗口" title="适应窗口 (F)" showLabel="never" onClick={() => board.fitToScreen()} />
        <Sep />
        <ToolButton
          icon="pin"
          label={board.alwaysOnTop ? '已置顶' : '置顶'}
          title="窗口始终在最前面 (Ctrl+T)，画画时对照用"
          tone="warn"
          showLabel="never"
          active={board.alwaysOnTop}
          onClick={() => board.toggleAlwaysOnTop()}
        />
        <div className="relative" ref={opacityRef}>
          <ToolButton
            icon="opacity"
            label={`透明度 ${Math.round(board.opacity * 100)}%`}
            title="调节整个窗口的透明度"
            showLabel="never"
            active={showOpacity || board.opacity < 1}
            onClick={() => setShowOpacity((v) => !v)}
          />
          {showOpacity && (
            <div className="yy-panel yy-pop absolute right-0 top-10 z-50 w-60 p-3.5">
              <div className="mb-2.5 flex items-center justify-between text-[12px]">
                <span className="text-[var(--yy-text)]">窗口透明度</span>
                <span className="tabular-nums text-sky-300">{Math.round(board.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={30}
                max={100}
                value={Math.round(board.opacity * 100)}
                onChange={(e) => board.setOpacity(Number(e.target.value) / 100)}
                className="w-full"
              />
              <div className="mt-2.5 text-[11px] leading-relaxed text-[var(--yy-text-3)]">
                调低后可以透过窗口看到后面的绘图软件。
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <button className="yy-btn yy-btn-sm yy-btn-ghost" onClick={() => board.setOpacity(1)}>
                  恢复 100%
                </button>
                <button className="yy-btn yy-btn-sm" onClick={() => setShowOpacity(false)}>
                  完成
                </button>
              </div>
            </div>
          )}
        </div>
        <ToolButton
          icon="minimal"
          label="极简模式"
          title="隐藏工具栏和状态栏，只留画布 (Ctrl+M)"
          showLabel="never"
          onClick={() => board.setMinimal(true)}
        />
        <Sep />
        <button
          className="yy-btn yy-btn-primary no-drag h-8 px-3"
          title="把整块看板拼成一张 PNG"
          onClick={() => void board.exportPng()}
        >
          <Icon name="export" size={15} />
          <span className="hidden min-[1100px]:inline">导出 PNG</span>
        </button>
      </div>
    </div>
  );
}

function Hint({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="rounded border border-[var(--yy-border-2)] px-1 text-[10px] leading-4 text-[var(--yy-text-2)]">{k}</span>
      {children}
    </span>
  );
}

export function StatusBar() {
  const board = useBoard();
  const sel = board.selection.length;
  return (
    <div className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--yy-border)] bg-[var(--yy-surface)] px-3 text-[11.5px] text-[var(--yy-text-3)]">
      <div className="flex items-center gap-3">
        <span className="tabular-nums">缩放 {Math.round(board.viewport.scale * 100)}%</span>
        <span className="h-3 w-px bg-[var(--yy-border-2)]" />
        <span className="tabular-nums">{board.nodes.length} 个节点</span>
        {sel > 0 && (
          <span className="rounded-full bg-[var(--yy-brand-soft)] px-2 leading-5 text-sky-300">已选 {sel} 个</span>
        )}
        {board.croppingId && (
          <span className="rounded-full bg-amber-400/10 px-2 leading-5 text-amber-300">
            裁剪模式：拖动手柄调整，Enter 确认，Esc 取消
          </span>
        )}
      </div>
      <div className="hidden items-center gap-4 md:flex">
        <Hint k="滚轮">缩放</Hint>
        <Hint k="空格">拖动平移</Hint>
        <Hint k="Ctrl">临时关闭吸附</Hint>
        <Hint k="右键">更多操作</Hint>
      </div>
    </div>
  );
}
