/**
 * The geometry of stairs in the plan: common forms laid out in the place a stair takes up, and the line
 * that one walks. Lengths are in drawing units.
 */
import { type BuildingModel, type Flight, MM_PER_UNIT, type Point, type Stair } from "@planform/shared";
import { distance } from "@/features/drawing/geometry";
import {
  add,
  along,
  beside,
  crossing,
  direction,
  dot,
  isParallel,
  leftOf,
  lengthOf,
  pointAt,
  scaled,
  subtract,
} from "./lines";

/** `corner`: L, `turn`: U. Other stairs come from the drawing and can only be replaced by one of these. */
export const STAIR_FORMS = ["straight", "corner", "turn"] as const;
export type StairForm = (typeof STAIR_FORMS)[number];

type Shape = Pick<Stair, "outline" | "flights" | "landings">;

/** A rectangle at any angle. The first flight goes along `u`, and the next one is on the side of `v`. */
interface Frame {
  origin: Point;
  u: Point;
  v: Point;
  length: number;
  breadth: number;
}

interface Layout {
  form: StairForm;
  frame: Frame;
  /** Of each flight. */
  width: number;
  /** Depth of the landing of a stair that turns around. */
  landing: number;
  /** How far the lower ends of the two flights are away from the edge, for a stair that turns around. */
  offsets: [number, number];
}

const flight = (start: Point, end: Point, width: number): Flight => ({ start, end, width, risers: null });

// --- Reading ---------------------------------------------------------------------------------------

export function formOf({ flights }: Stair): StairForm | null {
  const [first, second, ...rest] = flights;
  if (!first || rest.length) return null;
  if (!second) return "straight";
  if (!isParallel(first, second)) return Math.abs(dot(direction(first), direction(second))) < 0.02 ? "corner" : null;
  return dot(direction(first), direction(second)) < 0 ? "turn" : null;
}

function frameOf(stair: Stair): Frame {
  const { outline, flights, landings } = stair;
  const [first, second] = flights;
  // Without flights, the longest edge gives the direction.
  const line =
    first ??
    outline
      .map((start, index) => ({ start, end: outline[(index + 1) % outline.length]! }))
      .reduce((longest, edge) => (lengthOf(edge) > lengthOf(longest) ? edge : longest));
  const u = direction(line);
  const left = leftOf(u);
  const v = second && beside(line, second.end) < 0 ? scaled(left, -1) : left;
  const corners = flights.length
    ? [...flights.flatMap((item) => sides(item)), ...landings.flat()]
    : outline;
  const [us, vs] = [u, v].map((axis) => corners.map((point) => dot(subtract(point, line.start), axis)));
  const [low, near] = [Math.min(...us!), Math.min(...vs!)];
  return {
    origin: add(line.start, add(scaled(u, low), scaled(v, near))),
    u,
    v,
    length: Math.max(...us!) - low,
    breadth: Math.max(...vs!) - near,
  };
}

const sides = (item: Flight): Point[] => {
  const side = scaled(leftOf(direction(item)), item.width / 2);
  return [item.start, item.end].flatMap((point) => [add(point, side), subtract(point, side)]);
};

function layoutOf(stair: Stair): Layout | null {
  const form = formOf(stair);
  const [first, second] = stair.flights;
  if (!form || !first) return null;
  const frame = frameOf(stair);
  const place = (point: Point) => dot(subtract(point, frame.origin), frame.u);
  return {
    form,
    frame,
    width: first.width,
    landing: form === "turn" ? frame.length - place(first.end) : first.width,
    offsets: form === "turn" && second ? [place(first.start), place(second.end)] : [0, 0],
  };
}

// --- Laying out ------------------------------------------------------------------------------------

/** Null when it does not fit: each flight needs a length, and flights must not overlap. */
function layOut({ form, frame, width, landing, offsets }: Layout): Shape | null {
  const { origin, u, v, length, breadth } = frame;
  const at = (x: number, y: number): Point => add(origin, add(scaled(u, x), scaled(v, y)));
  const near = Math.max(length, breadth) * 1e-6;
  if (width <= near) return null;
  if (form === "straight") {
    return {
      outline: [at(0, 0), at(length, 0), at(length, width), at(0, width)],
      flights: [flight(at(0, width / 2), at(length, width / 2), width)],
      landings: [],
    };
  }
  if (form === "corner") {
    const edge = length - width;
    if (edge <= near || breadth - width <= near) return null;
    return {
      outline: [at(0, 0), at(length, 0), at(length, breadth), at(edge, breadth), at(edge, width), at(0, width)],
      flights: [
        flight(at(0, width / 2), at(edge, width / 2), width),
        flight(at(edge + width / 2, width), at(edge + width / 2, breadth), width),
      ],
      landings: [[at(edge, 0), at(length, 0), at(length, width), at(edge, width)]],
    };
  }
  const edge = length - landing;
  const [first, second] = offsets;
  if (landing <= near || edge - Math.max(first, second) <= near || 2 * width > breadth + near) return null;
  const middle = breadth / 2;
  return {
    outline:
      Math.abs(first - second) <= near
        ? [at(first, 0), at(length, 0), at(length, breadth), at(first, breadth)]
        : [at(first, 0), at(length, 0), at(length, breadth), at(second, breadth), at(second, middle), at(first, middle)],
    flights: [
      flight(at(first, width / 2), at(edge, width / 2), width),
      flight(at(edge, breadth - width / 2), at(second, breadth - width / 2), width),
    ],
    landings: [[at(edge, 0), at(length, 0), at(length, breadth), at(edge, breadth)]],
  };
}

/** Flights as wide as the place allows. For a corner, that is a guess: a third of the shorter side. */
function fitted(form: StairForm, frame: Frame): Layout {
  const { length, breadth } = frame;
  const width = form === "straight" ? breadth : form === "turn" ? breadth / 2 : Math.min(length, breadth) / 3;
  return { form, frame, width, landing: Math.min(width, length / 2), offsets: [0, 0] };
}

const withSteps = (shape: Shape, counts: readonly (number | null)[]): Shape => ({
  ...shape,
  flights: shape.flights.map((item, index) => ({ ...item, risers: counts[index] ?? null })),
});

const countsOf = ({ flights }: Stair) => flights.map(({ risers }) => risers);

/** One flight along the longer side. Its steps and direction are still to be set. */
export function straightIn(outline: readonly Point[]): Shape | null {
  const [a, b, , d] = outline;
  if (!a || !b || !d) return null;
  const [length, breadth] = [distance(a, b), distance(a, d)];
  const [first, second] = [direction({ start: a, end: b }), direction({ start: a, end: d })];
  const frame =
    length >= breadth
      ? { origin: a, u: first, v: second, length, breadth }
      : { origin: a, u: second, v: first, length: breadth, breadth: length };
  return layOut(fitted("straight", frame));
}

/** Another form in the same place. The steps have to be counted again. */
export const withForm = (stair: Stair, form: StairForm): Shape | null => layOut(fitted(form, frameOf(stair)));

/** Turned by 90° in the same place, with the same number of steps. */
export function turned(stair: Stair): Shape | null {
  const layout = layoutOf(stair);
  if (!layout) return null;
  const { origin, u, v, length, breadth } = layout.frame;
  // The far end of the first side becomes the near end of the next one.
  const frame = { origin: add(origin, scaled(u, length)), u: v, v: scaled(u, -1), length: breadth, breadth: length };
  const fit = fitted(layout.form, frame);
  const kept = layOut({ ...fit, width: layout.width, landing: layout.landing });
  const shape = (layout.form !== "straight" && kept) || layOut(fit);
  return shape && withSteps(shape, countsOf(stair));
}

export interface StairSize {
  length: number;
  width: number;
  landing: number;
}

/** What can be set for the form of a stair, and the most that fits in its place. Null for other forms. */
export function sizesOf(stair: Stair): { form: StairForm; size: StairSize; most: StairSize } | null {
  const layout = layoutOf(stair);
  if (!layout) return null;
  const { form, frame, width, landing, offsets } = layout;
  const { length, breadth } = frame;
  return {
    form,
    size: { length, width, landing },
    most: {
      length: Infinity,
      width: form === "straight" ? Infinity : form === "turn" ? breadth / 2 : Math.min(length, breadth),
      landing: length - Math.max(...offsets),
    },
  };
}

/** Null when it does not fit. The steps stay as they are. */
export function resized(stair: Stair, change: Partial<StairSize>): Shape | null {
  const layout = layoutOf(stair);
  if (!layout) return null;
  const { length = layout.frame.length, width = layout.width, landing = layout.landing } = change;
  const { frame } = layout;
  const straight = layout.form === "straight";
  // A straight stair keeps its middle line when it gets wider.
  const origin = straight ? add(frame.origin, scaled(frame.v, (frame.breadth - width) / 2)) : frame.origin;
  const shape = layOut({ ...layout, frame: { ...frame, origin, length }, width, landing });
  return shape && withSteps(shape, countsOf(stair));
}

export const shifted = ({ outline, flights, landings }: Stair, by: Point): Shape => {
  const move = (point: Point) => add(point, by);
  return {
    outline: outline.map(move),
    flights: flights.map((item) => ({ ...item, start: move(item.start), end: move(item.end) })),
    landings: landings.map((landing) => landing.map(move)),
  };
};

// --- Walking ---------------------------------------------------------------------------------------

/** The line that one walks in the order of the flights: along their middle and over the landings. */
export function walkingLine({ flights, landings }: Pick<Stair, "flights" | "landings">): Point[] {
  const points: Point[] = [];
  for (const [index, current] of flights.entries()) {
    points.push(current.start, current.end);
    const next = flights[index + 1];
    const landing = landings[index];
    if (!next || !landing) continue;
    const corner = crossing(current, next);
    if (corner) points.push(corner);
    else if (dot(direction(current), direction(next)) < 0) {
      const places = landing.map((point) => along(current, point));
      const turn = (Math.min(...places) + Math.max(...places)) / 2;
      points.push(pointAt(current, turn), pointAt(next, along(next, pointAt(current, turn))));
    }
  }
  return points;
}

/** The step lines of a flight, or none when their number is not known. */
export function stepLines(item: Flight): [Point, Point][] {
  if (!item.risers) return [];
  const side = scaled(leftOf(direction(item)), item.width / 2);
  const length = lengthOf(item);
  return Array.from({ length: item.risers }, (_, step) => {
    const point = pointAt(item, (length * step) / (item.risers! - 1));
    return [subtract(point, side), add(point, side)];
  });
}

export type Edge = "left" | "right" | "top" | "bottom";

/** On which side of the plan the first and the last flight meet a floor. */
export function endsOf({ flights }: Stair): [first: Edge, last: Edge] | null {
  const [first, last] = [flights[0], flights.at(-1)];
  if (!first || !last) return null;
  let way = subtract(last.end, first.start);
  if (flights.length > 1 && isParallel(first, last) && dot(direction(first), direction(last)) < 0) {
    // Both ends are next to each other, even if one flight is longer.
    way = scaled(leftOf(direction(first)), beside(first, last.end));
  }
  const [x, y] = way;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? ["left", "right"] : ["right", "left"];
  return y > 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** Height and depth of one step, as far as they follow from what is known. */
export function stepSize(model: BuildingModel, stair: Stair): { rise: number | null; going: number | null } {
  const height = stair.height ?? model.heights.stair;
  const counts = countsOf(stair);
  if (!counts.length || counts.some((count) => count === null)) return { rise: null, going: null };
  const total = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  const goings = stair.flights.map((item) => lengthOf(item) / ((item.risers ?? 2) - 1));
  const even = Math.max(...goings) - Math.min(...goings) <= 5 / MM_PER_UNIT[model.unit];
  return { rise: height === null ? null : height / total, going: even ? goings[0]! : null };
}
