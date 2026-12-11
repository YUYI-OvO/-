import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// ---------- 在线抠图 ----------
// 走 HuggingFace 上的开源抠图空间（RMBG 系列模型）的公开 Gradio 接口：
//   提交：POST /gradio_api/call/image   { data: [{ url: <图片 data URL> }] }  -> { event_id }
//   取结果：GET  /gradio_api/call/image/<event_id>  (SSE，完成后返回图片地址)
// 接口允许程序调用，不需要账号或密钥；返回两张图：原图(RGB) 与 抠图结果(RGBA)，取带透明通道的那张。

const BASE = 'https://not-lain-background-removal.hf.space';
const SUBMIT_TIMEOUT = 90000;
// 空间休眠后第一次调用需要冷启动，整体给足时间
const RESULT_TIMEOUT = 300000;

let progressHandler: ((msg: string) => void) | null = null;
let queue: Promise<unknown> = Promise.resolve();

export function setMattingProgressHandler(fn: ((msg: string) => void) | null): void {
  progressHandler = fn;
}

function log(line: string): void {
  try {
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'matting.log'),
      `[${new Date().toISOString()}] ${line}\n`,
      'utf-8',
    );
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function progress(msg: string): void {
  log(msg);
  try {
    progressHandler?.(msg);
  } catch {
    /* 界面已关闭时忽略 */
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error(msg)), ms)),
  ]);
}

/** 从 Gradio 的 SSE 文本里取出最后一次 data: 的 JSON */
function parseSse(text: string): unknown {
  let payload: unknown = null;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const raw = t.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      payload = JSON.parse(raw);
    } catch {
      /* 忽略非 JSON 行 */
    }
  }
  return payload;
}

/** 递归收集结果里的图片地址 */
function collectUrls(payload: unknown): string[] {
  const out: string[] = [];
  const visit = (v: unknown): void => {
    if (v == null) return;
    if (Array.isArray(v)) {
      v.forEach(visit);
      return;
    }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.url === 'string' && /^https?:\/\//.test(o.url)) out.push(o.url);
      for (const val of Object.values(o)) visit(val);
    }
  };
  visit(payload);
  return out;
}

/** 判断 PNG 是否带透明通道（colorType 4/6） */
function pngHasAlpha(buf: Buffer): boolean {
  if (buf.length < 26) return true;
  const isPng = buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
  if (!isPng) return true; // 其他格式（webp 等）默认认为可能就是结果
  const colorType = buf[25];
  return colorType === 4 || colorType === 6;
}

async function fetchImage(url: string): Promise<{ buf: Buffer; mime: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载结果图失败: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, mime: (res.headers.get('content-type') || 'image/png').split(';')[0] };
}

async function runOnce(dataUrl: string): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  progress(`收到抠图请求（图片约 ${Math.round(dataUrl.length / 1024)} KB）`);

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  try {
    progress('正在提交到在线抠图服务…');
    const submit = await withTimeout(
      fetch(`${BASE}/gradio_api/call/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: [{ url: dataUrl }] }),
      }),
      SUBMIT_TIMEOUT,
      '提交超时（在线服务可能正在冷启动，请重试）',
    );
    if (!submit.ok) throw new Error(`提交失败: HTTP ${submit.status}`);
    const { event_id: eventId } = (await submit.json()) as { event_id?: string };
    if (!eventId) throw new Error('提交失败：没有拿到任务编号');
    log(`任务已提交 ${eventId}`);

    progress('在线服务处理中…');
    let waited = 0;
    heartbeat = setInterval(() => {
      waited += 10;
      progress(`在线服务处理中，已等待 ${waited} 秒…`);
    }, 10000);

    const sse = await withTimeout(
      fetch(`${BASE}/gradio_api/call/image/${eventId}`).then((r) => r.text()),
      RESULT_TIMEOUT,
      '等待结果超时',
    );
    const urls = collectUrls(parseSse(sse));
    if (!urls.length) throw new Error('服务没有返回图片');
    log(`拿到 ${urls.length} 个结果地址`);

    // 依次下载，优先取带透明通道的那张
    const images: { buf: Buffer; mime: string }[] = [];
    for (const url of urls) images.push(await fetchImage(url));
    const alpha = images.find((img) => pngHasAlpha(img.buf));
    const picked = alpha ?? images[images.length - 1];

    progress('抠图完成');
    return { ok: true, dataUrl: `data:${picked.mime};base64,${picked.buf.toString('base64')}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`抠图失败: ${msg}`);
    return { ok: false, error: msg };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
}

/** 对外入口：串行执行，返回透明 PNG 的 data URL */
export function removeBackground(
  dataUrl: string,
): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  const task = queue.then(() => runOnce(dataUrl));
  queue = task.catch(() => undefined);
  return task as Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
}

/** 退出前清理（HTTP 方案没有常驻窗口，留空保持接口一致） */
export function disposeMatting(): void {
  progressHandler = null;
}
