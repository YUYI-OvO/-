export interface MaskStroke { tool: 'erase' | 'restore'; size: number; points: { x: number; y: number }[] }
export function renderMatting(original: ImageBitmap, cutout: ImageBitmap, strokes: MaskStroke[], feather: number, shrink: number, width: number, height: number): HTMLCanvasElement {
  const mask = document.createElement('canvas'); mask.width = width; mask.height = height;
  const ctx = mask.getContext('2d')!;
  ctx.drawImage(cutout, 0, 0, width, height);
  if (shrink > 0) {
    const base = document.createElement('canvas'); base.width = width; base.height = height;
    base.getContext('2d')!.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    const step = shrink * width / original.width;
    for (const [x, y] of [[step, 0], [-step, 0], [0, step], [0, -step]]) ctx.drawImage(base, x, y);
    ctx.globalCompositeOperation = 'source-over';
  }
  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    ctx.globalCompositeOperation = stroke.tool === 'erase' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = stroke.size * width;
    const first = stroke.points[0];
    ctx.beginPath(); ctx.arc(first.x * width, first.y * height, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(first.x * width, first.y * height);
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x * width, point.y * height);
    ctx.stroke();
  }
  const output = document.createElement('canvas'); output.width = width; output.height = height;
  const out = output.getContext('2d')!; out.drawImage(original, 0, 0, width, height);
  out.globalCompositeOperation = 'destination-in';
  out.filter = feather > 0 ? `blur(${feather * width / original.width}px)` : 'none';
  out.drawImage(mask, 0, 0); out.filter = 'none'; out.globalCompositeOperation = 'source-over';
  return output;
}
export function canvasPng(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) { reject(new Error('无法生成透明PNG')); return; }
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取结果')); reader.readAsDataURL(blob);
  }, 'image/png'));
}
