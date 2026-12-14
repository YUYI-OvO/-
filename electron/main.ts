import { app, BrowserWindow, dialog, ipcMain, clipboard, nativeImage, Menu, globalShortcut, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'node:path';
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { cancelMatting, disposeMatting, removeBackground, setMattingProgressHandler } from './matting';
import { getLinkInfo, startLinkServer } from './linkServer';
import { allowBoardWrite, assertBoardWritable, boardPathKey, trashRecentBoard, withBoardFileLock } from './archive';

// 启动诊断日志：写到 %APPDATA%\pureref-clone\boot.log。
// 程序如果在窗口出现前就退出，这个文件能看出卡在哪一步。
function bootLog(line: string): void {
  try {
    const dir = process.env.APPDATA
      ? path.join(process.env.APPDATA, 'pureref-clone')
      : app.getPath('userData');
    fs.appendFileSync(path.join(dir, 'boot.log'), `[${new Date().toISOString()}] ${line}\n`, 'utf-8');
  } catch {
    /* 诊断失败不影响启动 */
  }
}
bootLog(`main loaded, argv=${process.argv.join(' ')}`);

const isDev = !!process.env.VITE_DEV_SERVER_URL;

// 强制走 GPU：本机是双显卡 + 远程虚拟显示适配器，Electron 默认可能落到核显/软件渲染，
// 那会让画布缩放非常卡。这几个开关让 Chromium 忽略黑名单并启用 GPU 光栅化。
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

let mainWindow: BrowserWindow | null = null;
// 渲染进程的未保存状态（由渲染进程同步过来，关闭窗口前据此提示）
let rendererDirty = false;
let allowClose = false;
let closePromptOpen = false;

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const BOARD_FILE_RE = /\.(yuyi|pureref\.json)$/i;

// 从命令行参数里找看板文件（双击 .YUYI 时由资源管理器传入）
function boardPathFromArgv(argv: string[]): string | null {
  for (const a of argv) {
    if (!a || a.startsWith('-')) continue;
    if (!BOARD_FILE_RE.test(a)) continue;
    const p = path.resolve(a);
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* 忽略 */
    }
  }
  return null;
}

let pendingBoardPath: string | null = boardPathFromArgv(process.argv);

// ---------- 检查更新 ----------
// 优先读取 GitHub 上的更新信息。迁移期间，GitHub 文件尚未公开时继续使用 Gitee。
// { "version": "1.0.1", "notes": "本次更新内容", "url": "安装包下载地址" }
const UPDATE_FEED_URL = 'https://raw.githubusercontent.com/YUYI-OvO/-/main/latest.json';
const FALLBACK_UPDATE_FEED_URL = 'https://gitee.com/yuyiaigc/fei-yi-collector/raw/master/latest.json';

interface UpdateInfo {
  version: string;
  notes?: string;
  url: string;
  // 该版本 latest.yml 所在的发行版下载目录；有这个字段就走后台自动更新
  feed?: string;
}

// ---------- 后台自动更新（electron-updater） ----------
// 和 Chrome / VS Code 一个思路：发现新版本不打断用户，先在后台把安装包下完，
// 下完再问一句「立即重启」，退出后由安装器替换文件并自动重新打开。
let updaterInited = false;
let downloading = false;
let lastPercentSent = -1;
let updateVersion = '';
let lastUpdateError = '';

/** 更新过程写一份日志到 userData/updater.log，出问题直接看这个文件。 */
function updaterLog(line: string): void {
  try {
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'updater.log'),
      `[${new Date().toISOString()}] ${line}\n`,
      'utf-8',
    );
  } catch {
    /* 日志失败不影响主流程 */
  }
}

/** 把更新状态推给界面，渲染进程据此显示下载进度条。 */
function sendUpdateState(state: {
  phase: 'start' | 'progress' | 'ready' | 'error';
  percent: number;
  version?: string;
  message?: string;
}): void {
  mainWindow?.webContents.send('update:state', state);
}

function initUpdater(): void {
  if (updaterInited) return;
  updaterInited = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  // Gitee 附件下载不一定支持 HTTP Range，关掉差量，直接下整包，避免半路失败
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.logger = {
    info: (m: unknown) => updaterLog(`INFO ${String(m)}`),
    warn: (m: unknown) => updaterLog(`WARN ${String(m)}`),
    error: (m: unknown) => updaterLog(`ERROR ${String(m)}`),
    debug: () => undefined,
  } as unknown as typeof autoUpdater.logger;

  autoUpdater.on('checking-for-update', () => updaterLog('checking-for-update'));
  autoUpdater.on('update-available', (i) => {
    updateVersion = i.version;
    updaterLog(`update-available ${i.version}`);
    sendUpdateState({ phase: 'start', percent: 0, version: i.version });
  });
  autoUpdater.on('update-not-available', () => updaterLog('update-not-available'));
  autoUpdater.on('download-progress', (p) => {
    mainWindow?.setProgressBar(Math.max(0.01, Math.min(1, p.percent / 100)));
    const pct = Math.floor(p.percent);
    if (pct !== lastPercentSent) {
      lastPercentSent = pct;
      sendUpdateState({ phase: 'progress', percent: pct, version: updateVersion });
      if (pct % 10 === 0) {
        updaterLog(`download ${pct}% ${Math.round(p.bytesPerSecond / 1024)} KB/s`);
      }
    }
  });
  autoUpdater.on('update-downloaded', async (info) => {
    downloading = false;
    lastPercentSent = -1;
    mainWindow?.setProgressBar(-1);
    updaterLog(`update-downloaded ${info.version}`);
    sendUpdateState({ phase: 'ready', percent: 100, version: info.version });
    if (!mainWindow) return;
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '更新已就绪',
      message: `羽弈 v${info.version} 已下载完成`,
      detail: '点「立即重启」会自动安装新版本并重新打开，看板不会丢失。',
      buttons: ['立即重启', '稍后（下次启动自动安装）'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (r.response === 0) autoUpdater.quitAndInstall(false, true);
  });
  autoUpdater.on('error', (e) => {
    downloading = false;
    lastPercentSent = -1;
    lastUpdateError = e?.message || String(e);
    mainWindow?.setProgressBar(-1);
    updaterLog(`error ${lastUpdateError}`);
    sendUpdateState({ phase: 'error', percent: 0, message: lastUpdateError });
  });
}

/** 后台下载更新；失败或环境不支持时退回浏览器打开发行版页面。 */
async function startBackgroundUpdate(info: UpdateInfo): Promise<void> {
  if (!info.feed || !app.isPackaged) {
    await shell.openExternal(info.url);
    return;
  }
  try {
    initUpdater();
    if (downloading) return;
    downloading = true;
    updateVersion = info.version;
    lastUpdateError = '';
    autoUpdater.setFeedURL({ provider: 'generic', url: info.feed });
    mainWindow?.setProgressBar(0.01);
    sendUpdateState({ phase: 'start', percent: 0, version: info.version });
    updaterLog(`start update to ${info.version} from ${info.feed}`);
    const r = await autoUpdater.checkForUpdates();
    if (!r) throw new Error(lastUpdateError || '没有找到更新信息');
    await autoUpdater.downloadUpdate();
  } catch (e) {
    downloading = false;
    lastPercentSent = -1;
    mainWindow?.setProgressBar(-1);
    const detail = lastUpdateError || (e as Error)?.message || '未知错误';
    updaterLog(`startBackgroundUpdate failed: ${detail}`);
    sendUpdateState({ phase: 'error', percent: 0, message: detail });
    if (!mainWindow) return;
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '自动更新失败',
      message: '没能自动下载更新',
      detail: `原因：${detail}\n\n可以到发行版页面手动下载安装包，覆盖安装不会丢失看板。`,
      buttons: ['打开发行版页面', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (r.response === 0 && info.url) await shell.openExternal(info.url);
  }
}

function versionNewer(latest: string, current: string): boolean {
  const a = latest.split('.').map((x) => parseInt(x, 10) || 0);
  const b = current.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!/^https?:/i.test(url)) {
      reject(new Error('不支持的地址'));
      return;
    }
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, { headers: { 'User-Agent': `YuYi/${app.getVersion()}` } }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        // Gitee 的 raw 地址会跳转，跟着走一次
        fetchJson(res.headers.location, timeoutMs).then(resolve, reject);
        return;
      }
      if (code !== 200) {
        res.resume();
        reject(new Error(`HTTP ${code}`));
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

let updateChecking = false;

async function checkUpdate(manual: boolean): Promise<void> {
  if (updateChecking) return;
  const win = mainWindow;

  if (!UPDATE_FEED_URL) {
    if (manual && win) {
      await dialog.showMessageBox(win, {
        type: 'info',
        title: '检查更新',
        message: '还没有配置更新地址',
        detail: '发布前需要配置 latest.json 更新地址。',
        buttons: ['知道了'],
      });
    }
    return;
  }

  updateChecking = true;
  try {
    const info = (await fetchJson(UPDATE_FEED_URL).catch(() => fetchJson(FALLBACK_UPDATE_FEED_URL))) as UpdateInfo;
    const cur = app.getVersion();
    if (!info || typeof info.version !== 'string' || !versionNewer(info.version, cur)) {
      if (manual && win) {
        await dialog.showMessageBox(win, {
          type: 'info',
          title: '检查更新',
          message: '已经是最新版本',
          detail: `当前版本 v${cur}`,
          buttons: ['好'],
        });
      }
      return;
    }
    if (!win) return;

    const r = await dialog.showMessageBox(win, {
      type: 'info',
      title: '发现新版本',
      message: `羽弈 v${info.version} 可以更新了`,
      detail: `${info.notes || '有新的内容更新。'}\n\n当前版本 v${cur}。`,
      buttons: ['立即更新', '稍后再说'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    // 点「稍后再说」不记录任何状态：下次启动还会再提醒，直到装上为止
    if (r.response === 0) await startBackgroundUpdate(info);
  } catch {
    if (manual && win) {
      await dialog.showMessageBox(win, {
        type: 'warning',
        title: '检查更新',
        message: '检查更新失败',
        detail: '网络不通，或更新地址暂时不可用，稍后再试。',
        buttons: ['好'],
      });
    }
  } finally {
    updateChecking = false;
  }
}

ipcMain.handle('app:check-update', async (_e, manual: boolean) => {
  await checkUpdate(!!manual);
  return true;
});

ipcMain.handle('app:version', () => app.getVersion());

// 在线抠图：渲染进程把图片 data URL 传进来，主进程走抠抠图网页同款接口，回传透明 PNG
ipcMain.handle('app:remove-bg', async (_e, dataUrl: string, id: string) => removeBackground(dataUrl, id));
ipcMain.handle('app:cancel-bg', (_e, id: string) => cancelMatting(id));

// ---------- 看板文件读写 ----------
// .YUYI 里主要是 base64 的图片，体积很大。写盘时先 gzip 一遍，
// 只有真的变小才用压缩格式（带 magic 头），否则写纯文本——旧版程序也能打开。
const BOARD_MAGIC = Buffer.from('YUYIGZ1\n', 'utf8');
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

async function readBoardFile(filePath: string): Promise<string> {
  const buf = await fs.promises.readFile(filePath);
  if (buf.length > BOARD_MAGIC.length && buf.subarray(0, BOARD_MAGIC.length).equals(BOARD_MAGIC)) {
    const out = await gunzipAsync(buf.subarray(BOARD_MAGIC.length));
    return out.toString('utf8');
  }
  return buf.toString('utf8');
}

async function writeBoardFile(filePath: string, content: string, explicitSaveAs = false): Promise<void> {
  await withBoardFileLock(filePath, async () => {
    if (!explicitSaveAs) assertBoardWritable(filePath);
    const plain = Buffer.from(content, 'utf8');
    let bytes = plain;
    try {
      const gz = await gzipAsync(plain, { level: 6 });
      if (gz.length + BOARD_MAGIC.length < plain.length) bytes = Buffer.concat([BOARD_MAGIC, gz]);
    } catch { /* 压缩失败时仍可保存纯文本 */ }
    await fs.promises.writeFile(filePath, bytes);
    if (explicitSaveAs) allowBoardWrite(filePath);
  });
}

interface RecentItem {
  path: string;
  name: string;
  imageCount: number;
  mtime: number;
  thumb: string | null;
}

const RECENT_LIMIT = 20;

function recentFile(): string {
  return path.join(app.getPath('userData'), 'recent-boards.json');
}

function loadRecent(): RecentItem[] {
  try {
    const raw = JSON.parse(fs.readFileSync(recentFile(), 'utf-8')) as RecentItem[];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function saveRecent(items: RecentItem[]): void {
  try {
    fs.mkdirSync(path.dirname(recentFile()), { recursive: true });
    fs.writeFileSync(recentFile(), JSON.stringify(items), 'utf-8');
  } catch {
    /* 记录失败不影响主流程 */
  }
}

function boardInfo(filePath: string, content: string): RecentItem {
  let name = path.basename(filePath).replace(/\.(YUYI|yuyi|pureref\.json)$/i, '');
  let imageCount = 0;
  let thumb: string | null = null;
  try {
    const doc = JSON.parse(content) as {
      name?: string;
      nodes?: { type?: string; src?: string }[];
    };
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    const imgs = nodes.filter((n) => n && n.type === 'image' && typeof n.src === 'string');
    imageCount = imgs.length;
    if (typeof doc.name === 'string' && doc.name && doc.name !== '未命名看板') name = doc.name;
    if (imgs[0]?.src) {
      const img = nativeImage.createFromDataURL(imgs[0].src);
      if (!img.isEmpty()) {
        const size = img.getSize();
        const w = Math.min(240, size.width);
        const h = Math.max(1, Math.round(size.height * (w / size.width)));
        thumb = img.resize({ width: w, height: h, quality: 'good' }).toDataURL();
      }
    }
  } catch {
    /* 文件损坏时只记录路径 */
  }
  let mtime = Date.now();
  try {
    mtime = fs.statSync(filePath).mtimeMs;
  } catch {
    /* 忽略 */
  }
  return { path: filePath, name, imageCount, mtime, thumb };
}

function addRecent(filePath: string, content: string): void {
  try {
    const items = loadRecent().filter((i) => i.path !== filePath);
    items.unshift(boardInfo(filePath, content));
    saveRecent(items.slice(0, RECENT_LIMIT));
  } catch {
    /* 忽略 */
  }
}

function mimeOf(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

async function waitForDevServer(url: string, tries = 40): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        http
          .get(url, (res) => {
            res.resume();
            resolve();
          })
          .on('error', reject);
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('Vite 开发服务器未启动');
}

async function createWindow(): Promise<void> {
  const iconPath = path.join(__dirname, '../build/icon.png');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    // 风格：无边框极简窗口，标题栏由渲染进程自己画
    frame: false,
    show: false,
    backgroundColor: '#0d1219',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  bootLog('window constructed');

  if (isDev) {
    const url = process.env.VITE_DEV_SERVER_URL as string;
    await waitForDevServer(url);
    await mainWindow.loadURL(url);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    try {
      bootLog('loadFile start');
      await mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
      bootLog('loadFile ok');
    } catch (err) {
      bootLog(`loadFile failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      throw err;
    }
  }

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    bootLog(`render-process-gone: ${JSON.stringify(details)}`);
  });

  mainWindow.on('closed', () => {
    bootLog('window closed');
    mainWindow = null;
  });

  // 在线抠图的进展实时推给界面（否则后台跑十几秒，用户会以为没反应）
  setMattingProgressHandler((msg) => {
    mainWindow?.webContents.send('matting:state', msg);
  });

  // 缩放性能日志（渲染进程只打印 [ZOOM] 前缀），用于确认卡顿到底来自哪一步
  mainWindow.webContents.on('console-message', (...args: unknown[]) => {
    const msg = args.find(
      (a): a is string => typeof a === 'string' && a.startsWith('[ZOOM]'),
    );
    if (!msg) return;
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'zoom-log.txt'), `${msg}\n`);
    } catch {
      /* 忽略 */
    }
  });

  // 有未保存更改时，关闭前弹原生确认框（渲染进程的 beforeunload 在 Electron 里只会静默拦截）
  mainWindow.on('close', (e) => {
    if (allowClose || !rendererDirty) return;
    e.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    void dialog
      .showMessageBox(mainWindow!, {
        type: 'warning',
        title: '未保存的更改',
        message: '当前看板还有未保存的更改。',
        detail: '关闭前要保存吗？',
        buttons: ['保存并关闭', '不保存并关闭', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      .then(({ response }) => {
        closePromptOpen = false;
        if (response === 0) {
          sendMenuAction('save-and-close');
        } else if (response === 1) {
          allowClose = true;
          mainWindow?.close();
        }
      });
  });
}

function sendMenuAction(action: string, arg?: unknown): void {
  mainWindow?.webContents.send('menu-action', action, arg);
}

function sendOpenBoardFile(filePath: string): void {
  mainWindow?.webContents.send('open-board-file', filePath);
}

/** 唤起并聚焦主窗口（快捷键/二次启动共用）。 */
function focusMainWindow(): void {
  if (!mainWindow) {
    void createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * 应用内再注册一次 Ctrl+Alt+P。
 * 桌面快捷方式的热键由资源管理器维护，偶尔会失效；这里注册成功时由程序自己响应，
 * 注册失败（多半是资源管理器已占用）也不影响快捷方式那条路径。
 */
function registerGlobalHotkey(): void {
  try {
    globalShortcut.register('Control+Alt+P', () => {
      if (mainWindow) focusMainWindow();
      // 程序没窗口时不再自己开窗（避免和快捷方式重复拉起），交给快捷方式处理
    });
  } catch {
    /* 注册失败不影响其它功能 */
  }
}

/** 把 .YUYI 关联到本程序：资源管理器里显示火焰图标，双击直接进画布。 */
function registerFileAssociation(): void {
  if (process.platform !== 'win32') return;
  const icoSource = app.isPackaged
    ? path.join(process.resourcesPath, 'yuyi.ico')
    : path.join(__dirname, '../build/yuyi.ico');
  if (!fs.existsSync(icoSource)) return;
  // 便携版运行时 resourcesPath 指向临时解压目录，退出后即被清理，
  // 直接写进注册表会导致图标变白、双击失效，因此固定复制到用户数据目录
  let ico = icoSource;
  if (app.isPackaged) {
    const stableIco = path.join(app.getPath('userData'), 'yuyi.ico');
    try {
      fs.copyFileSync(icoSource, stableIco);
      ico = stableIco;
    } catch {
      /* 复制失败时回退到原路径 */
    }
  }
  // 便携版的可执行文件也在临时目录，需用真实 exe 路径注册
  const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  // 打包后直接用 羽弈.exe 打开；开发模式才需要把 app 目录一起传给 electron
  const openCommand = app.isPackaged
    ? `"${exePath}" "%1"`
    : `"${process.execPath}" "${app.getAppPath()}" "%1"`;
  const regAdd = (key: string, value: string) => {
    try {
      spawnSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f'], {
        windowsHide: true,
      });
    } catch {
      /* 注册失败不影响程序使用 */
    }
  };
  const progId = 'YuyiBoard';
  regAdd('HKCU\\Software\\Classes\\.yuyi', progId);
  regAdd(`HKCU\\Software\\Classes\\${progId}`, '羽弈看板');
  regAdd(
    `HKCU\\Software\\Classes\\${progId}\\DefaultIcon`,
    ico.includes(' ') ? `"${ico}",0` : `${ico},0`,
  );
  regAdd(
    `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`,
    openCommand,
  );
  // 让资源管理器刷新图标缓存
  try {
    spawn('ie4uinit.exe', ['-show'], { windowsHide: true, detached: true }).unref();
  } catch {
    /* 忽略 */
  }
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '新建看板', accelerator: 'CmdOrCtrl+N', click: () => sendMenuAction('new') },
        { label: '打开看板…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('open') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendMenuAction('save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenuAction('save-as') },
        { type: 'separator' },
        { label: '导出拼合 PNG…', click: () => sendMenuAction('export-png') },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => sendMenuAction('undo') },
        { label: '重做', accelerator: 'CmdOrCtrl+Y', click: () => sendMenuAction('redo') },
        { type: 'separator' },
        { label: '复制', accelerator: 'CmdOrCtrl+D', click: () => sendMenuAction('duplicate') },
        { label: '粘贴图片', accelerator: 'CmdOrCtrl+V', click: () => sendMenuAction('paste') },
        { label: '删除', accelerator: 'Delete', click: () => sendMenuAction('delete') },
        { type: 'separator' },
        { label: '全选', accelerator: 'CmdOrCtrl+A', click: () => sendMenuAction('select-all') },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '始终置顶',
          type: 'checkbox',
          checked: false,
          accelerator: 'CmdOrCtrl+T',
          click: (item) => sendMenuAction('toggle-always-on-top', item.checked),
        },
        { label: '极简模式（隐藏工具栏）', accelerator: 'CmdOrCtrl+M', click: () => sendMenuAction('toggle-minimal') },
        { type: 'separator' },
        // 不用单键 F 作为菜单加速键：它会在编辑备注时也被触发（渲染进程自己处理 F）
        { label: '适应窗口（F）', click: () => sendMenuAction('fit') },
        { label: '实际大小 100%', accelerator: 'CmdOrCtrl+1', click: () => sendMenuAction('zoom-100') },
        { label: '放大', accelerator: 'CmdOrCtrl+Plus', click: () => sendMenuAction('zoom-in') },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => sendMenuAction('zoom-out') },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '浏览器扩展配对…', click: () => void showLinkPairing() },
        { type: 'separator' },
        { label: '快捷键一览', click: () => sendMenuAction('show-help') },
        { label: '检查更新…', click: () => void checkUpdate(true) },
        { label: '关于 羽弈', click: () => sendMenuAction('show-about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 浏览器扩展通道 ----------

// 渲染层的「帮助」窗口要显示配对信息、复制配对码、打开扩展文件夹
ipcMain.handle('link:info', () => getLinkInfo());
ipcMain.handle('link:open-folder', async () => {
  await shell.openPath(linkExtDir());
  return true;
});
ipcMain.handle('clipboard:write-text', (_e, text: string) => {
  clipboard.writeText(String(text ?? ''));
  return true;
});

// 本地服务要往「正开着的看板」里追加图片时，先问渲染层这块看板是不是它当前打开的，
// 是就由渲染层加进内存并保存（否则改文件会被之后的保存覆盖）
let linkReqSeq = 0;
const linkPending = new Map<string, (handled: boolean, error?: string) => void>();

ipcMain.on('link:image-reply', (event, id: string, handled: boolean, error?: string) => {
  if (event.sender !== mainWindow?.webContents) return;
  const done = linkPending.get(id);
  if (!done) return;
  linkPending.delete(id);
  done(!!handled, error);
});

function tryRendererAddImage(boardPath: string, dataUrl: string, name: string, nodeId: string, replace: boolean): Promise<boolean> {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const id = `lr${(linkReqSeq += 1)}`;
    const timer = setTimeout(() => {
      linkPending.delete(id);
      reject(new Error('画布响应超时，请确认是否已存入后再重试'));
    }, 20000);
    linkPending.set(id, (handled, error) => {
      clearTimeout(timer);
      if (error) reject(new Error(error));
      else resolve(handled);
    });
    win.webContents.send('link:image', { id, boardPath, dataUrl, name, nodeId, replace });
  });
}

/** 菜单「浏览器扩展配对…」：把端口和配对码给用户，一次性填进扩展选项页 */
async function showLinkPairing(): Promise<void> {
  const info = getLinkInfo();
  const detail = [
    `服务地址：http://127.0.0.1:${info.port}`,
    `配对码：${info.token}`,
    '',
    '扩展安装（只需一次）：',
    '1. Chrome / Edge 地址栏输入 chrome://extensions 或 edge://extensions',
    '2. 右上角打开「开发者模式」',
    '3. 点「加载已解压的扩展程序」，选择程序目录里的「羽弈浏览器扩展」文件夹',
    '4. 点扩展的「详细信息 → 扩展程序选项」，把上面的地址和配对码填进去',
    '',
    `插件新建的画布会存到：${info.boardsDir}`,
    '羽弈关掉时，扩展会提示「羽弈未启动」。',
  ].join('\n');
  const opts: Electron.MessageBoxOptions = {
    type: 'info',
    title: '浏览器扩展配对',
    message: '把下面的信息服务填进浏览器扩展',
    detail,
    buttons: ['复制配对码', '打开扩展文件夹', '关闭'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  };
  const r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts);
  if (r.response === 0) {
    clipboard.writeText(info.token);
  } else if (r.response === 1) {
    void shell.openPath(linkExtDir());
  }
}

/** 扩展文件夹：开发时在仓库根目录，打包后跟随程序放在 exe 旁边 */
function linkExtDir(): string {
  const dirs = [app.getAppPath(), path.dirname(app.getPath('exe'))];
  // 便携版运行时会解压到临时目录，真正的程序所在目录由这个环境变量给出
  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  if (portable) dirs.push(path.dirname(portable));
  const candidates = dirs.map((d) => path.join(d, '羽弈浏览器扩展'));
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* 忽略 */
    }
  }
  return candidates[0];
}

// ---------- IPC：文件 ----------

ipcMain.handle('dialog:open-images', async () => {
  if (!mainWindow) return null;
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '添加图片到看板',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: IMAGE_EXTS }],
  });
  return r.canceled ? null : r.filePaths;
});

ipcMain.handle('dialog:open-board', async () => {
  if (!mainWindow) return null;
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '打开看板',
    properties: ['openFile'],
    filters: [{ name: 'YUYI 看板', extensions: ['YUYI', 'yuyi', 'pureref.json'] }],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  const filePath = r.filePaths[0];
  const content = await readBoardFile(filePath);
  addRecent(filePath, content);
  return { path: filePath, content };
});

ipcMain.handle('dialog:save-board-as', async (_e, content: string, defaultName?: string) => {
  if (!mainWindow) return null;
  const safeName =
    (defaultName || '').replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名看板';
  const r = await dialog.showSaveDialog(mainWindow, {
    title: '保存看板',
    defaultPath: `${safeName}.YUYI`,
    filters: [{ name: 'YUYI 看板（.YUYI）', extensions: ['YUYI', 'yuyi'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await writeBoardFile(r.filePath, content, true);
  addRecent(r.filePath, content);
  return r.filePath;
});

ipcMain.handle('file:save-board', async (_e, filePath: string, content: string) => {
  await writeBoardFile(filePath, content);
  addRecent(filePath, content);
  return true;
});

ipcMain.handle('dialog:open-image-folder', async () => {
  if (!mainWindow) return null;
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '导入文件夹里的所有图片',
    properties: ['openDirectory'],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  return r.filePaths[0];
});

ipcMain.handle('fs:list-image-paths', async (_e, dir: string) => {
  const exts = new Set(IMAGE_EXTS);
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 8) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p, depth + 1);
      else if (it.isFile() && exts.has(path.extname(it.name).slice(1).toLowerCase())) out.push(p);
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => a.localeCompare(b, 'zh'));
});

ipcMain.handle('recent:list', async () => {
  const items = loadRecent().filter((i) => {
    try {
      return fs.existsSync(i.path);
    } catch {
      return false;
    }
  });
  saveRecent(items);
  return items;
});

ipcMain.handle('recent:open', async (_e, filePath: string) => {
  try {
    const content = await readBoardFile(filePath);
    allowBoardWrite(filePath);
    addRecent(filePath, content);
    return { path: filePath, content };
  } catch {
    return null;
  }
});

ipcMain.handle('recent:clear', async () => {
  saveRecent([]);
  return true;
});

// 删除存档文件与清空最近列表是两个独立操作。
ipcMain.handle('recent:delete', async (event, filePath: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return { ok: false, error: '无法确认当前窗口' };
  return trashRecentBoard(filePath, {
    list: loadRecent,
    remove: (target) => saveRecent(loadRecent().filter((it) => boardPathKey(it.path) !== boardPathKey(target))),
    confirm: async (item) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const r = await dialog.showMessageBox(mainWindow, {
        type: 'warning', title: '删除存档',
        message: `将“${item.name || '未命名画布'}”移到回收站？`,
        detail: `这会删除对应的画布文件，并从最近列表移除。可以在系统回收站恢复。\n如该画布还有未保存的修改，也将一并丢弃。\n\n${item.path}`,
        buttons: ['取消', '移到回收站'], defaultId: 0, cancelId: 0, noLink: true,
      });
      return r.response === 1;
    },
    trash: (target) => shell.trashItem(target),
  });
});

// 启动时由命令行传入的看板文件（双击 .YUYI 打开）：只交付一次
ipcMain.handle('app:startup-board', () => {
  const p = pendingBoardPath;
  pendingBoardPath = null;
  return p;
});

ipcMain.handle('file:read-image', async (_e, filePath: string) => {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).slice(1);
  return {
    name: path.basename(filePath),
    dataUrl: `data:${mimeOf(ext)};base64,${buf.toString('base64')}`,
  };
});

ipcMain.handle('clipboard:read-image', async () => {
  const img = clipboard.readImage();
  if (img.isEmpty()) return null;
  return img.toDataURL();
});

ipcMain.handle('clipboard:read-text', async () => {
  const text = clipboard.readText().trim();
  return text || null;
});

// 把图片写进系统剪贴板（大图查看页的“复制图片”用）
// 渲染进程统一发 PNG 字节，避免 nativeImage 对 WebP 等格式解码失败
ipcMain.handle('clipboard:write-image', async (_e, data: ArrayBuffer | string) => {
  const img =
    typeof data === 'string'
      ? nativeImage.createFromDataURL(data)
      : nativeImage.createFromBuffer(Buffer.from(data));
  if (img.isEmpty()) return false;
  clipboard.writeImage(img);
  return true;
});

ipcMain.handle('net:download-image', async (_e, url: string) => {
  const data: Buffer = await new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(
      url,
      { headers: { 'User-Agent': 'Mozilla/5.0 (PureRef-Clone)' }, timeout: 15000 },
      (res) => {
        // 跟随一次重定向
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const loc = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          client
            .get(loc, (r2) => {
              const chunks: Buffer[] = [];
              r2.on('data', (c: Buffer) => chunks.push(c));
              r2.on('end', () => resolve(Buffer.concat(chunks)));
              r2.on('error', reject);
            })
            .on('error', reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('下载超时'));
    });
    req.on('error', reject);
  });
  const contentType = 'image/png';
  const name = path.basename(new URL(url).pathname) || '网络图片.png';
  return { name, dataUrl: `data:${contentType};base64,${data.toString('base64')}` };
});

// ---------- IPC：单张图片导出（保持原始格式，不做重新编码） ----------
const EXPORT_IMAGE_FORMATS: Record<string, { ext: string; label: string }> = {
  'image/png': { ext: 'png', label: 'PNG 图片' },
  'image/jpeg': { ext: 'jpg', label: 'JPEG 图片' },
  'image/jpg': { ext: 'jpg', label: 'JPEG 图片' },
  'image/webp': { ext: 'webp', label: 'WebP 图片' },
  'image/gif': { ext: 'gif', label: 'GIF 图片' },
  'image/bmp': { ext: 'bmp', label: 'BMP 图片' },
  'image/avif': { ext: 'avif', label: 'AVIF 图片' },
};

ipcMain.handle(
  'file:export-image',
  async (_e, buffer: ArrayBuffer, defaultName: string, mime: string) => {
    if (!mainWindow) return false;
    const fmt = EXPORT_IMAGE_FORMATS[mime] ?? { ext: 'png', label: '图片' };
    const base = defaultName || '图片';
    const name = base.toLowerCase().endsWith(`.${fmt.ext}`) ? base : `${base}.${fmt.ext}`;
    const r = await dialog.showSaveDialog(mainWindow, {
      title: '导出图片',
      defaultPath: name,
      filters: [{ name: fmt.label, extensions: [fmt.ext] }],
    });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, Buffer.from(buffer));
    return true;
  },
);

ipcMain.handle('file:export-png', async (_e, buffer: ArrayBuffer, defaultName: string) => {
  if (!mainWindow) return false;
  const r = await dialog.showSaveDialog(mainWindow, {
    title: '导出拼合 PNG',
    defaultPath: defaultName,
    filters: [{ name: 'PNG 图片', extensions: ['png'] }],
  });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, Buffer.from(buffer));
  return true;
});

// ---------- IPC：把图片拖到其他软件 ----------
// 渲染进程开始拖拽时，主进程把图片写成临时文件，再交给系统原生拖拽，
// 这样能直接拖进 Photoshop、浏览器、微信等任何接受文件的地方。
const DRAG_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

ipcMain.on('drag:image', (e, dataUrl: string, name: string) => {
  try {
    const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl);
    if (!m) return;
    const ext = DRAG_EXT[m[1]] ?? 'png';
    const buf = Buffer.from(m[2], 'base64');
    const base =
      (name || '图片')
        .replace(/\.[^.]+$/, '')
        .replace(/[\\/:*?"<>|]/g, '_')
        .slice(0, 60) || '图片';
    const dir = path.join(app.getPath('temp'), 'yuyi-drag');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${base}.${ext}`);
    fs.writeFileSync(file, buf);
    const img = nativeImage.createFromBuffer(buf);
    // webp 等格式 nativeImage 可能解不出来，这时用空图标：文件本身照样能拖过去
    let icon = nativeImage.createEmpty();
    if (!img.isEmpty()) {
      const size = img.getSize();
      icon = size.width >= size.height ? img.resize({ width: 96 }) : img.resize({ height: 96 });
    }
    e.sender.startDrag({ file, icon });
  } catch {
    /* 拖拽失败不影响其他功能 */
  }
});

// ---------- IPC：自动保存 / 崩溃恢复 ----------
// 渲染进程定时把有改动的看板写成快照；正常退出时删掉，异常退出（崩溃/被杀）时留着，
// 下次启动读取出来提示用户恢复。
const autosavePath = () => path.join(app.getPath('userData'), 'autosave.yuyi');

ipcMain.handle('autosave:write', async (_e, content: string) => {
  try {
    const f = autosavePath();
    await fs.promises.mkdir(path.dirname(f), { recursive: true });
    await fs.promises.writeFile(f, content, 'utf8');
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('autosave:read', async () => {
  try {
    const f = autosavePath();
    const st = await fs.promises.stat(f);
    if (st.size < 32) return null;
    const content = await fs.promises.readFile(f, 'utf8');
    return { content, mtime: st.mtimeMs };
  } catch {
    return null;
  }
});

ipcMain.handle('autosave:clear', async () => {
  try {
    await fs.promises.unlink(autosavePath());
    return true;
  } catch {
    return false;
  }
});

// 正常退出：快照没有意义了，删掉，避免下次误弹恢复提示
app.on('will-quit', () => {
  disposeMatting();
  try {
    fs.unlinkSync(autosavePath());
  } catch {
    /* 本来就没有 */
  }
});

// ---------- IPC：窗口 ----------

ipcMain.handle('window:set-always-on-top', (_e, on: boolean) => {
  mainWindow?.setAlwaysOnTop(on);
  return on;
});

ipcMain.handle('window:set-opacity', (_e, value: number) => {
  mainWindow?.setOpacity(Math.min(1, Math.max(0.3, value)));
  return true;
});

ipcMain.handle('app:set-dirty', (_e, dirty: boolean) => {
  rendererDirty = !!dirty;
  return true;
});

ipcMain.handle('window:close-after-save', () => {
  allowClose = true;
  mainWindow?.close();
});

ipcMain.handle('window:minimize', () => mainWindow?.minimize());
ipcMain.handle('window:toggle-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.handle('window:close', () => mainWindow?.close());
ipcMain.handle('window:is-maximized', () => !!mainWindow?.isMaximized());

// ---------- 启动 ----------

// 单实例：再次双击 .YUYI 时把文件交给已打开的窗口，而不是再开一个程序
const gotSingleInstanceLock = app.requestSingleInstanceLock();
bootLog(`single instance lock=${gotSingleInstanceLock}`);

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    bootLog(`second-instance argv=${argv.join(' ')}`);
    const p = boardPathFromArgv(argv);
    if (!mainWindow) {
      if (p) pendingBoardPath = p;
      void createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    if (p) sendOpenBoardFile(p);
  });
  app.whenReady().then(() => {
    bootLog('app ready');
    // 自检：记录 GPU 能力状态，便于确认是否走了软件渲染
    try {
      fs.writeFileSync(
        path.join(app.getPath('userData'), 'gpu-status.json'),
        JSON.stringify(app.getGPUFeatureStatus(), null, 2),
      );
    } catch {
      /* 自检失败不影响使用 */
    }
    registerFileAssociation();
    registerGlobalHotkey();
    buildMenu();
    bootLog('creating window');
    void createWindow();

    // 浏览器扩展通道：只监听 127.0.0.1，带配对码才允许写画布
    void startLinkServer({
      getWindow: () => mainWindow,
      recentBoards: () =>
        loadRecent().filter((i) => {
          try {
            return fs.existsSync(i.path);
          } catch {
            return false;
          }
        }),
      addRecent,
      tryRenderer: tryRendererAddImage,
      version: app.getVersion(),
    });

    // 启动 8 秒后静默检查一次更新：不打断正在做的事，失败了也什么都不说
    setTimeout(() => void checkUpdate(false), 8000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
}

app.on('before-quit', () => {
  bootLog('before-quit');
});

app.on('window-all-closed', () => {
  bootLog('window-all-closed');
  if (process.platform !== 'darwin') app.quit();
});

// 让崩溃信息可查（写入日志，不弹窗打断）
process.on('uncaughtException', (err) => {
  bootLog(`uncaughtException: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  // eslint-disable-next-line no-console
  console.error('[main] uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  bootLog(`unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
});
