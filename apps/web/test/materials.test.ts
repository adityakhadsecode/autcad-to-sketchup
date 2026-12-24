import type { BuildingModel, Material } from "@planform/shared";
import { MATERIAL_PRESETS, MODEL_LIMITS, buildingModelSchema } from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  addMaterial,
  addStair,
  assignMaterial,
  chooseMaterial,
  removeMaterial,
  setFinish,
  updateMaterial,
} from "@/features/plan/edit";
import { rectangle } from "@/features/plan/lines";
import {
  AS_KIND,
  finishKinds,
  freeName,
  isFull,
  presetOf,
  presetValue,
  presetsLeft,
  usesOf,
  wallKind,
} from "@/features/plan/materials";
import { house, wall } from "./plan";

const only = (...ids: string[]) => new Set(ids);
const valid = (plan: BuildingModel) => expect(buildingModelSchema.parse(plan)).toEqual(plan);
const own = (plan: BuildingModel) => Object.fromEntries(plan.walls.map(({ id, material }) => [id, material]));

/** The house, with brick outside and concrete floors. */
function painted() {
  const brick = addMaterial(house(), { name: "Brick", color: "#a5563f" })!;
  const concrete = addMaterial(brick.model, { name: "Concrete", color: "#a3a39e" })!;
  const plan = setFinish(setFinish(concrete.model, "external_wall", brick.id), "slab", concrete.id);
  return { plan, brick: brick.id, concrete: concrete.id };
}

describe("the materials of a plan", () => {
  it("get a name of their own", () => {
    const { plan, brick } = painted();
    const more = addMaterial(plan, { name: "brick", color: "#000000" })!;
    expect(more.model.materials.map(({ name }) => name)).toEqual(["Brick", "Concrete", "brick 2"]);
    expect(more.id).not.toBe(brick);
    // Keeping its own name is not a clash.
    expect(freeName(plan, "Brick", brick)).toBe("Brick");
    valid(more.model);
  });

  it("can be changed without touching anything else", () => {
    const { plan, brick } = painted();
    const next = updateMaterial(plan, brick, { color: "#112233" });
    expect(next.materials[0]).toEqual({ id: brick, name: "Brick", color: "#112233" });
    expect(next.walls).toBe(plan.walls);
    // Nothing to undo when nothing changed.
    expect(updateMaterial(next, brick, { color: "#112233" })).toBe(next);
    expect(updateMaterial(next, "gone", { color: "#112233" })).toBe(next);
  });

  it("are limited in number", () => {
    let plan = house();
    while (!isFull(plan)) plan = addMaterial(plan, { name: "Paint", color: "#ffffff" })!.model;
    expect(plan.materials).toHaveLength(MODEL_LIMITS.materials);
    expect(addMaterial(plan, MATERIAL_PRESETS[0]!)).toBeNull();
    expect(chooseMaterial(plan, presetValue(MATERIAL_PRESETS[0]!), (model, id) => setFinish(model, "slab", id))).toBe(plan);
    valid(plan);
  });

  it("have common ones to start from, which are offered once", () => {
    for (const preset of MATERIAL_PRESETS) {
      expect(presetOf(presetValue(preset))).toBe(preset);
      valid(addMaterial(house(), preset)!.model);
    }
    expect(presetOf("material-1")).toBeNull();
    expect(presetsLeft(painted().plan).map(({ name }) => name)).not.toContain("Brick");
  });
});

describe("the material of an element", () => {
  it("is its own, and does not say that it was checked", () => {
    const { plan, concrete } = painted();
    const next = assignMaterial(plan, only("east", "middle"), concrete);
    expect(own(next)).toEqual({ south: null, east: concrete, north: null, west: null, middle: concrete });
    expect(next.walls[1]!.source).toBe(plan.walls[1]!.source);
    expect(next.walls[0]).toBe(plan.walls[0]);
    expect(next.columns).toBe(plan.columns);
    expect(assignMaterial(next, only("east"), concrete)).toBe(next);
    valid(next);
  });

  it("can be given to a stair", () => {
    const { plan, brick } = painted();
    const added = addStair(plan, rectangle([500, 500], [1500, 3500]))!;
    const next = assignMaterial(added.model, only(added.id), brick);
    expect(next.stairs[0]!.material).toBe(brick);
    valid(next);
  });

  it("is added to the plan when a common one is picked", () => {
    const pick = (plan: BuildingModel, choice: string) =>
      chooseMaterial(plan, choice, (model, id) => assignMaterial(model, only("west"), id));
    const first = pick(house(), presetValue(MATERIAL_PRESETS[5]!));
    const [timber] = first.materials as [Material];
    expect(timber).toMatchObject(MATERIAL_PRESETS[5]!);
    expect(own(first).west).toBe(timber.id);
    valid(first);
    expect(own(pick(first, AS_KIND)).west).toBeNull();
    expect(pick(pick(first, AS_KIND), timber.id)).toEqual(first);
  });

  it("goes back to the one of its kind when the material is deleted", () => {
    const { plan, brick, concrete } = painted();
    const assigned = assignMaterial(plan, only("east", "middle"), brick);
    expect(usesOf(assigned, brick)).toBe(3);
    const next = removeMaterial(assigned, brick);
    expect(next.materials.map(({ id }) => id)).toEqual([concrete]);
    expect(Object.values(own(next))).toEqual([null, null, null, null, null]);
    expect(next.finishes).toMatchObject({ external_wall: null, slab: concrete });
    expect(usesOf(next, brick)).toBe(0);
    valid(next);
  });
});

describe("the kinds that can have a material", () => {
  const exposed = (plan: BuildingModel) => ({
    walls: plan.walls.map(({ id }) => ({
      wall_id: id,
      footprint: [],
      exposure: id === "loose" ? null : id === "middle" ? ("internal" as const) : ("external" as const),
    })),
  });

  it("are those in the plan, and those for which one is set", () => {
    const plan = house();
    expect(finishKinds(plan, exposed(plan))).toEqual(["external_wall", "internal_wall"]);
    const more = { ...plan, walls: [...plan.walls, wall("loose", [9000, 0], [9000, 900])] };
    expect(finishKinds(more, exposed(more))).toContain("wall");
    expect(finishKinds({ ...plan, heights: { ...plan.heights, slab: 200 } }, exposed(plan))).toContain("slab");
    expect(finishKinds(painted().plan, exposed(plan))).toContain("slab");
  });

  it("follow what a person says about a wall", () => {
    const plan = house();
    const middle = plan.walls[4]!;
    expect(wallKind(middle, exposed(plan))).toBe("internal_wall");
    expect(wallKind({ ...middle, classification: "external" }, exposed(plan))).toBe("external_wall");
  });
});

describe("a stored plan", () => {
  it("without materials can still be opened", () => {
    const plan = house();
    const without = (value: object, ...keys: string[]) =>
      Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
    const old = without({ ...plan, walls: plan.walls.map((item) => without(item, "material")) }, "materials", "finishes");
    expect(buildingModelSchema.parse(old)).toEqual(plan);
  });

  it("cannot use a material that is not there", () => {
    const { plan, brick } = painted();
    const wrong = [
      { ...plan, materials: [] },
      { ...plan, materials: [...plan.materials, plan.materials[0]!] },
      { ...plan, walls: plan.walls.map((item) => ({ ...item, material: "gone" })) },
      updateMaterial(plan, brick, { color: "red" }),
      updateMaterial(plan, brick, { name: "" }),
    ];
    for (const model of wrong) expect(buildingModelSchema.safeParse(model).success).toBe(false);
  });
});
