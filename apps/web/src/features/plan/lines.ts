/** Plane geometry for editing a building model. Left of a direction means 90° counter-clockwise. */
import { type Arc, type Opening, type Point, type Wall, arcOf, lengthAlong, placeOn } from "@planform/shared";
import { distance } from "@/features/drawing/geometry";

/** A straight line, or an arc if it has a bulge. Lengths and places on it are measured along it. */
export interface Ends {
  start: Point;
  end: Point;
  /** See `Wall.bulge`. */
  bulge?: number;
}

export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const scaled = (a: Point, factor: number): Point => [a[0] * factor, a[1] * factor];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
export const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export const lengthOf = lengthAlong;

/** Unit vector from start to end. For an arc, straight from one to the other. */
export function direction({ start, end }: Ends): Point {
  const length = distance(start, end) || 1;
  return [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
}

/** Where a line goes at a place on it. */
export function directionAt(line: Ends, position: number): Point {
  const arc = arcOf(line);
  if (!arc) return direction(line);
  const angle = arc.first + (arc.turn * position) / arc.radius;
  return [-arc.turn * Math.sin(angle), arc.turn * Math.cos(angle)];
}

export const leftOf = ([x, y]: Point): Point => [-y, x];

/** The line straight from start to end. */
export const chordOf = ({ start, end }: Ends): Ends => ({ start, end });

/** The angle from `first`, in the direction of the arc, between half a turn before its middle and half a turn after. */
function angleOn(arc: Arc, point: Point): number {
  const half = arc.sweep / 2;
  const angle = arc.turn * (Math.atan2(point[1] - arc.center[1], point[0] - arc.center[0]) - arc.first) - half;
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI)) + half;
}

/** Distance from the start, along the line, to the point next to `point`. */
export function along(line: Ends, point: Point): number {
  const arc = arcOf(line);
  return arc ? angleOn(arc, point) * arc.radius : dot(subtract(point, line.start), direction(line));
}

/** Distance of `point` from the endless line, or from the whole circle. Positive on the left. */
export function beside(line: Ends, point: Point): number {
  const arc = arcOf(line);
  return arc
    ? arc.turn * (arc.radius - distance(arc.center, point))
    : cross(direction(line), subtract(point, line.start));
}

/** Distance of `point` from the line between its ends. */
export function distanceTo(line: Ends, point: Point): number {
  const position = along(line, point);
  return position >= 0 && position <= lengthOf(line)
    ? Math.abs(beside(line, point))
    : Math.min(distance(line.start, point), distance(line.end, point));
}

export const pointAt = (line: Ends, position: number): Point => placeOn(line, position);

/** About 1.5°: below this, the crossing of two lines says nothing. */
const PARALLEL = 0.025;

/** An arc is parallel to nothing. */
export const isParallel = (a: Ends, b: Ends) =>
  !arcOf(a) && !arcOf(b) && Math.abs(cross(direction(a), direction(b))) < PARALLEL;

/**
 * Where two endless lines cross, or null when they do not or are nearly parallel there. An arc counts as
 * the whole circle. Of several places, the one next to `near`.
 */
export function crossing(a: Ends, b: Ends, near: Point = b.start): Point | null {
  const [first, second] = [arcOf(a), arcOf(b)];
  if (!first && !second) {
    if (isParallel(a, b)) return null;
    const [u, v] = [direction(a), direction(b)];
    return pointAt(a, cross(subtract(b.start, a.start), v) / cross(u, v));
  }
  const points = first && second ? meetings(first, second) : first ? passes(b, first) : passes(a, second!);
  return points.length ? points.reduce((best, point) => (distance(point, near) < distance(best, near) ? point : best)) : null;
}

/** Where a straight line passes through a circle. Nothing where it only touches it. */
function passes(line: Ends, { center, radius }: Arc): Point[] {
  const middle = along(chordOf(line), center);
  const half = Math.sqrt(Math.max(0, radius ** 2 - beside(chordOf(line), center) ** 2));
  return half < PARALLEL * radius ? [] : [pointAt(chordOf(line), middle - half), pointAt(chordOf(line), middle + half)];
}

function meetings(a: Arc, b: Arc): Point[] {
  const apart = distance(a.center, b.center);
  if (!apart) return [];
  const ahead = (apart ** 2 + a.radius ** 2 - b.radius ** 2) / (2 * apart);
  const half = Math.sqrt(Math.max(0, a.radius ** 2 - ahead ** 2));
  // The sine of the angle between the circles is the height of this triangle over its sides.
  if ((half * apart) / (a.radius * b.radius) < PARALLEL) return [];
  const way = scaled(subtract(b.center, a.center), 1 / apart);
  const foot = add(a.center, scaled(way, ahead));
  return [add(foot, scaled(leftOf(way), half)), subtract(foot, scaled(leftOf(way), half))];
}

export type Side = "start" | "end";

/**
 * The line with one end elsewhere. An arc gets longer or shorter if the place is on its circle.
 * Otherwise it keeps its form and grows as a whole.
 */
export function withEnd(line: Ends, side: Side, point: Point): Ends {
  const { start, end, bulge = 0 } = line;
  const moved: Ends = { start, end, bulge, [side]: point };
  const arc = arcOf(line);
  if (!arc || Math.abs(beside(line, point)) > 1e-9 * arc.radius) return moved;
  const position = angleOn(arc, point);
  const sweep = side === "end" ? position : arc.sweep - position;
  const next = Math.tan(sweep / 4);
  return sweep > 0 && next <= 1 ? { ...moved, bulge: arc.turn * next } : moved;
}

/** Flat pieces of a curve turn by at most this, so that it looks round. */
const STEP = Math.PI / 36;

/** Places between two others where the direction of the line changes. None on a straight line. */
function bends(line: Ends, from: number, to: number): number[] {
  const arc = arcOf(line);
  if (!arc) return [];
  const count = Math.ceil(Math.abs(to - from) / (arc.radius * STEP));
  return Array.from({ length: Math.max(0, count - 1) }, (_, index) => from + ((to - from) * (index + 1)) / count);
}

/** The line itself, as points: only its ends if it is straight. */
export const pointsOf = (line: Ends, from = 0, to = lengthOf(line), left = 0): Point[] =>
  [from, ...bends(line, from, to), to].map((position) => placeOn(line, position, left));

/**
 * Corners of the band around a centre line, counter-clockwise: the first half along its right side, the
 * second half back along its left side. Four of them if it is straight.
 */
export function band(line: Ends, thickness: number, from = 0, to = lengthOf(line)): Point[] {
  return [...pointsOf(line, from, to, -thickness / 2), ...pointsOf(line, from, to, thickness / 2).reverse()];
}

export const openingBand = (wall: Wall, opening: Opening, thickness: number) =>
  band(wall, thickness, opening.position - opening.width / 2, opening.position + opening.width / 2);

export const rectangle = ([ax, ay]: Point, [bx, by]: Point): [Point, Point, Point, Point] => {
  const [left, right] = ax < bx ? [ax, bx] : [bx, ax];
  const [bottom, top] = ay < by ? [ay, by] : [by, ay];
  return [
    [left, bottom],
    [right, bottom],
    [right, top],
    [left, top],
  ];
};
