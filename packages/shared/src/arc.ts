/**
 * The circle that a curved wall follows. The processor has the same formulas in `app/geometry/axis.py`.
 * Left of a direction means 90° counter-clockwise.
 */
import type { Point } from "./schemas/ir";

export interface Curved {
  start: Point;
  end: Point;
  /** See `Wall.bulge`. Nothing means straight. */
  bulge?: number;
}

export interface Arc {
  center: Point;
  radius: number;
  /** 1 when the line runs counter-clockwise, -1 when it runs clockwise. */
  turn: 1 | -1;
  /** Direction from the centre to the start, in radians. */
  first: number;
  /** How far the line goes around the centre, in radians. */
  sweep: number;
}

/** Null for a straight line. */
export function arcOf({ start, end, bulge = 0 }: Curved): Arc | null {
  const [dx, dy] = [end[0] - start[0], end[1] - start[1]];
  const chord = Math.hypot(dx, dy);
  if (!chord || Math.abs(bulge) < 1e-6) return null;
  // From the middle of the chord to the centre, along the left normal of the chord.
  const offset = (1 - bulge * bulge) / (4 * bulge);
  const center: Point = [(start[0] + end[0]) / 2 - dy * offset, (start[1] + end[1]) / 2 + dx * offset];
  return {
    center,
    radius: (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge)),
    turn: bulge > 0 ? 1 : -1,
    first: Math.atan2(start[1] - center[1], start[0] - center[0]),
    sweep: 4 * Math.atan(Math.abs(bulge)),
  };
}

/** The length of a wall, measured along its centre line. */
export function lengthAlong(line: Curved): number {
  const arc = arcOf(line);
  return arc ? arc.radius * arc.sweep : Math.hypot(line.end[0] - line.start[0], line.end[1] - line.start[1]);
}

/** A place on a line, and to its left. Also beyond its ends, where an arc goes on around its centre. */
export function placeOn(line: Curved, along: number, left = 0): Point {
  const arc = arcOf(line);
  if (arc) {
    const angle = arc.first + (arc.turn * along) / arc.radius;
    // Nothing is beyond the centre.
    const away = Math.max(arc.radius - arc.turn * left, arc.radius / 1000);
    return [arc.center[0] + away * Math.cos(angle), arc.center[1] + away * Math.sin(angle)];
  }
  const [dx, dy] = [line.end[0] - line.start[0], line.end[1] - line.start[1]];
  const length = Math.hypot(dx, dy) || 1;
  const [x, y] = [dx / length, dy / length];
  return [line.start[0] + x * along - y * left, line.start[1] + y * along + x * left];
}
