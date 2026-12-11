import type { TextNodeData } from '../types';

/** 备注折行时最少要放下的字数：小于这个宽度就会一字一列，看起来像竖排 */
const MIN_CHARS = 6;
/** 没手动拉过宽度时，默认一行最多放多少字 */
const MAX_CHARS = 30;
/** 左右内边距之和（px-3） */
const PAD_X = 24;

/**
 * 备注的折行宽度上限。
 * w 只是「折行上限」，但历史上可能被存成很小的值（例如被拖小后再放大），
 * 那会让文字挤成一字一列的竖排。这里统一加下限，保证放大前后都是横排。
 */
export function noteWrapWidth(node: TextNodeData): number {
  if (!node.w) return 0;
  return Math.max(node.w, node.fontSize * MIN_CHARS + PAD_X);
}

/** 没手动设宽度时的默认折行宽度：跟着字号走，避免字号变大后被固定值挤成竖排 */
export function noteDefaultWidth(node: TextNodeData): number {
  return node.fontSize * MAX_CHARS + PAD_X;
}

export { MIN_CHARS as NOTE_MIN_CHARS, PAD_X as NOTE_PAD_X, MAX_CHARS as NOTE_MAX_CHARS };
