/**
 * Changes to a building model. Pure functions: they return a new model, and the same object when nothing
 * can be changed. Whatever a person touches is marked as theirs.
 */
import {
  type BuildingModel,
  type Column,
  type ElementSource,
  type FinishKind,
  type Furniture,
  type FurnitureKind,
  type Heights,
  MODEL_LIMITS,
  MM_PER_UNIT,
  type Material,
  type Opening,
  type OpeningKind,
  type Point,
  type Resolution,
  type Roof,
  type RoofForm,
  type Room,
  type Stair,
  type Wall,
  arcOf,
} from "@planform/shared";
import { distance } from "@/features/drawing/geometry";
import { type FurnitureSize, resized as resizedPiece, shiftedShape, turned as turnedPiece } from "./furniture";
import {
  type Ends,
  type Side,
  add,
  along,
  beside,
  chordOf,
  cross,
  crossing,
  direction,
  directionAt,
  dot,
  isParallel,
  leftOf,
  lengthOf,
  pointAt,
  scaled,
  subtract,
  withEnd,
} from "./lines";
import { AS_KIND, freeName, isFull, presetOf, withMaterial } from "./materials";
import { turnable } from "./roof";
import { type StairForm, type StairSize, resized, shifted, straightIn, turned, withForm } from "./stairs";

export type { Side } from "./lines";
export type ModelElement =
  | { kind: "wall"; element: Wall }
  | { kind: "opening"; element: Opening }
  | { kind: "column"; element: Column }
  | { kind: "stair"; element: Stair }
  | { kind: "furniture"; element: Furniture }
  | { kind: "room"; element: Room };
export type ElementKind = ModelElement["kind"];

// --- Lookup ----------------------------------------------------------------------------------------

const indexes = new WeakMap<BuildingModel, Map<string, ModelElement>>();

/** All elements by ID. Kept per model, which never changes in place. */
export function elementsOf(model: BuildingModel): ReadonlyMap<string, ModelElement> {
  let index = indexes.get(model);
  if (!index) {
    index = new Map();
    for (const element of model.walls) index.set(element.id, { kind: "wall", element });
    for (const element of model.openings) index.set(element.id, { kind: "opening", element });
    for (const element of model.columns) index.set(element.id, { kind: "column", element });
    for (const element of model.stairs) index.set(element.id, { kind: "stair", element });
    for (const element of model.furniture) index.set(element.id, { kind: "furniture", element });
    for (const element of model.rooms) index.set(element.id, { kind: "room", element });
    indexes.set(model, index);
  }
  return index;
}

export function findWall(model: BuildingModel, id: string): Wall | null {
  const found = elementsOf(model).get(id);
  return found?.kind === "wall" ? found.element : null;
}

function findStair(model: BuildingModel, id: string): Stair | null {
  const found = elementsOf(model).get(id);
  return found?.kind === "stair" ? found.element : null;
}

/** One millimetre, in drawing units. Closer points count as the same. */
export const tolerance = (model: BuildingModel) => 1 / MM_PER_UNIT[model.unit];

/** Dragged elements move in these steps: a millimetre, or an eighth of an inch. */
export const dragStep = ({ unit }: BuildingModel) =>
  (["in", "ft", "yd"].includes(unit) ? MM_PER_UNIT.in / 8 : 1) / MM_PER_UNIT[unit];

/** The thickness that the largest length of walls has, or null when none is known. */
export function commonThickness(model: BuildingModel): number | null {
  const lengths = new Map<number, number>();
  for (const wall of model.walls) {
    if (wall.thickness === null) continue;
    lengths.set(wall.thickness, (lengths.get(wall.thickness) ?? 0) + lengthOf(wall));
  }
  return [...lengths].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The width in the middle of all openings of this kind, or null when there are none. */
export function commonWidth(model: BuildingModel, kind: OpeningKind): number | null {
  const widths = model.openings
    .filter((opening) => opening.kind === kind)
    .map((opening) => opening.width)
    .sort((a, b) => a - b);
  return widths[Math.floor(widths.length / 2)] ?? null;
}

// --- Values ----------------------------------------------------------------------------------------

const BY_USER: ElementSource = { method: "user", confidence: 1, entity_ids: [], evidence: [] };

const touched = <T extends { source: ElementSource }>(element: T): T => ({
  ...element,
  source: { ...element.source, method: "user", confidence: 1 },
});

type Collections = Pick<BuildingModel, "walls" | "openings" | "columns" | "stairs" | "furniture" | "rooms">;

/** One element, or several that are changed in one pass. */
type Ids = string | ReadonlySet<string>;

function patch<K extends keyof Collections>(
  model: BuildingModel,
  key: K,
  ids: Ids,
  /** The same for all, or worked out for each. Null leaves an element as it is. */
  change: Partial<Collections[K][number]> | ((element: Collections[K][number]) => Partial<Collections[K][number]> | null),
): BuildingModel {
  const list = model[key] as Collections[K][number][];
  const among = typeof ids === "string" ? new Set([ids]) : ids;
  let changed = false;
  const next = list.map((item) => {
    const values = among.has(item.id) ? (typeof change === "function" ? change(item) : change) : null;
    if (!values) return item;
    changed = true;
    return touched({ ...item, ...values });
  });
  return changed ? { ...model, [key]: next } : model;
}

export const updateWalls = (
  model: BuildingModel,
  ids: ReadonlySet<string>,
  change: Partial<Pick<Wall, "thickness" | "height" | "classification">>,
) => patch(model, "walls", ids, change);

export const updateOpenings = (
  model: BuildingModel,
  ids: ReadonlySet<string>,
  change: Partial<Omit<Opening, "id" | "source" | "wall_id">>,
) =>
  patch(model, "openings", ids, {
    ...change,
    // Only doors swing.
    ...(change.kind && change.kind !== "door" && { swing: null }),
    ...(change.position !== undefined && { position: Math.max(0, change.position) }),
  });

/** Puts openings elsewhere in their walls, each at its own place. */
export const placeOpenings = (
  model: BuildingModel,
  places: ReadonlyMap<string, Pick<Opening, "position" | "width">>,
): BuildingModel => patch(model, "openings", new Set(places.keys()), ({ id }) => places.get(id)!);

export const updateColumn = (model: BuildingModel, ids: Ids, change: Partial<Pick<Column, "shape" | "height">>) =>
  patch(model, "columns", ids, change);

export const updateStair = (model: BuildingModel, ids: Ids, change: Partial<Pick<Stair, "up" | "height">>) =>
  patch(model, "stairs", ids, change);

/** Steps up in one flight, counted as lines across it. */
export function setSteps(model: BuildingModel, id: string, flight: number, risers: number): BuildingModel {
  const flights = findStair(model, id)?.flights;
  if (!flights?.[flight]) return model;
  return patch(model, "stairs", id, {
    flights: flights.map((item, index) => (index === flight ? { ...item, risers } : item)),
  });
}

const reshapeStair = (model: BuildingModel, id: string, shape: (stair: Stair) => Partial<Stair> | null) => {
  const stair = findStair(model, id);
  const change = stair && shape(stair);
  return change ? patch(model, "stairs", id, change) : model;
};

/** Another form in the same place. Its lines are no longer those of the drawing. */
export const setStairForm = (model: BuildingModel, id: string, form: StairForm) =>
  reshapeStair(model, id, (stair) => {
    const shape = withForm(stair, form);
    return shape && { ...shape, step_lines: null };
  });

export const turnStair = (model: BuildingModel, id: string) => reshapeStair(model, id, turned);

export const resizeStair = (model: BuildingModel, id: string, size: Partial<StairSize>) =>
  reshapeStair(model, id, (stair) => resized(stair, size));

export const updateFurniture = (
  model: BuildingModel,
  ids: ReadonlySet<string>,
  change: Partial<Pick<Furniture, "kind" | "front" | "height">>,
) => patch(model, "furniture", ids, change);

export const resizeFurniture = (model: BuildingModel, ids: Ids, size: Partial<FurnitureSize>) =>
  patch(model, "furniture", ids, (piece) => resizedPiece(piece, size));

export const turnFurniture = (model: BuildingModel, ids: Ids) => patch(model, "furniture", ids, turnedPiece);

export const updateRoom = (model: BuildingModel, ids: Ids, change: Partial<Pick<Room, "name" | "anchor">>) =>
  patch(model, "rooms", ids, change);

export const setHeights = (model: BuildingModel, change: Partial<Heights>): BuildingModel => ({
  ...model,
  heights: { ...model.heights, ...change },
});

// --- Roof ------------------------------------------------------------------------------------------

/** Puts a roof on the building, takes it away, or gives it another form. The walls follow the form again. */
export function setRoofForm(model: BuildingModel, form: RoofForm | null): BuildingModel {
  if (form === (model.roof?.form ?? null)) return model;
  const walls = model.walls.some(({ roof_side }) => roof_side)
    ? model.walls.map((wall) => ({ ...wall, roof_side: null }))
    : model.walls;
  // Nothing about its size is assumed.
  const before = model.roof ?? { pitch: null, overhang: 0, thickness: null, direction: null };
  return { ...model, walls, roof: form && { ...before, form } };
}

export const updateRoof = (model: BuildingModel, change: Partial<Omit<Roof, "form">>): BuildingModel =>
  model.roof ? { ...model, roof: { ...model.roof, ...change } } : model;

/** Chooses a slope or a gable above walls. Null: as the form of the roof has it. */
export const setRoofSide = (model: BuildingModel, ids: ReadonlySet<string>, side: Wall["roof_side"]): BuildingModel =>
  model.walls.some(({ id, roof_side }) => ids.has(id) && roof_side !== side)
    ? { ...model, walls: model.walls.map((wall) => (ids.has(wall.id) ? { ...wall, roof_side: side } : wall)) }
    : model;

/** Turns the ridge of every roof with four sides by 90°. */
export function turnRidge(model: BuildingModel, resolution: Pick<Resolution, "roofs">): BuildingModel {
  const sides = turnable(model, resolution).flat();
  const idsOf = (gable: boolean) => new Set(sides.filter((side) => side.gable === gable).flatMap(({ wall_ids }) => wall_ids));
  return setRoofSide(setRoofSide(model, idsOf(true), "slope"), idsOf(false), "gable");
}

// --- Materials -------------------------------------------------------------------------------------

/** Adds a material. Its name gets a number if there is one of that name. Null when there are too many. */
export function addMaterial(model: BuildingModel, { name, color }: Omit<Material, "id">): Added | null {
  if (isFull(model)) return null;
  const id = `material-${crypto.randomUUID().slice(0, 13)}`;
  const material: Material = { id, name: freeName(model, name), color };
  return { model: { ...model, materials: [...model.materials, material] }, id };
}

export function updateMaterial(
  model: BuildingModel,
  id: string,
  change: Partial<Pick<Material, "name" | "color">>,
): BuildingModel {
  const found = model.materials.find((material) => material.id === id);
  if (!found || Object.entries(change).every(([key, value]) => found[key as keyof Material] === value)) return model;
  return {
    ...model,
    materials: model.materials.map((material) => (material.id === id ? { ...material, ...change } : material)),
  };
}

/** Sets the material of single elements. This says nothing about whether they were found correctly. */
export function assignMaterial(model: BuildingModel, ids: ReadonlySet<string>, material: string | null): BuildingModel {
  const assign = <T extends Wall | Column | Stair | Furniture>(items: T[]): T[] =>
    items.some((item) => ids.has(item.id) && item.material !== material)
      ? items.map((item) => (ids.has(item.id) ? { ...item, material } : item))
      : items;
  const next = {
    walls: assign(model.walls),
    columns: assign(model.columns),
    stairs: assign(model.stairs),
    furniture: assign(model.furniture),
  };
  const same = (Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === model[key]);
  return same ? model : { ...model, ...next };
}

/** Sets the material of all elements of a kind that have none of their own. */
export const setFinish = (model: BuildingModel, kind: FinishKind, material: string | null): BuildingModel =>
  model.finishes[kind] === material ? model : { ...model, finishes: { ...model.finishes, [kind]: material } };

/** Removes a material. What was made of it goes back to the material of its kind, or to none. */
export function removeMaterial(model: BuildingModel, id: string): BuildingModel {
  const users = new Set(
    withMaterial(model)
      .filter(({ material }) => material === id)
      .map((item) => item.id),
  );
  const finishes = { ...model.finishes };
  for (const kind of Object.keys(finishes) as FinishKind[]) if (finishes[kind] === id) finishes[kind] = null;
  return {
    ...assignMaterial(model, users, null),
    finishes,
    materials: model.materials.filter((material) => material.id !== id),
  };
}

/** Assigns what was picked from a list. One of the common materials is added to the plan first. */
export function chooseMaterial(
  model: BuildingModel,
  choice: string,
  assign: (model: BuildingModel, id: string | null) => BuildingModel,
): BuildingModel {
  const preset = presetOf(choice);
  if (!preset) return assign(model, choice === AS_KIND ? null : choice);
  const added = addMaterial(model, preset);
  return added ? assign(added.model, added.id) : model;
}

/** Marks elements as checked by a person, without changing them. */
export function approve(model: BuildingModel, ids: ReadonlySet<string>): BuildingModel {
  let result = model;
  for (const key of ["walls", "openings", "columns", "stairs", "furniture", "rooms"] as const) {
    result = patch(result, key, ids, {});
  }
  return result;
}

/** Removes elements. The openings of a removed wall go with it. */
export function remove(model: BuildingModel, ids: ReadonlySet<string>): BuildingModel {
  const keep = ({ id }: { id: string }) => !ids.has(id);
  return {
    ...model,
    walls: model.walls.filter(keep),
    openings: model.openings.filter((opening) => keep(opening) && !ids.has(opening.wall_id)),
    columns: model.columns.filter(keep),
    stairs: model.stairs.filter(keep),
    furniture: model.furniture.filter(keep),
    rooms: model.rooms.filter(keep),
  };
}

// --- Moving walls ----------------------------------------------------------------------------------

const other = (side: Side): Side => (side === "start" ? "end" : "start");

const lineOf = ({ start, end, bulge }: Wall): Ends => ({ start, end, bulge });

/** Whether `point` lies on the wall, but not at one of its ends. */
function isInside(line: Ends, point: Point, near: number): boolean {
  const position = along(line, point);
  return Math.abs(beside(line, point)) <= near && position > near && position < lengthOf(line) - near;
}

/**
 * Gives walls new ends. Walls that end on the side of a changed wall follow it, and openings stay where
 * they are in the plan. Returns null when a wall would vanish.
 */
function reshape(model: BuildingModel, changes: ReadonlyMap<string, Ends>): BuildingModel | null {
  const near = tolerance(model);
  const all = new Map(changes);
  for (const wall of model.walls) {
    if (changes.has(wall.id)) continue;
    let ends = lineOf(wall);
    for (const side of ["start", "end"] as const) {
      for (const [id, changed] of changes) {
        const before = findWall(model, id);
        if (!before || !isInside(before, wall[side], near)) continue;
        const position = along(before, wall[side]);
        // The same place on a wall that is bent now, as far along it as before.
        const place = arcOf(changed) ? pointAt(changed, (position / lengthOf(before)) * lengthOf(changed)) : null;
        const follow = crossing(wall, changed, place ?? undefined) ?? place ?? pointAt(changed, along(changed, wall[side]));
        if (distance(follow, wall[side]) > near / 1000) ends = withEnd(ends, side, follow);
      }
    }
    if (ends.start === wall.start && ends.end === wall.end) continue;
    if (dot(direction(ends), direction(wall)) < 0.5) return null;
    all.set(wall.id, ends);
  }
  for (const ends of all.values()) if (lengthOf(ends) <= near) return null;

  return {
    ...model,
    walls: model.walls.map((wall) => {
      const ends = all.get(wall.id);
      if (!ends) return wall;
      // Walls that only follow keep saying how they were found.
      return changes.has(wall.id) ? touched({ ...wall, ...ends }) : { ...wall, ...ends };
    }),
    openings: model.openings.map((opening) => {
      const ends = all.get(opening.wall_id);
      const wall = ends && findWall(model, opening.wall_id);
      if (!ends || !wall) return opening;
      const place = pointAt(wall, opening.position);
      if ((ends.bulge ?? 0) !== wall.bulge && Math.abs(beside(ends, place)) > near) {
        // A wall that is bent takes its openings along.
        const length = lengthOf(ends);
        const share = (opening.position / lengthOf(wall)) * length;
        const position = opening.width <= length ? fitPosition({ ...wall, ...ends }, share, opening.width) : share;
        return { ...opening, position };
      }
      return { ...opening, position: Math.max(0, along(ends, place)) };
    }),
  };
}

/** The ends of other walls at `point`. */
function endsAt(model: BuildingModel, point: Point, except: ReadonlySet<string>): { wall: Wall; side: Side }[] {
  const near = tolerance(model);
  return model.walls.flatMap((wall) =>
    except.has(wall.id)
      ? []
      : (["start", "end"] as const)
          .filter((side) => distance(wall[side], point) <= near)
          .map((side) => ({ wall, side })),
  );
}

/** Moves one end of a wall. Walls that meet there come along, unless `alone`. A curve keeps its form. */
export function moveWallEnd(
  model: BuildingModel,
  id: string,
  side: Side,
  target: Point,
  alone = false,
): BuildingModel {
  const wall = findWall(model, id);
  if (!wall) return model;
  const changes = new Map<string, Ends>([[id, withEnd(lineOf(wall), side, target)]]);
  for (const neighbour of alone ? [] : endsAt(model, wall[side], new Set([id]))) {
    changes.set(neighbour.wall.id, withEnd(lineOf(neighbour.wall), neighbour.side, target));
  }
  return reshape(model, changes) ?? model;
}

/**
 * Bends a wall between its ends, which stay where they are. See `Wall.bulge`: 0 makes it straight, and it
 * cannot be more than half a circle.
 */
export function bendWall(model: BuildingModel, id: string, bulge: number): BuildingModel {
  const wall = findWall(model, id);
  const next = Math.abs(bulge) < 1e-6 ? 0 : Math.max(-1, Math.min(1, bulge));
  if (!wall || next === wall.bulge) return model;
  return reshape(model, new Map([[id, { start: wall.start, end: wall.end, bulge: next }]])) ?? model;
}

/** Where a line goes at one of its ends, seen from start to end. */
const directionOf = (line: Ends, side: Side) => directionAt(line, side === "start" ? 0 : lengthOf(line));

const isAlong = (a: Point, b: Point) => Math.abs(cross(a, b)) < 0.025;

/** The bulges with which a wall runs on smoothly into the walls that it meets. */
export function smoothBulges(model: BuildingModel, id: string): number[] {
  const wall = findWall(model, id);
  if (!wall) return [];
  const chord = direction(wall);
  return (["start", "end"] as const).flatMap((side) =>
    endsAt(model, wall[side], new Set([id])).flatMap((item) => {
      // The other wall, seen in the direction that this one runs.
      const way = scaled(directionOf(item.wall, item.side), item.side === side ? -1 : 1);
      const [from, to] = side === "start" ? [way, chord] : [chord, way];
      const angle = Math.atan2(cross(from, to), dot(from, to));
      return Math.abs(angle) > 0.02 && Math.abs(angle) <= Math.PI / 2 + 1e-9 ? [Math.max(-1, Math.min(1, Math.tan(angle / 2)))] : [];
    }),
  );
}

/** The wall together with those that continue it in a straight line. */
function straightRun(model: BuildingModel, wall: Wall): Set<string> {
  const run = new Set([wall.id]);
  const open: Wall[] = [wall];
  for (let current = open.pop(); current; current = open.pop()) {
    for (const side of ["start", "end"] as const) {
      for (const next of endsAt(model, current[side], run)) {
        if (!isParallel(next.wall, wall)) continue;
        run.add(next.wall.id);
        open.push(next.wall);
      }
    }
  }
  return run;
}

/**
 * Moves walls of one straight line, or one curved wall, sideways: to the left when `offset` is positive.
 * Walls that they meet become longer or shorter, but keep their direction. For a curved wall, sideways
 * means square to the line between its ends, so that it still fits the walls that it meets.
 */
export function offsetWalls(model: BuildingModel, ids: ReadonlySet<string>, offset: number): BuildingModel {
  const walls = model.walls.filter((wall) => ids.has(wall.id));
  const [first] = walls;
  if (!first || !offset) return model;
  const near = tolerance(model);
  const shift = scaled(leftOf(direction(first)), offset);
  const line: Ends = { start: add(first.start, shift), end: add(first.end, shift) };

  const changes = new Map<string, Ends>();
  const set = (wall: Wall, side: Side, point: Point) => {
    const before = changes.get(wall.id) ?? lineOf(wall);
    changes.set(wall.id, ids.has(wall.id) ? { ...before, [side]: point } : withEnd(before, side, point));
  };
  for (const wall of walls) {
    for (const side of ["start", "end"] as const) {
      const point = wall[side];
      const place = (carrier: Ends) => crossing(carrier, line, point) ?? add(point, shift);
      const others = endsAt(model, point, ids);
      const curves = others.filter((item) => arcOf(item.wall) && isAlong(directionOf(item.wall, item.side), direction(line)));
      const carriers = others.filter((item) => !isParallel(item.wall, line) && !curves.includes(item));
      const [only] = carriers;
      if (!only) {
        const through = model.walls.find(
          (item) => !ids.has(item.id) && !isParallel(item, line) && isInside(item, point, near),
        );
        set(wall, side, through ? place(through) : add(point, shift));
        for (const curve of curves) {
          // A round corner moves as a whole if the wall behind it runs in that direction.
          const far = other(curve.side);
          const behind = endsAt(model, curve.wall[far], new Set([...ids, curve.wall.id]));
          const whole = behind.every((item) => isAlong(directionOf(item.wall, item.side), leftOf(direction(line))));
          const moved = (end: Side) => (whole || end === curve.side ? add(curve.wall[end], shift) : curve.wall[end]);
          changes.set(curve.wall.id, { start: moved("start"), end: moved("end"), bulge: curve.wall.bulge });
          if (whole) for (const item of behind) set(item.wall, item.side, moved(far));
        }
        continue;
      }
      const inside = carriers.find((item) => isInside(item.wall, place(item.wall), near));
      const target = place((inside ?? only).wall);
      set(wall, side, target);
      // A wall that nothing else holds in place moves its end. Otherwise it only grows.
      if (others.length === 1 || !inside) set(only.wall, only.side, target);
    }
  }
  for (const [id, ends] of changes) {
    const before = findWall(model, id)!;
    if (dot(direction(ends), direction(before)) < 0.5) return model;
  }
  return reshape(model, changes) ?? model;
}

/**
 * Gives a wall a length by moving one of its ends. The wall that crosses it there moves along in parallel,
 * so a room keeps its square corners. A curved wall goes on around the same circle.
 */
export function setWallLength(model: BuildingModel, id: string, length: number, moving: Side): BuildingModel {
  const wall = findWall(model, id);
  if (!wall || !(length > 0)) return model;
  const arc = arcOf(wall);
  if (arc) {
    // It cannot be more than half a circle.
    if (length > arc.radius * Math.PI * (1 + 1e-9)) return model;
    return moveWallEnd(model, id, moving, pointAt(wall, moving === "end" ? length : lengthOf(wall) - length));
  }
  const fixed = wall[other(moving)];
  const target = add(fixed, scaled(direction({ start: fixed, end: wall[moving] }), length));
  const near = tolerance(model);
  const corner = endsAt(model, wall[moving], new Set([id])).find((item) => !isParallel(item.wall, wall));
  const across =
    corner?.wall ??
    model.walls.find(
      (item) => item.id !== id && !arcOf(item) && !isParallel(item, wall) && isInside(item, wall[moving], near),
    );
  if (!across) return moveWallEnd(model, id, moving, target);
  if (corner && arcOf(across)) {
    // Behind a round corner, the next wall is the one that crosses.
    const far = across[other(corner.side)];
    const next = endsAt(model, far, new Set([across.id])).find((item) => !arcOf(item.wall) && !isParallel(item.wall, wall));
    if (next && isAlong(directionOf(across, corner.side), direction(wall))) {
      const by = subtract(target, wall[moving]);
      return offsetWalls(model, straightRun(model, next.wall), beside(next.wall, add(far, by)));
    }
    return offsetWalls(model, new Set([across.id]), beside(chordOf(across), target));
  }
  return offsetWalls(model, straightRun(model, across), beside(across, target));
}

/** Moves columns, stairs, furniture and the names of rooms. Walls and openings stay where they are. */
export function moveElement(model: BuildingModel, ids: Ids, by: Point): BuildingModel {
  const moved = patch(model, "columns", ids, ({ shape }) => ({ shape: shiftedShape(shape, by) }));
  const placed = patch(moved, "furniture", ids, ({ shape }) => ({ shape: shiftedShape(shape, by) }));
  const climbed = patch(placed, "stairs", ids, (stair) => shifted(stair, by));
  return patch(climbed, "rooms", ids, ({ anchor }) => ({ anchor: add(anchor, by) }));
}

// --- New elements ----------------------------------------------------------------------------------

const newId = (kind: ElementKind) => `${kind}-${crypto.randomUUID().slice(0, 13)}`;

/** Adds an element and returns its ID as well, so that it can be selected. */
export type Added = { model: BuildingModel; id: string };

/**
 * Adds a wall. Where it ends within the thickness of another wall, both are made to meet on their centre
 * lines, because people draw along the faces they see.
 */
export function addWall(model: BuildingModel, line: Ends, thickness: number | null): Added | null {
  const near = tolerance(model);
  if (lengthOf(line) <= near) return null;
  const ends: Ends = { ...line };
  const joined = new Map<string, Ends>();
  for (const side of ["start", "end"] as const) {
    let best: { point: Point; away: number; wall: Wall; corner: Side | null } | null = null;
    for (const wall of model.walls) {
      const reach = ((thickness ?? 0) + (wall.thickness ?? 0)) * 0.75 + near;
      const point = crossing(line, wall, line[side]);
      if (!point || distance(point, line[side]) > reach) continue;
      const position = along(wall, point);
      if (position < -reach || position > lengthOf(wall) + reach) continue;
      const corner =
        distance(point, wall.start) <= reach ? "start" : distance(point, wall.end) <= reach ? "end" : null;
      const away = distance(point, line[side]);
      if (!best || away < best.away) best = { point, away, wall, corner };
    }
    if (!best) continue;
    const { wall, corner, point } = best;
    if (corner && endsAt(model, wall[corner], new Set([wall.id])).length > 0) {
      // An existing corner stays where it is.
      if (Math.abs(beside(line, wall[corner])) <= near) ends[side] = wall[corner];
      else ends[side] = point;
      continue;
    }
    ends[side] = point;
    if (corner && !isInside(wall, point, near)) {
      joined.set(wall.id, withEnd(joined.get(wall.id) ?? lineOf(wall), corner, point));
    }
  }
  if (dot(direction(ends), direction(line)) < 0.5 || lengthOf(ends) <= near) return null;
  const base = joined.size ? (reshape(model, joined) ?? model) : model;
  const id = newId("wall");
  const wall: Wall = {
    id,
    start: ends.start,
    end: ends.end,
    bulge: 0,
    thickness,
    height: null,
    classification: null,
    roof_side: null,
    material: null,
    source: BY_USER,
  };
  return { model: { ...base, walls: [...base.walls, wall] }, id };
}

/** Keeps an opening within its wall, if it fits at all. */
export const fitPosition = (wall: Wall, position: number, width: number) =>
  Math.max(width / 2, Math.min(lengthOf(wall) - width / 2, position));

export function addOpening(
  model: BuildingModel,
  kind: OpeningKind,
  wallId: string,
  position: number,
  width: number,
): Added | null {
  const wall = findWall(model, wallId);
  if (!wall || width > lengthOf(wall)) return null;
  const id = newId("opening");
  const opening: Opening = {
    id,
    kind,
    wall_id: wallId,
    position: fitPosition(wall, position, width),
    width,
    height: null,
    sill: null,
    swing: kind === "door" ? { hinge: "start", side: "left" } : null,
    source: BY_USER,
  };
  return { model: { ...model, openings: [...model.openings, opening] }, id };
}

export function addColumn(model: BuildingModel, shape: Column["shape"]): Added {
  const id = newId("column");
  const column: Column = { id, shape, height: null, material: null, source: BY_USER };
  return { model: { ...model, columns: [...model.columns, column] }, id };
}

/** Adds a straight stair in a rectangle. Its steps and which way is up are not made up. */
export function addStair(model: BuildingModel, place: Point[]): Added | null {
  const shape = straightIn(place);
  if (!shape) return null;
  const id = newId("stair");
  const stair: Stair = { id, ...shape, step_lines: null, up: null, height: null, material: null, source: BY_USER };
  return { model: { ...model, stairs: [...model.stairs, stair] }, id };
}

/** Adds a piece of furniture. Its height and its front are not made up. */
export function addFurniture(model: BuildingModel, shape: Furniture["shape"], kind: FurnitureKind): Added | null {
  if (model.furniture.length >= MODEL_LIMITS.furniture) return null;
  const id = newId("furniture");
  const piece: Furniture = { id, kind, shape, front: null, height: null, material: null, source: BY_USER };
  return { model: { ...model, furniture: [...model.furniture, piece] }, id };
}

export function addRoom(model: BuildingModel, name: string, anchor: Point): Added {
  const id = newId("room");
  const room: Room = { id, name, anchor, source: BY_USER };
  return { model: { ...model, rooms: [...model.rooms, room] }, id };
}

