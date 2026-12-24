/** Between the drawing and the 3D file: metres, Y up, north towards -Z, maybe moved by whole kilometres. */
import { MM_PER_UNIT, type Point, type Unit } from "@planform/shared";

export type Vec3 = readonly [x: number, y: number, z: number];

export interface Place {
  unit: Unit;
  /** In metres. Added to coordinates in the file, it gives those of the drawing. */
  offset: Point;
}

/** A point of the drawing, `height` above the floor, both in drawing units. */
export function toFile([x, y]: Point, height: number, { unit, offset }: Place): Vec3 {
  const metres = MM_PER_UNIT[unit] / 1000;
  return [x * metres - offset[0], height * metres, offset[1] - y * metres];
}

/** X, Y and height in drawing units. */
export function toDrawing([x, y, z]: Vec3, { unit, offset }: Place): Vec3 {
  const metres = MM_PER_UNIT[unit] / 1000;
  return [(x + offset[0]) / metres, (offset[1] - z) / metres, y / metres];
}
