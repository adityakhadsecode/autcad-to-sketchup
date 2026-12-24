import {
  type BuildingModel,
  type PlanEdit,
  type Point,
  type ResolvedRoof,
  type Resolution,
  buildingModelSchema,
  furnitureKindSchema,
  planEditSchema,
} from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  addColumn,
  addFurniture,
  addRoom,
  addStair,
  assignMaterial,
  chooseMaterial,
  setFinish,
  setHeights,
  setRoofForm,
  setSteps,
  updateFurniture,
  updateOpenings,
  updateStair,
  updateWalls,
} from "@/features/plan/edit";
import { rectangle } from "@/features/plan/lines";
import { presetValue } from "@/features/plan/materials";
import { type SuggestedChange, applyEdits } from "@/features/plan/suggestion";
import { house, model, opening, wall } from "./plan";

const mm = (value: number, change: "set" | "add" | "subtract" = "set") => ({ change, value });

const roofOver = (gables: string[]): ResolvedRoof => ({
  outline: [rectangle([-100, -100], [6100, 4100])],
  sides: (
    [
      ["south", [-100, -100], [6100, -100]],
      ["east", [6100, -100], [6100, 4100]],
      ["north", [6100, 4100], [-100, 4100]],
      ["west", [-100, 4100], [-100, -100]],
    ] as [string, Point, Point][]
  ).map(([id, start, end]) => ({ start, end, wall_ids: [id], gable: gables.includes(id), can_be_gable: true })),
  lines: [],
});
const resolution = (gables: string[] | null = null): Pick<Resolution, "walls" | "roofs"> => ({
  walls: house().walls.map(({ id }) => ({
    wall_id: id,
    footprint: [],
    exposure: id === "middle" ? "internal" : "external",
  })),
  roofs: gables ? [roofOver(gables)] : [],
});

/** The house with a bed, two chairs, a column, a stair and two named rooms. Returns their IDs, too. */
function furnished() {
  let plan = house();
  const ids: Record<string, string> = {};
  const add = (name: string, added: { model: BuildingModel; id: string } | null) => {
    plan = added!.model;
    ids[name] = added!.id;
  };
  add("bed", addFurniture(plan, { type: "polygon", points: rectangle([500, 2000], [1900, 3900]) }, "bed"));
  add("chair", addFurniture(plan, { type: "polygon", points: rectangle([4500, 3000], [4950, 3400]) }, "chair"));
  add("stool", addFurniture(plan, { type: "circle", center: [5400, 3200], radius: 200 }, "chair"));
  add("column", addColumn(plan, { type: "polygon", points: rectangle([3000, 3000], [3300, 3300]) }));
  add("stair", addStair(plan, rectangle([4200, 500], [5900, 1400])));
  add("bedroom", addRoom(plan, "Bedroom", [2000, 2000]));
  add("hall", addRoom(plan, "Hall", [5000, 2000]));
  return { plan, ids };
}

/** Applies one edit, and checks that the result is a correct plan and that every change is said. */
function apply(plan: BuildingModel, edit: PlanEdit, context = resolution()) {
  planEditSchema.parse(edit);
  const { model, changes } = applyEdits(plan, context, [edit]);
  expect(buildingModelSchema.parse(model)).toEqual(model);
  const [change] = changes as [SuggestedChange];
  expect(model === plan).toBe(change.details.length === 0);
  return { model, ...change };
}
const wallOf = (plan: BuildingModel, id: string) => plan.walls.find((wall) => wall.id === id)!;
const openingOf = (plan: BuildingModel, id: string) => plan.openings.find((item) => item.id === id)!;
const pieceOf = (plan: BuildingModel, id: string) => plan.furniture.find((item) => item.id === id)!;

describe("suggested changes of walls", () => {
  it("set a thickness, or make it larger or smaller", () => {
    const set = apply(house(), { do: "walls", targets: ["south", "middle"], thickness: mm(150) });
    expect(set).toMatchObject({ title: "2 walls", details: ["Thickness 200, 100 → 150 mm"], problems: [], ids: ["south", "middle"] });
    expect(set.model.walls.map(({ thickness }) => thickness)).toEqual([150, 200, 200, 200, 150]);
    expect(wallOf(set.model, "south").source).toMatchObject({ method: "user", confidence: 1 });
    expect(wallOf(set.model, "north").source.method).toBe("rules");

    const more = apply(house(), { do: "walls", targets: ["south", "middle"], thickness: mm(50, "add") });
    expect(more.details).toEqual(["Thickness 200, 100 → 250, 150 mm"]);
    expect(more.model.walls.map(({ thickness }) => thickness)).toEqual([250, 200, 200, 200, 150]);
  });

  it("never leave nothing, and never start from a size that is not known", () => {
    const less = apply(house(), { do: "walls", targets: ["south", "middle"], thickness: mm(100, "subtract") });
    expect(less.details).toEqual(["Thickness 200 → 100 mm"]);
    expect(less.problems).toEqual(["1 of 2 stay as they are: nothing would be left."]);
    const unknown = updateWalls(house(), new Set(["south"]), { thickness: null });
    const more = apply(unknown, { do: "walls", targets: ["south"], thickness: mm(50, "add") });
    expect(more.details).toEqual([]);
    expect(more.problems).toEqual(["The size is not known yet, so it cannot become larger or smaller."]);
    expect(apply(unknown, { do: "walls", targets: ["south"], thickness: mm(50) }).details).toEqual(["Thickness unknown → 50 mm"]);
  });

  it("give a height, starting from the storey, and take it back", () => {
    const plan = setHeights(house(), { wall: 2800 });
    const low = apply(plan, { do: "walls", targets: ["middle"], height: mm(800, "subtract") });
    expect(low).toMatchObject({ title: "Wall", details: ["Height as the storey → 2000 mm"] });
    expect(wallOf(low.model, "middle").height).toBe(2000);
    expect(apply(low.model, { do: "walls", targets: ["middle"], height: null }).details).toEqual(["Height 2000 mm → as the storey"]);
    expect(apply(house(), { do: "walls", targets: ["middle"], height: mm(100, "add") }).details).toEqual([]);
  });

  it("say when nothing would change", () => {
    const same = apply(house(), { do: "walls", targets: ["south"], thickness: mm(200), position: null });
    expect(same).toMatchObject({ details: [], problems: [] });
    expect(apply(house(), { do: "walls", targets: ["gone"], thickness: mm(150) })).toMatchObject({
      title: "Elements",
      details: [],
      problems: ["No longer in the plan."],
      ids: [],
    });
  });

  it("choose what the roof does above them", () => {
    const plan = setRoofForm(house(), "gable");
    const context = resolution(["east", "west"]);
    const gable = apply(plan, { do: "walls", targets: ["south", "middle"], roof_above: "gable" }, context);
    expect(gable.details).toEqual(["Roof above as the form → gable"]);
    expect(gable.problems).toEqual(["1 of 2 stay as they are: the roof has no side above it."]);
    expect(wallOf(gable.model, "south").roof_side).toBe("gable");
    expect(apply(house(), { do: "walls", targets: ["south"], roof_above: "gable" }).problems).toEqual([
      "Only a gable or hip roof has slopes and gables.",
    ]);
  });
});

describe("suggested changes of doors and windows", () => {
  it("make them wider around their middle", () => {
    const { model, details, title } = apply(house(), { do: "openings", targets: ["door"], width: mm(1000) });
    expect([title, details]).toEqual(["Door", ["Width 900 → 1000 mm"]]);
    expect(openingOf(model, "door")).toMatchObject({ width: 1000, position: 1000 });
  });

  it("move them off the end of their wall, but never make them wider than it", () => {
    const { model } = apply(house(), { do: "openings", targets: ["window"], width: mm(2400) });
    expect(openingOf(model, "window")).toMatchObject({ width: 2400, position: 4800 });
    const { details, problems } = apply(house(), { do: "openings", targets: ["door", "window"], width: mm(5000) });
    expect(details).toEqual(["Width 1200 → 5000 mm"]);
    expect(problems).toEqual(["1 of 2 stay as they are: the wall is too short."]);
  });

  it("never lay one over another", () => {
    const plan = { ...house(), openings: [opening("a", "middle", 1000), opening("b", "middle", 2000), opening("c", "north", 3000)] };
    const { model, details, problems } = apply(plan, { do: "openings", targets: ["a", "b", "c"], width: mm(1100) });
    // The first one fits next to the second one, which then has no room left.
    expect(model.openings.map(({ width }) => width)).toEqual([900, 1100, 1100].map((width, index) => (index === 0 ? 1100 : index === 1 ? 900 : width)));
    expect(details).toEqual(["Width 900 → 1100 mm"]);
    expect(problems).toEqual(["1 of 3 stay as they are: another door or window is in the way."]);
    const narrower = apply(plan, { do: "openings", targets: ["a", "b", "c"], width: mm(100, "subtract") });
    expect(narrower.model.openings.map(({ width }) => width)).toEqual([800, 800, 800]);
  });

  it("change heights from what is set for the storey", () => {
    const plan = setHeights(house(), { door: 2000, window_sill: 900, window_head: 2100 });
    const higher = apply(plan, { do: "openings", targets: ["door", "window"], height: mm(100, "add") });
    expect(higher.title).toBe("2 openings");
    expect(higher.model.openings.map(({ height }) => height)).toEqual([2100, 1300]);
    const sill = apply(plan, { do: "openings", targets: ["door", "window"], sill: mm(0) });
    expect(sill.details).toEqual(["Sill height as set → 0 mm"]);
    expect(sill.problems).toEqual(["1 of 2 stay as they are: only windows have a sill."]);
  });

  it("change their kind and how they open", () => {
    const passage = apply(house(), { do: "openings", targets: ["door", "window"], kind: "opening" });
    expect(passage.details).toEqual(["Kind door, window → open passage"]);
    expect(apply(house(), { do: "openings", targets: ["door"], swap_hinges: true }).problems).toEqual([
      "The drawing does not show how it opens.",
    ]);
    const plan = updateOpenings(house(), new Set(["door"]), { swing: { hinge: "start", side: "left" } });
    const { model, details } = apply(plan, { do: "openings", targets: ["door"], swap_hinges: true, swap_side: true });
    expect(openingOf(model, "door").swing).toEqual({ hinge: "end", side: "right" });
    expect(details).toEqual(["Hinges at the other end", "Opens to the other side"]);
  });
});

describe("suggested moves", () => {
  it.each([
    ["right", 4300],
    ["left", 3700],
  ] as const)("take a wall %s, whichever way it was drawn", (direction, x) => {
    for (const turned of [false, true]) {
      const plan = house();
      if (turned) {
        const middle = wallOf(plan, "middle");
        plan.walls = plan.walls.map((wall) => (wall === middle ? { ...wall, start: middle.end, end: middle.start } : wall));
      }
      const { model, details } = apply(plan, { do: "move", targets: ["middle"], direction, distance: mm(300) });
      expect([wallOf(model, "middle").start[0], wallOf(model, "middle").end[0]]).toEqual([x, x]);
      expect(details).toEqual([`Move by 300 mm to the ${direction}`]);
    }
  });

  it("only take a wall sideways, and a door along its wall and not beyond", () => {
    expect(apply(house(), { do: "move", targets: ["middle"], direction: "up", distance: mm(300) }).problems).toEqual([
      "A wall can only move sideways.",
    ]);
    const up = apply(house(), { do: "move", targets: ["door"], direction: "up", distance: mm(500) });
    expect(openingOf(up.model, "door").position).toBe(1500);
    expect(apply(house(), { do: "move", targets: ["door"], direction: "left", distance: mm(500) }).problems).toHaveLength(1);
    expect(apply(house(), { do: "move", targets: ["door"], direction: "down", distance: mm(600) }).problems).toEqual([
      "Its wall ends before that.",
    ]);
  });

  it("take neighbours along, the one in front first", () => {
    const plan = { ...house(), openings: [opening("a", "middle", 1000), opening("b", "middle", 2000)] };
    for (const targets of [["a", "b"], ["b", "a"]]) {
      const up = apply(plan, { do: "move", targets, direction: "up", distance: mm(500) });
      expect([up.model.openings.map(({ position }) => position), up.problems]).toEqual([[1500, 2500], []]);
      const down = apply(plan, { do: "move", targets, direction: "down", distance: mm(500) });
      expect([down.model.openings.map(({ position }) => position), down.problems]).toEqual([[500, 1500], []]);
    }
    const one = apply(plan, { do: "move", targets: ["a"], direction: "up", distance: mm(500) });
    expect(one.problems).toEqual(["Another door or window is in the way."]);
  });

  it("move other elements by the exact distance", () => {
    const { plan, ids } = furnished();
    const targets = [ids.chair!, ids.stool!, ids.column!, ids.stair!];
    const { model, title, details } = apply(plan, { do: "move", targets, direction: "down", distance: mm(250) });
    expect([title, details]).toEqual(["4 elements", ["Move by 250 mm downwards"]]);
    expect(pieceOf(model, ids.stool!).shape).toMatchObject({ center: [5400, 2950] });
    expect(model.stairs[0]!.outline[0]).toEqual([4200, 250]);
  });
});

describe("suggested changes of stairs, columns and furniture", () => {
  it("count steps only where there is one flight", () => {
    const { plan, ids } = furnished();
    const { model, details } = apply(plan, { do: "stairs", targets: [ids.stair!], steps: 16, height: mm(3000) });
    expect(details).toEqual(["Steps not counted → 16", "Height as set → 3000 mm"]);
    expect(model.stairs[0]).toMatchObject({ height: 3000, flights: [{ risers: 16 }] });
    expect(apply(plan, { do: "stairs", targets: [ids.stair!], reverse: true }).problems).toEqual([
      "The drawing does not show which way is up.",
    ]);
    const known = updateStair(plan, ids.stair!, { up: "forward" });
    expect(apply(known, { do: "stairs", targets: [ids.stair!], reverse: true }).model.stairs[0]!.up).toBe("backward");
    expect(apply(setSteps(plan, ids.stair!, 0, 16), { do: "stairs", targets: [ids.stair!], steps: 16 }).details).toEqual([]);
  });

  it("resize and turn furniture", () => {
    const { plan, ids } = furnished();
    // Without a front, its width is its longer side.
    const { model, details, title } = apply(plan, { do: "furniture", targets: [ids.bed!], width: mm(2000), depth: mm(200, "add"), turns: 3 });
    expect([title, details]).toEqual(["Bed", ["Width 1900 → 2000 mm", "Depth 1400 → 1600 mm", "Turn by 90° to the right"]]);
    const { shape } = pieceOf(model, ids.bed!);
    const [xs, ys] = [0, 1].map((axis) => (shape.type === "polygon" ? shape.points.map((point) => point[axis]!) : []));
    expect([Math.max(...xs!) - Math.min(...xs!), Math.max(...ys!) - Math.min(...ys!)].map(Math.round)).toEqual([2000, 1600]);
    const front = updateFurniture(plan, new Set([ids.bed!]), { front: 270 });
    expect(pieceOf(apply(front, { do: "furniture", targets: [ids.bed!], turns: 3 }).model, ids.bed!).front).toBe(180);
  });

  it("give furniture another kind and a height", () => {
    const { plan, ids } = furnished();
    const chairs = [ids.chair!, ids.stool!];
    const { model, title, details } = apply(plan, { do: "furniture", targets: chairs, kind: "table", height: mm(750) });
    expect([title, details]).toEqual(["2 chairs", ["Kind chair → table", "Height as set → 750 mm"]]);
    expect(chairs.map((id) => pieceOf(model, id).height)).toEqual([750, 750]);
    expect(apply(plan, { do: "columns", targets: [ids.column!], height: mm(2500) }).model.columns[0]!.height).toBe(2500);
  });
});

describe("other suggested changes", () => {
  it("rename rooms", () => {
    const { plan, ids } = furnished();
    const { model, title, details } = apply(plan, { do: "rename", targets: [ids.hall!], name: "Entrance" });
    expect([title, details]).toEqual(["Hall", ["Name “Hall” → “Entrance”"]]);
    expect(model.rooms.map(({ name }) => name)).toEqual(["Bedroom", "Entrance"]);
  });

  it("delete elements, and say what goes with them", () => {
    const { plan, ids } = furnished();
    const wall = apply(plan, { do: "remove", targets: ["middle"] });
    expect(wall).toMatchObject({ title: "Wall", details: ["Delete", "Also 1 opening in it"], removes: true });
    expect(wall.model.openings.map(({ id }) => id)).toEqual(["window"]);
    const both = apply(plan, { do: "remove", targets: ["middle", "door", ids.chair!] });
    expect(both.details).toEqual(["Delete"]);
    expect(apply(plan, { do: "remove", targets: [ids.hall!] })).toMatchObject({ title: "Hall", details: ["Delete the name"] });
  });

  it("give a kind a material, also where single elements had another one", () => {
    const plain = house();
    const own = chooseMaterial(plain, presetValue({ name: "Timber", color: "" }), (model, id) => assignMaterial(model, new Set(["south"]), id));
    const { model, title, details, color, ids } = apply(own, {
      do: "material",
      kinds: ["external_wall", "internal_wall"],
      material: { name: "brick", color: null },
    });
    expect([title, details, color]).toEqual(["External walls, Internal walls", ["Material none, Timber → Brick"], "#a5563f"]);
    const brick = model.materials.find(({ name }) => name === "Brick")!.id;
    expect(model.finishes).toMatchObject({ external_wall: brick, internal_wall: brick, wall: brick, roof: null });
    expect(model.walls.every(({ material }) => material === null)).toBe(true);
    expect(ids).toHaveLength(5);
    // The same again changes nothing, and adds no second brick.
    expect(apply(model, { do: "material", kinds: ["external_wall"], material: { name: "Brick", color: null } }).details).toEqual([]);
  });

  it("give single elements a new material or take it away", () => {
    const { plan, ids } = furnished();
    const blue = apply(plan, { do: "material", targets: [ids.bed!], material: { name: "Blue paint", color: "#3f6ea5" } });
    expect(blue).toMatchObject({ title: "Bed", details: ["Material as its kind → Blue paint"], color: "#3f6ea5" });
    expect(blue.model.materials).toMatchObject([{ name: "Blue paint", color: "#3f6ea5" }]);
    expect(apply(blue.model, { do: "material", targets: [ids.bed!], material: null }).details).toEqual(["Material Blue paint → as its kind"]);
    expect(apply(plan, { do: "material", targets: [ids.bed!], material: { name: "Gold", color: null } })).toMatchObject({
      details: [],
      problems: ["There is no material “Gold”."],
    });
    expect(setFinish(plan, "slab", null)).toBe(plan);
  });

  it("set heights, and say which elements keep their own", () => {
    const { plan, ids } = furnished();
    const own = updateFurniture(updateOpenings(plan, new Set(["door"]), { height: 2200 }), new Set([ids.stool!]), { height: 700 });
    const { model, title, details } = apply(own, {
      do: "heights",
      wall: mm(2800),
      door: mm(2100),
      window_sill: mm(0),
      slab: mm(200),
      furniture: { chair: mm(900), bed: mm(100, "add") },
    });
    expect(title).toBe("Heights");
    expect(details).toEqual([
      "Storey height not set → 2800 mm",
      "Door height not set → 2100 mm",
      "1 door keeps its own height",
      "Window sills not set → 0 mm",
      "Floor slab no floor → 200 mm",
      "Height of chairs not set → 900 mm",
      "1 chair keeps its own height",
    ]);
    expect(model.heights).toMatchObject({ wall: 2800, door: 2100, window_sill: 0, slab: 200, stair: null, furniture: { chair: 900, bed: null } });
    expect(apply(model, { do: "heights", slab: null }).details).toEqual(["Floor slab 200 mm → no floor"]);
  });

  it("set the roof, but never something that it does not have", () => {
    const hip = apply(house(), { do: "roof", form: "hip", pitch: 35, overhang: mm(500) });
    expect(hip.details).toEqual(["Form none → hip, slopes all around", "Pitch not set → 35°", "Overhang 0 → 500 mm"]);
    expect(hip.model.roof).toEqual({ form: "hip", pitch: 35, overhang: 500, thickness: null, direction: null });
    expect(apply(house(), { do: "roof", pitch: 35 }).problems).toEqual(["There is no roof yet. Say which form it has."]);
    expect(apply(house(), { do: "roof", form: "flat", pitch: 35 }).problems).toEqual(["A flat roof has no pitch."]);
    expect(apply(hip.model, { do: "roof", low_side: "left" }).problems).toEqual(["Only a roof with one slope has a low side."]);
    const shed = apply(hip.model, { do: "roof", form: "shed", low_side: "left", overhang: null });
    expect(shed.model.roof).toMatchObject({ form: "shed", direction: 180, overhang: 0, pitch: 35 });
    const gable = setRoofForm(house(), "gable");
    expect(apply(gable, { do: "roof", turn_ridge: true }).problems).toEqual(["The ridge of this roof cannot be turned."]);
    const turned = apply(gable, { do: "roof", turn_ridge: true }, resolution(["east", "west"]));
    expect(Object.fromEntries(turned.model.walls.map(({ id, roof_side }) => [id, roof_side]))).toMatchObject({
      south: "gable",
      east: "slope",
    });
    expect(apply(gable, { do: "roof", form: "none" }).model.roof).toBeNull();
  });
});

describe("several suggested changes", () => {
  const edits: PlanEdit[] = [
    { do: "walls", targets: ["middle"], thickness: mm(150) },
    { do: "walls", targets: ["middle"], thickness: mm(50, "add") },
    { do: "remove", targets: ["door"] },
    { do: "openings", targets: ["door"], width: mm(1000) },
  ];

  it("build on each other, and can be left out one by one", () => {
    const all = applyEdits(house(), resolution(), edits);
    expect(wallOf(all.model, "middle").thickness).toBe(200);
    expect(all.changes.map(({ details, problems }) => [...details, ...problems])).toEqual([
      ["Thickness 100 → 150 mm"],
      ["Thickness 150 → 200 mm"],
      ["Delete"],
      ["No longer in the plan."],
    ]);
    const some = applyEdits(house(), resolution(), edits, new Set([0, 2]));
    expect(wallOf(some.model, "middle").thickness).toBe(150);
    expect(some.changes.map(({ details }) => details[0])).toEqual([
      "Thickness 100 → 150 mm",
      "Thickness 100 → 150 mm",
      "Delete",
      "Width 900 → 1000 mm",
    ]);
    const plan = house();
    expect(applyEdits(plan, resolution(), edits, new Set([0, 1, 2, 3])).model).toBe(plan);
  });

  it("do not hold up the page in a very large plan", () => {
    const at = (index: number): Point => [(index % 80) * 5000, Math.floor(index / 80) * 5000];
    const walls = Array.from({ length: 4000 }, (_, index) => {
      const [x, y] = at(index);
      return wall(`w${index}`, [x, y], [x + 4000, y]);
    });
    const { plan: small, ids } = furnished();
    const furniture = Array.from({ length: 2000 }, (_, index) => {
      const [x, y] = at(index);
      const shape = { type: "polygon" as const, points: rectangle([x, y + 500], [x + 1400, y + 2400]) };
      return { ...pieceOf(small, ids.bed!), id: `f${index}`, shape };
    });
    const plan = { ...model(walls), openings: walls.map(({ id }) => opening(`o${id}`, id, 2000)), furniture };
    const all = (items: readonly { id: string }[]) => items.map(({ id }) => id);
    const large: PlanEdit[] = [
      { do: "walls", targets: all(walls), thickness: mm(150) },
      { do: "openings", targets: all(plan.openings), width: mm(1000) },
      { do: "move", targets: [...all(plan.openings), ...all(furniture)], direction: "left", distance: mm(100) },
      { do: "furniture", targets: all(furniture), width: mm(2000), depth: mm(1000), turns: 3 },
      { do: "material", targets: [...all(walls), ...all(furniture)], material: { name: "Brick", color: null } },
      { do: "move", targets: all(walls), direction: "up", distance: mm(100) },
    ];
    const started = performance.now();
    const { model: result, changes } = applyEdits(plan, resolution(), large);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(changes.map(({ details }) => details.length)).toEqual([1, 1, 1, 3, 1, 0]);
    expect(changes[5]!.problems).toEqual(["These are too many walls to move at once."]);
    expect(result.openings.every(({ position, width }) => position === 1900 && width === 1000)).toBe(true);
  });

  it("always leave a correct plan, whatever is suggested", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const maybe = <T,>(value: () => T) => (random() < 0.4 ? value() : undefined);
    const amount = () => mm(pick([0, 1, 50, 300, 900, 2500, 9000]), pick(["set", "add", "subtract"]));
    const length = () => (random() < 0.2 ? null : amount());
    let changed = 0;
    for (let round = 0; round < 1500; round++) {
      const { plan, ids } = furnished();
      const start = random() < 0.5 ? plan : setRoofForm(setHeights(plan, { wall: 2800, door: 2000 }), pick(["gable", "hip", "shed", "flat"]));
      const some = (list: string[]) => {
        const chosen = list.filter(() => random() < 0.5);
        return chosen.length ? chosen : [pick(list)];
      };
      const walls = ["south", "east", "north", "west", "middle"];
      const pieces = [ids.bed!, ids.chair!, ids.stool!];
      const make: (() => unknown)[] = [
        () => ({ do: "walls", targets: some(walls), thickness: maybe(amount), height: maybe(length), position: maybe(() => pick(["external", null])), roof_above: maybe(() => pick(["gable", "slope", null])) }),
        () => ({ do: "openings", targets: some(["door", "window"]), kind: maybe(() => pick(["door", "window", "opening"])), width: maybe(amount), height: maybe(length), sill: maybe(length), swap_side: maybe(() => true) }),
        () => ({ do: "stairs", targets: [ids.stair], steps: maybe(() => 12), height: maybe(length) }),
        () => ({ do: "furniture", targets: some(pieces), kind: maybe(() => pick(furnitureKindSchema.options)), width: maybe(amount), depth: maybe(amount), turns: maybe(() => pick([1, 2, 3])) }),
        () => ({ do: "move", targets: some([...walls, ...pieces, "door", "window", ids.column!, ids.stair!]), direction: pick(["left", "right", "up", "down"]), distance: mm(pick([0, 100, 1000, 5000])) }),
        () => ({ do: "remove", targets: some([...walls, ...pieces, "door", ids.hall!]) }),
        () => ({ do: "material", targets: maybe(() => some([...walls, ...pieces])), kinds: maybe(() => ["external_wall", "furniture"]), material: pick([null, { name: "Brick", color: null }, { name: "Red", color: "#ff0000" }]) }),
        () => ({ do: "heights", wall: maybe(length), window_sill: maybe(length), slab: maybe(length), furniture: maybe(() => ({ bed: length() })) }),
        () => ({ do: "roof", form: maybe(() => pick(["flat", "shed", "gable", "hip", "none"])), pitch: maybe(() => 40), overhang: maybe(length), thickness: maybe(length), low_side: maybe(() => pick(["left", "top"])), turn_ridge: maybe(() => true) }),
      ];
      const suggested = Array.from({ length: 4 }, () => planEditSchema.safeParse(pick(make)())).flatMap(({ data }) => data ?? []);
      const { model, changes } = applyEdits(start, resolution(["east", "west"]), suggested);
      const checked = buildingModelSchema.safeParse(model);
      expect(checked.success, JSON.stringify({ suggested, issues: checked.error?.issues })).toBe(true);
      expect(changes.every(({ title, details, problems }) => title && [...details, ...problems].every((text) => !/NaN|undefined|null|Infinity/.test(text)))).toBe(true);
      expect(model === start).toBe(changes.every(({ details }) => !details.length));
      if (model !== start) changed++;
    }
    expect(changed).toBeGreaterThan(1000);
  });
});
