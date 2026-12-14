import { app, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// ---------- 在线抠图 ----------
// 走 HuggingFace 上的开源抠图空间（BiRefNet 系列模型）的公开 Gradio 接口：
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

const jobs = new Map<string, AbortController>();
export function cancelMatting(id: string): void { jobs.get(id)?.abort(); }
async function request<T>(url: string, init: RequestInit, signal: AbortSignal, ms: number, read: (r: Response) => Promise<T>): Promise<T> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  const response = await fetch(url, { ...init, signal: combined });
  if (!response.ok) throw new Error(`在线服务请求失败：HTTP ${response.status}`);
  return await read(response);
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
  return [...new Set(out)];
}

function hasTransparency(buf: Buffer, original: { width: number; height: number }): boolean {
  const image = nativeImage.createFromBuffer(buf);
  if (image.isEmpty()) return false;
  const size = image.getSize();
  if (size.width !== original.width || size.height !== original.height) return false;
  const pixels = image.toBitmap();
  let visible = false, transparent = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] > 0) visible = true;
    if (pixels[i] < 255) transparent = true;
    if (visible && transparent) return true;
  }
  return false;
}
async function fetchImage(url: string, signal: AbortSignal): Promise<Buffer> {
  if (new URL(url).origin !== new URL(BASE).origin) throw new Error('抠图服务返回了非预期的下载地址');
  return await request(url, {}, signal, 60000, async (r) => {
    const reader = r.body?.getReader();
    if (!reader) throw new Error('结果图片为空');
    const parts: Buffer[] = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 64 * 1024 * 1024) { await reader.cancel(); throw new Error('结果图片过大'); }
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts);
  });
}

async function runOnce(dataUrl: string, signal: AbortSignal): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  progress(`收到抠图请求（图片约 ${Math.round(dataUrl.length / 1024)} KB）`);

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  try {
    if (signal.aborted) throw new Error('已取消抠图');
    if (!dataUrl.startsWith('data:image/') || dataUrl.length > 80 * 1024 * 1024) throw new Error('图片格式或大小不支持');
    const original = nativeImage.createFromDataURL(dataUrl);
    if (original.isEmpty()) throw new Error('原图无法解码');
    const size = original.getSize();
    if (size.width * size.height > 24000000) throw new Error('图片过大，请先裁剪到2400万像素以内');
    progress('正在提交到在线抠图服务…');
    const { event_id: eventId } = await request(`${BASE}/gradio_api/call/image`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [{ url: dataUrl }] }),
    }, signal, SUBMIT_TIMEOUT, (r) => r.json()) as { event_id?: string };
    if (!eventId) throw new Error('提交失败：没有拿到任务编号');
    log(`任务已提交 ${eventId}`);

    progress('在线服务处理中…');
    let waited = 0;
    heartbeat = setInterval(() => {
      waited += 10;
      progress(`在线服务处理中，已等待 ${waited} 秒…`);
    }, 10000);

    const sse = await request(`${BASE}/gradio_api/call/image/${encodeURIComponent(eventId)}`, {},
      signal, RESULT_TIMEOUT, (r) => r.text());
    const urls = collectUrls(parseSse(sse));
    if (!urls.length) throw new Error('服务没有返回图片');
    log(`拿到 ${urls.length} 个结果地址`);

    // 服务返回原图与结果图；从后向前逐张验证真实透明像素，而非只看文件是否带 alpha 通道。
    for (const url of urls.slice().reverse()) {
      if (signal.aborted) throw new Error('已取消抠图');
      const buf = await fetchImage(url, signal);
      if (!hasTransparency(buf, size)) continue;
      const png = nativeImage.createFromBuffer(buf).toPNG();
      progress('抠图完成，请在预览中检查边缘');
      return { ok: true, dataUrl: `data:image/png;base64,${png.toString('base64')}` };
    }
    throw new Error('没有取得有效的透明抠图结果，已保留原图');
  } catch (err) {
    const msg = signal.aborted ? '已取消抠图' : err instanceof Error ? err.message : String(err);
    log(`抠图失败: ${msg}`);
    return { ok: false, error: msg };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
}

/** 对外入口：串行执行，返回透明 PNG 的 data URL */
export function removeBackground(
  dataUrl: string,
  requestId: string,
): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  if (!requestId || jobs.has(requestId)) return Promise.resolve({ ok: false, error: '无效或重复的抠图任务' });
  const controller = new AbortController();
  jobs.set(requestId, controller);
  const task = queue.then(() => runOnce(dataUrl, controller.signal)).finally(() => jobs.delete(requestId));
  queue = task.catch(() => undefined);
  return task;
}

/** 退出前清理（HTTP 方案没有常驻窗口，留空保持接口一致） */
export function disposeMatting(): void {
  for (const controller of jobs.values()) controller.abort();
  jobs.clear();
  progressHandler = null;
}
