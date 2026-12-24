/** Finds the point that a person most likely means when pointing somewhere in the plan. */
import type { BuildingModel, Point } from "@planform/shared";
import { distance } from "@/features/drawing/geometry";
import { type Ends, along, beside, crossing, direction, directionAt, leftOf, lengthOf, pointAt } from "./lines";

export interface Snap {
  point: Point;
  /** What was found, or null when the point is taken as it is. */
  to: "wall end" | "drawing" | "wall" | "straight" | null;
}

interface Options {
  /** Largest distance to snap over, in drawing units. */
  reach: number;
  /** Where nothing is found, the point is rounded to this, so that lengths come out even. */
  step?: number;
  /** Start of the line that is being drawn: directions along the axes and nearby walls are preferred. */
  from?: Point | null;
  /** Elements that are being moved, which cannot snap to themselves. */
  except?: ReadonlySet<string>;
  /** Nearest corner in the original drawing. */
  corner?: (point: Point, reach: number) => Point | null;
}

const NOTHING: ReadonlySet<string> = new Set();

export function snap(model: BuildingModel, raw: Point, options: Options): Snap {
  const { reach, from, except = NOTHING, corner, step = 0 } = options;
  const walls = model.walls.filter((wall) => !except.has(wall.id));

  let end: Point | null = null;
  for (const wall of walls) {
    for (const point of [wall.start, wall.end]) {
      if (distance(point, raw) <= (end ? distance(end, raw) : reach)) end = point;
    }
  }
  if (end) return { point: end, to: "wall end" };

  const ray = from ? straightRay(model, from, raw, reach) : null;
  if (ray) {
    const point = pointAt(ray, rounded(along(ray, raw), step));
    // Stop where the straight line meets a wall.
    let best: Point | null = null;
    for (const wall of walls) {
      const hit = crossing(ray, wall, point);
      if (!hit || distance(hit, point) > (best ? distance(best, point) : reach)) continue;
      const position = along(wall, hit);
      if (position >= -reach && position <= lengthOf(wall) + reach) best = hit;
    }
    return best ? { point: best, to: "wall" } : { point, to: "straight" };
  }

  const drawn = corner?.(raw, reach);
  if (drawn) return { point: drawn, to: "drawing" };

  let nearest: { point: Point; away: number } | null = null;
  for (const wall of walls) {
    const position = along(wall, raw);
    const away = Math.abs(beside(wall, raw));
    if (position < 0 || position > lengthOf(wall) || away > (nearest?.away ?? reach)) continue;
    nearest = { point: pointAt(wall, position), away };
  }
  if (nearest) return { point: nearest.point, to: "wall" };
  return { point: [rounded(raw[0], step), rounded(raw[1], step)], to: null };
}

export const rounded = (value: number, step: number) => (step ? Math.round(value / step) * step : value);

/** The line from `from` along an axis, or square to a wall that it starts at, if `raw` is close to it. */
function straightRay(model: BuildingModel, from: Point, raw: Point, reach: number): Ends | null {
  if (distance(from, raw) <= reach) return null;
  const directions: Point[] = [
    [1, 0],
    [0, 1],
  ];
  for (const wall of model.walls) {
    const touches =
      Math.abs(beside(wall, from)) <= reach / 100 &&
      along(wall, from) >= -reach / 100 &&
      along(wall, from) <= lengthOf(wall) + reach / 100;
    if (touches) {
      const way = directionAt(wall, along(wall, from));
      directions.push(way, leftOf(way));
    }
  }
  let best: { ray: Ends; away: number } | null = null;
  for (const [x, y] of directions) {
    const ray: Ends = { start: from, end: [from[0] + x, from[1] + y] };
    const away = Math.abs(beside(ray, raw));
    if (away <= (best?.away ?? reach)) best = { ray, away };
  }
  if (!best) return null;
  const { ray } = best;
  if (along(ray, raw) >= 0) return ray;
  const [x, y] = direction(ray);
  return { start: from, end: [from[0] - x, from[1] - y] };
}
