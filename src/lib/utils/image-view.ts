export type Point = { x: number; y: number };
export type View = Point & { zoom: number; angle: number };
type Bounds = { width: number; height: number; imageWidth: number; imageHeight: number };

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
export const initialView: View = { x: 0, y: 0, angle: 0, zoom: 1 };

const EPSILON = 0.001;

function roundZoom(value: number) {
  return Math.round(value * 1000) / 1000;
}

/**
 * 按钮与键盘的离散缩放步进：
 * - 100% 以下每次 25 个百分点（100% <-> 75% <-> 50% <-> 25%）；
 * - 100% 以上每次 50 个百分点（100% <-> 150% <-> 200% ... <-> 500%）；
 * - 从任意连续手势停留倍率跨越 100% 时吸附到 100%，保证能够顺畅回到初始适配比例。
 */
export function stepZoom(current: number, direction: 'in' | 'out'): number {
  if (direction === 'out') {
    if (current > 1 + EPSILON) {
      const next = roundZoom(current - 0.5);
      return next < 1 ? 1 : next;
    }
    return Math.max(MIN_ZOOM, roundZoom(current - 0.25));
  }
  if (current < 1 - EPSILON) {
    const next = roundZoom(current + 0.25);
    return next > 1 ? 1 : next;
  }
  return Math.min(MAX_ZOOM, roundZoom(current + 0.5));
}

export function isDefaultView(view: View): boolean {
  return (
    Math.abs(view.zoom - 1) < EPSILON
    && ((view.angle % 360) + 360) % 360 === 0
    && Math.abs(view.x) < 0.5
    && Math.abs(view.y) < 0.5
  );
}

// 坐标原点在舞台中心。旋转到竖向时先适配视口，再应用用户的缩放比例。
export function fitView(view: View, bounds: Bounds) {
  const { width, height, imageWidth, imageHeight } = bounds;
  const rotated = view.angle % 180 !== 0;
  const w = rotated ? imageHeight : imageWidth;
  const h = rotated ? imageWidth : imageHeight;
  const fit = w && h ? Math.min(1, width / w, height / h) : 1;
  const scale = fit * view.zoom;
  function constrain(offset: number, overflow: number) {
    if (overflow <= 0) return 0;
    const limit = overflow / 2;
    return Math.min(limit, Math.max(-limit, offset));
  }
  const x = constrain(view.x, w * scale - width);
  const y = constrain(view.y, h * scale - height);
  return { ...view, x, y, scale };
}

export function zoomAt(view: View, next: number, from: Point, to = from): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  const ratio = zoom / view.zoom;
  return {
    zoom,
    angle: view.angle,
    x: to.x + (view.x - from.x) * ratio,
    y: to.y + (view.y - from.y) * ratio,
  };
}

export function gesture(points: Point[]) {
  const [a, b] = points;
  if (!a) return { center: { x: 0, y: 0 }, distance: 0 };
  if (!b) return { center: a, distance: 0 };
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}
