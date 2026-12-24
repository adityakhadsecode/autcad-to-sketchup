import type { BuildingModel, Point } from "@planform/shared";
import { buildingModelSchema } from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  addOpening,
  addWall,
  approve,
  commonThickness,
  commonWidth,
  elementsOf,
  findWall,
  moveElement,
  moveWallEnd,
  offsetWalls,
  remove,
  setWallLength,
  updateOpenings,
  updateWalls,
} from "@/features/plan/edit";
import { pointAt } from "@/features/plan/lines";
import { house, model, opening, wall } from "./plan";

const ends = (plan: BuildingModel, id: string) => {
  const { start, end } = findWall(plan, id)!;
  return [start, end].map((point) => point.map((value) => Math.round(value * 1000) / 1000 + 0));
};
const only = (...ids: string[]) => new Set(ids);
/** Where the middle of an opening is in the plan. */
const place = (plan: BuildingModel, id: string) => {
  const item = plan.openings.find((candidate) => candidate.id === id)!;
  return pointAt(findWall(plan, item.wall_id)!, item.position).map(Math.round);
};

describe("moving a wall sideways", () => {
  it("stretches the walls at its corners and those that end on it", () => {
    // "north" runs from east to west, so its left side is the south.
    const plan = offsetWalls(house(), only("north"), -500);
    expect(ends(plan, "north")).toEqual([[6000, 4500], [0, 4500]]);
    expect(ends(plan, "east")).toEqual([[6000, 0], [6000, 4500]]);
    expect(ends(plan, "west")).toEqual([[0, 4500], [0, 0]]);
    expect(ends(plan, "middle")).toEqual([[4000, 0], [4000, 4500]]);
    expect(buildingModelSchema.safeParse(plan).success).toBe(true);
  });

  it("lets the ends slide along the walls that carry it", () => {
    const plan = offsetWalls(house(), only("middle"), 1000);
    expect(ends(plan, "middle")).toEqual([[3000, 0], [3000, 4000]]);
    expect(ends(plan, "south")).toEqual([[0, 0], [6000, 0]]);
  });

  it("keeps openings where they are in the plan", () => {
    // Moving "west" to the right makes "south" start later.
    const before = house();
    const plan = offsetWalls(before, only("west"), 700);
    expect(ends(plan, "south")).toEqual([[700, 0], [6000, 0]]);
    expect(place(plan, "window")).toEqual(place(before, "window"));
    expect(plan.openings[1]!.position).toBe(4300);
  });

  it("follows slanted walls in their own direction", () => {
    const plan = offsetWalls(
      model([wall("a", [0, 0], [1000, 0]), wall("b", [1000, 0], [2000, 1000])]),
      only("a"),
      200,
    );
    expect(ends(plan, "a")).toEqual([[0, 200], [1200, 200]]);
    expect(ends(plan, "b")).toEqual([[1200, 200], [2000, 1000]]);
  });

  it("leaves a wall behind that continues in the same line", () => {
    // a and b form one line, c hangs below their common point.
    const plan = offsetWalls(
      model([
        wall("a", [0, 0], [1000, 0]),
        wall("b", [1000, 0], [2000, 0]),
        wall("c", [1000, 0], [1000, -3000]),
      ]),
      only("a"),
      -400,
    );
    expect(ends(plan, "a")).toEqual([[0, -400], [1000, -400]]);
    expect(ends(plan, "b")).toEqual([[1000, 0], [2000, 0]]);
    expect(ends(plan, "c")).toEqual([[1000, 0], [1000, -3000]]);
  });

  it("extends the crossing wall when moving away from it", () => {
    const plan = offsetWalls(
      model([
        wall("a", [0, 0], [1000, 0]),
        wall("b", [1000, 0], [2000, 0]),
        wall("c", [1000, 0], [1000, -3000]),
      ]),
      only("a"),
      400,
    );
    expect(ends(plan, "a")).toEqual([[0, 400], [1000, 400]]);
    expect(ends(plan, "b")).toEqual([[1000, 0], [2000, 0]]);
    expect(ends(plan, "c")).toEqual([[1000, 400], [1000, -3000]]);
  });

  it("does nothing when a wall would turn around or vanish", () => {
    const before = house();
    expect(offsetWalls(before, only("north"), 4000)).toBe(before);
    expect(offsetWalls(before, only("north"), 5000)).toBe(before);
    expect(offsetWalls(before, only("nothing"), 100)).toBe(before);
  });
});

describe("moving the end of a wall", () => {
  it("moves the whole corner", () => {
    const plan = moveWallEnd(house(), "south", "end", [6500, -500]);
    expect(ends(plan, "south")).toEqual([[0, 0], [6500, -500]]);
    expect(ends(plan, "east")).toEqual([[6500, -500], [6000, 4000]]);
    // The wall between the rooms still ends on the slanted wall.
    const [start] = ends(plan, "middle");
    expect(start![0]).toBe(4000);
    expect(start![1]).toBeCloseTo((-500 * 4000) / 6500, 2);
  });

  it("can take one wall out of a corner", () => {
    const plan = moveWallEnd(house(), "south", "end", [5000, 0], true);
    expect(ends(plan, "south")).toEqual([[0, 0], [5000, 0]]);
    expect(ends(plan, "east")).toEqual([[6000, 0], [6000, 4000]]);
  });

  it("does not let a wall vanish", () => {
    const before = house();
    expect(moveWallEnd(before, "south", "end", [0, 0])).toBe(before);
  });
});

describe("setting a length", () => {
  it("moves the crossing wall in parallel, so corners stay square", () => {
    const plan = setWallLength(house(), "south", 7500, "end");
    expect(ends(plan, "south")).toEqual([[0, 0], [7500, 0]]);
    expect(ends(plan, "east")).toEqual([[7500, 0], [7500, 4000]]);
    expect(ends(plan, "north")).toEqual([[7500, 4000], [0, 4000]]);
    expect(ends(plan, "west")).toEqual([[0, 4000], [0, 0]]);
  });

  it("moves the wall that it ends on", () => {
    const plan = setWallLength(house(), "middle", 4500, "end");
    expect(ends(plan, "north")).toEqual([[6000, 4500], [0, 4500]]);
    expect(ends(plan, "middle")).toEqual([[4000, 0], [4000, 4500]]);
  });

  it("can move the start instead", () => {
    const plan = setWallLength(house(), "south", 5000, "start");
    expect(ends(plan, "south")).toEqual([[1000, 0], [6000, 0]]);
    expect(ends(plan, "west")).toEqual([[1000, 4000], [1000, 0]]);
  });

  it("works for a wall that stands alone", () => {
    const plan = setWallLength(model([wall("a", [0, 0], [3000, 4000])]), "a", 10_000, "end");
    expect(ends(plan, "a")).toEqual([[0, 0], [6000, 8000]]);
  });

  it("moves all pieces of a straight crossing wall", () => {
    const plan = setWallLength(
      model([
        wall("a", [0, 0], [1000, 0]),
        wall("up", [1000, 0], [1000, 2000]),
        wall("down", [1000, 0], [1000, -2000]),
      ]),
      "a",
      1500,
      "end",
    );
    expect(ends(plan, "a")).toEqual([[0, 0], [1500, 0]]);
    expect(ends(plan, "up")).toEqual([[1500, 0], [1500, 2000]]);
    expect(ends(plan, "down")).toEqual([[1500, 0], [1500, -2000]]);
  });
});

describe("adding", () => {
  it("joins a wall drawn along the faces to the centre lines", () => {
    // Drawn from the inner face of "south" to the inner face of "north".
    const added = addWall(house(), { start: [2000, 100], end: [2000, 3900] }, 100)!;
    expect(ends(added.model, added.id)).toEqual([[2000, 0], [2000, 4000]]);
    expect(findWall(added.model, added.id)).toMatchObject({
      thickness: 100,
      source: { method: "user", confidence: 1, entity_ids: [] },
    });
    expect(buildingModelSchema.safeParse(added.model).success).toBe(true);
  });

  it("closes a corner between two loose ends", () => {
    const added = addWall(model([wall("a", [0, 0], [3000, 0])]), { start: [3100, 100], end: [3100, 2000] }, 200)!;
    expect(ends(added.model, added.id)).toEqual([[3100, 0], [3100, 2000]]);
    expect(ends(added.model, "a")).toEqual([[0, 0], [3100, 0]]);
  });

  it("leaves a wall alone that ends in the open", () => {
    const added = addWall(house(), { start: [2000, 1000], end: [3000, 1000] }, null)!;
    expect(ends(added.model, added.id)).toEqual([[2000, 1000], [3000, 1000]]);
    expect(findWall(added.model, added.id)!.thickness).toBeNull();
  });

  it("refuses a wall without length and an opening that does not fit", () => {
    expect(addWall(house(), { start: [1, 1], end: [1, 1] }, 100)).toBeNull();
    expect(addOpening(house(), "door", "middle", 100, 5000)).toBeNull();
    expect(addOpening(house(), "door", "gone", 100, 900)).toBeNull();
  });

  it("keeps a new opening within its wall", () => {
    const added = addOpening(house(), "door", "middle", 100, 900)!;
    expect(elementsOf(added.model).get(added.id)).toMatchObject({
      element: { position: 450, swing: { hinge: "start", side: "left" } },
    });
  });
});

describe("values", () => {
  it("marks what a person changed, and nothing else", () => {
    const plan = updateWalls(house(), only("south", "east"), { thickness: 300, classification: "external" });
    expect(findWall(plan, "south")).toMatchObject({
      thickness: 300,
      classification: "external",
      source: { method: "user", confidence: 1, evidence: ["Two lines"] },
    });
    expect(findWall(plan, "north")!.source.method).toBe("rules");
  });

  it("approves without changing anything", () => {
    const plan = approve(house(), only("door", "west"));
    expect(plan.openings[0]).toEqual({
      ...house().openings[0],
      source: { ...house().openings[0]!.source, method: "user", confidence: 1 },
    });
    expect(findWall(plan, "west")!.source.method).toBe("user");
  });

  it("removes a wall with its openings", () => {
    const plan = remove(house(), only("middle"));
    expect(plan.walls).toHaveLength(4);
    expect(plan.openings.map(({ id }) => id)).toEqual(["window"]);
  });

  it("forgets the swing when a door becomes a window", () => {
    const door = opening("d", "a", 500, { swing: { hinge: "end", side: "right" } });
    const plan = updateOpenings(model([wall("a", [0, 0], [3000, 0])], [door]), only("d"), { kind: "window" });
    expect(plan.openings[0]).toMatchObject({ kind: "window", swing: null });
  });

  it("suggests sizes from the plan itself, or none", () => {
    expect(commonThickness(house())).toBe(200);
    expect(commonWidth(house(), "door")).toBe(900);
    expect(commonWidth(house(), "opening")).toBeNull();
    expect(commonThickness(model([wall("a", [0, 0], [1000, 0], null)]))).toBeNull();
  });

  it("moves columns, stairs and room names", () => {
    const at: Point = [100, 200];
    const base = {
      ...house(),
      columns: [{ id: "c", shape: { type: "circle" as const, center: at, radius: 150 }, height: null, material: null, source: house().walls[0]!.source }],
      rooms: [{ id: "r", name: "Bath", anchor: at, source: house().walls[0]!.source }],
    };
    expect(moveElement(base, "c", [10, 20]).columns[0]!.shape).toMatchObject({ center: [110, 220] });
    expect(moveElement(base, "r", [10, 20]).rooms[0]!.anchor).toEqual([110, 220]);
    expect(moveElement(base, "south", [10, 20])).toBe(base);
  });
});
