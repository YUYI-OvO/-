import { useEffect, useState } from 'react';
import { useBoard } from '../store';
import { findDroppedBoardFile, readDroppedImages } from '../lib/dropFiles';
import iconUrl from '../assets/yuyi-icon.png';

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

  const refresh = async () => {
    setItems(await window.pureRefAPI.recentList());
    setLoading(false);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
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

  return (
    <div
      className={`relative flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[#1b1b1d] px-6 pb-10 ${
        dragOver ? 'bg-[#20262b]' : ''
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void onDrop(e)}
    >
      <div className="mt-16 flex flex-col items-center">
        <div className="flex h-28 w-40 items-center justify-center rounded-lg border-2 border-dashed border-zinc-700">
          <img src={iconUrl} alt="羽弈" className="h-12 w-12 object-contain opacity-80" draggable={false} />
        </div>
        <div className="mt-3 text-[13px] text-zinc-500">将图像、文件夹或 .YUYI 看板拖放到此处</div>
        <button
          className="mt-3 rounded-md bg-sky-600 px-3 py-1.5 text-[12px] text-white hover:bg-sky-500"
          onClick={() => {
            board.newBoard();
            onEnter();
          }}
        >
          ＋ 新建空白画布
        </button>
      </div>

      <div className="mt-10 w-full max-w-3xl rounded-xl bg-zinc-900/80 p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[13px] font-medium text-zinc-300">最近</div>
          <div className="flex items-center gap-4">
            <button
              className="text-[12px] text-zinc-500 hover:text-zinc-300"
              onClick={async () => {
                const ok = await board.openBoard();
                if (ok) onEnter();
                await refresh();
              }}
            >
              打开看板…
            </button>
            {items.length > 0 && (
              <button
                className="text-[12px] text-zinc-500 hover:text-zinc-300"
                onClick={async () => {
                  if (!window.confirm('清空“最近”列表？只会清列表，不会删除看板文件。')) return;
                  await window.pureRefAPI.recentClear();
                  await refresh();
                }}
              >
                清空
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="py-8 text-center text-[12px] text-zinc-600">正在读取…</div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-[12px] text-zinc-600">
            还没有保存过的画布。拖入图片/文件夹开始，保存后会出现在这里。
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((it) => (
              <button
                key={it.path}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-zinc-800"
                title={it.path}
                onClick={async () => {
                  const ok = await board.openBoardPath(it.path);
                  if (ok) onEnter();
                  else await refresh();
                }}
              >
                <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-800">
                  {it.thumb ? (
                    <img src={it.thumb} alt="" className="h-full w-full object-cover" draggable={false} />
                  ) : (
                    <img src={iconUrl} alt="" className="h-6 w-6 object-contain opacity-60" draggable={false} />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-zinc-200">{it.name}</span>
                  <span className="block text-[11px] text-zinc-500">
                    {it.imageCount} 个图像 · {timeAgo(it.mtime)}
                  </span>
                </span>
                <span className="shrink-0 text-[11px] text-zinc-600">打开</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
