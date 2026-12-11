import type { PureRefAPI } from '../electron/preload';

// 渲染进程里 window.pureRefAPI 的类型（主进程 preload 通过 contextBridge 注入）。
declare global {
  interface Window {
    pureRefAPI: PureRefAPI;
  }
}
