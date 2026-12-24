/** Where the camera stands to see a box. Plain vector arithmetic, Y up. */
import type { Vec3 } from "./place";

export interface Box {
  min: Vec3;
  max: Vec3;
}

export interface Pose {
  position: Vec3;
  /** What the camera looks at and turns around. */
  target: Vec3;
}

/** From the building to the camera. South of the drawing is +Z. */
export const DIRECTIONS = {
  overview: [-0.5, 0.95, 0.85],
  top: [0, 1, 0],
  front: [0, 0, 1],
  right: [1, 0, 0],
  back: [0, 0, -1],
  left: [-1, 0, 0],
} as const satisfies Record<string, Vec3>;
export type ViewName = keyof typeof DIRECTIONS;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const along = (from: Vec3, direction: Vec3, by: number): Vec3 => [
  from[0] + direction[0] * by,
  from[1] + direction[1] * by,
  from[2] + direction[2] * by,
];

export function unitOf(vector: Vec3): Vec3 {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

export const middleOf = ({ min, max }: Box): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

/** Half of the longest diagonal. */
export const radiusOf = ({ min, max }: Box) =>
  Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;

/** Right and up of the picture for a camera in this direction. From straight above, north is up. */
export function picture(direction: Vec3): { right: Vec3; up: Vec3 } {
  const flat = Math.hypot(direction[0], direction[2]);
  const right: Vec3 = flat > 1e-6 ? [direction[2] / flat, 0, -direction[0] / flat] : [1, 0, 0];
  return { right, up: cross(direction, right) };
}

/**
 * The nearest place from which the whole box is in the picture.
 *
 * @param fov Vertical angle of view in radians.
 * @param aspect Width of the picture divided by its height.
 * @param margin Room around the box: 1.1 leaves a tenth.
 */
export function frame(box: Box, towards: Vec3, fov: number, aspect: number, margin = 1.1): Pose {
  const direction = unitOf(towards);
  const { right, up } = picture(direction);
  const vertical = Math.tan(fov / 2) / margin;
  const horizontal = vertical * aspect;
  const middle = middleOf(box);
  // How far out the camera has to be for each edge of the picture to pass outside of every corner. What is
  // near looks larger, so the middle of the box is not the middle of the picture.
  const reach = { right: 0, left: 0, top: 0, bottom: 0 };
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const corner: Vec3 = [x - middle[0], y - middle[1], z - middle[2]];
        const [across, height, nearer] = [dot(corner, right), dot(corner, up), dot(corner, direction)];
        reach.right = Math.max(reach.right, across + nearer * horizontal);
        reach.left = Math.max(reach.left, -across + nearer * horizontal);
        reach.top = Math.max(reach.top, height + nearer * vertical);
        reach.bottom = Math.max(reach.bottom, -height + nearer * vertical);
      }
    }
  }
  const distance = Math.max(
    (reach.right + reach.left) / (2 * horizontal),
    (reach.top + reach.bottom) / (2 * vertical),
  );
  const sideways = along(middle, right, (reach.right - reach.left) / 2);
  const target = along(sideways, up, (reach.top - reach.bottom) / 2);
  return { target, position: along(target, direction, distance) };
}

/**
 * Distances between which things are drawn. The nearest one is as far away as possible, because close to
 * the camera most of the depth precision is used up.
 */
export function clipping(box: Box, { position, target }: Pose): { near: number; far: number } {
  // Along the line of sight, which does not have to go through the middle of the box.
  const forward = unitOf(along(target, position, -1));
  const depth = dot(along(middleOf(box), position, -1), forward);
  const radius = Math.max(radiusOf(box), 1e-3);
  const near = Math.max((depth - radius) * 0.9, radius / 1000);
  return { near, far: Math.max((depth + radius) * 1.1, near * 2) };
}
