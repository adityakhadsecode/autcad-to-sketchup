import type { BuildingModel, Point, Wall } from "@planform/shared";
import { arcOf } from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  addOpening,
  addWall,
  bendWall,
  findWall,
  moveWallEnd,
  offsetWalls,
  setWallLength,
  smoothBulges,
} from "@/features/plan/edit";
import {
  type Ends,
  along,
  band,
  beside,
  crossing,
  directionAt,
  distanceTo,
  lengthOf,
  pointAt,
  pointsOf,
  withEnd,
} from "@/features/plan/lines";
import { snap } from "@/features/plan/snap";
import { house, model, opening, wall } from "./plan";

const close = (point: Point | null | undefined, [a, b]: Point, digits = 6) => {
  const [x, y] = point ?? [];
  expect(x).toBeCloseTo(a, digits);
  expect(y).toBeCloseTo(b, digits);
};
const QUARTER = Math.SQRT2 - 1;
const curved = (id: string, start: Point, end: Point, bulge: number, thickness = 200): Wall => ({
  ...wall(id, start, end, thickness),
  bulge,
});
const get = (plan: BuildingModel, id: string) => findWall(plan, id)!;

/** A quarter of a circle around (0, 0) with a radius of 1000, from the right to the top. */
const corner: Ends = { start: [1000, 0], end: [0, 1000], bulge: QUARTER };
const angleBetween = (a: Point, b: Point) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));

describe("lines that are arcs", () => {
  it("measures along the curve, to both sides and beyond its ends", () => {
    expect(lengthOf(corner)).toBeCloseTo((1000 * Math.PI) / 2);
    const middle = pointAt(corner, lengthOf(corner) / 2);
    close(middle, [1000 * Math.SQRT1_2, 1000 * Math.SQRT1_2]);
    // Counter-clockwise, the centre is on the left.
    expect(beside(corner, [0, 0])).toBeCloseTo(1000);
    expect(beside(corner, [1100, 0])).toBeCloseTo(-100);
    expect(along(corner, [500, -500])).toBeCloseTo((-1000 * Math.PI) / 4);
    close(directionAt(corner, 0), [0, 1]);
    close(directionAt(corner, lengthOf(corner)), [-1, 0]);
    const backwards: Ends = { start: corner.end, end: corner.start, bulge: -QUARTER };
    expect(beside(backwards, [0, 0])).toBeCloseTo(-1000);
    close(pointAt(backwards, 0), [0, 1000]);
  });

  it("finds back every place", () => {
    for (const bulge of [-1, -0.6, -0.1, -0.001, 0, 0.001, 0.25, 0.8, 1]) {
      const line: Ends = { start: [300, -200], end: [4100, 2300], bulge };
      for (const share of [0, 0.2, 0.5, 0.9, 1]) {
        const place = lengthOf(line) * share;
        expect(along(line, pointAt(line, place))).toBeCloseTo(place, 4);
        expect(beside(line, pointAt(line, place))).toBeCloseTo(0, 6);
      }
      close(pointAt(line, lengthOf(line)), line.end, 5);
    }
  });

  it("measures the distance to the arc, not to the whole circle", () => {
    expect(distanceTo(corner, [0, 0])).toBeCloseTo(1000);
    expect(distanceTo(corner, [-1000, 0])).toBeCloseTo(1000 * Math.SQRT2);
  });

  it("finds the crossing next to a place", () => {
    const line: Ends = { start: [600, -5000], end: [600, 5000] };
    close(crossing(line, corner, [600, 700]), [600, 800]);
    close(crossing(corner, line, [600, -700]), [600, -800]);
    // It only touches the circle, or misses it.
    expect(crossing({ start: [1000, -10], end: [1000, 10] }, corner)).toBeNull();
    expect(crossing({ start: [1200, -10], end: [1200, 10] }, corner)).toBeNull();
    const other: Ends = { start: [2000, 0], end: [0, 0], bulge: 1 };
    close(crossing(corner, other, [500, 900]), [500, 500 * Math.sqrt(3)]);
  });

  it("makes an arc longer around the same circle, and keeps its form otherwise", () => {
    const longer = withEnd(corner, "end", [-1000, 0]);
    expect(longer.bulge).toBeCloseTo(1);
    expect(arcOf(longer)!.radius).toBeCloseTo(1000);
    const shorter = withEnd(corner, "start", pointAt(corner, 500));
    close(arcOf(shorter)!.center, [0, 0]);
    expect(lengthOf(shorter)).toBeCloseTo(lengthOf(corner) - 500);
    expect(withEnd(corner, "end", [0, 3000]).bulge).toBe(QUARTER);
    // More than half a circle cannot be one wall.
    expect(withEnd(corner, "end", [0, -1000]).bulge).toBe(QUARTER);
  });

  it("gives a band with both faces at the right distance", () => {
    const outline = band(corner, 200);
    const half = outline.length / 2;
    for (const [index, [x, y]] of outline.entries()) expect(Math.hypot(x, y)).toBeCloseTo(index < half ? 1100 : 900);
    expect(band({ start: [0, 0], end: [10, 0] }, 2)).toEqual([[0, -1], [10, -1], [10, 1], [0, 1]]);
    expect(pointsOf(corner, 0, lengthOf(corner), -100)).toEqual(outline.slice(0, half));
  });
});

describe("bending a wall", () => {
  it("keeps its ends, and walls that end on it follow", () => {
    const next = bendWall(house(), "north", 0.2);
    const north = get(next, "north");
    expect([north.start, north.end, north.bulge]).toEqual([[6000, 4000], [0, 4000], 0.2]);
    expect(north.source.method).toBe("user");
    const { end, start } = get(next, "middle");
    close(start, [4000, 0]);
    expect(end[0]).toBeCloseTo(4000);
    expect(beside(north, end)).toBeCloseTo(0);
    // It runs from right to left, so counter-clockwise means that it bends upwards.
    expect(end[1]).toBeGreaterThan(4400);
    expect(get(next, "middle").source.method).toBe("rules");
  });

  it("makes a wall reach the near side of half a circle", () => {
    const next = bendWall(house(), "north", 1);
    close(get(next, "middle").end, [4000, 4000 + Math.sqrt(3000 ** 2 - 1000 ** 2)]);
  });

  it("takes openings along and keeps them inside", () => {
    const plan = bendWall(house(), "south", 1);
    const [, window] = plan.openings;
    const south = get(plan, "south");
    expect(lengthOf(south)).toBeCloseTo(3000 * Math.PI);
    expect(window!.position).toBeCloseTo((5000 / 6000) * 3000 * Math.PI);
    expect(window!.width).toBe(1200);
    // And back again.
    expect(bendWall(plan, "south", 0).openings[1]!.position).toBeCloseTo(5000);
  });

  it("goes no further than half a circle, and back to straight", () => {
    expect(get(bendWall(house(), "north", 7), "north").bulge).toBe(1);
    expect(get(bendWall(house(), "north", 1e-9), "north").bulge).toBe(0);
    const plan = house();
    expect(bendWall(plan, "north", 0)).toBe(plan);
  });

  it("knows how to run on smoothly into its neighbours", () => {
    const rounded = model([
      wall("bottom", [0, 0], [4000, 0]),
      wall("corner", [4000, 0], [5000, 1000]),
      wall("right", [5000, 3000], [5000, 1000]),
    ]);
    expect(smoothBulges(rounded, "corner").map((bulge) => bulge.toFixed(6))).toEqual([QUARTER, QUARTER].map((bulge) => bulge.toFixed(6)));
    const backwards = model([
      wall("bottom", [0, 0], [4000, 0]),
      wall("corner", [5000, 1000], [4000, 0]),
      wall("right", [5000, 3000], [5000, 1000]),
    ]);
    for (const bulge of smoothBulges(backwards, "corner")) expect(bulge).toBeCloseTo(-QUARTER);
    // Between two parallel walls it is half a circle.
    for (const bulge of smoothBulges(house(), "east")) expect(Math.abs(bulge)).toBeCloseTo(1);
    // A wall that goes straight on needs none.
    expect(smoothBulges(model([wall("a", [0, 0], [1000, 0]), wall("b", [1000, 0], [2000, 0])]), "a")).toEqual([]);
  });
});

/** Two parallel walls with half a circle between their right ends. */
const apse = () =>
  model(
    [
      wall("bottom", [0, 0], [6000, 0]),
      curved("round", [6000, 0], [6000, 4000], 1),
      wall("top", [6000, 4000], [0, 4000]),
      wall("left", [0, 4000], [0, 0]),
    ],
    [opening("door", "round", 1000 * Math.PI, { width: 1000 })],
  );

/** A room with one round corner of 1000, at the bottom right. */
const rounded = () =>
  model([
    wall("bottom", [0, 0], [4000, 0]),
    curved("corner", [4000, 0], [5000, 1000], QUARTER),
    wall("right", [5000, 1000], [5000, 3000]),
    wall("top", [5000, 3000], [0, 3000]),
    wall("left", [0, 3000], [0, 0]),
  ]);

const isSmooth = (plan: BuildingModel, first: string, second: string) => {
  const [a, b] = [get(plan, first), get(plan, second)];
  close(a.end, b.start);
  expect(angleBetween(directionAt(a, lengthOf(a)), directionAt(b, 0))).toBeCloseTo(0, 6);
};

describe("moving walls that are curved or meet a curve", () => {
  it("moves half a circle with the walls that it closes", () => {
    const next = offsetWalls(apse(), new Set(["round"]), -500);
    close(get(next, "bottom").end, [6500, 0]);
    close(get(next, "top").start, [6500, 4000]);
    expect(get(next, "round").bulge).toBe(1);
    isSmooth(next, "bottom", "round");
    isSmooth(next, "round", "top");
    expect(next.openings[0]!.position).toBeCloseTo(1000 * Math.PI, 3);
  });

  it("makes a round corner larger or smaller, still without an edge", () => {
    for (const offset of [-100, 0.5, 300]) {
      const next = offsetWalls(rounded(), new Set(["corner"]), offset);
      // Its ends slide along both walls.
      expect(arcOf(get(next, "corner"))!.radius).toBeCloseTo(1000 + offset * Math.SQRT2);
      isSmooth(next, "bottom", "corner");
      isSmooth(next, "corner", "right");
    }
  });

  it("moves a round corner as a whole when a wall next to it moves", () => {
    const next = offsetWalls(rounded(), new Set(["bottom"]), 400);
    close(get(next, "corner").start, [4000, 400]);
    close(get(next, "corner").end, [5000, 1400]);
    close(get(next, "right").end, [5000, 3000]);
    close(get(next, "left").end, [0, 400]);
    expect(arcOf(get(next, "corner"))!.radius).toBeCloseTo(1000);
    isSmooth(next, "bottom", "corner");
    isSmooth(next, "corner", "right");
    // Nothing is left of the wall behind the corner.
    const plan = rounded();
    expect(offsetWalls(plan, new Set(["bottom"]), 2500)).toBe(plan);
  });

  it("makes a wall longer around a curve that it runs into", () => {
    const plan = model([
      wall("base", [600, 0], [600, 800]),
      curved("arch", [1000, 0], [0, 1000], QUARTER),
      wall("low", [600, 0], [1000, 0]),
    ]);
    const next = offsetWalls(plan, new Set(["base"]), 100);
    close(get(next, "base").end, [500, Math.sqrt(1000 ** 2 - 500 ** 2)], 3);
  });

  it("keeps the form of a curve when its end is dragged", () => {
    const next = moveWallEnd(apse(), "bottom", "end", [6000, -400]);
    const round = get(next, "round");
    close(round.start, [6000, -400]);
    expect(round.bulge).toBe(1);
    expect(arcOf(round)!.radius).toBeCloseTo(2200);
  });
});

describe("the length of walls", () => {
  it("goes on around the same circle", () => {
    const plan = model([curved("a", [1000, 0], [0, 1000], QUARTER), wall("b", [0, 1000], [0, 3000])]);
    const next = setWallLength(plan, "a", 2000, "end");
    const a = get(next, "a");
    expect(lengthOf(a)).toBeCloseTo(2000);
    close(a.start, [1000, 0]);
    close(arcOf(a)!.center, [0, 0]);
    close(get(next, "b").start, a.end);
    const back = get(setWallLength(plan, "a", 700, "start"), "a");
    close(back.end, [0, 1000]);
    close(arcOf(back)!.center, [0, 0]);
    expect(lengthOf(back)).toBeCloseTo(700);
    expect(setWallLength(plan, "a", 3200, "end")).toBe(plan);
  });

  it("moves the round end of a room along", () => {
    const next = setWallLength(apse(), "bottom", 7000, "end");
    expect(lengthOf(get(next, "bottom"))).toBeCloseTo(7000);
    expect(lengthOf(get(next, "top"))).toBeCloseTo(7000);
    isSmooth(next, "bottom", "round");
    isSmooth(next, "round", "top");
  });

  it("moves the wall behind a round corner", () => {
    const next = setWallLength(rounded(), "bottom", 4500, "end");
    expect(lengthOf(get(next, "bottom"))).toBeCloseTo(4500);
    close(get(next, "right").start, [5500, 1000]);
    close(get(next, "top").start, [5500, 3000]);
    expect(arcOf(get(next, "corner"))!.radius).toBeCloseTo(1000);
    isSmooth(next, "bottom", "corner");
    isSmooth(next, "corner", "right");
  });
});

describe("drawing next to a curve", () => {
  it("joins a new wall to the centre line of a curve", () => {
    const added = addWall(apse(), { start: [3000, 1000], end: [7650, 1000] }, 100)!;
    const next = get(added.model, added.id);
    expect(next.bulge).toBe(0);
    close(next.end, [6000 + Math.sqrt(2000 ** 2 - 1000 ** 2), 1000]);
  });

  it("puts openings at their place along the curve", () => {
    const added = addOpening(apse(), "window", "round", 60, 900)!;
    expect(added.model.openings.at(-1)!.position).toBe(450);
  });

  it("snaps to the curve and square to it", () => {
    const options = { reach: 50, step: 1 };
    const found = snap(apse(), [8020, 2000], options);
    expect(found.to).toBe("wall");
    close(found.point, [8000, 2000]);
    // A line that starts on the curve can go straight away from it.
    const place = pointAt(get(apse(), "round"), 1500);
    const out: Point = [place[0] + (place[0] - 6000) * 0.5 + 8, place[1] + (place[1] - 2000) * 0.5];
    const ray = snap(apse(), out, { ...options, from: place });
    expect(ray.to).toBe("straight");
    expect(Math.abs((ray.point[0] - 6000) * (place[1] - 2000) - (ray.point[1] - 2000) * (place[0] - 6000)) / 2000).toBeLessThan(0.01);
  });
});
