import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBoard } from '../store';
import { isImageNode } from '../types';
import { loadImageInfo } from '../lib/fileformat';

interface Props {
  x: number;
  y: number;
  nodeId: string | null;
  onClose: () => void;
}

function Item({
  label,
  shortcut,
  disabled,
  onClick,
}: {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[13px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
      disabled={disabled}
      onClick={onClick}
    >
      <span>{label}</span>
      {shortcut && <span className="ml-6 text-[11px] text-zinc-500">{shortcut}</span>}
    </button>
  );
}

function Sep() {
  return <div className="my-1 h-px bg-zinc-700" />;
}

/** 把抠图结果（通常是 webp）转成 PNG data URL；太大或失败就保留原图 */
function toPngDataUrl(src: string): Promise<string> {
  if (src.startsWith('data:image/png')) return Promise.resolve(src);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      // 超大图转 PNG 会长时间卡住界面，也会让看板文件暴涨，直接保留 webp
      if (img.naturalWidth * img.naturalHeight > 24_000_000) {
        resolve(src);
        return;
      }
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((blob) => {
          if (!blob) {
            resolve(src);
            return;
          }
          const rd = new FileReader();
          rd.onload = () => resolve(typeof rd.result === 'string' ? rd.result : src);
          rd.onerror = () => resolve(src);
          rd.readAsDataURL(blob);
        }, 'image/png');
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

export function ContextMenu({ x, y, nodeId, onClose }: Props) {
  const board = useBoard();
  const ref = useRef<HTMLDivElement>(null);
  const node = nodeId ? board.nodes.find((n) => n.id === nodeId) : undefined;
  const isImage = node ? isImageNode(node) : false;
  const multi = board.selection.length >= 2;
  const ids = nodeId ? board.selection : [];
  // 选中（或右键）的节点里是否已经存在分组
  const grouped = board.nodes.some((n) => ids.includes(n.id) && !!n.groupId);

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const act = (fn: () => void | Promise<void>) => () => {
    onClose();
    void fn();
  };

  // 选中（或右键）的图片节点：统一尺寸 / 不透明度只作用在图片上
  const imageIds = board.nodes.filter((n) => ids.includes(n.id) && isImageNode(n)).map((n) => n.id);
  const starredAll =
    ids.length > 0 && board.nodes.filter((n) => ids.includes(n.id)).every((n) => !!n.starred);
  const setOpacity = (v: number) => {
    board.updateNodes(imageIds.map((id) => ({ id, patch: { opacity: v } })));
  };

  // 在线抠图：依次把选中的图片上传到抠抠图，成功后原地替换图片内容
  const removeBackground = async () => {
    const targets = board.nodes.filter((n) => ids.includes(n.id) && isImageNode(n));
    if (!targets.length) return;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (!isImageNode(target)) continue;
      board.showToast(
        targets.length > 1 ? `正在抠图（${i + 1}/${targets.length}）…` : '正在抠图，请稍候…',
      );
      const res = await window.pureRefAPI.removeBackground(target.src);
      if (!res.ok || !res.dataUrl) {
        board.showToast(`抠图失败：${res.error ?? '未知错误'}`);
        return;
      }
      // 抠抠图返回的是透明 webp；统一转成 PNG，保证画布、导出和拖到外部软件都认
      let src = res.dataUrl;
      try {
        src = await toPngDataUrl(res.dataUrl);
      } catch {
        /* 转 PNG 失败就直接用原 data URL，至少能显示 */
      }
      board.updateNode(target.id, { src });
    }
    board.showToast(targets.length > 1 ? `已完成 ${targets.length} 张抠图` : '抠图完成');
  };

  const left = Math.min(x, window.innerWidth - 240);
  const top = Math.min(y, window.innerHeight - 420);
  // 菜单实际高度可能很大（分组/对齐等项），挂载后按真实尺寸重新收进窗口
  const [pos, setPos] = useState({ left, top });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);

  return (
    <div
      ref={ref}
      className="fixed z-50 w-56 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800/95 py-1 shadow-2xl backdrop-blur"
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {node ? (
        <>
          <Item label="复制" shortcut="Ctrl+D" onClick={act(() => board.duplicateNodes(ids))} />
          <Item
            label={node.locked ? '解锁' : '锁定'}
            onClick={act(() =>
              board.updateNode(node.id, { locked: !node.locked }),
            )}
          />
          <Item label="删除" shortcut="Delete" onClick={act(() => board.removeNodes(ids))} />
          <Item
            label={starredAll ? '取消标星' : '标星'}
            onClick={act(() => board.toggleStar(ids))}
          />
          {multi &&
            (grouped ? (
              <Item
                label="解散分组"
                shortcut="Ctrl+G"
                onClick={act(() => board.ungroupSelection())}
              />
            ) : (
              <Item label="分组" shortcut="Ctrl+G" onClick={act(() => board.groupSelection())} />
            ))}
          <Sep />
          <Item label="置于顶层" onClick={act(() => board.moveLayer(ids, 'front'))} />
          <Item label="上移一层" onClick={act(() => board.moveLayer(ids, 'forward'))} />
          <Item label="下移一层" onClick={act(() => board.moveLayer(ids, 'backward'))} />
          <Item label="置于底层" onClick={act(() => board.moveLayer(ids, 'back'))} />
          <Sep />
          {isImage && (
            <>
              <Item label="裁剪…" shortcut="C" onClick={act(() => board.setCroppingId(node.id))} />
              <Item
                label="导出图片…"
                onClick={act(() => {
                  void board.exportImageNode(node.id);
                })}
              />
              <Item label="AI 抠图（抠抠图在线）" onClick={act(removeBackground)} />
              <Item
                label="顺时针旋转 90°"
                shortcut="R"
                onClick={act(() =>
                  board.updateNode(node.id, { rotation: (node.rotation + 90) % 360 }),
                )}
              />
              <Item
                label="水平翻转"
                onClick={act(() =>
                  board.updateNode(node.id, { flipH: !isImageNode(node) ? false : !node.flipH }),
                )}
              />
              <Item
                label="垂直翻转"
                onClick={act(() =>
                  board.updateNode(node.id, { flipV: !isImageNode(node) ? false : !node.flipV }),
                )}
              />
              <Item
                label={isImageNode(node) && node.grayscale ? '取消灰度' : '转为灰度'}
                onClick={act(() =>
                  board.updateNode(node.id, {
                    grayscale: isImageNode(node) ? !node.grayscale : false,
                  }),
                )}
              />
              <Sep />
              {[1, 0.75, 0.5, 0.25].map((v) => (
                <Item
                  key={v}
                  label={`不透明度 ${Math.round(v * 100)}%`}
                  onClick={act(() => setOpacity(v))}
                />
              ))}
              <Sep />
            </>
          )}
          {multi && (
            <>
              <Item label="左对齐" onClick={act(() => board.alignNodes(ids, 'left'))} />
              <Item label="水平居中" onClick={act(() => board.alignNodes(ids, 'centerX'))} />
              <Item label="右对齐" onClick={act(() => board.alignNodes(ids, 'right'))} />
              <Item label="顶对齐" onClick={act(() => board.alignNodes(ids, 'top'))} />
              <Item label="垂直居中" onClick={act(() => board.alignNodes(ids, 'centerY'))} />
              <Item label="底对齐" onClick={act(() => board.alignNodes(ids, 'bottom'))} />
              <Item label="横向均分" onClick={act(() => board.distributeNodes(ids, 'x'))} />
              <Item label="纵向均分" onClick={act(() => board.distributeNodes(ids, 'y'))} />
              <Sep />
              <Item
                label="统一高度"
                onClick={act(() => board.equalizeNodes(ids, 'height', node.id))}
              />
              <Item
                label="统一宽度"
                onClick={act(() => board.equalizeNodes(ids, 'width', node.id))}
              />
            </>
          )}
        </>
      ) : (
        <>
          <Item
            label="粘贴"
            shortcut="Ctrl+V"
            onClick={act(async () => {
              await board.pasteFromClipboard();
            })}
          />
          <Item
            label="添加图片…"
            onClick={act(async () => {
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
            })}
          />
          <Item
            label="添加备注"
            onClick={act(() => {
              const size = board.containerSizeRef.current;
              board.addTextNote(-board.viewport.x / board.viewport.scale + size.w / 2 / board.viewport.scale, -board.viewport.y / board.viewport.scale + size.h / 2 / board.viewport.scale);
            })}
          />
          <Sep />
          <Item label="适应窗口" shortcut="F" onClick={act(() => board.fitToScreen())} />
          <Item label="实际大小 100%" shortcut="Ctrl+1" onClick={act(() => board.zoom100())} />
        </>
      )}
    </div>
  );
}
