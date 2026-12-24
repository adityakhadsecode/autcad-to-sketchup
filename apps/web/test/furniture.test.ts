import { type BuildingModel, type Furniture, type Point, buildingModelSchema, furnitureSchema } from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  addFurniture,
  addMaterial,
  approve,
  assignMaterial,
  elementsOf,
  moveElement,
  remove,
  removeMaterial,
  resizeFurniture,
  setFinish,
  turnFurniture,
  updateFurniture,
} from "@/features/plan/edit";
import { alike, bySize, canResize, frontEdge, frontMark, frontsOf, sizeOf } from "@/features/plan/furniture";
import { finishKinds, usesOf } from "@/features/plan/materials";
import { rectangle } from "@/features/plan/lines";
import { reviewItems } from "@/features/plan/review";
import { house } from "./plan";

const round = (value: number) => Math.round(value * 1000) / 1000 + 0;
const only = (...ids: string[]) => new Set(ids);

const polygon = (points: Point[]): Furniture["shape"] => ({ type: "polygon", points });
const piece = (id: string, shape: Furniture["shape"], fields: Partial<Furniture> = {}): Furniture => ({
  id,
  kind: "bed",
  shape,
  front: null,
  height: null,
  material: null,
  source: { method: "rules", confidence: 0.95, entity_ids: ["7"], evidence: ["Block “BED”"] },
  ...fields,
});
const furnished = (...furniture: Furniture[]): BuildingModel => ({ ...house(), furniture });

/** Turns points around the origin and moves them, as in a real drawing. */
const place = (points: Point[], degrees: number, [dx, dy]: Point = [0, 0]): Point[] => {
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return points.map(([x, y]) => [x * cos - y * sin + dx, x * sin + y * cos + dy]);
};
const FAR: Point = [447_123_456, 5_412_987_654];
/** A bed whose front is at the bottom. */
const BED: Point[] = rectangle([0, 0], [1600, 2000]);

const first = (plan: BuildingModel) => plan.furniture[0]!;
const bounds = ({ shape }: Furniture) => {
  if (shape.type === "circle") throw new Error("A circle");
  const [xs, ys] = [0, 1].map((axis) => shape.points.map((point) => point[axis]!));
  return [Math.min(...xs!), Math.min(...ys!), Math.max(...xs!), Math.max(...ys!)].map(round);
};

describe("the size of a piece", () => {
  it.each([0, 30, 90, 211])("is measured from its front, turned by %d°", (degrees) => {
    const bed = piece("a", polygon(place(BED, degrees, FAR)), { front: (270 + degrees) % 360 });
    const { width, depth } = sizeOf(bed);
    expect(width).toBeCloseTo(1600, 2);
    expect(depth).toBeCloseTo(2000, 2);
  });

  it("goes along the longest edge without a front", () => {
    const { width, depth } = sizeOf(piece("a", polygon(place(BED, 40))));
    expect([width, depth].map(round)).toEqual([2000, 1600]);
    expect(sizeOf(piece("b", { type: "circle", center: [5, 5], radius: 50 }))).toEqual({ width: 100, depth: 100 });
  });

  it("changes with its back in the same place", () => {
    const plan = furnished(piece("a", polygon(BED), { front: 270 }));
    expect(bounds(first(resizeFurniture(plan, "a", { depth: 2100 })))).toEqual([0, -100, 1600, 2000]);
    expect(bounds(first(resizeFurniture(plan, "a", { width: 1800 })))).toEqual([-100, 0, 1700, 2000]);
    // Without a front, nothing says where the back is.
    const open = updateFurniture(plan, only("a"), { front: null });
    expect(bounds(first(resizeFurniture(open, "a", { width: 2200 })))).toEqual([0, -100, 1600, 2100]);
    expect(resizeFurniture(plan, "a", { width: 0 })).toBe(plan);
  });

  it("can be set for round pieces, but not for a counter around a corner", () => {
    const round = piece("a", { type: "circle", center: [9, 9], radius: 50 }, { kind: "table" });
    expect(first(resizeFurniture(furnished(round), "a", { width: 120 })).shape).toMatchObject({ center: [9, 9], radius: 60 });
    const corner = polygon([[0, 0], [2400, 0], [2400, 600], [600, 600], [600, 1800], [0, 1800]]);
    expect(canResize(piece("b", corner, { kind: "counter" }))).toBe(false);
    expect(canResize(round) && canResize(piece("c", polygon(place(BED, 17))))).toBe(true);
  });
});

describe("the front of a piece", () => {
  it.each([0, 20, -30, 90, 180])("is one of the four sides seen in the plan, turned by %d°", (degrees) => {
    const bed = piece("a", polygon(place(BED, degrees)));
    expect(frontEdge(bed)).toBeNull();
    for (const { edge, direction } of frontsOf(bed)) {
      const next = first(updateFurniture(furnished(bed), only("a"), { front: direction }));
      expect(furnitureSchema.parse(next)).toEqual(next);
      expect(frontEdge(next)).toBe(edge);
      // The mark is on that side of the piece.
      const mark = frontMark(next)!;
      const middle = place([[800, 1000]], degrees)[0]!;
      const [x, y] = [mark.at[0] - middle[0], mark.at[1] - middle[1]];
      const side = Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y > 0 ? "top" : "bottom";
      expect(side).toBe(edge);
    }
  });

  it("matters for some kinds only", () => {
    const shape = polygon(BED);
    expect(frontMark(piece("a", shape, { front: 0, kind: "table" }))).toBeNull();
    expect(frontMark(piece("a", shape, { front: 0, kind: "sofa" }))).toMatchObject({ at: [1600, 1000], ahead: [1, 0] });
  });

  it("turns with the piece, which comes back after four turns", () => {
    const start = furnished(piece("a", polygon(place(BED, 12, FAR)), { front: 282 }));
    let plan = start;
    const fronts = [];
    for (let turn = 0; turn < 4; turn++) {
      plan = turnFurniture(plan, "a");
      fronts.push(first(plan).front);
    }
    expect(fronts).toEqual([12, 102, 192, 282]);
    expect(bounds(first(plan)).map(Math.round)).toEqual(bounds(first(start)).map(Math.round));
    expect(first(turnFurniture(furnished(piece("b", polygon(BED))), "b")).front).toBeNull();
  });
});

describe("furniture in the plan", () => {
  it("is added without a height or a front", () => {
    const added = addFurniture(house(), polygon(BED), "sofa")!;
    expect(buildingModelSchema.parse(added.model)).toEqual(added.model);
    expect(elementsOf(added.model).get(added.id)).toMatchObject({
      kind: "furniture",
      element: { kind: "sofa", front: null, height: null, source: { method: "user", confidence: 1 } },
    });
    const many = furnished(...Array.from({ length: 2000 }, (_, index) => piece(String(index), polygon(BED))));
    expect(addFurniture(many, polygon(BED), "bed")).toBeNull();
  });

  it("can be moved, checked and removed like other elements", () => {
    const plan = furnished(
      piece("a", polygon(BED)),
      piece("b", { type: "circle", center: [0, 0], radius: 9 }, { source: { ...piece("", polygon(BED)).source, confidence: 0.6 } }),
    );
    expect(bounds(first(moveElement(plan, "a", [100, -50])))).toEqual([100, -50, 1700, 1950]);
    expect(moveElement(plan, "b", [1, 2]).furniture[1]!.shape).toMatchObject({ center: [1, 2] });
    const nothing = { walls: [], openings: [], rooms: [], roofs: [], missing: [], issues: [] };
    const review = (model: BuildingModel) => reviewItems(model, nothing, { issues: [] } as never);
    expect(review(plan)).toMatchObject([
      { message: "1 piece of furniture is not certain. Check it.", places: [{ point: [0, 0], elementIds: ["b"] }] },
    ]);
    expect(review(approve(plan, only("b")))).toEqual([]);
    expect(remove(plan, only("a")).furniture.map(({ id }) => id)).toEqual(["b"]);
  });

  it("changes together when several pieces are selected", () => {
    const plan = furnished(piece("a", polygon(BED)), piece("b", polygon(BED)), piece("c", polygon(BED)));
    const next = updateFurniture(plan, only("a", "b"), { kind: "table", height: 700 });
    expect(next.furniture.map(({ kind, height }) => [kind, height])).toEqual([["table", 700], ["table", 700], ["bed", null]]);
    expect(next.furniture[2]).toBe(plan.furniture[2]);
  });

  it("finds pieces of the same kind and size, however they are turned", () => {
    const chair = rectangle([0, 0], [450, 500]);
    const plan = furnished(
      piece("a", polygon(chair), { kind: "chair", front: 270 }),
      piece("b", polygon(place(chair, 90, [900, 0])), { kind: "chair", front: 0 }),
      piece("c", polygon(place(chair, 33, [0, 900])), { kind: "chair" }),
      piece("d", polygon(rectangle([0, 0], [450, 550])), { kind: "chair" }),
      piece("e", polygon(chair), { kind: "other" }),
    );
    expect(alike(plan, first(plan)).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(bySize(plan).at(-1)!.id).toBe("d");
  });

  it("has materials like walls", () => {
    const plan = furnished(piece("a", polygon(BED)), piece("b", polygon(BED)));
    const oak = addMaterial(plan, { name: "Oak", color: "#aa8855" })!;
    const own = assignMaterial(oak.model, only("a"), oak.id);
    expect(own.furniture.map(({ material }) => material)).toEqual([oak.id, null]);
    expect(own.walls).toBe(plan.walls);
    const all = setFinish(own, "furniture", oak.id);
    expect(finishKinds(all, { walls: [] })).toContain("furniture");
    expect(usesOf(all, oak.id)).toBe(2);
    expect(buildingModelSchema.parse(all)).toEqual(all);
    const gone = removeMaterial(all, oak.id);
    expect(gone.furniture.map(({ material }) => material)).toEqual([null, null]);
    expect(gone.finishes.furniture).toBeNull();
  });
});
