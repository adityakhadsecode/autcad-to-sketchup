/** Camera of the 2D view: pure functions between drawing coordinates (y up) and screen pixels (y down). */
import type { Extents, Point } from "@planform/shared";

export interface Viewport {
  /** Drawing point at the centre of the screen. */
  center: Point;
  /** Pixels per drawing unit. */
  scale: number;
  width: number;
  height: number;
}

export const toScreen = (view: Viewport, [x, y]: Point): Point => [
  view.width / 2 + (x - view.center[0]) * view.scale,
  view.height / 2 - (y - view.center[1]) * view.scale,
];

export const toDrawing = (view: Viewport, [x, y]: Point): Point => [
  view.center[0] + (x - view.width / 2) / view.scale,
  view.center[1] - (y - view.height / 2) / view.scale,
];

export const panBy = (view: Viewport, dx: number, dy: number): Viewport => ({
  ...view,
  center: [view.center[0] - dx / view.scale, view.center[1] + dy / view.scale],
});

/** Zooms so that the drawing point under `anchor` (in pixels) stays where it is. */
export function zoomAt(
  view: Viewport,
  factor: number,
  anchor: Point,
  limits: { min: number; max: number },
): Viewport {
  const scale = Math.min(limits.max, Math.max(limits.min, view.scale * factor));
  const [x, y] = toDrawing(view, anchor);
  return {
    ...view,
    scale,
    center: [
      x - (anchor[0] - view.width / 2) / scale,
      y + (anchor[1] - view.height / 2) / scale,
    ],
  };
}

/** Shows all of `extents` with a margin in pixels. A single point is shown at `pointScale`. */
export function fit(view: Viewport, extents: Extents, margin: number, pointScale = 1): Viewport {
  const width = extents.max[0] - extents.min[0];
  const height = extents.max[1] - extents.min[1];
  const available = (size: number) => Math.max(size - 2 * margin, size * 0.2, 1);
  const scale = Math.min(available(view.width) / width, available(view.height) / height);
  return {
    ...view,
    center: [(extents.min[0] + extents.max[0]) / 2, (extents.min[1] + extents.max[1]) / 2],
    scale: Number.isFinite(scale) ? scale : pointScale,
  };
}

/** Largest "round" length (1, 2 or 5 times a power of ten) that fits in `maxPixels`. */
export function scaleBar(scale: number, maxPixels: number): { length: number; pixels: number } {
  const longest = maxPixels / scale;
  const power = 10 ** Math.floor(Math.log10(longest));
  const step = [5, 2, 1].find((candidate) => candidate * power <= longest) ?? 1;
  return { length: step * power, pixels: step * power * scale };
}
