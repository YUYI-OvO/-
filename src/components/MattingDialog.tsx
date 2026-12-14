import { useEffect, useRef, useState } from 'react';
import { useBoard } from '../store';
import { isImageNode } from '../types';
import { canvasPng, renderMatting, type MaskStroke } from '../lib/matting';
import iconUrl from '../assets/yuyi-icon.png';
import { Icon } from './Icon';

export function MattingDialog() {
  const board = useBoard();
  const latest = useRef(board); latest.current = board;
  const [targets] = useState(() => board.nodes.filter(isImageNode).filter((n) => board.mattingIds.includes(n.id)));
  const [index, setIndex] = useState(0);
  const target = targets[index];
  const [filePath] = useState(board.filePath);
  const canvas = useRef<HTMLCanvasElement>(null);
  const assets = useRef<{ original: ImageBitmap; cutout?: ImageBitmap } | null>(null);
  const request = useRef('');
  const generation = useRef(0);
  const drawing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('先在线抠图，再检查或修补边缘');
  const [background, setBackground] = useState('checker');
  const [zoom, setZoom] = useState(1);
  const [originalView, setOriginalView] = useState(false);
  const [tool, setTool] = useState<'erase' | 'restore'>('erase');
  const [size, setSize] = useState(24);
  const [strokes, setStrokes] = useState<MaskStroke[]>([]);
  const [feather, setFeather] = useState(0);
  const [shrink, setShrink] = useState(0);
  const close = () => { if (!applying) latest.current.setMattingIds([]); };

  useEffect(() => {
    if (!target) { latest.current.setMattingIds([]); return; }
    let alive = true; generation.current += 1;
    setReady(false); setZoom(1); setStrokes([]); setFeather(0); setShrink(0); setOriginalView(false);
    setMessage('先在线抠图，再检查或修补边缘');
    void (async () => {
      try {
        const original = await createImageBitmap(await (await fetch(target.src)).blob());
        if (!alive) { original.close(); return; }
        assets.current = { original };
        const k = Math.min(1, 1500 / Math.max(original.width, original.height));
        if (canvas.current) {
          canvas.current.width = Math.round(original.width * k); canvas.current.height = Math.round(original.height * k);
          canvas.current.getContext('2d')!.drawImage(original, 0, 0, canvas.current.width, canvas.current.height);
        }
      } catch { if (alive) setMessage('原图无法读取，请关闭后重新选择'); }
    })();
    return () => {
      alive = false; generation.current += 1;
      if (request.current) void window.pureRefAPI.cancelMatting(request.current);
      assets.current?.original.close(); assets.current?.cutout?.close(); assets.current = null;
    };
  }, [target]);
  useEffect(() => {
    const off = window.pureRefAPI.onMattingState((msg) => { if (request.current) setMessage(msg); });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    window.addEventListener('keydown', key, true);
    return () => { off(); window.removeEventListener('keydown', key, true); };
  }, [applying]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const data = assets.current, dest = canvas.current;
      if (!data || !dest) return;
      const ctx = dest.getContext('2d')!;
      ctx.clearRect(0, 0, dest.width, dest.height);
      if (!ready || originalView || !data.cutout) ctx.drawImage(data.original, 0, 0, dest.width, dest.height);
      else ctx.drawImage(renderMatting(data.original, data.cutout, strokes, feather, shrink, dest.width, dest.height), 0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, strokes, feather, shrink, originalView]);
  const start = async () => {
    if (busy || applying || !assets.current) return;
    const serial = generation.current;
    const id = crypto.randomUUID(); request.current = id;
    setBusy(true); setMessage('正在提交到在线抠图服务…');
    try {
      const result = await window.pureRefAPI.removeBackground(target.src, id);
      if (generation.current !== serial) return;
      if (!result.ok || !result.dataUrl) throw new Error(result.error || '在线抠图失败');
      const bitmap = await createImageBitmap(await (await fetch(result.dataUrl)).blob());
      if (generation.current !== serial || !assets.current) { bitmap.close(); return; }
      const original = assets.current.original;
      if (bitmap.width !== original.width || bitmap.height !== original.height) { bitmap.close(); throw new Error('结果尺寸与原图不一致，已保留原图'); }
      assets.current.cutout?.close(); assets.current.cutout = bitmap;
      setStrokes([]); setFeather(0); setShrink(0); setReady(true); setOriginalView(false);
      setMessage('抠图已就绪：切换背景检查边缘，必要时用画笔修补');
    } catch (err) { if (generation.current === serial) setMessage((err as Error).message); }
    finally { if (generation.current === serial) { request.current = ''; setBusy(false); } }
  };
  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (event.clientY - r.top) / r.height)) };
  };
  const apply = async () => {
    const data = assets.current;
    if (!data?.cutout || !ready || applying || busy) return;
    setApplying(true);
    try {
      const src = await canvasPng(renderMatting(data.original, data.cutout, strokes, feather, shrink, data.original.width, data.original.height));
      const current = latest.current.nodes.find((n) => n.id === target.id);
      if (latest.current.filePath !== filePath || !current || !isImageNode(current) || current.src !== target.src) throw new Error('原图或当前画布已变化，请重新选择后抠图');
      latest.current.updateNode(target.id, { src });
      latest.current.showToast('已应用抠图，可用 Ctrl+Z 撤销');
      if (index + 1 < targets.length) setIndex(index + 1); else latest.current.setMattingIds([]);
    } catch (err) { setMessage((err as Error).message); }
    finally { setApplying(false); }
  };
  if (!target) return null;
  const button = 'yy-btn border border-[var(--yy-border-2)] bg-[var(--yy-surface-2)] hover:border-sky-400/30 disabled:opacity-35';
  const checker = { backgroundColor: '#d8dce2', backgroundImage: 'conic-gradient(#eef0f4 25%,transparent 0 50%,#eef0f4 0 75%,transparent 0)', backgroundSize: '20px 20px' };
  return <div className="yy-overlay fixed inset-0 z-[180] flex items-center justify-center p-5" role="dialog" aria-modal="true" aria-label="在线抠图与修整">
    <div className="yy-panel yy-pop flex max-h-[94vh] w-[1000px] max-w-full flex-col overflow-auto rounded-2xl text-[var(--yy-text)]">
      <div className="flex items-center justify-between gap-4 border-b border-[var(--yy-border)] bg-gradient-to-r from-sky-500/[0.10] to-transparent px-5 py-4"><div className="flex min-w-0 items-center gap-3"><img src={iconUrl} alt="" className="h-8 w-8 shrink-0 object-contain" /><div className="min-w-0"><h2 className="text-sm font-semibold">在线抠图与修整</h2><p className="mt-1 truncate text-[11px] text-[var(--yy-text-3)]">{target.name} · {index + 1}/{targets.length} · 确认前保留原图</p></div></div><button className={button} disabled={applying} onClick={close}><Icon name="close" size={14} />关闭 <span className="text-[10px] opacity-70">Esc</span></button></div>
      <div className="flex flex-wrap items-center gap-2 px-5 py-3">
        {['checker', 'black', 'white'].map((bg, i) => <button key={bg} className={`${button} ${background === bg ? 'border-sky-500 text-sky-300' : ''}`} onClick={() => setBackground(bg)}>{['透明棋盘格', '黑底', '白底'][i]}</button>)}
        {[1, 2, 4].map((z) => <button key={z} className={`${button} ${zoom === z ? 'text-sky-300' : ''}`} onClick={() => setZoom(z)}>{z === 1 ? '适应' : `${z}×`}</button>)}
        <button className={`${button} ml-auto`} disabled={!ready} onClick={() => setOriginalView(!originalView)}>{originalView ? '查看抠图' : '对比原图'}</button>
      </div>
      <div className="mx-5 flex min-h-[120px] flex-1 items-start justify-start overflow-auto rounded-xl border border-[var(--yy-border-2)] shadow-inner" style={background === 'checker' ? checker : { background: background === 'black' ? '#111' : '#fff' }}>
        <div className="grid min-h-[120px] min-w-full place-items-center"><canvas ref={canvas} aria-label="抠图预览与修补画布" className="block max-h-[48vh] max-w-full touch-none object-contain" style={{ cursor: ready && !originalView ? 'crosshair' : 'default', maxWidth: zoom === 1 ? '100%' : 'none', maxHeight: zoom === 1 ? '48vh' : 'none', width: zoom === 1 ? undefined : (canvas.current?.width || 1) * zoom, height: zoom === 1 ? undefined : (canvas.current?.height || 1) * zoom }}
          onPointerDown={(e) => {
            if (!ready || originalView || busy || applying || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true;
            const width = e.currentTarget.getBoundingClientRect().width;
            const p = point(e);
            setStrokes((prev) => [...prev, { tool, size: size / width, points: [p] }]);
          }}
          onPointerMove={(e) => { if (!drawing.current) return; const p = point(e); setStrokes((prev) => prev.map((s, i) => i === prev.length - 1 ? { ...s, points: [...s.points, p] } : s)); }}
          onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} onLostPointerCapture={() => { drawing.current = false; }} /></div>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-5 py-3">
        <button className={`${button} ${tool === 'erase' ? 'text-sky-300' : ''}`} disabled={!ready || busy} onClick={() => setTool('erase')}>擦除背景</button>
        <button className={`${button} ${tool === 'restore' ? 'text-sky-300' : ''}`} disabled={!ready || busy} onClick={() => setTool('restore')}>恢复主体</button>
        <label className="text-[11px] text-[var(--yy-text-2)]">画笔 {size}<input aria-label="画笔大小" className="ml-2 w-20 align-middle" type="range" min="3" max="100" value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
        <button className={button} disabled={!strokes.length || busy} onClick={() => setStrokes((prev) => prev.slice(0, -1))}>撤销笔画</button>
        <button className={button} disabled={!ready || busy} onClick={() => { setStrokes([]); setFeather(0); setShrink(0); }}>重置修整</button>
      </div>
      <div className="flex flex-wrap gap-6 px-5 pb-3 text-[11px] text-[var(--yy-text-2)]">
        <label>边缘羽化 {feather}px <input aria-label="边缘羽化" className="w-24 align-middle" disabled={!ready || busy} type="range" min="0" max="2" step="0.25" value={feather} onChange={(e) => setFeather(Number(e.target.value))} /></label>
        <label>边缘收缩 {shrink}px <input aria-label="边缘收缩" className="w-24 align-middle" disabled={!ready || busy} type="range" min="0" max="2" step="1" value={shrink} onChange={(e) => setShrink(Number(e.target.value))} /></label>
        <span>默认不收缩、不羽化，尽量保留细毛</span>
      </div>
      <div className="flex items-center gap-4 border-t border-[var(--yy-border)] bg-[var(--yy-bg-2)]/60 px-5 py-4"><div className="min-w-0 flex-1"><p className="text-[12px] text-sky-200" role="status">{message}</p><p className="mt-1 text-[10px] text-[var(--yy-text-3)]">点击在线抠图会将图片上传至 Hugging Face 服务；本机仅处理预览和修补。</p></div>
        <button className={button} disabled={busy || applying} onClick={() => void start()}>{busy ? '在线处理中…' : ready ? '重新在线抠图' : '开始在线抠图'}</button>
        <button className="yy-btn yy-btn-primary h-9 px-4" disabled={!ready || busy || applying} onClick={() => void apply()}>{applying ? '应用中…' : index + 1 < targets.length ? '应用并处理下一张' : '应用到画布'}</button>
      </div>
    </div>
  </div>;
}
