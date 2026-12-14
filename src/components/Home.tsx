import { useEffect, useRef, useState } from 'react';
import { useBoard } from '../store';
import { findDroppedBoardFile, readDroppedImages } from '../lib/dropFiles';
import iconUrl from '../assets/yuyi-icon.png';
import { Icon } from './Icon';

interface RecentItem {
  path: string;
  name: string;
  imageCount: number;
  mtime: number;
  thumb: string | null;
}

function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

export function Home({ onEnter }: { onEnter: () => void }) {
  const board = useBoard();
  const [items, setItems] = useState<RecentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const deleteBusy = useRef(false);
  const [deleteMessage, setDeleteMessage] = useState('');
  const [deleteError, setDeleteError] = useState(false);

  const refresh = async () => {
    setItems(await window.pureRefAPI.recentList());
    setLoading(false);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const deleteArchive = async (item: RecentItem) => {
    if (deleteBusy.current) return;
    deleteBusy.current = true;
    setDeletingPath(item.path);
    setDeleteMessage('');
    setDeleteError(false);
    try {
      const result = await window.pureRefAPI.recentDelete(item.path);
      if (!result.ok) {
        setDeleteError(true);
        setDeleteMessage(`删除失败：${result.error}`);
        return;
      }
      if (!result.deleted) return;
      board.forgetDeletedBoard(item.path);
      setItems((prev) => prev.filter((it) => it.path !== item.path));
      setDeleteMessage(result.missing ? '存档文件已不存在，已移除记录' : '存档已移到回收站，可在系统回收站恢复');
    } catch (err) {
      setDeleteError(true);
      setDeleteMessage(`删除失败：${(err as Error).message || '请稍后重试'}`);
    } finally {
      setDeletingPath(null);
      deleteBusy.current = false;
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (deleteBusy.current) return;
    setDragOver(false);
    // 拖入 .YUYI 看板文件：直接打开
    const boardFile = findDroppedBoardFile(e.dataTransfer);
    if (boardFile) {
      const path = (boardFile as unknown as { path?: string }).path;
      if (path && (await board.openBoardPath(path))) onEnter();
      return;
    }
    const images = await readDroppedImages(e.dataTransfer);
    if (images.length === 0) return;
    board.newBoard();
    board.addImages(images);
    onEnter();
  };

  const openViaDialog = async () => {
    const ok = await board.openBoard();
    if (ok) onEnter();
    await refresh();
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[var(--yy-bg-2)] px-4 pb-12 sm:px-8"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      {/* 背景：顶部蓝色辉光 + 渐隐点阵 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_60%_55%_at_50%_0%,rgba(30,120,230,0.20),transparent_70%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-50 [background-image:radial-gradient(#2a3a52_1px,transparent_1px)] [background-size:26px_26px] [mask-image:radial-gradient(ellipse_70%_50%_at_50%_10%,#000,transparent_75%)]" />

      {/* 品牌区 */}
      <div className="relative mt-10 flex flex-col items-center sm:mt-14">
        <div className="relative flex h-24 w-24 items-center justify-center">
          <div className="yy-flame-glow absolute inset-2 rounded-full bg-sky-500/40 blur-2xl" />
          <img src={iconUrl} alt="羽弈" className="relative h-[76px] w-[76px] object-contain drop-shadow-[0_6px_18px_rgba(10,120,220,0.55)]" draggable={false} />
        </div>
        <h1 className="mt-4 pl-[0.4em] text-[26px] font-semibold tracking-[0.4em] text-[var(--yy-text)]">羽弈</h1>
        <p className="mt-1.5 text-[12.5px] tracking-[0.12em] text-[var(--yy-text-3)]">把灵感钉在眼前的参考图板</p>
      </div>

      {/* 拖放区 + 主要操作 */}
      <div
        className={`yy-home-drop relative mt-8 flex w-full max-w-3xl flex-col items-center rounded-2xl border border-dashed px-4 py-7 text-center transition-all duration-200 sm:px-6 sm:py-8 ${
          dragOver
            ? 'scale-[1.01] border-sky-400/80 bg-sky-500/10 shadow-[0_0_0_4px_rgba(46,155,255,0.12)]'
            : 'border-[var(--yy-border-2)] bg-[var(--yy-surface)]/80'
        }`}
      >
        <div
          className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
            dragOver ? 'bg-sky-500/25 text-sky-200' : 'bg-[var(--yy-surface-3)] text-[var(--yy-text-2)]'
          }`}
        >
          <Icon name="upload" size={20} />
        </div>
        <div className="mt-3 text-[13.5px] text-[var(--yy-text)]">
          {dragOver ? '松开即可创建画布' : '将图像、文件夹或 .YUYI 看板拖放到此处'}
        </div>
        <div className="mt-1 text-[11.5px] text-[var(--yy-text-3)]">支持 PNG / JPG / WebP / GIF，也可以直接 Ctrl+V 粘贴</div>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            disabled={!!deletingPath}
            className="yy-btn yy-btn-primary yy-btn-lg"
            onClick={() => {
              board.newBoard();
              onEnter();
            }}
          >
            <Icon name="plus" size={16} />
            新建空白画布
          </button>
          <button disabled={!!deletingPath} className="yy-btn yy-btn-lg" onClick={() => void openViaDialog()}>
            <Icon name="folderOpen" size={16} />
            打开看板…
          </button>
        </div>
      </div>

      {/* 最近 */}
      <div className="relative mt-10 w-full max-w-3xl">
        <div className="mb-3 flex items-center justify-between px-1">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[13.5px] font-medium text-[var(--yy-text)]">最近画布</h2>
            {items.length > 0 && <span className="rounded-full bg-[var(--yy-surface-3)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--yy-text-2)]">{items.length}</span>}
          </div>
          {items.length > 0 && (
            <button
              disabled={!!deletingPath}
              className="yy-btn yy-btn-sm yy-btn-ghost"
              onClick={async () => {
                if (!window.confirm('清空“最近”列表？只会清列表，不会删除看板文件。')) return;
                await window.pureRefAPI.recentClear();
                await refresh();
              }}
            >
              清空列表
            </button>
          )}
        </div>

        {deleteMessage && (
          <div
            role="status"
            className={`yy-pop mb-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] ${
              deleteError
                ? 'border-red-400/25 bg-red-500/10 text-red-200'
                : 'border-sky-400/20 bg-sky-500/10 text-sky-100'
            }`}
          >
            <Icon name={deleteError ? 'close' : 'check'} size={14} />
            {deleteMessage}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-[150px] animate-pulse rounded-xl bg-[var(--yy-surface)]" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-[var(--yy-border)] bg-[var(--yy-surface)]/50 py-10 text-center text-[12px] text-[var(--yy-text-3)]">
            还没有保存过的画布。拖入图片/文件夹开始，保存后会出现在这里。
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((it) => (
              <div
                key={it.path}
                className={`yy-recent-card group relative overflow-hidden rounded-xl border border-[var(--yy-border)] bg-[var(--yy-surface)] transition-all duration-200 hover:-translate-y-0.5 hover:border-sky-400/50 hover:shadow-[0_12px_30px_-12px_rgba(0,0,0,0.8),0_0_0_1px_rgba(46,155,255,0.15)] focus-within:border-sky-400/50 ${
                  deletingPath === it.path ? 'opacity-60' : ''
                }`}
              >
                <button
                  disabled={!!deletingPath}
                  className="block w-full text-left disabled:cursor-default"
                  title={it.path}
                  onClick={async () => {
                    const ok = await board.openBoardPath(it.path);
                    if (ok) onEnter();
                    else await refresh();
                  }}
                >
                  <span className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden bg-[var(--yy-bg)]">
                    {it.thumb ? (
                      <>
                        <img src={it.thumb} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-25 blur-xl" draggable={false} />
                        <img src={it.thumb} alt="" className="relative h-full w-full object-contain p-2 transition-transform duration-300 group-hover:scale-[1.03]" draggable={false} />
                      </>
                    ) : (
                      <img src={iconUrl} alt="" className="h-9 w-9 object-contain opacity-30 grayscale-[30%]" draggable={false} />
                    )}
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/45 to-transparent" />
                    <span className="absolute bottom-1.5 left-2 rounded-md bg-black/45 px-1.5 text-[10.5px] leading-[18px] text-white/85 backdrop-blur-sm">
                      {it.imageCount} 张
                    </span>
                  </span>
                  <span className="block px-3 pb-3 pt-2.5">
                    <span className="block truncate text-[12.5px] font-medium text-[var(--yy-text)]">{it.name}</span>
                    <span className="mt-1 flex items-center justify-between text-[11px] text-[var(--yy-text-3)]">
                      <span>{timeAgo(it.mtime)}</span><span className="text-sky-300/80">打开 <Icon name="arrowRight" size={12} className="inline-block align-[-2px]" /></span>
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={!!deletingPath}
                  onClick={() => void deleteArchive(it)}
                  aria-label={`删除存档：${it.name}`}
                  title="删除画布文件（移到回收站）"
                  className="absolute right-2 top-2 flex h-7 items-center gap-1 rounded-lg border border-white/15 bg-[#121b29]/85 px-2 text-[11px] text-white/90 shadow-sm backdrop-blur transition-colors hover:border-red-400/50 hover:bg-red-500/90 hover:text-white disabled:opacity-40"
                >
                  <Icon name="trash" size={13} />
                  {deletingPath === it.path ? '处理中…' : '删除'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
