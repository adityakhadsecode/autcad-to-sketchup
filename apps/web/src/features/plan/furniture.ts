/** Furniture in the plan: its size as seen from its front, and turning and resizing it. In drawing units. */
import { type BuildingModel, type Furniture, type FurnitureKind, MM_PER_UNIT, type Point } from "@planform/shared";
import { type Ends, add, direction, dot, leftOf, lengthOf, scaled, subtract } from "./lines";
import { angleBetween, angleOf, edgesAt } from "./roof";
import type { Edge } from "./stairs";

type Shape = Furniture["shape"];

/** The 3D form of the others is the same from all sides. */
const WITH_FRONT: ReadonlySet<FurnitureKind> = new Set(["bed", "sofa", "chair", "toilet"]);
export const hasFront = (kind: FurnitureKind) => WITH_FRONT.has(kind);

/** The smallest box around a piece whose sides are parallel to its front. */
interface Frame {
  center: Point;
  /** From the back to the front, and to the left of that. */
  ahead: Point;
  aside: Point;
  depth: number;
  width: number;
}

const longestEdge = (points: readonly Point[]): Ends =>
  points
    .map((start, index) => ({ start, end: points[(index + 1) % points.length]! }))
    .reduce((longest, edge) => (lengthOf(edge) > lengthOf(longest) ? edge : longest));

function frameOf({ shape, front }: Pick<Furniture, "shape" | "front">): Frame {
  const angle = ((front ?? 0) * Math.PI) / 180;
  const facing: Point = [Math.cos(angle), Math.sin(angle)];
  if (shape.type === "circle") {
    const size = 2 * shape.radius;
    return { center: shape.center, ahead: facing, aside: leftOf(facing), depth: size, width: size };
  }
  const { points } = shape;
  const aside = front === null ? direction(longestEdge(points)) : leftOf(facing);
  const ahead = scaled(leftOf(aside), -1);
  // Seen from one of the corners, because coordinates in a drawing can be very large.
  const from = points[0]!;
  const [along, across] = [ahead, aside].map((axis) => {
    const places = points.map((point) => dot(subtract(point, from), axis));
    const [low, high] = [Math.min(...places), Math.max(...places)];
    return { middle: (low + high) / 2, size: high - low };
  });
  return {
    center: add(from, add(scaled(ahead, along!.middle), scaled(aside, across!.middle))),
    ahead,
    aside,
    depth: along!.size,
    width: across!.size,
  };
}

const areaOf = (shape: Shape): number => {
  if (shape.type === "circle") return Math.PI * shape.radius ** 2;
  const [from, ...rest] = shape.points.map((point) => subtract(point, shape.points[0]!));
  let double = 0;
  let last = from!;
  for (const point of rest) {
    double += last[0] * point[1] - last[1] * point[0];
    last = point;
  }
  return Math.abs(double) / 2;
};

export interface FurnitureSize {
  /** From side to side as seen from the front. Without a front: along its longest edge. */
  width: number;
  depth: number;
}

export function sizeOf(piece: Furniture): FurnitureSize {
  const { width, depth } = frameOf(piece);
  return { width, depth };
}

/** Stretching a counter around a corner would change how deep it is. */
export const canResize = ({ shape, front }: Furniture): boolean => {
  if (shape.type === "circle") return true;
  const { width, depth } = frameOf({ shape, front });
  return areaOf(shape) > 0.75 * width * depth;
};

/** Another size in the same place. Pieces with a known front keep their back where it is. */
export function resized(piece: Furniture, change: Partial<FurnitureSize>): Pick<Furniture, "shape"> | null {
  const { shape, front } = piece;
  const { center, ahead, aside, depth, width } = frameOf(piece);
  const next = { depth, width, ...change };
  if (!(next.depth > 0 && next.width > 0)) return null;
  if (shape.type === "circle") {
    const size = change.width ?? change.depth ?? width;
    return { shape: { ...shape, radius: size / 2 } };
  }
  const middle = front === null ? center : add(center, scaled(ahead, (next.depth - depth) / 2));
  const place = (point: Point): Point => {
    const from = subtract(point, center);
    const along = scaled(ahead, (dot(from, ahead) * next.depth) / depth);
    return add(middle, add(along, scaled(aside, (dot(from, aside) * next.width) / width)));
  };
  return { shape: { ...shape, points: shape.points.map(place) } };
}

/** Turned by 90° around its middle, counter-clockwise. */
export function turned(piece: Furniture): Pick<Furniture, "shape" | "front"> {
  const { shape, front } = piece;
  const { center } = frameOf(piece);
  return {
    front: front === null ? null : (front + 90) % 360,
    shape:
      shape.type === "circle"
        ? shape
        : { ...shape, points: shape.points.map((point) => add(center, leftOf(subtract(point, center)))) },
  };
}

export const shiftedShape = (shape: Shape, by: Point): Shape =>
  shape.type === "circle"
    ? { ...shape, center: add(shape.center, by) }
    : { ...shape, points: shape.points.map((point) => add(point, by)) };

// --- Front -----------------------------------------------------------------------------------------

/** The four sides that can be its front, as seen in the plan. */
export function frontsOf({ shape, front }: Furniture): { edge: Edge; direction: number }[] {
  const angle = front ?? (shape.type === "circle" ? 0 : angleOf(direction(longestEdge(shape.points))));
  const turn = angle % 90;
  return edgesAt(turn > 45 ? turn - 90 : turn);
}

export const frontEdge = (piece: Furniture): Edge | null =>
  piece.front === null
    ? null
    : (frontsOf(piece).find(({ direction: side }) => angleBetween(side, piece.front!) < 0.5)?.edge ?? null);

/** The middle of the front, and the way it faces. */
export function frontMark(piece: Furniture): { at: Point; ahead: Point; size: number } | null {
  if (piece.front === null || !hasFront(piece.kind)) return null;
  const { center, ahead, depth, width } = frameOf(piece);
  return { at: add(center, scaled(ahead, depth / 2)), ahead, size: Math.min(depth, width) };
}

// --- All pieces ------------------------------------------------------------------------------------

/** Pieces of the same kind and size: often one block that was placed several times. */
export function alike({ furniture, unit }: BuildingModel, piece: Furniture): Furniture[] {
  const near = 1 / MM_PER_UNIT[unit];
  const sides = (item: Furniture) => {
    const { width, depth } = sizeOf(item);
    return [Math.min(width, depth), Math.max(width, depth)] as const;
  };
  const [short, long] = sides(piece);
  return furniture.filter((item) => {
    if (item.kind !== piece.kind || item.shape.type !== piece.shape.type) return false;
    const [a, b] = sides(item);
    return Math.abs(a - short) <= near && Math.abs(b - long) <= near;
  });
}

const sorted = new WeakMap<BuildingModel["furniture"], readonly Furniture[]>();

/** Small pieces first, because they can stand under or in large ones. */
export function bySize({ furniture }: BuildingModel): readonly Furniture[] {
  let result = sorted.get(furniture);
  if (!result) {
    result = furniture
      .map((piece) => ({ piece, area: areaOf(piece.shape) }))
      .sort((a, b) => a.area - b.area)
      .map(({ piece }) => piece);
    sorted.set(furniture, result);
  }
  return result;
}
