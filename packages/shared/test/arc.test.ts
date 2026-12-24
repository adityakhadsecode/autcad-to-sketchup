import { describe, expect, it } from "vitest";
import { type Curved, arcOf, lengthAlong, placeOn } from "../src";

const near = ([x, y]: readonly [number, number], [a, b]: readonly [number, number]) => {
  expect(x).toBeCloseTo(a, 6);
  expect(y).toBeCloseTo(b, 6);
};
/** A quarter of a circle around (0, 0), from the right to the top. */
const quarter: Curved = { start: [1000, 0], end: [0, 1000], bulge: Math.tan(Math.PI / 8) };

describe("curved centre lines", () => {
  it("finds the circle, on the left if it turns left", () => {
    const arc = arcOf(quarter)!;
    near(arc.center, [0, 0]);
    expect([arc.radius, arc.sweep, arc.turn]).toEqual([expect.closeTo(1000), expect.closeTo(Math.PI / 2), 1]);
    const back = arcOf({ start: quarter.end, end: quarter.start, bulge: -quarter.bulge! })!;
    near(back.center, [0, 0]);
    expect(back.turn).toBe(-1);
  });

  it("measures along the curve and across it", () => {
    expect(lengthAlong(quarter)).toBeCloseTo((1000 * Math.PI) / 2);
    near(placeOn(quarter, 0), quarter.start);
    near(placeOn(quarter, lengthAlong(quarter)), quarter.end);
    near(placeOn(quarter, lengthAlong(quarter) / 2, 100), [900 * Math.SQRT1_2, 900 * Math.SQRT1_2]);
    near(placeOn(quarter, 0, -100), [1100, 0]);
  });

  it("takes half a circle, and lines without a bulge", () => {
    const half: Curved = { start: [0, 0], end: [4000, 0], bulge: 1 };
    expect(lengthAlong(half)).toBeCloseTo(2000 * Math.PI);
    // Counter-clockwise from left to right runs below.
    near(placeOn(half, 1000 * Math.PI), [2000, -2000]);
    for (const straight of [{ start: [0, 0], end: [3000, 4000] }, { start: [0, 0], end: [3000, 4000], bulge: 0 }] as Curved[]) {
      expect(arcOf(straight)).toBeNull();
      expect(lengthAlong(straight)).toBe(5000);
      near(placeOn(straight, 2500, 50), [1460, 2030]);
    }
    expect(lengthAlong({ start: [5, 5], end: [5, 5], bulge: 0.5 })).toBe(0);
  });

  it("is exact far from the origin", () => {
    const [x, y] = [412_345_678, 5_678_901_234];
    const far: Curved = { start: [x + 1000, y], end: [x, y + 1000], bulge: quarter.bulge! };
    const place = placeOn(far, 500);
    const same = placeOn(quarter, 500);
    expect(place[0] - x).toBeCloseTo(same[0], 4);
    expect(place[1] - y).toBeCloseTo(same[1], 4);
  });
});
