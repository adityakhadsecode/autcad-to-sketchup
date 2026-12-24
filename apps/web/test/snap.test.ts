import { describe, expect, it } from "vitest";
import { snap } from "@/features/plan/snap";
import { house, model, wall } from "./plan";

const reach = 50;

describe("snap", () => {
  it("prefers the ends of walls over everything else", () => {
    expect(snap(house(), [6020, 30], { reach, corner: () => [6015, 30] })).toEqual({
      point: [6000, 0],
      to: "wall end",
    });
  });

  it("finds corners in the drawing, then centre lines", () => {
    expect(snap(house(), [2000, 40], { reach, corner: () => [2010, 45] }).to).toBe("drawing");
    expect(snap(house(), [2000, 40], { reach })).toEqual({ point: [2000, 0], to: "wall" });
  });

  it("leaves other points alone", () => {
    expect(snap(house(), [2000, 2000], { reach })).toEqual({ point: [2000, 2000], to: null });
    expect(snap(house(), [6020, 30], { reach, except: new Set(["south", "east"]) }).to).toBeNull();
  });

  it("keeps a new line straight, and stops it at a wall", () => {
    const plan = model([wall("a", [3000, -1000], [3000, 1000])]);
    expect(snap(plan, [2000, 40], { reach, from: [0, 0] })).toEqual({ point: [2000, 0], to: "straight" });
    expect(snap(plan, [2980, 40], { reach, from: [0, 0] })).toEqual({ point: [3000, 0], to: "wall" });
    expect(snap(plan, [-2000, 40], { reach, from: [0, 0] }).point).toEqual([-2000, 0]);
    expect(snap(plan, [2000, 400], { reach, from: [0, 0] }).to).toBeNull();
  });

  it("draws square to a slanted wall", () => {
    const plan = model([wall("a", [0, 0], [3000, 3000])]);
    const { point, to } = snap(plan, [1970, 20], { reach, from: [1000, 1000] });
    expect(to).toBe("straight");
    expect(point[0] + point[1]).toBeCloseTo(2000);
  });
});
