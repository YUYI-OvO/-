import { contextBridge, ipcRenderer } from 'electron';
import type { ArchiveDeleteResult } from './archive';

// 主进程推送的更新状态（下载进度等），渲染进程用它显示进度条。
export interface UpdateState {
  phase: 'start' | 'progress' | 'ready' | 'error';
  percent: number;
  version?: string;
  message?: string;
}

// 渲染进程唯一能碰到的主进程接口（contextIsolation 开启，nodeIntegration 关闭）。
export interface PureRefAPI {
  openImages: () => Promise<string[] | null>;
  openImageFolder: () => Promise<string | null>;
  listImagePaths: (dir: string) => Promise<string[]>;
  openBoard: () => Promise<{ path: string; content: string } | null>;
  readBoardFile: (filePath: string) => Promise<{ path: string; content: string } | null>;
  recentList: () => Promise<
    { path: string; name: string; imageCount: number; mtime: number; thumb: string | null }[]
  >;
  recentClear: () => Promise<boolean>;
  recentDelete: (filePath: string) => Promise<ArchiveDeleteResult>;
  saveBoardAs: (content: string, defaultName?: string) => Promise<string | null>;
  saveBoard: (filePath: string, content: string) => Promise<boolean>;
  readImageFile: (filePath: string) => Promise<{ name: string; dataUrl: string }>;
  readClipboardImage: () => Promise<string | null>;
  readClipboardText: () => Promise<string | null>;
  writeClipboardImage: (data: ArrayBuffer) => Promise<boolean>;
  downloadImage: (url: string) => Promise<{ name: string; dataUrl: string }>;
  exportPng: (buffer: ArrayBuffer, defaultName: string) => Promise<boolean>;
  exportImage: (buffer: ArrayBuffer, defaultName: string, mime: string) => Promise<boolean>;
  startDragImage: (dataUrl: string, name: string) => void;
  writeAutosave: (content: string) => Promise<boolean>;
  readAutosave: () => Promise<{ content: string; mtime: number } | null>;
  clearAutosave: () => Promise<boolean>;
  checkUpdate: (manual: boolean) => Promise<boolean>;
  getVersion: () => Promise<string>;
  removeBackground: (
    dataUrl: string,
    requestId: string,
  ) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  cancelMatting: (id: string) => Promise<void>;
  onMattingState: (cb: (msg: string) => void) => () => void;
  setAlwaysOnTop: (on: boolean) => Promise<boolean>;
  setOpacity: (value: number) => Promise<boolean>;
  setDirty: (dirty: boolean) => Promise<boolean>;
  closeAfterSave: () => Promise<void>;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  startupBoard: () => Promise<string | null>;
  onOpenBoardFile: (cb: (filePath: string) => void) => () => void;
  onLinkImage: (cb: (msg: { id: string; boardPath: string; dataUrl: string; name: string; nodeId: string; replace: boolean }) => void) => () => void;
  replyLinkImage: (id: string, handled: boolean, error?: string) => void;
  linkInfo: () => Promise<{ port: number; token: string; boardsDir: string }>;
  openLinkFolder: () => Promise<boolean>;
  copyText: (text: string) => Promise<boolean>;
  onMenuAction: (cb: (action: string, arg?: unknown) => void) => () => void;
  onUpdateState: (cb: (state: UpdateState) => void) => () => void;
}

const api: PureRefAPI = {
  openImages: () => ipcRenderer.invoke('dialog:open-images'),
  openImageFolder: () => ipcRenderer.invoke('dialog:open-image-folder'),
  listImagePaths: (dir: string) => ipcRenderer.invoke('fs:list-image-paths', dir),
  openBoard: () => ipcRenderer.invoke('dialog:open-board'),
  readBoardFile: (filePath: string) => ipcRenderer.invoke('recent:open', filePath),
  recentList: () => ipcRenderer.invoke('recent:list'),
  recentClear: () => ipcRenderer.invoke('recent:clear'),
  recentDelete: (filePath: string) => ipcRenderer.invoke('recent:delete', filePath),
  saveBoardAs: (content: string, defaultName?: string) =>
    ipcRenderer.invoke('dialog:save-board-as', content, defaultName),
  saveBoard: (filePath: string, content: string) =>
    ipcRenderer.invoke('file:save-board', filePath, content),
  readImageFile: (filePath: string) => ipcRenderer.invoke('file:read-image', filePath),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:read-image'),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  writeClipboardImage: (data: ArrayBuffer) => ipcRenderer.invoke('clipboard:write-image', data),
  downloadImage: (url: string) => ipcRenderer.invoke('net:download-image', url),
  exportPng: (buffer: ArrayBuffer, defaultName: string) =>
    ipcRenderer.invoke('file:export-png', buffer, defaultName),
  exportImage: (buffer: ArrayBuffer, defaultName: string, mime: string) =>
    ipcRenderer.invoke('file:export-image', buffer, defaultName, mime),
  startDragImage: (dataUrl: string, name: string) =>
    ipcRenderer.send('drag:image', dataUrl, name),
  writeAutosave: (content: string) => ipcRenderer.invoke('autosave:write', content),
  readAutosave: () => ipcRenderer.invoke('autosave:read'),
  clearAutosave: () => ipcRenderer.invoke('autosave:clear'),
  checkUpdate: (manual: boolean) => ipcRenderer.invoke('app:check-update', manual),
  getVersion: () => ipcRenderer.invoke('app:version'),
  removeBackground: (dataUrl: string, id: string) => ipcRenderer.invoke('app:remove-bg', dataUrl, id),
  cancelMatting: (id: string) => ipcRenderer.invoke('app:cancel-bg', id),
  setAlwaysOnTop: (on: boolean) => ipcRenderer.invoke('window:set-always-on-top', on),
  setOpacity: (value: number) => ipcRenderer.invoke('window:set-opacity', value),
  setDirty: (dirty: boolean) => ipcRenderer.invoke('app:set-dirty', dirty),
  closeAfterSave: () => ipcRenderer.invoke('window:close-after-save'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  startupBoard: () => ipcRenderer.invoke('app:startup-board'),
  onOpenBoardFile: (cb) => {
    const listener = (_e: unknown, filePath: string) => cb(filePath);
    ipcRenderer.on('open-board-file', listener);
    return () => ipcRenderer.removeListener('open-board-file', listener);
  },
  onLinkImage: (cb) => {
    const listener = (
      _e: unknown,
      msg: { id: string; boardPath: string; dataUrl: string; name: string; nodeId: string; replace: boolean },
    ) => cb(msg);
    ipcRenderer.on('link:image', listener);
    return () => ipcRenderer.removeListener('link:image', listener);
  },
  replyLinkImage: (id: string, handled: boolean, error?: string) =>
    ipcRenderer.send('link:image-reply', id, handled, error),
  linkInfo: () => ipcRenderer.invoke('link:info'),
  openLinkFolder: () => ipcRenderer.invoke('link:open-folder'),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:write-text', text),
  onMenuAction: (cb) => {
    const listener = (_e: unknown, action: string, arg?: unknown) => cb(action, arg);
    ipcRenderer.on('menu-action', listener);
    return () => ipcRenderer.removeListener('menu-action', listener);
  },
  onUpdateState: (cb) => {
    const listener = (_e: unknown, state: UpdateState) => cb(state);
    ipcRenderer.on('update:state', listener);
    return () => ipcRenderer.removeListener('update:state', listener);
  },
  onMattingState: (cb) => {
    const listener = (_e: unknown, msg: string) => cb(msg);
    ipcRenderer.on('matting:state', listener);
    return () => ipcRenderer.removeListener('matting:state', listener);
  },
};

contextBridge.exposeInMainWorld('pureRefAPI', api);
