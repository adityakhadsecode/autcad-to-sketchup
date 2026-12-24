import type { BuildingModel, Point, ResolvedRoof, Roof } from "@planform/shared";
import { NO_FINISHES, buildingModelSchema } from "@planform/shared";
import { describe, expect, it } from "vitest";
import { setRoofForm, setRoofSide, turnRidge, updateRoof } from "@/features/plan/edit";
import { FINISH_NAMES, finishKinds } from "@/features/plan/materials";
import { type RoofSide, facing, isLow, lowSide, lowSides, sideAbove, turnable } from "@/features/plan/roof";
import { house, model, wall } from "./plan";

const valid = (plan: BuildingModel) => expect(buildingModelSchema.parse(plan)).toEqual(plan);
const only = (...ids: string[]) => new Set(ids);
const sidesOf = (plan: BuildingModel) => Object.fromEntries(plan.walls.map(({ id, roof_side }) => [id, roof_side]));
const roof = (change: Partial<Roof> = {}): Roof => ({
  form: "gable",
  pitch: 30,
  overhang: 0,
  thickness: null,
  direction: null,
  ...change,
});

const CORNERS: Point[] = [[-100, -100], [6100, -100], [6100, 4100], [-100, 4100]];
const IDS = ["south", "east", "north", "west"];

/** What the server says about the roof of the house: gables in the east and in the west. */
const resolved = (gables = ["east", "west"]): { roofs: ResolvedRoof[] } => ({
  roofs: [
    {
      outline: [CORNERS],
      sides: CORNERS.map(
        (start, index): RoofSide => ({
          start,
          end: CORNERS[(index + 1) % 4]!,
          wall_ids: [IDS[index]!],
          gable: gables.includes(IDS[index]!),
          can_be_gable: true,
        }),
      ),
      lines: [],
    },
  ],
});

/** The house, turned around the origin. */
function turned(degrees: number): BuildingModel {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const turn = ([x, y]: Point): Point => [x * cos - y * sin, x * sin + y * cos];
  return model(house().walls.map(({ id, start, end }) => wall(id, turn(start), turn(end))));
}

describe("the roof of a plan", () => {
  it("starts without any size, because none is known", () => {
    const plan = setRoofForm(house(), "gable");
    expect(plan.roof).toEqual({ form: "gable", pitch: null, overhang: 0, thickness: null, direction: null });
    valid(plan);
    expect(setRoofForm(plan, "gable")).toBe(plan);
    expect(setRoofForm(plan, null).roof).toBeNull();
    // Nothing to change where there is no roof.
    expect(updateRoof(house(), { pitch: 30 }).roof).toBeNull();
  });

  it("keeps its size with another form, but not what single walls did", () => {
    const plan = updateRoof(setRoofForm(house(), "gable"), { pitch: 35, overhang: 500 });
    const mixed = setRoofSide(plan, only("east"), "slope");
    expect(sidesOf(mixed)).toEqual({ south: null, east: "slope", north: null, west: null, middle: null });
    // Choosing it does not say that the wall itself was checked.
    expect(mixed.walls[1]!.source).toEqual(plan.walls[1]!.source);
    expect(setRoofSide(mixed, only("east"), "slope")).toBe(mixed);
    valid(mixed);
    const hip = setRoofForm(mixed, "hip");
    expect(hip.roof).toMatchObject({ form: "hip", pitch: 35, overhang: 500 });
    expect(hip.walls.every(({ roof_side }) => roof_side === null)).toBe(true);
  });

  it("is a kind of its own among the materials", () => {
    const resolution = { walls: [] };
    expect(finishKinds(house(), resolution)).not.toContain("roof");
    expect(finishKinds(setRoofForm(house(), "flat"), resolution)).toContain("roof");
    expect(Object.keys(FINISH_NAMES)).toEqual(expect.arrayContaining(Object.keys(NO_FINISHES)));
  });

  it("can turn its ridge there and back", () => {
    const plan = { ...house(), roof: roof() };
    const across = turnRidge(plan, resolved());
    expect(sidesOf(across)).toEqual({ south: "gable", east: "slope", north: "gable", west: "slope", middle: null });
    valid(across);
    const back = turnRidge(across, resolved(["south", "north"]));
    expect(sidesOf(back)).toEqual({ south: "slope", east: "gable", north: "slope", west: "gable", middle: null });
  });

  it("only turns a ridge between two gables", () => {
    const plan = { ...house(), roof: roof() };
    expect(turnable(plan, resolved())).toHaveLength(1);
    expect(turnable(plan, resolved(["east"]))).toEqual([]);
    expect(turnable(plan, resolved([]))).toEqual([]);
    expect(turnable({ ...plan, roof: roof({ form: "shed" }) }, resolved())).toEqual([]);
    expect(turnable(plan, { roofs: [] })).toEqual([]);
    expect(turnRidge(plan, resolved([]))).toBe(plan);
  });
});

describe("the low side of a roof with one slope", () => {
  it("is one of the four sides of the building", () => {
    expect(lowSides(house())).toEqual([
      { edge: "right", direction: 0 },
      { edge: "top", direction: 90 },
      { edge: "left", direction: 180 },
      { edge: "bottom", direction: 270 },
    ]);
    expect(lowSide(house())).toBeNull();
    const shed = (direction: number | null) => ({ ...house(), roof: roof({ form: "shed", direction }) });
    expect(lowSide(shed(null))).toBeNull();
    expect(lowSide(shed(90))).toBe("top");
    expect(lowSide(shed(359.8))).toBe("right");
    expect(lowSide(shed(45))).toBeNull();
  });

  it.each([-40, -0.5, 20, 44, 200])("follows walls that are turned by %d°", (degrees) => {
    const [right, ...others] = lowSides(turned(degrees));
    // Turned by half a circle, the right side is the one that was on the left.
    expect(right!.direction).toBeCloseTo((((degrees + 45) % 90) - 45 + 360) % 360, 6);
    for (const { direction } of [right!, ...others]) valid({ ...house(), roof: roof({ form: "shed", direction }) });
  });

  it("can be chosen from a wall", () => {
    const [south, east] = [sideAbove(resolved(), "south")!, sideAbove(resolved(), "east")!];
    expect(facing(south)).toBeCloseTo(270);
    expect(facing(east)).toBeCloseTo(0);
    expect(sideAbove(resolved(), "middle")).toBeNull();
    const shed = roof({ form: "shed", direction: facing(south) });
    expect(isLow(shed, south)).toBe(true);
    expect(isLow(shed, east)).toBe(false);
    expect(isLow(roof({ direction: 270 }), south)).toBe(false);
    expect(lowSide({ ...house(), roof: shed })).toBe("bottom");
  });
});
