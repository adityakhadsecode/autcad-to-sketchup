/**
 * Exact 2D geometry of IR entities, for display and picking. Same conventions as the processor: arcs run
 * counter-clockwise, a bulge is the tangent of a quarter of the arc angle, positive to the left.
 */
import type { Entity, EntityOf, Extents, Point } from "@planform/shared";

const TAU = 2 * Math.PI;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** An arc in radians. A negative sweep runs clockwise. */
export interface Arc {
  center: Point;
  radius: number;
  start: number;
  sweep: number;
}

export function bulgeArc(from: Point, to: Point, bulge: number): Arc {
  const sweep = 4 * Math.atan(bulge);
  // Offset of the centre from the chord midpoint along the left normal, as a fraction of the chord.
  const offset = (1 - bulge * bulge) / (4 * bulge);
  const center: Point = [
    (from[0] + to[0]) / 2 - (to[1] - from[1]) * offset,
    (from[1] + to[1]) / 2 + (to[0] - from[0]) * offset,
  ];
  return {
    center,
    radius: distance(center, from),
    start: Math.atan2(from[1] - center[1], from[0] - center[0]),
    sweep,
  };
}

/** Counter-clockwise sweep in (0, TAU]. Equal angles mean a full turn. */
function ccwSweep(start: number, end: number): number {
  const sweep = (end - start) % TAU;
  return sweep <= 1e-12 ? sweep + TAU : sweep;
}

export const entityArc = (entity: EntityOf<"arc">): Arc => ({
  center: entity.center,
  radius: entity.radius,
  start: radians(entity.start_angle),
  sweep: ccwSweep(radians(entity.start_angle), radians(entity.end_angle)),
});

export type Segment = { from: Point; to: Point; arc: Arc | null };

export function polylineSegments({ coordinates, bulges, closed, closure }: EntityOf<"polyline">): Segment[] {
  const segments: Segment[] = [];
  // "coincident" outlines already repeat the first vertex, so only flagged ones need a closing segment.
  const count = coordinates.length - (closed && closure === "flag" ? 0 : 1);
  for (let index = 0; index < count; index++) {
    const from = coordinates[index]!;
    const to = coordinates[(index + 1) % coordinates.length]!;
    const bulge = bulges?.[index] ?? 0;
    const curved = bulge !== 0 && (from[0] !== to[0] || from[1] !== to[1]);
    segments.push({ from, to, arc: curved ? bulgeArc(from, to, bulge) : null });
  }
  return segments;
}

export function ellipsePoint({ center, major_axis: [mx, my], ratio }: EntityOf<"ellipse">, t: number): Point {
  const cos = Math.cos(t);
  const sin = Math.sin(t) * ratio;
  return [center[0] + mx * cos - my * sin, center[1] + my * cos + mx * sin];
}

function ellipsePoints(entity: EntityOf<"ellipse">, count: number): Point[] {
  const sweep = ccwSweep(entity.start_param, entity.end_param);
  return Array.from({ length: count + 1 }, (_, index) =>
    ellipsePoint(entity, entity.start_param + (sweep * index) / count),
  );
}

// --- Extents ---------------------------------------------------------------------------------------

export function pointsExtents(points: readonly Point[]): Extents | null {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return minX <= maxX ? { min: [minX, minY], max: [maxX, maxY] } : null;
}

export function mergeExtents(a: Extents | null, b: Extents | null): Extents | null {
  if (!a || !b) return a ?? b;
  return pointsExtents([a.min, a.max, b.min, b.max]);
}

export const arcPoint = ({ center, radius }: Arc, angle: number): Point => [
  center[0] + radius * Math.cos(angle),
  center[1] + radius * Math.sin(angle),
];

const onArc = (arc: Arc, angle: number) => {
  const delta = arc.sweep >= 0 ? angle - arc.start : arc.start - angle;
  return ((delta % TAU) + TAU) % TAU <= Math.abs(arc.sweep) + 1e-12;
};

/** End points plus every axis extreme the arc passes through. */
const arcExtremes = (arc: Arc): Point[] => [
  arcPoint(arc, arc.start),
  arcPoint(arc, arc.start + arc.sweep),
  ...[0, 1, 2, 3]
    .map((quarter) => (quarter * Math.PI) / 2)
    .filter((angle) => onArc(arc, angle))
    .map((angle) => arcPoint(arc, angle)),
];

/** Breaks lines at spaces so that none is wider than the text's own limit. */
export function textLines({ text, wrap_width: limit }: EntityOf<"text">, measure: (line: string) => number): string[] {
  const lines = text.split("\n");
  if (!limit) return lines;
  return lines.flatMap((line) => {
    const wrapped: string[] = [];
    let current = "";
    for (const word of line.split(" ")) {
      const longer = current ? `${current} ${word}` : word;
      if (current && measure(longer) > limit) {
        wrapped.push(current);
        current = word;
      } else {
        current = longer;
      }
    }
    return [...wrapped, current];
  });
}

/** Average width of a letter relative to the text height. */
const LETTER_WIDTH = 0.6;

/** Corners of a text's box. The width is an estimate, good enough for picking and culling. */
export function textBox(entity: EntityOf<"text">): [Point, Point, Point, Point] {
  const measure = (line: string) => line.length * entity.height * LETTER_WIDTH;
  const lines = textLines(entity, measure);
  const width = Math.max(...lines.map(measure));
  const height = entity.height * (1 + (lines.length - 1) * LINE_SPACING);
  const left = { left: 0, center: -width / 2, right: -width }[entity.halign];
  const bottom = { baseline: 0, bottom: 0, middle: -height / 2, top: -height }[entity.valign];
  const angle = radians(entity.rotation);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const corner = (x: number, y: number): Point => [
    entity.position[0] + x * cos - y * sin,
    entity.position[1] + x * sin + y * cos,
  ];
  return [
    corner(left, bottom),
    corner(left + width, bottom),
    corner(left + width, bottom + height),
    corner(left, bottom + height),
  ];
}

/** Distance between text baselines as a multiple of the text height (AutoCAD's default is 5/3). */
export const LINE_SPACING = 5 / 3;

export function entityExtents(entity: Entity): Extents | null {
  switch (entity.type) {
    case "line":
      return pointsExtents([entity.start, entity.end]);
    case "polyline":
      if (!entity.bulges) return pointsExtents(entity.coordinates);
      return pointsExtents(
        polylineSegments(entity).flatMap(({ from, to, arc }) => (arc ? arcExtremes(arc) : [from, to])),
      );
    case "arc":
      return pointsExtents(arcExtremes(entityArc(entity)));
    case "circle": {
      const { center, radius } = entity;
      return {
        min: [center[0] - radius, center[1] - radius],
        max: [center[0] + radius, center[1] + radius],
      };
    }
    case "ellipse":
      return pointsExtents(ellipsePoints(entity, 72));
    case "spline":
    case "solid":
      return pointsExtents(entity.coordinates);
    case "hatch":
      return pointsExtents(entity.loops.flat());
    case "text":
      return pointsExtents(textBox(entity));
    case "point":
      return pointsExtents([entity.position]);
    case "insert":
      return entity.extents;
    case "dimension":
      return pointsExtents(entity.points);
  }
}

// --- Measurements ----------------------------------------------------------------------------------

/** Length along the curve, or null for entities without one. */
export function entityLength(entity: Entity): number | null {
  switch (entity.type) {
    case "line":
      return distance(entity.start, entity.end);
    case "polyline":
      return polylineSegments(entity).reduce(
        (sum, { from, to, arc }) => sum + (arc ? arc.radius * Math.abs(arc.sweep) : distance(from, to)),
        0,
      );
    case "arc": {
      const { radius, sweep } = entityArc(entity);
      return radius * sweep;
    }
    case "circle":
      return TAU * entity.radius;
    case "ellipse":
      return chain(ellipsePoints(entity, 2000));
    case "spline":
      return chain(entity.coordinates);
    default:
      return null;
  }
}

const chain = (points: readonly Point[]) =>
  points.reduce((sum, point, index) => (index ? sum + distance(points[index - 1]!, point) : 0), 0);

/**
 * Shoelace area, positive when counter-clockwise. Relative to the first point, so that large coordinates do
 * not lose digits.
 */
export function ringArea(points: readonly Point[]): number {
  const [ox, oy] = points[0]!;
  let twice = 0;
  for (let index = 1; index < points.length - 1; index++) {
    const [ax, ay] = points[index]!;
    const [bx, by] = points[index + 1]!;
    twice += (ax - ox) * (by - oy) - (bx - ox) * (ay - oy);
  }
  return twice / 2;
}

/**
 * Enclosed area of a closed outline, or null. For an outline that crosses itself this number has no useful
 * meaning; the drawing's issues list reports those.
 */
export function entityArea(entity: Entity): number | null {
  switch (entity.type) {
    case "circle":
      return Math.PI * entity.radius ** 2;
    case "polyline": {
      if (!entity.closed) return null;
      const straight = ringArea(entity.coordinates);
      const curved = polylineSegments(entity).reduce(
        (sum, { arc }) => (arc ? sum + (arc.radius ** 2 / 2) * (arc.sweep - Math.sin(arc.sweep)) : sum),
        0,
      );
      return Math.abs(straight + curved);
    }
    case "spline":
      return entity.closed ? Math.abs(ringArea(entity.coordinates)) : null;
    default:
      return null;
  }
}

// --- Picking ---------------------------------------------------------------------------------------

export function distanceToSegment([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? ((x - ax) * dx + (y - ay) * dy) / lengthSquared : 0;
  const clamped = Math.min(1, Math.max(0, t));
  return Math.hypot(x - ax - clamped * dx, y - ay - clamped * dy);
}

function distanceToArc(point: Point, arc: Arc): number {
  const angle = Math.atan2(point[1] - arc.center[1], point[0] - arc.center[0]);
  if (onArc(arc, angle)) return Math.abs(distance(point, arc.center) - arc.radius);
  return Math.min(
    distance(point, arcPoint(arc, arc.start)),
    distance(point, arcPoint(arc, arc.start + arc.sweep)),
  );
}

const distanceToChain = (point: Point, points: readonly Point[], closed: boolean) => {
  let nearest = Infinity;
  for (let index = closed ? 0 : 1; index < points.length; index++) {
    nearest = Math.min(nearest, distanceToSegment(point, points.at(index - 1)!, points[index]!));
  }
  return nearest;
};

/** Even-odd rule over all loops, so holes are not inside. */
export function insideLoops([x, y]: Point, loops: readonly (readonly Point[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    for (let index = 0; index < loop.length; index++) {
      const [ax, ay] = loop.at(index - 1)!;
      const [bx, by] = loop[index]!;
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

/** Distance from a point to what is drawn. Filled areas and text count as solid. */
export function distanceTo(entity: Entity, point: Point): number {
  switch (entity.type) {
    case "line":
      return distanceToSegment(point, entity.start, entity.end);
    case "polyline": {
      let nearest = Infinity;
      for (const { from, to, arc } of polylineSegments(entity)) {
        nearest = Math.min(
          nearest,
          arc ? distanceToArc(point, arc) : distanceToSegment(point, from, to),
        );
      }
      return Math.max(0, nearest - (entity.width ?? 0) / 2);
    }
    case "arc":
      return distanceToArc(point, entityArc(entity));
    case "circle":
      return Math.abs(distance(point, entity.center) - entity.radius);
    case "ellipse":
      return distanceToChain(point, ellipsePoints(entity, 180), false);
    case "spline":
      return distanceToChain(point, entity.coordinates, false);
    case "solid":
      return areaDistance(point, [entity.coordinates]);
    case "hatch":
      return areaDistance(point, entity.loops);
    case "text":
      return areaDistance(point, [textBox(entity)]);
    case "point":
      return distance(point, entity.position);
    case "insert":
    case "dimension":
      // Drawn through the entities expanded from them.
      return Infinity;
  }
}

const areaDistance = (point: Point, loops: readonly (readonly Point[])[]) =>
  insideLoops(point, loops)
    ? 0
    : loops.reduce((nearest, loop) => Math.min(nearest, distanceToChain(point, loop, true)), Infinity);
