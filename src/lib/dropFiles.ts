import { loadImageInfo, type LoadedImage } from './fileformat';

export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
export const BOARD_EXT_RE = /\.yuyi$/i;

/** 拖放的文件里如果有看板文件，取出第一个（用于"拖入看板即打开"）。 */
export function findDroppedBoardFile(dt: DataTransfer): File | null {
  for (const f of Array.from(dt.files)) {
    if (!BOARD_EXT_RE.test(f.name)) continue;
    if ((f as unknown as { path?: string }).path) return f;
  }
  return null;
}

/** 把拖入的 File 读成画布图片（优先用本地路径，读不到再用 FileReader）。 */
export async function fileToLoaded(f: File): Promise<LoadedImage> {
  const filePath = (f as unknown as { path?: string }).path;
  if (filePath) {
    const r = await window.pureRefAPI.readImageFile(filePath);
    return loadImageInfo(r.dataUrl, r.name);
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve(String(rd.result));
    rd.onerror = () => reject(new Error('读取失败'));
    rd.readAsDataURL(f);
  });
  return loadImageInfo(dataUrl, f.name);
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function entryBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

/** 递归收集文件夹里的所有图片（支持多级子文件夹）。 */
async function collectImageFiles(
  entry: FileSystemEntry,
  out: File[],
  depth = 0,
): Promise<void> {
  if (depth > 8) return;
  if (entry.isFile) {
    const f = await entryFile(entry as FileSystemFileEntry);
    if (IMAGE_EXT_RE.test(f.name)) out.push(f);
    return;
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await entryBatch(reader);
      if (batch.length === 0) break;
      for (const child of batch) await collectImageFiles(child, out, depth + 1);
    }
  }
}

/** 读取一次拖放里的所有图片：支持单图、多图、整个文件夹（含子文件夹）。 */
export async function readDroppedImages(dt: DataTransfer): Promise<LoadedImage[]> {
  const entries: FileSystemEntry[] = [];
  for (const it of Array.from(dt.items)) {
    const get = (it as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null })
      .webkitGetAsEntry;
    const en = get ? get.call(it) : null;
    if (en) entries.push(en);
  }
  const files: File[] = [];
  if (entries.length > 0) {
    for (const en of entries) {
      try {
        await collectImageFiles(en, files);
      } catch {
        /* 跳过读不了的条目 */
      }
    }
  } else {
    files.push(...Array.from(dt.files).filter((f) => IMAGE_EXT_RE.test(f.name)));
  }
  const images: LoadedImage[] = [];
  for (const f of files) {
    try {
      images.push(await fileToLoaded(f));
    } catch {
      /* 单张坏图跳过 */
    }
  }
  return images;
}
