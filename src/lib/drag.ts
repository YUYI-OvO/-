import type React from 'react';

/**
 * 指针手势跟踪：pointerdown 时调用，之后在 window 上监听 move/up。
 * onMove 收到的是相对起点的屏幕像素位移；onUp 在松开时调用一次。
 * 用 window 级监听而不是 setPointerCapture，避免跨元素/跨 iframe 丢事件。
 */
export function trackPointer(
  e: React.PointerEvent,
  onMove: (dx: number, dy: number, ev: PointerEvent) => void,
  onUp: (ev: PointerEvent) => void,
): void {
  const startX = e.clientX;
  const startY = e.clientY;
  const pointerId = e.pointerId;

  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    onMove(ev.clientX - startX, ev.clientY - startY, ev);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    onUp(ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
