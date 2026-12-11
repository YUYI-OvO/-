// 看板数据模型。坐标系：画布坐标（未缩放），单位 px。
// 图片节点宽高是未旋转的外接框；旋转角度单独存，渲染时绕中心旋转。

export interface CropRect {
  x: number; // 0..1，相对原图宽
  y: number; // 0..1，相对原图高
  w: number; // 0..1
  h: number; // 0..1
}

export interface ImageNodeData {
  id: string;
  type: 'image';
  src: string; // data URL（base64 内嵌，随看板文件一起保存）
  name: string; // 文件名或来源
  naturalW: number; // 原图像素宽
  naturalH: number; // 原图像素高
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number; // 角度，顺时针为正
  flipH: boolean;
  flipV: boolean;
  grayscale: boolean;
  locked: boolean;
  /** 不透明度 0..1，1 = 完全不透明；老看板文件没有这个字段时按 1 处理 */
  opacity?: number;
  crop: CropRect | null; // null = 不裁剪
  starred?: boolean; // 标星，配合「只看标星」筛选
  groupId?: string; // 分组 id，同组节点一起选中/移动
}

export interface TextNodeData {
  id: string;
  type: 'text';
  text: string;
  x: number;
  y: number;
  fontSize: number;
  /** 手动拖出来的固定宽度；没有这个字段时按内容自适应宽度 */
  w?: number;
  color: string;
  rotation: number;
  locked: boolean;
  starred?: boolean;
  groupId?: string;
}

export type BoardNode = ImageNodeData | TextNodeData | DrawNodeData;

/** 标注工具。画笔/荧光笔是自由线，箭头/方框/圆圈只记起点终点。 */
export type DrawTool = 'pen' | 'highlight' | 'arrow' | 'rect' | 'ellipse';
/** 画布上可选的模式：标注工具 + 橡皮 + 吸管 */
export type DrawMode = DrawTool | 'eraser' | 'pick';

export interface DrawNodeData {
  id: string;
  type: 'draw';
  tool: DrawTool;
  color: string;
  width: number; // 画布坐标下的线宽
  points: number[]; // 扁平坐标 [x0,y0,x1,y1,...]，画布坐标
  // 外接框：与 points 保持一致，让框选/裁剪/适应窗口等通用逻辑不用特判
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number; // 标注不旋转，恒为 0
  locked: boolean;
  starred?: boolean;
  groupId?: string;
}

export interface Viewport {
  x: number; // 画布原点在屏幕上的 x（px）
  y: number;
  scale: number; // 缩放倍数
}

export interface BoardDoc {
  app: 'pureref-clone';
  version: 1;
  name: string;
  viewport: Viewport;
  nodes: BoardNode[];
}

export function isImageNode(n: BoardNode): n is ImageNodeData {
  return n.type === 'image';
}

export function isTextNode(n: BoardNode): n is TextNodeData {
  return n.type === 'text';
}

export function isDrawNode(n: BoardNode): n is DrawNodeData {
  return n.type === 'draw';
}

/** 标注节点的外接框（留出线宽余量），用于裁剪、框选、适应窗口。 */
export function strokeBounds(n: {
  points: number[];
  width: number;
}): { x: number; y: number; w: number; h: number } {
  const p = n.points;
  if (p.length < 2) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < p.length; i += 2) {
    const x = p[i];
    const y = p[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad = n.width;
  return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
}

export function nodeCenter(n: BoardNode): { x: number; y: number } {
  if (isTextNode(n)) return { x: n.x, y: n.y };
  return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
}

export function nodeBox(n: BoardNode): { x: number; y: number; w: number; h: number } {
  if (isTextNode(n)) {
    // 文本节点：有固定宽度时按宽度折行估算，否则按字号估算
    // （渲染后以实际为准，这里只用于框选/吸附/适应窗口）
    const fs = n.fontSize;
    if (n.w) {
      const perLine = Math.max(1, Math.floor((n.w - 24) / (fs * 0.6)));
      let lines = 0;
      let longest = 0;
      for (const l of n.text.split('\n')) {
        lines += Math.max(1, Math.ceil(l.length / perLine));
        longest = Math.max(longest, Math.min(l.length, perLine));
      }
      // 边框贴着文字：实际宽度取「最宽一行」和折行上限中较小者
      const w = Math.min(n.w, longest * fs * 0.6 + 24);
      return { x: n.x, y: n.y, w, h: lines * fs * 1.4 + 16 };
    }
    const lines = n.text.split('\n');
    const maxLen = Math.max(...lines.map((l) => l.length), 1);
    return {
      x: n.x,
      y: n.y,
      w: Math.min(fs * 30 + 24, maxLen * fs * 0.6 + 24),
      h: lines.length * fs * 1.4 + 16,
    };
  }
  return { x: n.x, y: n.y, w: n.w, h: n.h };
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
