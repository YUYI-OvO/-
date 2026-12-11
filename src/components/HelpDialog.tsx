import { useEffect, useState } from 'react';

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
    <div className="mb-3 rounded-lg border border-sky-800/60 bg-sky-950/30 p-3">
      <div className="mb-1 text-[12.5px] font-medium text-sky-200">浏览器扩展（网页图片收集）</div>
      <p className="text-[11.5px] leading-5 text-zinc-400">
        网页里拖起图片 → 页面底部方框停留一下 → 选画布，图片就存进那块 .YUYI。
      </p>
      <div className="mt-2 flex items-center gap-2 text-[11.5px]">
        <span className="shrink-0 text-zinc-500">地址</span>
        <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
          http://127.0.0.1:{info?.port ?? '—'}
        </code>
        <button
          className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
          onClick={() => info && void copy('地址', `http://127.0.0.1:${info.port}`)}
        >
          {copied === '地址' ? '已复制' : '复制'}
        </button>
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-[11.5px]">
        <span className="shrink-0 text-zinc-500">配对码</span>
        <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] tracking-wider text-amber-300">
          {info?.token ?? '—'}
        </code>
        <button
          className="rounded bg-sky-700 px-2 py-0.5 text-[11px] text-white hover:bg-sky-600"
          onClick={() => info && void copy('配对码', info.token)}
        >
          {copied === '配对码' ? '已复制' : '复制'}
        </button>
        <button
          className="ml-auto rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
          onClick={() => void window.pureRefAPI.openLinkFolder()}
        >
          打开扩展文件夹
        </button>
      </div>
      <p className="mt-2 text-[11px] leading-[1.6] text-zinc-500">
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
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-6"
      onClick={onClose}
    >
      <div
        className="flex w-[430px] max-w-[92vw] flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl"
        style={{ maxHeight: '76vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-4 py-2.5">
          <h2 className="text-[14px] font-medium text-zinc-100">帮助</h2>
          <button
            className="rounded px-2 py-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-white"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {/* 只有中间这块滚动：面板高度固定，标题和底部按钮一直在 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <LinkSection />
          <div className="mb-2 text-[12.5px] font-medium text-zinc-300">快捷键一览</div>
          {SHORTCUTS.map(([key, desc]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-3 border-b border-zinc-800 py-1.5 text-[12.5px]"
            >
              <span className="text-zinc-300">{desc}</span>
              <kbd className="shrink-0 rounded bg-zinc-800 px-2 py-0.5 font-mono text-[11.5px] text-sky-300">
                {key}
              </kbd>
            </div>
          ))}
          <p className="mt-3 text-[11.5px] leading-5 text-zinc-500">
            看板保存为单个 .YUYI 文件，图片全部内嵌在里面，拷走一个文件就能打开整块看板。
            导出 PNG 会把整块看板按 2 倍清晰度拼成一张图。
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800 px-4 py-2.5">
          <span className="text-[11.5px] text-zinc-500">版本 v{version || '—'}</span>
          <button
            className="rounded bg-sky-600 px-3 py-1 text-[12.5px] text-white hover:bg-sky-500"
            onClick={() => void window.pureRefAPI.checkUpdate(true)}
          >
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
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60"
      onClick={onClose}
    >
      <div
        className="w-[420px] max-w-[92vw] rounded-xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-2 text-base font-medium text-zinc-100">关于 羽弈</h2>
        <p className="text-[13px] leading-6 text-zinc-400">
          这是按 PureRef（pureref.com）功能规格从头写的复刻实现，
          不是 PureRef 官方程序，也没有用它的任何代码。
          用途：画画、做 mood board 时的参考图板——无限画布、始终置顶、极简界面。
        </p>
        <p className="mt-2 text-[13px] leading-6 text-zinc-400">
          技术栈：Electron + Vite + React + TypeScript + Tailwind CSS。
          看板文件 .YUYI，图片 base64 内嵌。
        </p>
        <div className="mt-4 flex items-center justify-between">
          <span className="text-[12px] text-zinc-500">版本 v{version}</span>
          <div className="flex gap-2">
            <button
              className="rounded bg-zinc-700 px-3 py-1.5 text-[13px] text-zinc-200 hover:bg-zinc-600"
              onClick={() => void window.pureRefAPI.checkUpdate(true)}
            >
              检查更新
            </button>
            <button
              className="rounded bg-sky-600 px-3 py-1.5 text-[13px] text-white hover:bg-sky-500"
              onClick={onClose}
            >
              知道了
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
