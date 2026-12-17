export type Point = { x: number; y: number };
type View = Point & { zoom: number; angle: number };
type Bounds = { width: number; height: number; imageWidth: number; imageHeight: number };
export const initialView = { x: 0, y: 0, angle: 0, zoom: 1 };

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
  const zoom = Math.min(5, Math.max(1, next));
  const ratio = zoom / view.zoom;
  return {
    zoom, angle: view.angle,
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
