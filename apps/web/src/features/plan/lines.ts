/** Plane geometry for editing a building model. Left of a direction means 90° counter-clockwise. */
import type { Opening, Point, Wall } from "@planform/shared";
import { distance } from "@/features/drawing/geometry";

export interface Ends {
  start: Point;
  end: Point;
}

export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const scaled = (a: Point, factor: number): Point => [a[0] * factor, a[1] * factor];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
export const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export const lengthOf = ({ start, end }: Ends) => distance(start, end);

/** Unit vector from start to end. */
export function direction({ start, end }: Ends): Point {
  const length = distance(start, end) || 1;
  return [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
}

export const leftOf = ([x, y]: Point): Point => [-y, x];

/** Distance from the start, along the line, to the point next to `point`. */
export const along = (line: Ends, point: Point) => dot(subtract(point, line.start), direction(line));

/** Distance of `point` from the endless line. Positive on the left. */
export const beside = (line: Ends, point: Point) => cross(direction(line), subtract(point, line.start));

export const pointAt = (line: Ends, position: number): Point =>
  add(line.start, scaled(direction(line), position));

/** About 1.5°: below this, the crossing of two lines says nothing. */
const PARALLEL = 0.025;

export const isParallel = (a: Ends, b: Ends) => Math.abs(cross(direction(a), direction(b))) < PARALLEL;

/** Where two endless lines cross, or null when they are nearly parallel. */
export function crossing(a: Ends, b: Ends): Point | null {
  if (isParallel(a, b)) return null;
  const [u, v] = [direction(a), direction(b)];
  return pointAt(a, cross(subtract(b.start, a.start), v) / cross(u, v));
}

/** Corners of the band around a centre line, counter-clockwise. */
export function band(line: Ends, thickness: number, from = 0, to = lengthOf(line)): [Point, Point, Point, Point] {
  const side = scaled(leftOf(direction(line)), thickness / 2);
  const [a, b] = [pointAt(line, from), pointAt(line, to)];
  return [subtract(a, side), subtract(b, side), add(b, side), add(a, side)];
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
