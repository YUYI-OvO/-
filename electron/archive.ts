import fs from 'node:fs';
import path from 'node:path';

export interface ArchiveItem { path: string; name: string }
export type ArchiveDeleteResult = { ok: true; deleted: boolean; missing?: boolean } | { ok: false; error: string };
const deleted = new Set<string>();
const locks = new Map<string, Promise<void>>();
export const boardPathKey = (filePath: string): string => {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/** 保存与删除同一路径必须依次执行，避免删除后被正在进行的保存重新创建。 */
export function withBoardFileLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
  const key = boardPathKey(filePath);
  const next = (locks.get(key) ?? Promise.resolve()).then(action);
  const settled = next.then(() => {}, () => {});
  locks.set(key, settled);
  return next.finally(() => { if (locks.get(key) === settled) locks.delete(key); });
}
export function assertBoardWritable(filePath: string): void {
  if (deleted.has(boardPathKey(filePath))) throw new Error('这个存档已删除，请使用“另存为”保存到新文件');
}
export function allowBoardWrite(filePath: string): void { deleted.delete(boardPathKey(filePath)); }

export async function trashRecentBoard(filePath: unknown, deps: {
  list: () => ArchiveItem[];
  remove: (filePath: string) => void;
  confirm: (item: ArchiveItem) => Promise<boolean>;
  trash: (filePath: string) => Promise<void>;
}): Promise<ArchiveDeleteResult> {
  try {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !/\.(yuyi|pureref\.json)$/i.test(filePath)) {
      throw new Error('只能删除最近列表中的画布存档');
    }
    const key = boardPathKey(filePath);
    const item = deps.list().find((it) => boardPathKey(it.path) === key);
    if (!item) throw new Error('存档不在最近列表中，请刷新后重试');
    // 只操作明确选中的普通文件；目录或符号链接不能当成画布删除。
    try {
      if (!fs.lstatSync(item.path).isFile()) throw new Error('目标不是普通画布文件，无法删除');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      deps.remove(item.path);
      deleted.add(key);
      return { ok: true, deleted: true, missing: true };
    }
    if (!(await deps.confirm(item))) return { ok: true, deleted: false };
    return await withBoardFileLock(item.path, async () => {
      try {
        if (!fs.lstatSync(item.path).isFile()) throw new Error('目标已发生变化，取消删除');
        await deps.trash(item.path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      deleted.add(key);
      deps.remove(item.path);
      return { ok: true, deleted: true };
    });
  } catch (err) {
    return { ok: false, error: (err as Error).message || '无法移到回收站，请稍后重试' };
  }
}
