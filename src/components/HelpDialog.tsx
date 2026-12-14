import { useEffect, useState } from 'react';
import iconUrl from '../assets/yuyi-icon.png';
import { Icon } from './Icon';

const SHORTCUTS: [string, string][] = [
  ['Ctrl+V', '粘贴剪贴板图片'],
  ['Ctrl+S', '保存看板'],
  ['Ctrl+Shift+S', '另存为'],
  ['Ctrl+O', '打开看板'],
  ['Ctrl+N', '新建空白看板'],
  ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'],
  ['Ctrl+D', '复制选中'],
  ['Delete', '删除选中'],
  ['Ctrl+A', '全选'],
  ['Ctrl+G', '分组选中节点，再按一次解散分组'],
  ['Ctrl+Shift+G', '取消分组'],
  ['拖选区四角', '多选/整组等比缩放'],
  ['拖动图片 / 拖动手柄', '靠近其他图片的边或中线自动吸附（按住 Ctrl 临时关闭）'],
  ['空格 + 拖动', '平移画布（或中键拖动）'],
  ['滚轮', '以光标为中心缩放'],
  ['F', '适应窗口'],
  ['Ctrl+1', '实际大小 100%'],
  ['Ctrl+= / Ctrl+-', '放大 / 缩小'],
  ['Ctrl+T', '始终置顶开关'],
  ['Ctrl+M', '极简模式开关'],
  ['Ctrl+Alt+P', '全局唤起羽弈（不占用画布焦点）'],
  ['C', '裁剪选中的图片（Enter 确认，Esc 取消）'],
  ['R', '选中图片顺时针转 90°'],
  ['双击空白处', '新建文字备注'],
  ['双击图片', '单独查看大图（可复制图片，Esc 关闭）'],
  ['Alt + 拖拽图片', '把图片直接拖到 Photoshop / 微信等外部软件'],
  ['右键', '更多操作（对齐、统一尺寸、不透明度、翻转、灰度、层级…）'],
];

/** 网页图片收集扩展的配对信息：地址 + 配对码 + 一键复制 */
function LinkSection() {
  const [info, setInfo] = useState<{ port: number; token: string } | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    void window.pureRefAPI.linkInfo().then((v) => setInfo({ port: v.port, token: v.token }));
  }, []);

  const copy = async (what: '地址' | '配对码', text: string) => {
    await window.pureRefAPI.copyText(text);
    setCopied(what);
    window.setTimeout(() => setCopied(''), 1200);
  };

  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-sky-500/25 bg-gradient-to-br from-sky-500/[0.12] to-sky-500/[0.03] p-3.5">
      <div className="mb-1 flex items-center gap-2 text-[12.5px] font-medium text-sky-100">
        <Icon name="link" size={15} className="text-sky-300" />
        浏览器扩展（网页图片收集）
      </div>
      <p className="text-[11.5px] leading-5 text-[var(--yy-text-2)]">
        鼠标悬停图片，点击「存入羽弈」并选择画布，也可以继续拖图到页面底部方框。默认收集当前完整图片，高清需要时再获取。
      </p>
      <div className="mt-3 flex items-center gap-2 text-[11.5px]">
        <span className="w-10 shrink-0 text-[var(--yy-text-3)]">地址</span>
        <code className="rounded-md bg-[var(--yy-bg)] px-2 py-1 font-mono text-[11px] text-sky-300 ring-1 ring-inset ring-[var(--yy-border)]">
          http://127.0.0.1:{info?.port ?? '—'}
        </code>
        <button
          className="yy-btn yy-btn-sm"
          onClick={() => info && void copy('地址', `http://127.0.0.1:${info.port}`)}
        >
          <Icon name={copied === '地址' ? 'check' : 'copy'} size={12} />
          {copied === '地址' ? '已复制' : '复制'}
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2 text-[11.5px]">
        <span className="w-10 shrink-0 text-[var(--yy-text-3)]">配对码</span>
        <code className="rounded-md bg-[var(--yy-bg)] px-2 py-1 font-mono text-[11px] tracking-wider text-amber-300 ring-1 ring-inset ring-[var(--yy-border)]">
          {info?.token ?? '—'}
        </code>
        <button
          className="yy-btn yy-btn-sm yy-btn-primary"
          onClick={() => info && void copy('配对码', info.token)}
        >
          <Icon name={copied === '配对码' ? 'check' : 'copy'} size={12} />
          {copied === '配对码' ? '已复制' : '复制'}
        </button>
        <button
          className="yy-btn yy-btn-sm yy-btn-ghost ml-auto"
          onClick={() => void window.pureRefAPI.openLinkFolder()}
        >
          <Icon name="folder" size={12} />
          扩展文件夹
        </button>
      </div>
      <p className="mt-3 text-[11px] leading-[1.7] text-[var(--yy-text-3)]">
        {`Edge / Chrome 地址栏进 edge://extensions 或 chrome://extensions → 打开「开发者模式 / 开发人员模式」→「加载已解压的扩展 / 加载解压缩的扩展」→ 选上面那个文件夹 → 点扩展的「选项 / 扩展选项」，填入地址和配对码。`}
      </p>
    </div>
  );
}

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [version, setVersion] = useState('');
  useEffect(() => {
    if (!open) return;
    void window.pureRefAPI.getVersion().then((v) => setVersion(v));
  }, [open]);
  if (!open) return null;
  return (
    <div className="yy-overlay fixed inset-0 z-[100] flex items-center justify-center p-6" onClick={onClose}>
      <div
        className="yy-panel yy-pop flex w-[480px] max-w-[92vw] flex-col overflow-hidden"
        style={{ maxHeight: '80vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--yy-border)] px-4 py-3">
          <h2 className="flex items-center gap-2 text-[14px] font-medium text-[var(--yy-text)]">
            <Icon name="help" size={16} className="text-sky-300" />
            帮助
          </h2>
          <button
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--yy-text-3)] hover:bg-[var(--yy-surface-2)] hover:text-white"
            aria-label="关闭"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        {/* 只有中间这块滚动：面板高度固定，标题和底部按钮一直在 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <LinkSection />
          <div className="mb-1.5 text-[11.5px] font-medium uppercase tracking-[0.12em] text-[var(--yy-text-3)]">快捷键</div>
          {SHORTCUTS.map(([key, desc]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-3 border-b border-[var(--yy-border)]/70 py-2 text-[12.5px] last:border-0"
            >
              <span className="text-[var(--yy-text-2)]">{desc}</span>
              <kbd className="yy-kbd shrink-0">{key}</kbd>
            </div>
          ))}
          <p className="mt-3 rounded-lg bg-[var(--yy-bg)]/60 p-3 text-[11.5px] leading-5 text-[var(--yy-text-3)]">
            看板保存为单个 .YUYI 文件，图片全部内嵌在里面，拷走一个文件就能打开整块看板。
            导出 PNG 会把整块看板按 2 倍清晰度拼成一张图。
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-[var(--yy-border)] px-4 py-3">
          <span className="text-[11.5px] text-[var(--yy-text-3)]">版本 v{version || '—'}</span>
          <button className="yy-btn yy-btn-primary" onClick={() => void window.pureRefAPI.checkUpdate(true)}>
            检查更新
          </button>
        </div>
      </div>
    </div>
  );
}

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [version, setVersion] = useState('1.0.0');
  useEffect(() => {
    if (!open) return;
    void window.pureRefAPI.getVersion().then((v) => setVersion(v));
  }, [open]);
  if (!open) return null;
  return (
    <div className="yy-overlay fixed inset-0 z-[100] flex items-center justify-center" onClick={onClose}>
      <div className="yy-panel yy-pop w-[420px] max-w-[92vw] overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="relative flex flex-col items-center bg-[radial-gradient(ellipse_at_50%_0%,rgba(46,155,255,0.22),transparent_70%)] px-5 pb-4 pt-7">
          <img src={iconUrl} alt="羽弈" draggable={false} className="h-14 w-14 object-contain drop-shadow-[0_6px_16px_rgba(10,120,220,0.55)]" />
          <h2 className="mt-3 pl-[0.3em] text-[17px] font-semibold tracking-[0.3em] text-[var(--yy-text)]">羽弈</h2>
          <span className="mt-1 rounded-full bg-[var(--yy-brand-soft)] px-2 text-[11px] leading-5 text-sky-300">v{version}</span>
        </div>
        <div className="px-5 pb-5">
        <p className="text-[12.5px] leading-6 text-[var(--yy-text-2)]">
          这是按 PureRef（pureref.com）功能规格从头写的复刻实现，
          不是 PureRef 官方程序，也没有用它的任何代码。
          用途：画画、做 mood board 时的参考图板——无限画布、始终置顶、极简界面。
        </p>
        <p className="mt-2 text-[12.5px] leading-6 text-[var(--yy-text-3)]">
          技术栈：Electron + Vite + React + TypeScript + Tailwind CSS。
          看板文件 .YUYI，图片 base64 内嵌。
        </p>
        <div className="mt-5 flex items-center justify-end gap-2">
            <button className="yy-btn" onClick={() => void window.pureRefAPI.checkUpdate(true)}>
              检查更新
            </button>
            <button className="yy-btn yy-btn-primary" onClick={onClose}>
              知道了
            </button>
        </div>
        </div>
      </div>
    </div>
  );
}
