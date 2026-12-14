import { useEffect, useMemo, useRef, useState } from 'react';
import { useBoard } from '../store';
import { isImageNode, isTextNode } from '../types';
import { Icon } from './Icon';

/**
 * 搜索面板：按图片文件名（文字节点按内容）模糊匹配，回车把视口飞到那张图上。
 * 图多的时候不用再靠滚轮瞎找。
 */
export function SearchPanel() {
  const board = useBoard();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return [];
    return board.nodes
      .filter((n) =>
        isImageNode(n)
          ? n.name.toLowerCase().includes(k)
          : isTextNode(n)
            ? n.text.toLowerCase().includes(k)
            : false,
      )
      .slice(0, 8);
  }, [q, board.nodes]);

  useEffect(() => setIdx(0), [q]);

  const go = (id: string) => {
    board.focusNode(id);
    board.setSearchOpen(false);
  };

  return (
    <div className="yy-panel yy-pop absolute left-1/2 top-3 z-40 w-[420px] -translate-x-1/2 overflow-hidden">
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        <Icon name="search" size={16} className="text-sky-300" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              board.setSearchOpen(false);
            } else if (e.key === 'Enter') {
              if (results[idx]) go(results[idx].id);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIdx((i) => Math.min(results.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIdx((i) => Math.max(0, i - 1));
            }
          }}
          placeholder="搜索图片名字 / 文字内容…"
          className="w-full bg-transparent text-[13px] text-[var(--yy-text)] outline-none placeholder:text-[var(--yy-text-3)] focus-visible:outline-none"
        />
        <span className="yy-kbd shrink-0">Enter</span>
      </div>
      {results.length > 0 && (
        <div className="max-h-64 overflow-y-auto border-t border-[var(--yy-border)] p-1">
          {results.map((n, i) => (
            <button
              key={n.id}
              onMouseEnter={() => setIdx(i)}
              onClick={() => go(n.id)}
              className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] ${
                i === idx ? 'bg-[var(--yy-brand-soft)] text-white' : 'text-[var(--yy-text-2)]'
              }`}
            >
              <span className="truncate">
                {isImageNode(n)
                  ? n.name
                  : isTextNode(n)
                    ? n.text.replace(/\s+/g, ' ').slice(0, 40)
                    : ''}
              </span>
              {isImageNode(n) && (
                <span className="shrink-0 tabular-nums text-[11px] text-[var(--yy-text-3)]">
                  {Math.round(n.naturalW)}×{Math.round(n.naturalH)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {q.trim() && results.length === 0 && (
        <div className="border-t border-[var(--yy-border)] px-3.5 py-2.5 text-[12px] text-[var(--yy-text-3)]">
          没有匹配的内容
        </div>
      )}
    </div>
  );
}
