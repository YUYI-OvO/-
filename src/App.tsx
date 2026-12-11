import { useEffect, useRef, useState } from 'react';
import type { UpdateState } from '../electron/preload';
import { BoardProvider, useBoard } from './store';
import { Home } from './components/Home';
import { CanvasView } from './components/CanvasView';
import { Minimap } from './components/Minimap';
import { StatusBar, TitleBar, Toolbar } from './components/Toolbar';
import { AboutDialog, HelpDialog } from './components/HelpDialog';
import { isImageNode } from './types';
import { parseBoard } from './lib/fileformat';

function Shell() {
  const board = useBoard();
  const boardRef = useRef(board);
  boardRef.current = board;
  const [helpOpen, setHelpOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [home, setHome] = useState(true);
  // 有未保存修改时点「首页」弹出的保存提醒
  const [leavePrompt, setLeavePrompt] = useState(false);
  // 上次异常退出留下的自动保存快照
  const [snapshot, setSnapshot] = useState<{ content: string; mtime: number } | null>(null);
  // 更新下载进度（主进程推送）
  const [upd, setUpd] = useState<UpdateState | null>(null);

  useEffect(() => {
    const off = window.pureRefAPI.onUpdateState((s) => {
      setUpd(s);
      // 下载完成 / 出错后横幅留 8 秒再消失（完成时还会弹原生对话框）
      if (s.phase === 'ready' || s.phase === 'error') {
        window.setTimeout(() => setUpd((cur) => (cur === s ? null : cur)), 8000);
      }
    });
    return off;
  }, []);

  // 在线抠图的进展（主进程推送），后台跑十几秒时至少让用户看到状态
  useEffect(() => {
    return window.pureRefAPI.onMattingState((msg) => {
      boardRef.current.showToast(msg);
    });
  }, []);

  // 启动时检查：正常退出会删掉快照，还能读到就说明上次没正常关
  useEffect(() => {
    void window.pureRefAPI.readAutosave().then((snap) => {
      if (snap) setSnapshot(snap);
    });
  }, []);

  const restoreSnapshot = () => {
    const snap = snapshot;
    if (!snap) return;
    setSnapshot(null);
    try {
      boardRef.current.restoreDoc(parseBoard(snap.content));
      setHome(false);
    } catch {
      boardRef.current.showToast('快照已损坏，无法恢复');
    }
    void window.pureRefAPI.clearAutosave();
  };

  const discardSnapshot = () => {
    setSnapshot(null);
    void window.pureRefAPI.clearAutosave();
  };

  /** 回首页：有未保存的修改就先提示保存，避免从首页重新打开时丢失改动 */
  const goHome = () => {
    if (boardRef.current.dirty) {
      setLeavePrompt(true);
      return;
    }
    setHome(true);
  };

  const saveAndGoHome = async () => {
    const ok = await boardRef.current.saveBoard();
    if (!ok) return; // 另存为被取消 / 保存失败：留在当前画布
    setLeavePrompt(false);
    setHome(true);
  };

  // 把未保存状态同步给主进程，关闭窗口时由主进程弹确认框
  useEffect(() => {
    void window.pureRefAPI.setDirty(board.dirty);
  }, [board.dirty]);

  // 主进程菜单动作
  useEffect(() => {
    const off = window.pureRefAPI.onMenuAction((action, arg) => {
      const b = boardRef.current;
      switch (action) {
        case 'new': b.newBoard(); setHome(false); break;
        case 'open': void b.openBoard().then((ok) => { if (ok) setHome(false); }); break;
        case 'save': void b.saveBoard(); break;
        case 'save-as': void b.saveBoardAs(); break;
        case 'save-and-close':
          void (async () => {
            const ok = await b.saveBoard();
            if (ok) await window.pureRefAPI.closeAfterSave();
          })();
          break;
        case 'export-png': void b.exportPng(); break;
        case 'undo': b.undo(); break;
        case 'redo': b.redo(); break;
        case 'duplicate': b.duplicateNodes(b.selection); break;
        case 'paste': void b.pasteFromClipboard(); break;
        case 'delete': b.removeNodes(b.selection); break;
        case 'select-all': b.setSelection(b.nodes.map((n) => n.id)); break;
        case 'fit': b.fitToScreen(); break;
        case 'zoom-100': b.zoom100(); break;
        case 'zoom-in': b.zoomTo(1.25); break;
        case 'zoom-out': b.zoomTo(0.8); break;
        case 'toggle-always-on-top':
          if (typeof arg === 'boolean' ? arg !== b.alwaysOnTop : true) b.toggleAlwaysOnTop();
          break;
        case 'toggle-minimal': b.setMinimal(!b.minimal); break;
        case 'show-help': setHelpOpen(true); break;
        case 'show-about': setAboutOpen(true); break;
        default: break;
      }
    });
    return off;
  }, []);

  // 双击 .YUYI（或从资源管理器打开）时直接载入对应看板
  useEffect(() => {
    const open = (filePath: string) => {
      void boardRef.current.openBoardPath(filePath).then((ok) => {
        if (ok) setHome(false);
      });
    };
    void window.pureRefAPI.startupBoard().then((p) => {
      if (p) open(p);
    });
    return window.pureRefAPI.onOpenBoardFile(open);
  }, []);

  // 全局快捷键
  useEffect(() => {
    const isEditable = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el || !el.tagName) return false;
      return (
        ['INPUT', 'TEXTAREA'].includes(el.tagName) ||
        el.isContentEditable ||
        el.closest?.('[contenteditable="true"]') !== null
      );
    };
    const onKey = (e: KeyboardEvent) => {
      const b = boardRef.current;
      if (b.editingTextId || isEditable(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'f') { e.preventDefault(); b.setSearchOpen(true); return; }
      if (mod && key === 's' && !e.shiftKey) { e.preventDefault(); void b.saveBoard(); return; }
      if (mod && key === 's' && e.shiftKey) { e.preventDefault(); void b.saveBoardAs(); return; }
      if (mod && key === 'o') { e.preventDefault(); void b.openBoard().then((ok) => { if (ok) setHome(false); }); return; }
      if (mod && key === 'n') { e.preventDefault(); b.newBoard(); setHome(false); return; }
      if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); b.undo(); return; }
      if ((mod && key === 'y') || (mod && key === 'z' && e.shiftKey)) { e.preventDefault(); b.redo(); return; }
      if (mod && key === 'v') { e.preventDefault(); void b.pasteFromClipboard().then((ok) => { if (ok) setHome(false); }); return; }
      if (mod && key === 'd') { e.preventDefault(); b.duplicateNodes(b.selection); return; }
      if (mod && key === 'g' && e.shiftKey) { e.preventDefault(); b.ungroupSelection(); return; }
      if (mod && key === 'g') { e.preventDefault(); b.groupSelection(); return; }
      if (mod && key === 'a') { e.preventDefault(); b.setSelection(b.nodes.map((n) => n.id)); return; }
      if (mod && key === 't') { e.preventDefault(); b.toggleAlwaysOnTop(); return; }
      if (mod && key === 'm') { e.preventDefault(); b.setMinimal(!b.minimal); return; }
      if (mod && key === '1') { e.preventDefault(); b.zoom100(); return; }
      if (mod && (key === '=' || key === '+')) { e.preventDefault(); b.zoomTo(1.25); return; }
      if (mod && key === '-') { e.preventDefault(); b.zoomTo(0.8); return; }
      if (key === 'delete' || key === 'backspace') {
        if (b.selection.length > 0) { e.preventDefault(); b.removeNodes(b.selection); }
        return;
      }
      if (key === 'f') { b.fitToScreen(); return; }
      if (key === 'c') {
        const first = b.nodes.find((n) => b.selection.includes(n.id) && isImageNode(n));
        if (first) b.setCroppingId(first.id);
        return;
      }
      if (key === 'r') {
        const targets = b.nodes.filter((n) => b.selection.includes(n.id) && isImageNode(n));
        if (targets.length > 0) {
          b.updateNodes(targets.map((n) => ({ id: n.id, patch: { rotation: (n.rotation + 90) % 360 } })));
        }
        return;
      }
      if (key === 'escape') {
        if (b.searchOpen) b.setSearchOpen(false);
        else if (b.croppingId) b.setCroppingId(null);
        else if (b.minimal) b.setMinimal(false);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#1b1b1d]">
      <TitleBar onShowHelp={() => setHelpOpen(true)} home={home} />
      {home ? (
        <Home onEnter={() => setHome(false)} />
      ) : (
        <>
          {!board.minimal && <Toolbar onHome={goHome} />}
          <div className="relative flex min-h-0 flex-1">
            <CanvasView />
            {!board.minimal && <Minimap />}
          </div>
          {!board.minimal && <StatusBar />}
        </>
      )}

      {/* 极简模式：右上角一个小按钮退出 */}
      {board.minimal && (
        <button
          className="absolute right-3 top-12 z-50 rounded bg-zinc-800/80 px-2 py-1 text-[12px] text-zinc-300 opacity-40 hover:opacity-100"
          title="退出极简模式 (Ctrl+M 或 Esc)"
          onClick={() => board.setMinimal(false)}
        >
          退出极简 (Ctrl+M)
        </button>
      )}

      {board.toast && (
        <div
          key={board.toast.id}
          className="pointer-events-none fixed bottom-12 left-1/2 z-[90] -translate-x-1/2 rounded-lg bg-zinc-800 px-3 py-1.5 text-[13px] text-zinc-100 shadow-xl"
        >
          {board.toast.msg}
        </div>
      )}

      {/* 更新下载进度：不打断操作，挂在标题栏下方 */}
      {upd && (
        <div className="pointer-events-none fixed left-1/2 top-11 z-[95] w-[300px] -translate-x-1/2 rounded-lg border border-zinc-700 bg-zinc-800/95 px-3 py-2 shadow-2xl">
          <div className="flex items-center justify-between text-[12px]">
            <span className={upd.phase === 'error' ? 'text-amber-400' : 'text-zinc-200'}>
              {upd.phase === 'start'
                ? '正在准备更新…'
                : upd.phase === 'progress'
                  ? `正在下载 v${upd.version || ''} 更新`
                  : upd.phase === 'ready'
                    ? `v${upd.version || ''} 已下载完成`
                    : '自动更新失败'}
            </span>
            <span className="text-zinc-400">
              {upd.phase === 'progress' ? `${upd.percent}%` : ''}
            </span>
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-700">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                upd.phase === 'error' ? 'bg-amber-500' : 'bg-sky-500'
              }`}
              style={{ width: `${upd.phase === 'start' ? 3 : Math.max(3, upd.percent)}%` }}
            />
          </div>
        </div>
      )}

      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {/* 回首页前的保存提醒：不保存就回首页，之后再打开这张看板会读回上一次保存的内容 */}
      {leavePrompt && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60">
          <div className="w-[420px] max-w-[92vw] rounded-xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl">
            <h2 className="mb-2 text-base font-medium text-zinc-100">还有修改没有保存</h2>
            <p className="mb-4 text-[13px] leading-relaxed text-zinc-400">
              看板「{board.boardName}」有未保存的修改。返回首页前要先保存吗？
            </p>
            <div className="flex justify-end gap-2">
              <button
                className="rounded bg-zinc-700 px-3 py-1.5 text-[13px] text-zinc-200 hover:bg-zinc-600"
                onClick={() => setLeavePrompt(false)}
              >
                取消
              </button>
              <button
                className="rounded bg-zinc-700 px-3 py-1.5 text-[13px] text-zinc-200 hover:bg-zinc-600"
                onClick={() => {
                  setLeavePrompt(false);
                  setHome(true);
                }}
              >
                不保存
              </button>
              <button
                className="rounded bg-sky-600 px-3 py-1.5 text-[13px] text-white hover:bg-sky-500"
                onClick={() => void saveAndGoHome()}
              >
                保存并返回
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 崩溃恢复：上次没正常退出时，把自动保存的快照还原回来 */}
      {snapshot && (
        <div className="fixed inset-0 z-[105] flex items-center justify-center bg-black/60">
          <div className="w-[420px] max-w-[92vw] rounded-xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl">
            <h2 className="mb-2 text-base font-medium text-zinc-100">发现上次未正常关闭的看板</h2>
            <p className="mb-4 text-[13px] leading-relaxed text-zinc-400">
              羽弈上次没有正常退出，这里保留了一份自动保存的快照（
              {new Date(snapshot.mtime).toLocaleString('zh-CN')}）。要把它恢复到画布上吗？
            </p>
            <div className="flex justify-end gap-2">
              <button
                className="rounded bg-zinc-700 px-3 py-1.5 text-[13px] text-zinc-200 hover:bg-zinc-600"
                onClick={discardSnapshot}
              >
                丢弃
              </button>
              <button
                className="rounded bg-sky-600 px-3 py-1.5 text-[13px] text-white hover:bg-sky-500"
                onClick={restoreSnapshot}
              >
                恢复看板
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <BoardProvider>
      <Shell />
    </BoardProvider>
  );
}
