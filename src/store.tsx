import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  BoardDoc,
  BoardNode,
  DrawMode,
  DrawNodeData,
  DrawTool,
  ImageNodeData,
  TextNodeData,
  Viewport,
} from './types';
import { isDrawNode, isImageNode, isTextNode, nodeBox, strokeBounds, uid } from './types';
import { emptyBoard, loadImageInfo, parseBoard, renderBoardToPng, serializeBoard, type LoadedImage } from './lib/fileformat';
import { bboxOfNodes, fitViewport } from './lib/geometry';
import { strokeHit } from './lib/stroke';

export interface Toast {
  id: number;
  msg: string;
}

interface BoardContextValue {
  nodes: BoardNode[];
  selection: string[];
  viewport: Viewport;
  boardName: string;
  filePath: string | null;
  dirty: boolean;
  minimal: boolean;
  alwaysOnTop: boolean;
  opacity: number;
  croppingId: string | null;
  editingTextId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  toast: Toast | null;
  nodeEls: React.MutableRefObject<Map<string, HTMLDivElement>>;
  containerSizeRef: React.MutableRefObject<{ w: number; h: number }>;

  showToast: (msg: string) => void;
  setSelection: (ids: string[]) => void;
  selectNode: (id: string, additive: boolean) => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  beginScale: () => void;
  previewScale: (originals: BoardNode[], factor: number, anchor: { x: number; y: number }) => void;
  endScale: () => void;
  setViewport: (vp: Viewport) => void;
  setCroppingId: (id: string | null) => void;
  setEditingTextId: (id: string | null) => void;
  setMinimal: (v: boolean) => void;
  setOpacity: (v: number) => void;
  toggleAlwaysOnTop: () => void;

  addImages: (images: LoadedImage[], atCanvas?: { x: number; y: number }) => void;
  addTextNote: (x: number, y: number) => void;
  pasteFromClipboard: () => Promise<boolean>;
  updateNode: (id: string, patch: Partial<BoardNode>) => void;
  updateNodes: (updates: { id: string; patch: Partial<BoardNode> }[]) => void;
  removeNodes: (ids: string[]) => void;
  duplicateNodes: (ids: string[]) => void;
  moveLayer: (ids: string[], dir: 'front' | 'back' | 'forward' | 'backward') => void;
  alignNodes: (ids: string[], mode: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom') => void;
  distributeNodes: (ids: string[], axis: 'x' | 'y') => void;
  equalizeNodes: (ids: string[], axis: 'width' | 'height', refId?: string) => void;
  restoreDoc: (doc: BoardDoc) => void;
  starOnly: boolean;
  setStarOnly: (v: boolean) => void;
  searchOpen: boolean;
  setSearchOpen: (v: boolean) => void;
  focusNode: (id: string) => void;
  toggleStar: (ids: string[]) => void;
  drawMode: DrawMode | null;
  setDrawMode: (m: DrawMode | null) => void;
  drawColor: string;
  setDrawColor: (c: string) => void;
  drawWidth: number;
  setDrawWidth: (w: number) => void;
  addStroke: (tool: DrawTool, points: number[], color: string, width: number) => void;
  clearStrokes: () => void;
  eraseStrokeAt: (p: { x: number; y: number }) => void;
  undo: () => void;
  redo: () => void;
  fitToScreen: (w?: number, h?: number) => void;
  zoomTo: (factor: number, cx?: number, cy?: number) => void;
  zoom100: (w?: number, h?: number) => void;

  mattingIds: string[];
  setMattingIds: (ids: string[]) => void;
  newBoard: () => void;
  forgetDeletedBoard: (filePath: string) => void;
  openBoard: () => Promise<boolean>;
  openBoardPath: (path: string) => Promise<boolean>;
  saveBoard: () => Promise<boolean>;
  saveBoardAs: () => Promise<void>;
  renameBoard: (name: string) => void;
  exportPng: () => Promise<void>;
  /** 导出单张图片：原样写出原始字节，图片是什么格式就导出什么格式 */
  exportImageNode: (id: string) => Promise<void>;
}

const BoardContext = createContext<BoardContextValue | null>(null);

export function useBoard(): BoardContextValue {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error('useBoard 必须在 BoardProvider 内使用');
  return ctx;
}

const MAX_HISTORY = 100;

export function BoardProvider({ children }: { children: ReactNode }) {
  const [nodes, setNodes] = useState<BoardNode[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  const [boardName, setBoardName] = useState('未命名看板');
  const [filePath, setFilePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [mattingIds, setMattingIds] = useState<string[]>([]);
  const [minimal, setMinimal] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [opacity, setOpacityState] = useState(1);
  const [croppingId, setCroppingId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [starOnly, setStarOnlyState] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [drawMode, setDrawMode] = useState<DrawMode | null>(null);
  const [drawColor, setDrawColor] = useState('#ff3b30');
  const [drawWidth, setDrawWidth] = useState(4);
  const [toast, setToast] = useState<Toast | null>(null);

  const pastRef = useRef<BoardNode[][]>([]);
  const futureRef = useRef<BoardNode[][]>([]);
  const [, setHistTick] = useState(0);
  const nodeEls = useRef(new Map<string, HTMLDivElement>());
  const containerSizeRef = useRef({ w: 1280, h: 800 });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 用 ref 镜像最新状态，供异步回调（保存、导出）读取，避免闭包过期
  const stateRef = useRef({ nodes, viewport, boardName, filePath, selection, dirty });
  stateRef.current = { nodes, viewport, boardName, filePath, selection, dirty };

  const showToast = useCallback((msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), msg });
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  }, []);

  /** 提交一次节点变更（进撤销栈）。 */
  const commitNodes = useCallback((next: BoardNode[] | ((prev: BoardNode[]) => BoardNode[])) => {
    setNodes((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      pastRef.current.push(prev);
      if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
      futureRef.current = [];
      setHistTick((t) => t + 1);
      return resolved;
    });
    setDirty(true);
  }, []);

  const updateNode = useCallback(
    (id: string, patch: Partial<BoardNode>) => {
      commitNodes((prev) =>
        prev.map((n) => (n.id === id ? ({ ...n, ...patch } as BoardNode) : n)),
      );
    },
    [commitNodes],
  );

  const updateNodes = useCallback(
    (updates: { id: string; patch: Partial<BoardNode> }[]) => {
      const map = new Map(updates.map((u) => [u.id, u.patch]));
      commitNodes((prev) =>
        prev.map((n) => (map.has(n.id) ? ({ ...n, ...map.get(n.id) } as BoardNode) : n)),
      );
    },
    [commitNodes],
  );

  // 点击节点时若属于分组，则整组一起选中
  const selectNode = useCallback((id: string, additive: boolean) => {
    const cur = stateRef.current;
    const node = cur.nodes.find((n) => n.id === id);
    const gid = node?.groupId;
    const ids = gid ? cur.nodes.filter((n) => n.groupId === gid).map((n) => n.id) : [id];
    setSelection((prev) => (additive ? Array.from(new Set([...prev, ...ids])) : ids));
  }, []);

  // Ctrl+G 是开关：选中的节点已经同属一组时再按一次就解散
  const groupSelection = useCallback(() => {
    const { nodes, selection: ids } = stateRef.current;
    const picked = nodes.filter((n) => ids.includes(n.id));
    const allGrouped =
      picked.length >= 2 &&
      picked.every((n) => !!n.groupId) &&
      new Set(picked.map((n) => n.groupId)).size === 1;
    if (allGrouped) {
      commitNodes((prev) =>
        prev.map((n) => (ids.includes(n.id) ? { ...n, groupId: undefined } : n)),
      );
      showToast('已解散分组');
      return;
    }
    if (ids.length < 2) {
      showToast('至少选中两个节点才能分组');
      return;
    }
    const gid = uid();
    commitNodes((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, groupId: gid } : n)));
    showToast(`已分组：${ids.length} 个节点（再按 Ctrl+G 解散）`);
  }, [commitNodes, showToast]);

  const ungroupSelection = useCallback(() => {
    const ids = stateRef.current.selection;
    if (ids.length === 0) return;
    commitNodes((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, groupId: undefined } : n)));
    showToast('已解散分组');
  }, [commitNodes, showToast]);

  // 多选整体缩放：拖动过程中只预览（不进撤销历史），松手时记一步
  const scaleSnapshot = useRef<BoardNode[] | null>(null);
  const beginScale = useCallback(() => {
    scaleSnapshot.current = stateRef.current.nodes;
  }, []);
  // 多选整体缩放：比例锁定，所有节点按同一系数缩放
  const previewScale = useCallback(
    (originals: BoardNode[], factor: number, anchor: { x: number; y: number }) => {
      const base = new Map(originals.map((n) => [n.id, n]));
      setNodes((prev) =>
        prev.map((n) => {
          const o = base.get(n.id);
          if (!o) return n;
          const x = anchor.x + (o.x - anchor.x) * factor;
          const y = anchor.y + (o.y - anchor.y) * factor;
          if (isImageNode(o)) {
            const io = o as ImageNodeData;
            return {
              ...n,
              x,
              y,
              w: Math.max(8, io.w * factor),
              h: Math.max(8, io.h * factor),
            } as BoardNode;
          }
          const to = o as TextNodeData;
          return {
            ...n,
            x,
            y,
            fontSize: Math.max(6, to.fontSize * factor),
            w: to.w ? Math.max(40, to.w * factor) : undefined,
          } as BoardNode;
        }),
      );
    },
    [],
  );
  const endScale = useCallback(() => {
    const snap = scaleSnapshot.current;
    if (snap) {
      pastRef.current.push(snap);
      if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
      futureRef.current = [];
      setHistTick((t) => t + 1);
    }
    scaleSnapshot.current = null;
    setDirty(true);
  }, []);

  const removeNodes = useCallback(    (ids: string[]) => {
      const set = new Set(ids);
      commitNodes((prev) => prev.filter((n) => !set.has(n.id)));
      setSelection((prev) => prev.filter((id) => !set.has(id)));
    },
    [commitNodes],
  );

  const duplicateNodes = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      const clones: BoardNode[] = [];
      const newIds: string[] = [];
      // 直接用 stateRef 做克隆（读当前节点，不产生额外渲染）
      // 分组要「跟着复制但另起一组」：原组 A+B 复制出 A'+B'，A' B' 彼此成组，但不跟 A B 同组，
      // 否则拖副本会把原图一起带走。旧组 id -> 新组 id 一一映射；原本没分组的副本也不分组。
      const groupMap = new Map<string, string>();
      for (const n of stateRef.current.nodes) {
        if (!set.has(n.id)) continue;
        const id = uid();
        newIds.push(id);
        let groupId = n.groupId;
        if (groupId) {
          const mapped = groupMap.get(groupId);
          if (mapped) {
            groupId = mapped;
          } else {
            groupId = uid();
            groupMap.set(n.groupId as string, groupId);
          }
        }
        if (isImageNode(n)) {
          clones.push({ ...n, id, x: n.x + 24, y: n.y + 24, groupId });
        } else {
          clones.push({ ...n, id, x: n.x + 24, y: n.y + 24, groupId });
        }
      }
      if (clones.length === 0) return;
      commitNodes((prev) => [...prev, ...clones]);
      setSelection(newIds);
      showToast(`已复制 ${clones.length} 个`);
    },
    [commitNodes, showToast],
  );

  const moveLayer = useCallback(
    (ids: string[], dir: 'front' | 'back' | 'forward' | 'backward') => {
      const set = new Set(ids);
      commitNodes((prev) => {
        const arr = [...prev];
        const picked = arr.filter((n) => set.has(n.id));
        const rest = arr.filter((n) => !set.has(n.id));
        if (dir === 'front') return [...rest, ...picked];
        if (dir === 'back') return [...picked, ...rest];
        // forward / backward：逐个与相邻元素交换
        for (const n of picked) {
          const i = arr.indexOf(n);
          if (dir === 'forward' && i < arr.length - 1) {
            [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
          } else if (dir === 'backward' && i > 0) {
            [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]];
          }
        }
        return arr;
      });
    },
    [commitNodes],
  );

  const alignNodes = useCallback(
    (ids: string[], mode: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom') => {
      // 标注重排没有意义（位置由点坐标决定），对齐/均分时排除
      const targets = stateRef.current.nodes.filter((n) => ids.includes(n.id) && !isDrawNode(n));
      if (targets.length < 2) return;
      const boxes = targets.map((n) => ({ n, b: nodeBox(n) }));
      const updates: { id: string; patch: Partial<BoardNode> }[] = [];
      if (mode === 'left') {
        const v = Math.min(...boxes.map((x) => x.b.x));
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { x: n.x + (v - b.x) } as Partial<BoardNode> });
      } else if (mode === 'right') {
        const v = Math.max(...boxes.map((x) => x.b.x + x.b.w));
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { x: n.x + (v - b.x - b.w) } as Partial<BoardNode> });
      } else if (mode === 'centerX') {
        const v = (Math.min(...boxes.map((x) => x.b.x)) + Math.max(...boxes.map((x) => x.b.x + x.b.w))) / 2;
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { x: n.x + (v - (b.x + b.w / 2)) } as Partial<BoardNode> });
      } else if (mode === 'top') {
        const v = Math.min(...boxes.map((x) => x.b.y));
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { y: n.y + (v - b.y) } as Partial<BoardNode> });
      } else if (mode === 'bottom') {
        const v = Math.max(...boxes.map((x) => x.b.y + x.b.h));
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { y: n.y + (v - b.y - b.h) } as Partial<BoardNode> });
      } else {
        const v = (Math.min(...boxes.map((x) => x.b.y)) + Math.max(...boxes.map((x) => x.b.y + x.b.h))) / 2;
        for (const { n, b } of boxes) updates.push({ id: n.id, patch: { y: n.y + (v - (b.y + b.h / 2)) } as Partial<BoardNode> });
      }
      updateNodes(updates);
    },
    [updateNodes],
  );

  const distributeNodes = useCallback(
    (ids: string[], axis: 'x' | 'y') => {
      const targets = stateRef.current.nodes.filter((n) => ids.includes(n.id) && !isDrawNode(n));
      if (targets.length < 3) return;
      const items = targets
        .map((n) => ({ n, b: nodeBox(n) }))
        .sort((a, b) => (axis === 'x' ? a.b.x - b.b.x : a.b.y - b.b.y));
      const first = items[0].b;
      const last = items[items.length - 1].b;
      const totalSpan =
        axis === 'x'
          ? last.x + last.w - first.x
          : last.y + last.h - first.y;
      const totalSize = items.reduce((s, it) => s + (axis === 'x' ? it.b.w : it.b.h), 0);
      const gap = (totalSpan - totalSize) / (items.length - 1);
      const updates: { id: string; patch: Partial<BoardNode> }[] = [];
      let cursor = axis === 'x' ? first.x : first.y;
      for (const { n, b } of items) {
        if (axis === 'x') updates.push({ id: n.id, patch: { x: n.x + (cursor - b.x) } as Partial<BoardNode> });
        else updates.push({ id: n.id, patch: { y: n.y + (cursor - b.y) } as Partial<BoardNode> });
        cursor += (axis === 'x' ? b.w : b.h) + gap;
      }
      updateNodes(updates);
    },
    [updateNodes],
  );

  /**
   * 统一尺寸：以 refId（一般是右键点中的那张）为基准，其余图片等比缩放到同高/同宽。
   * 只动尺寸不动位置，左上角保持原位。
   */
  const equalizeNodes = useCallback(
    (ids: string[], axis: 'width' | 'height', refId?: string) => {
      const targets = stateRef.current.nodes.filter(
        (n): n is ImageNodeData => isImageNode(n) && ids.includes(n.id),
      );
      if (targets.length < 2) return;
      const ref = targets.find((n) => n.id === refId) ?? targets[0];
      const refSize = axis === 'height' ? ref.h : ref.w;
      if (!(refSize > 0)) return;
      const updates: { id: string; patch: Partial<BoardNode> }[] = [];
      for (const n of targets) {
        if (n.id === ref.id) continue;
        const cur = axis === 'height' ? n.h : n.w;
        if (!(cur > 0)) continue;
        const k = refSize / cur;
        updates.push({ id: n.id, patch: { w: n.w * k, h: n.h * k } as Partial<BoardNode> });
      }
      updateNodes(updates);
    },
    [updateNodes],
  );

  /** 搜索定位：把视口移到某个节点正中央（保持当前缩放）。 */
  const focusNode = useCallback((id: string) => {
    const n = stateRef.current.nodes.find((x) => x.id === id);
    if (!n) return;
    const b = nodeBox(n);
    const size = containerSizeRef.current;
    const scale = stateRef.current.viewport.scale;
    setSelection([id]);
    setViewport({
      scale,
      x: size.w / 2 - (b.x + b.w / 2) * scale,
      y: size.h / 2 - (b.y + b.h / 2) * scale,
    });
  }, []);

  /** 标星：选中的全都已标星时取消，否则全部标上。 */
  const toggleStar = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const cur = stateRef.current.nodes.filter((n) => ids.includes(n.id));
      const all = cur.length > 0 && cur.every((n) => !!n.starred);
      updateNodes(ids.map((id) => ({ id, patch: { starred: !all } })));
    },
    [updateNodes],
  );

  /** 只看标星：一张都没标星时不要进入，否则整块画布直接变空，看起来像卡死了。 */
  const setStarOnly = useCallback(
    (v: boolean) => {
      if (v && !stateRef.current.nodes.some((n) => n.starred)) {
        showToast('还没有标星的图片：右键图片 → 标星');
        return;
      }
      setStarOnlyState(v);
    },
    [showToast],
  );

  /** 一条标注画完：提交成 draw 节点（可撤销、随看板一起保存）。 */
  const addStroke = useCallback(
    (tool: DrawTool, points: number[], color: string, width: number) => {
      const b = strokeBounds({ points, width });
      const node: DrawNodeData = {
        id: uid(),
        type: 'draw',
        tool,
        color,
        width,
        points,
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        rotation: 0,
        locked: false,
      };
      commitNodes((prev) => [...prev, node]);
      setDirty(true);
    },
    [commitNodes],
  );

  const clearStrokes = useCallback(() => {
    const ids = stateRef.current.nodes.filter(isDrawNode).map((n) => n.id);
    if (ids.length > 0) removeNodes(ids);
  }, [removeNodes]);

  const eraseStrokeAt = useCallback(
    (p: { x: number; y: number }) => {
      const list = stateRef.current.nodes;
      // 从最上层往下找，擦掉命中的第一条
      for (let i = list.length - 1; i >= 0; i--) {
        const n = list[i];
        if (isDrawNode(n) && strokeHit(n, p.x, p.y)) {
          removeNodes([n.id]);
          return;
        }
      }
    },
    [removeNodes],
  );

  const undo = useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(stateRef.current.nodes);
    setNodes(prev);
    setHistTick((t) => t + 1);
    setDirty(true);
  }, []);

  const redo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(stateRef.current.nodes);
    setNodes(next);
    setHistTick((t) => t + 1);
    setDirty(true);
  }, []);

  const addImages = useCallback(
    (images: LoadedImage[], atCanvas?: { x: number; y: number }) => {
      if (images.length === 0) return;
      const vp = stateRef.current.viewport;
      const base = atCanvas ?? { x: -vp.x / vp.scale + 400, y: -vp.y / vp.scale + 300 };
      const created: ImageNodeData[] = images.map((img) => {
        const maxSide = 800;
        const k = Math.min(1, maxSide / Math.max(img.naturalW, img.naturalH));
        return {
          id: uid(),
          type: 'image' as const,
          src: img.dataUrl,
          name: img.name,
          naturalW: img.naturalW,
          naturalH: img.naturalH,
          x: base.x,
          y: base.y,
          w: Math.max(1, Math.round(img.naturalW * k)),
          h: Math.max(1, Math.round(img.naturalH * k)),
          rotation: 0,
          flipH: false,
          flipV: false,
          grayscale: false,
          locked: false,
          crop: null,
          opacity: 1,
        };
      });
      // 多张图自动排版：等高行、按原始比例缩放、左端对齐，像 PureRef 拖文件夹那样铺开
      if (created.length > 1) {
        const gap = 12;
        const viewW = containerSizeRef.current.w / vp.scale;
        const maxW = Math.max(600, Math.min(1800, viewW > 0 ? viewW * 0.9 : 1200));
        const targetH = 220;
        const viewLeft = -vp.x / vp.scale;
        const viewRight = viewLeft + viewW;
        const startX = Math.max(viewLeft + 40, Math.min(base.x, viewRight - maxW - 40));
        let y = base.y;
        let row: ImageNodeData[] = [];
        const flush = (stretch: boolean) => {
          if (row.length === 0) return;
          const aspects = row.map((n) => n.w / n.h);
          const sum = aspects.reduce((a, b) => a + b, 0);
          const avail = maxW - gap * (row.length - 1);
          const rowH = Math.max(40, stretch ? avail / sum : targetH);
          let cx = startX;
          row.forEach((n, i) => {
            const w = Math.max(8, Math.round(aspects[i] * rowH));
            n.w = w;
            n.h = Math.round(rowH);
            n.x = Math.round(cx);
            n.y = Math.round(y);
            cx += w + gap;
          });
          y += Math.round(rowH) + gap;
          row = [];
        };
        for (const n of created) {
          row.push(n);
          const sum = row.reduce((a, r) => a + r.w / r.h, 0);
          if (sum * targetH + gap * (row.length - 1) >= maxW) flush(true);
        }
        flush(false);
      }
      commitNodes((prev) => [...prev, ...created]);
      setSelection(created.map((c) => c.id));
      showToast(`已添加 ${created.length} 张图片`);
    },
    [commitNodes, showToast],
  );

  const addTextNote = useCallback(
    (x: number, y: number) => {
      // 字号按当前缩放反算：画布缩多小，新建的备注在屏幕上看起来都差不多大
      const scale = stateRef.current.viewport.scale || 1;
      const fontSize = Math.round(Math.min(300, Math.max(6, 20 / scale)));
      const note: TextNodeData = {
        id: uid(),
        type: 'text',
        text: '双击编辑备注',
        x,
        y,
        fontSize,
        color: '#f5f5f4',
        rotation: 0,
        locked: false,
      };
      commitNodes((prev) => [...prev, note]);
      setSelection([note.id]);
      setEditingTextId(note.id);
    },
    [commitNodes],
  );

  const pasteFromClipboard = useCallback(async (): Promise<boolean> => {
    const api = window.pureRefAPI;
    try {
      // 优先走 Electron 系统剪贴板（截图、画图里复制的图片都在这里）
      const sys = await api.readClipboardImage();
      if (sys) {
        const img = await loadImageInfo(sys, '剪贴板图片.png');
        addImages([img]);
        return true;
      }
      // 再试浏览器剪贴板 API（从浏览器复制的图片）
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const type = item.types.find((t) => t.startsWith('image/'));
          if (!type) continue;
          const blob = await item.getType(type);
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result));
            r.onerror = reject;
            r.readAsDataURL(blob);
          });
          const img = await loadImageInfo(dataUrl, '剪贴板图片.png');
          addImages([img]);
          return true;
        }
      }
      // 剪贴板里是文字：直接贴成一张文字卡片
      const text = await api.readClipboardText();
      if (text) {
        const vp = stateRef.current.viewport;
        const size = containerSizeRef.current;
        const cw = size.w > 0 ? size.w : 1000;
        const ch = size.h > 0 ? size.h : 700;
        const cx = (cw / 2 - vp.x) / vp.scale;
        const cy = (ch / 2 - vp.y) / vp.scale;
        const note: TextNodeData = {
          id: uid(),
          type: 'text',
          text,
          x: Math.round(cx - 180),
          y: Math.round(cy - 30),
          fontSize: 20,
          color: '#f5f5f4',
          rotation: 0,
          locked: false,
        };
        commitNodes((prev) => [...prev, note]);
        setSelection([note.id]);
        showToast('已粘贴文字');
        return true;
      }
      showToast('剪贴板里没有图片或文字');
      return false;
    } catch (e) {
      showToast(`粘贴失败：${(e as Error).message}`);
      return false;
    }
  }, [addImages, commitNodes, showToast]);

  const fitToScreen = useCallback((w?: number, h?: number) => {
    const size = containerSizeRef.current;
    setViewport(fitViewport(stateRef.current.nodes, w ?? size.w, h ?? size.h));
  }, []);

  const zoomTo = useCallback((factor: number, cx?: number, cy?: number) => {
    setViewport((vp) => {
      const next = Math.min(20, Math.max(0.05, vp.scale * factor));
      const k = next / vp.scale;
      const px = cx ?? window.innerWidth / 2;
      const py = cy ?? window.innerHeight / 2;
      return { scale: next, x: px - (px - vp.x) * k, y: py - (py - vp.y) * k };
    });
  }, []);

  const zoom100 = useCallback((w?: number, h?: number) => {
    const size = containerSizeRef.current;
    const box = bboxOfNodes(stateRef.current.nodes);
    const cx = box ? box.x + box.w / 2 : 0;
    const cy = box ? box.y + box.h / 2 : 0;
    setViewport({ scale: 1, x: (w ?? size.w) / 2 - cx, y: (h ?? size.h) / 2 - cy });
  }, []);

  const toggleAlwaysOnTop = useCallback(() => {
    setAlwaysOnTop((prev) => {
      const next = !prev;
      void window.pureRefAPI.setAlwaysOnTop(next);
      showToast(next ? '已开启始终置顶' : '已关闭始终置顶');
      return next;
    });
  }, [showToast]);

  const setOpacity = useCallback((v: number) => {
    setOpacityState(v);
    void window.pureRefAPI.setOpacity(v);
  }, []);

  // ---------- 文件 ----------

  const buildDoc = useCallback((): BoardDoc => {
    const s = stateRef.current;
    return {
      app: 'pureref-clone',
      version: 1,
      name: s.boardName,
      viewport: s.viewport,
      nodes: s.nodes,
    };
  }, []);

  // ---------- 自动保存 ----------
  // 每 10 秒检查一次：有改动、且用户已经停手几秒，就把当前看板写成快照。
  // 停手几秒再写是为了不让 JSON 序列化（大看板可能几十 MB）压在操作上造成卡顿。
  const lastSnapNodes = useRef<BoardNode[] | null>(null);
  const lastEditAt = useRef(0);
  useEffect(() => {
    lastEditAt.current = Date.now();
  }, [nodes]);
  useEffect(() => {
    const timer = setInterval(() => {
      const s = stateRef.current;
      if (!s.dirty || s.nodes.length === 0) return;
      if (s.nodes === lastSnapNodes.current) return;
      if (Date.now() - lastEditAt.current < 4000) return;
      lastSnapNodes.current = s.nodes;
      void window.pureRefAPI.writeAutosave(JSON.stringify(buildDoc()));
    }, 10000);
    return () => clearInterval(timer);
  }, [buildDoc]);

  // 「只看标星」开着的时候，如果标星全被取消/删掉了，自动退回来，避免画布一片空白
  useEffect(() => {
    if (!starOnly) return;
    if (nodes.length === 0) return;
    if (nodes.some((n) => n.starred)) return;
    setStarOnlyState(false);
    showToast('已经没有标星的图片了，已恢复显示全部');
  }, [starOnly, nodes, showToast]);

  const newBoard = useCallback(() => {    if (stateRef.current.nodes.length > 0 && dirty) {
      if (!window.confirm('当前看板还没保存，确定新建空白看板吗？')) return;
    }
    const doc = emptyBoard();
    setNodes(doc.nodes);
    setViewport(doc.viewport);
    setBoardName(doc.name);
    setFilePath(null);
    setSelection([]);
    pastRef.current = [];
    futureRef.current = [];
    setDirty(false);
  }, [dirty]);

  const applyBoardDoc = useCallback(
    (doc: BoardDoc, filePath: string | null) => {
      setNodes(doc.nodes);
      setViewport(doc.viewport);
      setBoardName(doc.name);
      setFilePath(filePath);
      setSelection([]);
      pastRef.current = [];
      futureRef.current = [];
      setDirty(false);
    },
    [],
  );

  const forgetDeletedBoard = useCallback((deletedPath: string) => {
    const norm = (p: string | null) => (p || '').replace(/\\/g, '/').toLowerCase();
    if (norm(stateRef.current.filePath) !== norm(deletedPath)) return;
    const doc = emptyBoard();
    applyBoardDoc(doc, null);
    stateRef.current = { ...stateRef.current, nodes: [], viewport: doc.viewport,
      boardName: doc.name, filePath: null, dirty: false, selection: [] };
    setCroppingId(null);
    setEditingTextId(null);
    lastSnapNodes.current = null;
    void window.pureRefAPI.clearAutosave();
  }, [applyBoardDoc]);

  const openBoard = useCallback(async () => {
    try {
      const r = await window.pureRefAPI.openBoard();
      if (!r) return false;
      const doc = parseBoard(r.content);
      applyBoardDoc(doc, r.path);
      showToast(`已打开：${doc.name}（${doc.nodes.length} 个节点）`);
      return true;
    } catch (e) {
      showToast(`打开失败：${(e as Error).message}`);
      return false;
    }
  }, [applyBoardDoc, showToast]);

  const openBoardPath = useCallback(
    async (filePath: string) => {
      try {
        const r = await window.pureRefAPI.readBoardFile(filePath);
        if (!r) return false;
        const doc = parseBoard(r.content);
        applyBoardDoc(doc, r.path);
        showToast(`已打开：${doc.name}（${doc.nodes.length} 个节点）`);
        return true;
      } catch (e) {
        showToast(`打开失败：${(e as Error).message}`);
        return false;
      }
    },
    [applyBoardDoc, showToast],
  );

  /** 崩溃恢复：把自动保存的快照装回画布，并标记为未保存，提醒用户另存。 */
  const restoreDoc = useCallback(
    (doc: BoardDoc) => {
      applyBoardDoc(doc, null);
      setDirty(true);
      lastSnapNodes.current = null;
      showToast(`已恢复看板（${doc.nodes.length} 个节点），记得保存`);
    },
    [applyBoardDoc, showToast],
  );

  const saveBoard = useCallback(async () => {
    const content = serializeBoard(buildDoc());
    const path = stateRef.current.filePath;
    try {
      if (path) {
        await window.pureRefAPI.saveBoard(path, content);
      } else {
        const saved = await window.pureRefAPI.saveBoardAs(content, stateRef.current.boardName);
        if (!saved) return false;
        setFilePath(saved);
        setBoardName(saved.split(/[/\\]/).pop()?.replace(/\.(yuyi|pureref\.json)$/i, '') ?? '未命名看板');
      }
      setDirty(false);
      // 已经落盘了，快照就没用了
      lastSnapNodes.current = null;
      void window.pureRefAPI.clearAutosave();
      showToast('已保存');
      return true;
    } catch (e) {
      showToast(`保存失败：${(e as Error).message}`);
      return false;
    }
  }, [buildDoc, showToast]);

  const saveBoardAs = useCallback(async () => {
    const content = serializeBoard(buildDoc());
    try {
      const saved = await window.pureRefAPI.saveBoardAs(content, stateRef.current.boardName);
      if (!saved) return;
      setFilePath(saved);
      setBoardName(saved.split(/[/\\]/).pop()?.replace(/\.(yuyi|pureref\.json)$/i, '') ?? '未命名看板');
      setDirty(false);
      showToast('已保存');
    } catch (e) {
      showToast(`保存失败：${(e as Error).message}`);
    }
  }, [buildDoc, showToast]);

  // 浏览器扩展把图片交过来：目标就是当前打开的这块看板时，加进内存并立刻保存，
  // 否则之后的保存会把扩展写进文件的那张图覆盖掉
  useEffect(() => {
    // 路径比较要统一分隔符和大小写，否则同一个看板会被判成「不是当前打开的」
    const normPath = (p: string | null) => (p || '').replace(/\\/g, '/').toLowerCase();
    const off = window.pureRefAPI.onLinkImage(async (msg) => {
      if (normPath(stateRef.current.filePath) !== normPath(msg.boardPath)) {
        window.pureRefAPI.replyLinkImage(msg.id, false);
        return;
      }
      try {
        const img = await loadImageInfo(msg.dataUrl, msg.name, true);
        const state = stateRef.current;
        // 解码期间用户可能切换看板，不能把图片写到另一块画布。
        if (normPath(state.filePath) !== normPath(msg.boardPath)) {
          throw new Error('收集期间画布已切换，请重试');
        }
        let next: BoardNode[];
        if (msg.replace) {
          const old = state.nodes.find((n) => n.id === msg.nodeId);
          if (!old || !isImageNode(old)) throw new Error('原图片已删除，无法替换高清');
          if (!(img.naturalW > old.naturalW && img.naturalH > old.naturalH)
            || Math.abs(img.naturalW / img.naturalH / (old.naturalW / old.naturalH) - 1) >= 0.02) {
            throw new Error('未找到更高清且比例一致的图片，保留原图');
          }
          next = state.nodes.map((n) => n.id === msg.nodeId
            ? { ...n, src: img.dataUrl, naturalW: img.naturalW, naturalH: img.naturalH } as BoardNode : n);
        } else {
          const k = Math.min(1, 800 / Math.max(img.naturalW, img.naturalH));
          const w = img.naturalW * k, h = img.naturalH * k;
          const vp = state.viewport, size = containerSizeRef.current;
          const node: ImageNodeData = {
            id: msg.nodeId, type: 'image', src: img.dataUrl, name: msg.name,
            naturalW: img.naturalW, naturalH: img.naturalH,
            x: Math.round((size.w / 2 - vp.x) / vp.scale - w / 2),
            y: Math.round((size.h / 2 - vp.y) / vp.scale - h / 2),
            w, h, rotation: 0, flipH: false, flipV: false, grayscale: false, locked: false, crop: null, opacity: 1,
          };
          next = [...state.nodes, node];
        }
        commitNodes(next);
        stateRef.current = { ...state, nodes: next, dirty: true };
        // 明确保存 next，避免 React 尚未提交时保存到上一帧的节点。
        const content = serializeBoard({ app: 'pureref-clone', version: 1,
          name: state.boardName, viewport: state.viewport, nodes: next });
        await window.pureRefAPI.saveBoard(msg.boardPath, content);
        if (stateRef.current.nodes === next && normPath(stateRef.current.filePath) === normPath(msg.boardPath)) setDirty(false);
        showToast(msg.replace ? '已原位替换高清图片' : `已从浏览器存入：${msg.name || '网页图片'}`);
        window.pureRefAPI.replyLinkImage(msg.id, true);
      } catch (err) {
        window.pureRefAPI.replyLinkImage(msg.id, false, (err as Error).message || '存图失败');
      }
    });
    return off;
  }, [commitNodes, showToast]);

  const renameBoard = useCallback((name: string) => {
    const n = name.trim();
    if (!n || n === stateRef.current.boardName) return;
    setBoardName(n);
    setDirty(true);
  }, []);

  const exportPng = useCallback(async () => {
    const nodes = stateRef.current.nodes;
    if (nodes.length === 0) {
      showToast('画布上没有内容可导出');
      return;
    }
    try {
      const blob = await renderBoardToPng(nodes, 2);
      const buf = await blob.arrayBuffer();
      const ok = await window.pureRefAPI.exportPng(
        buf,
        `${stateRef.current.boardName || '看板'}-拼合.png`,
      );
      if (ok) showToast('已导出拼合 PNG');
    } catch (e) {
      showToast(`导出失败：${(e as Error).message}`);
    }
  }, [showToast]);

  // 单张图片导出：直接解码 data URL 里的原始字节，不做重新编码，
  // 所以 JPG 导出来还是 JPG、PNG 还是 PNG（质量、透明通道都保持原样）
  const exportImageNode = useCallback(
    async (id: string) => {
      const n = stateRef.current.nodes.find((x) => x.id === id);
      if (!n || !isImageNode(n)) return;
      const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(n.src);
      if (!m) {
        showToast('这张图没有可导出的原始数据');
        return;
      }
      const mime = m[1];
      try {
        const bin = atob(m[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const base =
          (n.name || '图片')
            .replace(/\.[^.]+$/, '')
            .replace(/[\\/:*?"<>|]/g, '_')
            .slice(0, 60) || '图片';
        const ok = await window.pureRefAPI.exportImage(bytes.buffer, base, mime);
        if (ok) {
          const kind =
            mime === 'image/png'
              ? 'PNG'
              : mime === 'image/jpeg'
                ? 'JPG'
                : mime.replace('image/', '').toUpperCase();
          showToast(`已导出 ${kind} 图片`);
        }
      } catch (e) {
        showToast(`导出失败：${(e as Error).message}`);
      }
    },
    [showToast],
  );

  const value = useMemo<BoardContextValue>(
    () => ({
      nodes,
      selection,
      viewport,
      boardName,
      filePath,
      dirty,
      minimal,
      alwaysOnTop,
      opacity,
      croppingId,
      editingTextId,
      starOnly,
      setStarOnly,
      searchOpen,
      setSearchOpen,
      drawMode,
      setDrawMode,
      drawColor,
      setDrawColor,
      drawWidth,
      setDrawWidth,
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
      toast,
      nodeEls,
      containerSizeRef,
      showToast,
      setSelection,
      selectNode,
      groupSelection,
      ungroupSelection,
      beginScale,
      previewScale,
      endScale,
      setViewport,
      setCroppingId,
      setEditingTextId,
      setMinimal,
      setOpacity,
      toggleAlwaysOnTop,
      addImages,
      addTextNote,
      pasteFromClipboard,
      updateNode,
      updateNodes,
      removeNodes,
      duplicateNodes,
      moveLayer,
      alignNodes,
      distributeNodes,
      equalizeNodes,
      restoreDoc,
      focusNode,
      toggleStar,
      addStroke,
      clearStrokes,
      eraseStrokeAt,
      undo,
      redo,
      fitToScreen,
      zoomTo,
      zoom100,
      mattingIds, setMattingIds,
      newBoard,
      forgetDeletedBoard,
      openBoard,
      openBoardPath,
      saveBoard,
      saveBoardAs,
      renameBoard,
      exportPng,
      exportImageNode,
    }),
    [
      nodes, selection, viewport, boardName, filePath, dirty, minimal, alwaysOnTop,
      opacity, croppingId, editingTextId, toast, showToast, addImages, addTextNote,
      pasteFromClipboard, updateNode, updateNodes, removeNodes, duplicateNodes,
      selectNode, groupSelection, ungroupSelection, beginScale, previewScale, endScale,
      moveLayer, alignNodes, distributeNodes, equalizeNodes, restoreDoc, undo, redo, fitToScreen, zoomTo,
      focusNode, toggleStar, setStarOnly, setSearchOpen,
      starOnly, searchOpen,
      addStroke, clearStrokes, eraseStrokeAt, drawMode, drawColor, drawWidth,
      zoom100, mattingIds, newBoard, forgetDeletedBoard, openBoard, openBoardPath, saveBoard, saveBoardAs, renameBoard, exportPng,
      exportImageNode,
    ],
  );

  return <BoardContext.Provider value={value}>{children}</BoardContext.Provider>;
}
