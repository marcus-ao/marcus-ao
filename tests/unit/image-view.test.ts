import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fitView,
  gesture,
  initialView,
  isDefaultView,
  MAX_ZOOM,
  MIN_ZOOM,
  stepZoom,
  zoomAt,
} from '@/lib/utils/image-view';

const frame = { width: 320, height: 640, imageWidth: 320, imageHeight: 240 };

test('旋转后重新适配窄屏，拖到边界、缩回与视口变大不会丢图', () => {
  const portrait = { ...frame, imageWidth: 320, imageHeight: 640 };
  const sideways = fitView({ ...initialView, angle: 90 }, portrait);
  assert.equal(sideways.scale, 0.5);
  const offset = fitView({ ...sideways, zoom: 3, x: -700, y: 500 }, portrait);
  assert.deepEqual(offset, { x: -320, y: 0, angle: 90, zoom: 3, scale: 1.5 });
  const reset = fitView({ ...offset, zoom: 1 }, portrait);
  assert.deepEqual(reset, sideways);
  assert.equal(fitView(offset, { ...portrait, width: 2048 }).x, 0);
});

test('单指平移与双指缩放共用中心，缩放上下限（25%–500%）和边界均生效', () => {
  const a = { x: -22, y: 30 };
  const b = { x: 18, y: 30 };
  assert.deepEqual(gesture([a]), { center: a, distance: 0 });
  const pair = gesture([a, b]);
  assert.deepEqual(pair, { center: { x: -2, y: 30 }, distance: 40 });
  const expanded = zoomAt(initialView, 2, pair.center);
  assert.deepEqual(expanded, { x: 2, y: -30, angle: 0, zoom: 2 });
  assert.deepEqual(zoomAt(expanded, 2, a, b), { ...expanded, x: 42 });
  assert.equal(zoomAt(expanded, 50, a).zoom, MAX_ZOOM);
  const reduced = fitView(zoomAt(expanded, -1, a), frame);
  assert.deepEqual(reduced, { x: 0, y: 0, angle: 0, zoom: MIN_ZOOM, scale: MIN_ZOOM });
});

test('离散缩放步进在 100% 以下步进 25%、以上步进 50%，并顺畅吸附回 100%', () => {
  assert.equal(stepZoom(1, 'out'), 0.75);
  assert.equal(stepZoom(0.75, 'out'), 0.5);
  assert.equal(stepZoom(0.5, 'out'), 0.25);
  assert.equal(stepZoom(0.25, 'out'), 0.25);
  assert.equal(stepZoom(0.25, 'in'), 0.5);
  assert.equal(stepZoom(0.75, 'in'), 1);
  assert.equal(stepZoom(1, 'in'), 1.5);
  assert.equal(stepZoom(4.5, 'in'), 5);
  assert.equal(stepZoom(5, 'in'), 5);
  // 连续手势停在非整数步进处时，反向按一次步进顺畅回到 100%。
  assert.equal(stepZoom(1.12, 'out'), 1);
  assert.equal(stepZoom(0.85, 'in'), 1);

  assert.equal(isDefaultView(initialView), true);
  assert.equal(isDefaultView({ ...initialView, zoom: 0.75 }), false);
  assert.equal(isDefaultView({ ...initialView, angle: 90 }), false);
  assert.equal(isDefaultView({ ...initialView, angle: 360 }), true);
});
