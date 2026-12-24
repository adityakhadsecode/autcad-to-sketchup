import type { Point, Stair } from "@planform/shared";
import { stairSchema } from "@planform/shared";
import { describe, expect, it } from "vitest";
import { addStair, moveElement, resizeStair, setStairForm, setSteps, turnStair, updateStair } from "@/features/plan/edit";
import { lengthOf, rectangle } from "@/features/plan/lines";
import { type StairForm, STAIR_FORMS, endsOf, formOf, sizesOf, stepLines, stepSize, walkingLine } from "@/features/plan/stairs";
import { house, model } from "./plan";

const round = (value: number) => Math.round(value * 1000) / 1000 + 0;
const flat = (points: readonly Point[]) => points.map((point) => point.map(round));

/** A stair in a rectangle, as if drawn by a person. */
function drawn(from: Point, to: Point, form: StairForm = "straight") {
  const added = addStair(model([]), rectangle(from, to))!;
  const plan = setStairForm(added.model, added.id, form);
  return { plan, id: added.id, stair: plan.stairs[0]! };
}

const area = (points: readonly Point[]) =>
  Math.abs(points.reduce((sum, [x, y], index) => {
    const [a, b] = points[(index + 1) % points.length]!;
    return sum + x * b - a * y;
  }, 0) / 2);

/** Flights and landings cover the outline of a stair without a gap between its flights. */
const covered = ({ flights, landings }: Stair) =>
  flights.reduce((sum, flight) => sum + lengthOf(flight) * flight.width, 0) + landings.reduce((sum, item) => sum + area(item), 0);

describe("a new stair", () => {
  it("is one flight along the longer side, and says nothing about steps or the direction", () => {
    const wide = drawn([0, 0], [3000, 1000]).stair;
    expect(flat([wide.flights[0]!.start, wide.flights[0]!.end])).toEqual([[0, 500], [3000, 500]]);
    const high = drawn([5000, 4000], [4000, 1000]).stair;
    expect(flat([high.flights[0]!.start, high.flights[0]!.end])).toEqual([[4500, 1000], [4500, 4000]]);
    expect(high).toMatchObject({ up: null, height: null, step_lines: null, flights: [{ width: 1000, risers: null }] });
  });

  it.each(STAIR_FORMS)("fills its place without overlaps: %s", (form) => {
    const { stair } = drawn([1000, 2000], [4600, 4400], form);
    expect(stairSchema.parse(stair)).toEqual(stair);
    expect(formOf(stair)).toBe(form);
    expect(stair.landings).toHaveLength(stair.flights.length - 1);
    expect(covered(stair)).toBeCloseTo(area(stair.outline), 3);
    const [xs, ys] = [0, 1].map((axis) => stair.outline.map((point) => point[axis]!));
    expect([Math.min(...xs!), Math.max(...xs!), Math.min(...ys!), Math.max(...ys!)].map(round)).toEqual([1000, 4600, 2000, 4400]);
  });
});

describe("the form of a stair", () => {
  it.each(STAIR_FORMS)("stays in its place through four turns: %s", (form) => {
    const { plan, id } = drawn([0, 0], [3600, 2400], form);
    const start = setSteps(plan, id, 0, 9);
    let turning = start;
    const seen = new Set<string>();
    for (let turn = 0; turn < 4; turn++) {
      turning = turnStair(turning, id);
      const stair = turning.stairs[0]!;
      seen.add(JSON.stringify(flat(walkingLine(stair))));
      expect(formOf(stair)).toBe(form);
      expect(stair.flights[0]!.risers).toBe(9);
      const xs = stair.outline.map(([x]) => round(x));
      expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 3600]);
      // The width of the flights is kept, so a wider place leaves a gap between those of a U.
      const gap = form === "turn" && turn % 2 === 0 ? 1200 * 1200 : 0;
      expect(covered(stair)).toBeCloseTo(area(stair.outline) - gap, 3);
    }
    expect(seen.size).toBe(4);
    expect(flat(walkingLine(turning.stairs[0]!))).toEqual(flat(walkingLine(start.stairs[0]!)));
  });

  it("asks for the steps again when it changes", () => {
    const { plan, id } = drawn([0, 0], [3600, 2400]);
    const counted = updateStair(setSteps(plan, id, 0, 16), id, { up: "backward" });
    expect(setStairForm(counted, id, "turn").stairs[0]!.flights.map(({ risers }) => risers)).toEqual([null, null]);
  });

  it("keeps the steps and unequal flights when a size changes", () => {
    const { plan, id, stair } = drawn([0, 0], [3000, 2200], "turn");
    // As found in a drawing: the second flight is two steps shorter.
    const flights = stair.flights.map((flight, index) => ({ ...flight, risers: index ? 7 : 9, ...(index && { end: [560, flight.end[1]] as Point }) }));
    const uneven = { ...plan, stairs: [{ ...stair, flights }] };
    const next = resizeStair(uneven, id, { landing: 1200, width: 1000 }).stairs[0]!;
    expect(flat(next.flights.flatMap(({ start, end }) => [start, end]))).toEqual([[0, 500], [1800, 500], [1800, 1700], [560, 1700]]);
    expect(next.flights.map(({ risers, width }) => [risers, width])).toEqual([[9, 1000], [7, 1000]]);
    expect(area(next.outline)).toBeCloseTo(3000 * 2200 - 560 * 1100, 3);
  });

  it("widens a straight stair around its middle", () => {
    const { plan, id } = drawn([0, 0], [3000, 1000]);
    const wider = resizeStair(plan, id, { width: 1200 }).stairs[0]!;
    expect(flat([wider.flights[0]!.start, wider.flights[0]!.end])).toEqual([[0, 500], [3000, 500]]);
    expect(flat(wider.outline)).toEqual([[0, -100], [3000, -100], [3000, 1100], [0, 1100]]);
  });

  it("changes nothing when a size does not fit", () => {
    const { plan, id, stair } = drawn([0, 0], [3000, 2200], "turn");
    expect(sizesOf(stair)).toMatchObject({ form: "turn", size: { width: 1100, landing: 1100 }, most: { width: 1100, landing: 3000 } });
    expect(resizeStair(plan, id, { width: 1101 })).toBe(plan);
    expect(resizeStair(plan, id, { landing: 3000 })).toBe(plan);
  });

  it("works at any angle, on either side and far from the origin", () => {
    const [cos, sin] = [Math.cos(0.4), Math.sin(0.4)];
    const place = ([x, y]: Point, mirror: number): Point => [4.5e8 + x * cos - mirror * y * sin, 5e9 + x * sin + mirror * y * cos];
    for (const form of ["corner", "turn"] as const) {
      const { stair } = drawn([0, 0], [3600, 2400], form);
      for (const mirror of [1, -1]) {
        const points = (list: Point[]) => list.map((point) => place(point, mirror));
        const flights = stair.flights.map((item) => ({ ...item, start: place(item.start, mirror), end: place(item.end, mirror) }));
        const moved: Stair = { ...stair, flights, outline: points(stair.outline), landings: stair.landings.map(points) };
        const again = resizeStair({ ...house(), stairs: [moved] }, stair.id, { width: 700 }).stairs[0]!;
        const direct = resizeStair({ ...house(), stairs: [stair] }, stair.id, { width: 700 }).stairs[0]!;
        const expected = walkingLine(direct).map((point) => place(point, mirror));
        for (const [index, [x, y]] of walkingLine(again).entries()) {
          expect(Math.hypot(x - expected[index]![0], y - expected[index]![1])).toBeLessThan(0.01);
        }
      }
    }
  });

  it("can be given to a stair of which only the place is known", () => {
    const { plan, id, stair } = drawn([0, 0], [1000, 3000]);
    const old = { ...plan, stairs: [{ ...stair, flights: [] }] };
    expect(formOf(old.stairs[0]!)).toBeNull();
    expect(endsOf(old.stairs[0]!)).toBeNull();
    expect(flat(walkingLine(setStairForm(old, id, "straight").stairs[0]!))).toEqual([[500, 0], [500, 3000]]);
  });
});

describe("walking a stair", () => {
  it("goes over the middle of the landings", () => {
    expect(flat(walkingLine(drawn([0, 0], [3000, 2000], "turn").stair))).toEqual([
      [0, 500], [2000, 500], [2500, 500], [2500, 1500], [2000, 1500], [0, 1500],
    ]);
    expect(flat(walkingLine(drawn([0, 0], [3000, 3000], "corner").stair))).toEqual([
      [0, 500], [2000, 500], [2500, 500], [2500, 1000], [2500, 3000],
    ]);
  });

  it("tells both ends by the side of the plan they are on", () => {
    expect(endsOf(drawn([0, 0], [3000, 1000]).stair)).toEqual(["left", "right"]);
    expect(endsOf(drawn([0, 0], [1000, 3000]).stair)).toEqual(["bottom", "top"]);
    // Both ends of this one are at the left. One is above the other.
    const { plan, id, stair } = drawn([0, 0], [3000, 2000], "turn");
    expect(endsOf(stair)).toEqual(["bottom", "top"]);
    expect(endsOf(turnStair(plan, id).stairs[0]!)).toEqual(["right", "left"]);
  });

  it("has a line for each step up", () => {
    const { plan, id } = drawn([0, 0], [2800, 1000]);
    expect(stepLines(plan.stairs[0]!.flights[0]!)).toEqual([]);
    const lines = stepLines(setSteps(plan, id, 0, 11).stairs[0]!.flights[0]!);
    expect(lines).toHaveLength(11);
    expect(flat(lines[1]!)).toEqual([[280, 0], [280, 1000]]);
  });

  it("only knows the size of a step once everything is set", () => {
    const { plan, id } = drawn([0, 0], [2800, 1000]);
    expect(stepSize(plan, plan.stairs[0]!)).toEqual({ rise: null, going: null });
    const counted = setSteps(plan, id, 0, 11);
    expect(stepSize(counted, counted.stairs[0]!)).toEqual({ rise: null, going: 280 });
    const storey = { ...counted, heights: { ...counted.heights, stair: 1980 } };
    expect(stepSize(storey, storey.stairs[0]!).rise).toBeCloseTo(180);
    const own = updateStair(storey, id, { height: 1870 });
    expect(stepSize(own, own.stairs[0]!).rise).toBeCloseTo(170);
  });

  it("moves as a whole", () => {
    const { plan, id, stair } = drawn([0, 0], [3000, 2000], "turn");
    const moved = moveElement(plan, id, [10, 20]).stairs[0]!;
    expect(flat(walkingLine(moved))).toEqual(flat(walkingLine(stair).map(([x, y]) => [x + 10, y + 20] as Point)));
    expect(flat(moved.outline)).toEqual(flat(stair.outline.map(([x, y]) => [x + 10, y + 20] as Point)));
    expect(flat(moved.landings[0]!)).toEqual(flat(stair.landings[0]!.map(([x, y]) => [x + 10, y + 20] as Point)));
  });
});
