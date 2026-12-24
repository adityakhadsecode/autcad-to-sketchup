/**
 * Applies changes that the AI suggests. They go through the same functions as those of a person, and a
 * change that these cannot make, or that would not fit, is left out with a reason. Pure, so that a
 * suggestion can be shown before anybody agrees to it.
 */
import {
  type Amount,
  type BuildingModel,
  type FinishKind,
  type FurnitureKind,
  type Heights,
  MATERIAL_PRESETS,
  type MaterialChoice,
  type Opening,
  type OpeningKind,
  type PlanEdit,
  type Point,
  type Resolution,
  type Roof,
  type Wall,
} from "@planform/shared";
import { formatNumber, lengthInput, plural } from "@/lib/format";
import {
  type ElementKind,
  type ModelElement,
  addMaterial,
  assignMaterial,
  elementsOf,
  findWall,
  fitPosition,
  moveElement,
  offsetWalls,
  placeOpenings,
  remove,
  resizeFurniture,
  setFinish,
  setHeights,
  setRoofForm,
  setRoofSide,
  setSteps,
  tolerance,
  turnFurniture,
  turnRidge,
  updateColumn,
  updateFurniture,
  updateOpenings,
  updateRoof,
  updateRoom,
  updateStair,
  updateWalls,
} from "./edit";
import { canResize, sizeOf } from "./furniture";
import { beside, direction, directionAt, dot, isParallel, leftOf, lengthOf } from "./lines";
import { FINISH_NAMES, findMaterial, isFull, wallKind, withMaterial } from "./materials";
import { FURNITURE_NAMES } from "./names";
import { ROOF_NAMES, hasSides, lowSide, lowSides, sideAbove, turnable } from "./roof";

/** One entry of a suggestion, in words. */
export interface SuggestedChange {
  title: string;
  /** What changes, such as "Width 800 → 900 mm". Empty when nothing would. */
  details: string[];
  /** Why all or some of it cannot be done. */
  problems: string[];
  /** The elements it is about, for showing them. */
  ids: string[];
  /** Colour of the material, if it is about one. */
  color: string | null;
  removes: boolean;
}

interface Result {
  model: BuildingModel;
  changes: SuggestedChange[];
}

type Edit<K extends PlanEdit["do"]> = Extract<PlanEdit, { do: K }>;
type Context = Pick<Resolution, "walls" | "roofs">;

/** Applies all changes in their order, except those in `skipped`, and says what each one does. */
export function applyEdits(
  model: BuildingModel,
  resolution: Context,
  edits: readonly PlanEdit[],
  skipped: ReadonlySet<number> = new Set(),
): Result {
  let current = model;
  const changes = edits.map((edit, index) => {
    const draft = new Draft(current, resolution);
    draft.apply(edit);
    const change = draft.describe();
    // Nothing happens that is not said.
    if (!skipped.has(index) && change.details.length) current = draft.model;
    return change;
  });
  return { model: current, changes };
}

/** Walls to move, times walls of the plan. Keeps the page from standing still for more than a moment. */
const MAX_WALL_WORK = 1_000_000;

const VECTORS: Record<Edit<"move">["direction"], Point> = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] };
const DIRECTION_NAMES = { left: "to the left", right: "to the right", up: "upwards", down: "downwards" };

const NOUNS: Record<Exclude<ElementKind, "opening">, [one: string, many: string]> = {
  wall: ["wall", "walls"],
  column: ["column", "columns"],
  stair: ["stair", "stairs"],
  furniture: ["piece of furniture", "pieces of furniture"],
  room: ["room", "rooms"],
};
const OPENING_NOUNS: Record<OpeningKind, [one: string, many: string]> = {
  door: ["door", "doors"],
  window: ["window", "windows"],
  opening: ["open passage", "open passages"],
};

type StoreyHeight = Exclude<keyof Heights, "furniture">;
const HEIGHT_NAMES: Record<StoreyHeight, string> = {
  wall: "Storey height",
  door: "Door height",
  window_sill: "Window sills",
  window_head: "Window tops",
  opening: "Passage height",
  slab: "Floor slab",
  stair: "Stairs climb",
  stair_slab: "Stair slab",
};

const lowerCase = ([one, many]: [string, string]): [string, string] => [one.toLowerCase(), many.toLowerCase()];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "3 walls", or "Kitchen" for a single room. */
function titleOf(items: readonly ModelElement[]): string {
  const [first] = items;
  if (!first) return "Elements";
  if (items.length === 1 && first.kind === "room") return first.element.name;
  const nouns = (item: ModelElement): [string, string] => {
    if (item.kind === "opening") return OPENING_NOUNS[item.element.kind];
    if (item.kind === "furniture" && item.element.kind !== "other") {
      return lowerCase(FURNITURE_NAMES[item.element.kind]);
    }
    return NOUNS[item.kind];
  };
  const [one, many] = nouns(first);
  if (items.every((item) => nouns(item)[0] === one)) {
    return items.length === 1 ? capital(one) : `${formatNumber(items.length)} ${many}`;
  }
  if (items.every(({ kind }) => kind === first.kind)) {
    return first.kind === "opening" ? plural(items.length, "opening") : `${formatNumber(items.length)} ${NOUNS.furniture[1]}`;
  }
  return plural(items.length, "element");
}

/** Works on one entry: collects the new model, and what there is to say about it. */
class Draft {
  private title = "";
  private readonly details: string[] = [];
  /** Reasons, and how many elements each of them holds back. */
  private readonly refused = new Map<string, number>();
  private readonly notes: string[] = [];
  private items: ModelElement[] = [];
  private color: string | null = null;
  private removes = false;

  constructor(
    public model: BuildingModel,
    private readonly resolution: Context,
  ) {}

  describe(): SuggestedChange {
    const total = this.items.length;
    const problems = [...this.refused].map(([reason, count]) =>
      count >= total ? `${capital(reason)}.` : `${formatNumber(count)} of ${formatNumber(total)} stay as they are: ${reason}.`,
    );
    return {
      title: this.title,
      details: this.details,
      problems: [...problems, ...this.notes],
      ids: this.items.map(({ element }) => element.id),
      color: this.color,
      removes: this.removes,
    };
  }

  apply(edit: PlanEdit): void {
    if ("targets" in edit && edit.targets) {
      const elements = elementsOf(this.model);
      this.items = edit.targets.flatMap((id) => elements.get(id) ?? []);
      this.title = titleOf(this.items);
      if (!this.items.length) {
        this.notes.push("No longer in the plan.");
        return;
      }
    }
    switch (edit.do) {
      case "walls":
        return this.walls(edit);
      case "openings":
        return this.openings(edit);
      case "columns":
        return this.heightsOf("column", edit.height, this.model.heights.wall, "as the storey");
      case "stairs":
        return this.stairs(edit);
      case "furniture":
        return this.furniture(edit);
      case "rename":
        return this.rename(edit);
      case "move":
        return this.move(edit);
      case "remove":
        return this.remove();
      case "material":
        return this.material(edit);
      case "heights":
        return this.heights(edit);
      case "roof":
        return this.roof(edit);
    }
  }

  // --- Helpers ---

  private of<K extends ElementKind>(kind: K) {
    type Found = Extract<ModelElement, { kind: K }>["element"];
    return this.items.flatMap((item) => (item.kind === kind ? [item.element as Found] : []));
  }

  private refuse(reason: string, count = 1): void {
    this.refused.set(reason, (this.refused.get(reason) ?? 0) + count);
  }

  private length = (value: number) => lengthInput(value, this.model.unit);

  /** "Width 800 → 900 mm". Different values before are listed, or given as a range. */
  private change(label: string, before: readonly (string | number)[], after: readonly (string | number)[], sign = ""): void {
    // Nothing has another value than it should have.
    if (!before.length) return;
    const list = (values: readonly (string | number)[]) => {
      const texts = [...new Set(values.map((value) => (typeof value === "number" ? this.length(value) : value)))];
      if (texts.length <= 3) return texts.join(", ");
      const numbers = values.filter((value) => typeof value === "number");
      return numbers.length === values.length
        ? `${this.length(Math.min(...numbers))} to ${this.length(Math.max(...numbers))}`
        : "different";
    };
    const hasNumber = (values: readonly (string | number)[]) => values.some((value) => typeof value === "number");
    const [from, to] = [list(before), list(after)];
    if (from === to) return;
    // The unit is said once, behind the last size.
    const [first, second] = hasNumber(after) ? ["", sign] : hasNumber(before) ? [sign, ""] : ["", ""];
    this.details.push(`${label} ${from}${first} → ${to}${second}`);
  }

  private changeLength(label: string, before: readonly (string | number)[], after: readonly (string | number)[]): void {
    this.change(label, before, after, ` ${this.model.unit}`);
  }

  /** The length that is asked for, or a reason why there is none. */
  private result({ change, value }: Amount, before: number | null, allowZero = false): number | string {
    if (change !== "set" && before === null) return "the size is not known yet, so it cannot become larger or smaller";
    const after = change === "set" ? value : change === "add" ? before! + value : before! - value;
    if (after < 0 || (after === 0 && !allowZero)) return "nothing would be left";
    return Number(after.toPrecision(12));
  }

  /** Changes a length of several elements. Those that get the same value are changed together. */
  private lengths<T extends { id: string }>(
    label: string,
    items: readonly T[],
    amount: Amount | null,
    { read, usual = () => null, none, allowZero, refuse, write }: {
      read: (item: T) => number | null;
      /** What counts as long as an element has no value of its own. */
      usual?: (item: T) => number | null;
      /** What it means to have no value. */
      none: string;
      allowZero?: boolean;
      refuse?: (item: T, value: number) => string | null;
      write: (model: BuildingModel, ids: ReadonlySet<string>, value: number | null) => BuildingModel;
    },
  ): void {
    const before: (string | number)[] = [];
    const after: (string | number)[] = [];
    const groups = new Map<number | null, Set<string>>();
    for (const item of items) {
      const own = read(item);
      const result = amount && this.result(amount, own ?? usual(item), allowZero);
      const reason = typeof result === "string" ? result : result === null ? null : (refuse?.(item, result) ?? null);
      if (reason !== null) {
        this.refuse(reason);
        continue;
      }
      const value = result as number | null;
      if (own === value) continue;
      before.push(own ?? none);
      after.push(value ?? none);
      const ids = groups.get(value);
      if (ids) ids.add(item.id);
      else groups.set(value, new Set([item.id]));
    }
    for (const [value, ids] of groups) this.model = write(this.model, ids, value);
    if (before.length) this.changeLength(label, before, after);
  }

  private heightsOf(
    kind: "wall" | "column" | "stair" | "furniture",
    amount: Amount | null | undefined,
    usual: number | null | ((kind: FurnitureKind) => number | null),
    none: string,
  ): void {
    if (amount === undefined) return;
    this.lengths<{ id: string; height: number | null; kind?: FurnitureKind }>("Height", this.of(kind), amount, {
      read: ({ height }) => height,
      usual: (item) => (typeof usual === "function" ? usual(item.kind!) : usual),
      none,
      write: (model, ids, height) => {
        if (kind === "wall") return updateWalls(model, ids, { height });
        if (kind === "furniture") return updateFurniture(model, ids, { height });
        return (kind === "column" ? updateColumn : updateStair)(model, ids, { height });
      },
    });
  }

  // --- Elements ---

  private walls({ thickness, height, position, roof_above: above }: Edit<"walls">): void {
    const walls = this.of("wall");
    if (thickness) {
      this.lengths("Thickness", walls, thickness, {
        read: (wall) => wall.thickness,
        none: "unknown",
        write: (model, ids, value) => updateWalls(model, ids, { thickness: value }),
      });
    }
    this.heightsOf("wall", height, this.model.heights.wall, "as the storey");
    if (position !== undefined) {
      const changing = walls.filter(({ classification }) => classification !== position);
      const name = (value: Wall["classification"]) => value ?? "from the plan";
      this.change("Position", changing.map(({ classification }) => name(classification)), [name(position)], "");
      if (changing.length) {
        this.model = updateWalls(this.model, new Set(changing.map(({ id }) => id)), { classification: position });
      }
    }
    if (above !== undefined) this.roofAbove(walls, above);
  }

  private roofAbove(walls: readonly Wall[], wanted: Wall["roof_side"]): void {
    if (!hasSides(this.model.roof)) {
      this.refuse("only a gable or hip roof has slopes and gables", walls.length);
      return;
    }
    const ids = new Set<string>();
    for (const { id } of walls) {
      const side = sideAbove(this.resolution, id);
      if (!side) this.refuse("the roof has no side above it");
      else if (wanted === "gable" && !side.can_be_gable) this.refuse("a gable needs a corner that points outwards at both ends");
      // Walls in one line are under the same slope.
      else for (const wall of side.wall_ids) ids.add(wall);
    }
    const name = (value: Wall["roof_side"]) => value ?? "as the form";
    const changing = this.model.walls.filter(({ id, roof_side }) => ids.has(id) && roof_side !== wanted);
    if (changing.length) this.change("Roof above", changing.map(({ roof_side }) => name(roof_side)), [name(wanted)], "");
    this.model = setRoofSide(this.model, ids, wanted);
  }

  private openings({ kind, width, height, sill, swap_hinges, swap_side }: Edit<"openings">): void {
    const openings = this.of("opening");
    if (kind) {
      const changing = openings.filter((opening) => opening.kind !== kind);
      const name = (value: OpeningKind) => OPENING_NOUNS[value][0];
      this.change("Kind", changing.map((opening) => name(opening.kind)), [name(kind)], "");
      if (changing.length) this.model = updateOpenings(this.model, new Set(changing.map(({ id }) => id)), { kind });
    }
    if (width) this.widen(openings, width);
    const { heights } = this.model;
    const now = (opening: Opening) => kind ?? opening.kind;
    if (height !== undefined) {
      this.lengths("Height", openings, height, {
        read: (opening) => opening.height,
        usual: (opening) => {
          if (now(opening) !== "window") return now(opening) === "door" ? heights.door : heights.opening;
          const from = opening.sill ?? heights.window_sill;
          return heights.window_head === null || from === null ? null : heights.window_head - from;
        },
        none: "as set",
        write: (model, ids, value) => updateOpenings(model, ids, { height: value }),
      });
    }
    if (sill !== undefined) {
      const windows = openings.filter((opening) => now(opening) === "window");
      if (windows.length < openings.length) this.refuse("only windows have a sill", openings.length - windows.length);
      this.lengths("Sill height", windows, sill, {
        read: (opening) => opening.sill,
        usual: () => heights.window_sill,
        none: "as set",
        allowZero: true,
        write: (model, ids, value) => updateOpenings(model, ids, { sill: value }),
      });
    }
    if (swap_hinges || swap_side) this.swing(openings, Boolean(swap_hinges), Boolean(swap_side));
  }

  private widen(openings: readonly Opening[], amount: Amount): void {
    const { places, byWall } = placesOf(this.model);
    const near = tolerance(this.model);
    const [before, after]: [number[], number[]] = [[], []];
    const changed = new Map<string, Place>();
    for (const { id, wall_id } of openings) {
      const place = places.get(id)!;
      const width = this.result(amount, place.width);
      const wall = findWall(this.model, wall_id);
      if (typeof width === "string" || !wall) {
        this.refuse(typeof width === "string" ? width : "its wall is missing");
        continue;
      }
      if (width === place.width) continue;
      if (width > lengthOf(wall)) {
        this.refuse("the wall is too short");
        continue;
      }
      // The middle stays where it is, unless the end of the wall is in the way.
      const position = fitPosition(wall, place.position, width);
      if (width > place.width && overlaps(byWall.get(wall_id)!, { ...place, position, width }, near)) {
        this.refuse("another door or window is in the way");
        continue;
      }
      before.push(place.width);
      after.push(width);
      changed.set(id, Object.assign(place, { position, width }));
    }
    this.model = placeOpenings(this.model, changed);
    if (before.length) this.changeLength("Width", before, after);
  }

  private swing(openings: readonly Opening[], hinges: boolean, sides: boolean): void {
    let count = 0;
    for (const { id, swing } of openings) {
      if (!swing) {
        this.refuse("the drawing does not show how it opens");
        continue;
      }
      const hinge = hinges && swing.hinge !== "both" ? (swing.hinge === "start" ? "end" : "start") : swing.hinge;
      const side = sides ? (swing.side === "left" ? "right" : "left") : swing.side;
      if (hinge === swing.hinge && side === swing.side) this.refuse("it has hinges on both ends");
      else {
        this.model = updateOpenings(this.model, new Set([id]), { swing: { hinge, side } });
        count++;
      }
    }
    if (count && hinges) this.details.push("Hinges at the other end");
    if (count && sides) this.details.push("Opens to the other side");
  }

  private stairs({ steps, height, reverse }: Edit<"stairs">): void {
    const stairs = this.of("stair");
    if (steps !== undefined) {
      const before: string[] = [];
      for (const { id, flights } of stairs) {
        const [flight, ...others] = flights;
        if (!flight || others.length) this.refuse("steps can only be set here for a stair with one flight");
        else if (flight.risers !== steps) {
          this.model = setSteps(this.model, id, 0, steps);
          before.push(flight.risers === null ? "not counted" : String(flight.risers));
        }
      }
      if (before.length) this.change("Steps", before, [String(steps)], "");
    }
    this.heightsOf("stair", height, this.model.heights.stair, "as set");
    if (reverse) {
      let count = 0;
      for (const { id, up } of stairs) {
        if (!up) this.refuse("the drawing does not show which way is up");
        else {
          this.model = updateStair(this.model, id, { up: up === "forward" ? "backward" : "forward" });
          count++;
        }
      }
      if (count) this.details.push("Goes up the other way");
    }
  }

  private furniture({ kind, width, depth, height, turns }: Edit<"furniture">): void {
    const pieces = this.of("furniture");
    if (kind) {
      const changing = pieces.filter((piece) => piece.kind !== kind);
      const name = (value: FurnitureKind) => FURNITURE_NAMES[value][0].toLowerCase();
      this.change("Kind", changing.map((piece) => name(piece.kind)), [name(kind)], "");
      if (changing.length) this.model = updateFurniture(this.model, new Set(changing.map(({ id }) => id)), { kind });
    }
    const resize = (label: string, side: "width" | "depth", amount: Amount) =>
      this.lengths(label, pieces, amount, {
        read: (piece) => Number(sizeOf(piece)[side].toPrecision(12)),
        none: "",
        refuse: (piece) => (canResize(piece) ? null : "the shape of a corner cannot be stretched"),
        write: (model, ids, value) => resizeFurniture(model, ids, { [side]: value! }),
      });
    if (width) resize("Width", "width", width);
    if (depth) resize("Depth", "depth", depth);
    this.heightsOf("furniture", height, (piece) => this.model.heights.furniture[kind ?? piece], "as set");
    if (turns) {
      const ids = new Set(pieces.map(({ id }) => id));
      for (let index = 0; index < turns; index++) this.model = turnFurniture(this.model, ids);
      this.details.push(turns === 2 ? "Turn by 180°" : `Turn by 90° to the ${turns === 1 ? "left" : "right"}`);
    }
  }

  private rename({ name }: Edit<"rename">): void {
    const rooms = this.of("room").filter((room) => room.name !== name);
    this.model = updateRoom(this.model, new Set(rooms.map(({ id }) => id)), { name });
    if (rooms.length) this.change("Name", rooms.map((room) => `“${room.name}”`), [`“${name}”`], "");
  }

  private move({ direction: way, distance }: Edit<"move">): void {
    const vector = VECTORS[way];
    const by = distance.value;
    if (!by) return;
    let moved = this.moveWalls(vector, by);
    moved += this.moveOpenings(vector, by);
    const others = this.items.filter(({ kind }) => kind !== "wall" && kind !== "opening");
    if (others.length) {
      this.model = moveElement(this.model, new Set(others.map(({ element }) => element.id)), [vector[0] * by, vector[1] * by]);
      moved += others.length;
    }
    if (moved) this.details.push(`Move by ${this.length(by)} ${this.model.unit} ${DIRECTION_NAMES[way]}`);
  }

  /** Returns how many could be moved. */
  private moveWalls(vector: Point, by: number): number {
    const all = this.of("wall");
    // Each end is compared with all other walls, because those that end there are pulled along.
    if (all.length * this.model.walls.length > MAX_WALL_WORK) {
      this.refuse("these are too many walls to move at once", all.length);
      return 0;
    }
    let moved = 0;
    for (const walls of straightLines(all, tolerance(this.model))) {
      const left = dot(leftOf(direction(walls[0]!)), vector);
      const next = offsetWalls(this.model, new Set(walls.map(({ id }) => id)), Math.sign(left) * by);
      if (Math.abs(left) < 0.5) this.refuse("a wall can only move sideways", walls.length);
      else if (next === this.model) this.refuse("it cannot go that far", walls.length);
      else {
        this.model = next;
        moved += walls.length;
      }
    }
    return moved;
  }

  private moveOpenings(vector: Point, by: number): number {
    const near = tolerance(this.model);
    // Their walls may have moved just now.
    const { places, byWall } = placesOf(this.model);
    const changed = new Map<string, Place>();
    // Those in front go first, so that they make room for the ones behind them.
    const ahead = this.of("opening").flatMap(({ id }) => {
      const place = places.get(id);
      const wall = place && findWall(this.model, place.wall_id);
      return wall ? [{ place, wall, forward: dot(directionAt(wall, place.position), vector) }] : [];
    });
    ahead.sort((a, b) => Math.sign(b.forward) * b.place.position - Math.sign(a.forward) * a.place.position);
    for (const { place, wall, forward } of ahead) {
      const position = place.position + Math.sign(forward) * by;
      if (Math.abs(forward) < 0.5) this.refuse("a door or window can only move along its wall");
      else if (Math.abs(fitPosition(wall, position, place.width) - position) > near) this.refuse("its wall ends before that");
      else if (overlaps(byWall.get(place.wall_id)!, { ...place, position }, near)) {
        this.refuse("another door or window is in the way");
      } else changed.set(place.id, Object.assign(place, { position }));
    }
    this.model = placeOpenings(this.model, changed);
    return changed.size;
  }

  private remove(): void {
    const ids = new Set(this.items.map(({ element }) => element.id));
    const others = this.model.openings.filter(({ id, wall_id }) => ids.has(wall_id) && !ids.has(id)).length;
    this.removes = true;
    this.model = remove(this.model, ids);
    const names = this.items.every(({ kind }) => kind === "room");
    this.details.push(names ? "Delete the name" : "Delete");
    if (others) this.details.push(`Also ${plural(others, "opening")} in ${ids.size === 1 ? "it" : "them"}`);
  }

  // --- The whole plan ---

  private material({ targets, kinds: wanted, material }: Edit<"material">): void {
    const kinds = new Set(wanted);
    // Together they mean all walls, also those for which the plan does not show it.
    if (kinds.has("external_wall") && kinds.has("internal_wall")) kinds.add("wall");
    const titles = [...kinds].filter((kind) => kind !== "wall" || kinds.size === 1).map((kind) => FINISH_NAMES[kind]);
    this.title = [...(targets ? [this.title] : []), ...titles].join(", ");

    const before = this.model;
    const name = (id: string | null) => findMaterial(before, id)?.name ?? "none";
    const id = this.materialId(material);
    if (id === undefined) return;
    this.color = findMaterial(this.model, id)?.color ?? null;
    const used = new Set<string>();
    for (const kind of kinds) {
      if (before.finishes[kind] !== id) used.add(name(before.finishes[kind]));
      this.model = setFinish(this.model, kind, id);
    }
    // Nothing of a kind keeps another material when the whole kind is meant.
    const own = new Set(
      withMaterial(before)
        .filter((element) => element.material !== null && kinds.has(this.kindOf(element.id)))
        .map((element) => element.id),
    );
    for (const element of withMaterial(before)) if (own.has(element.id) && element.material !== id) used.add(name(element.material));
    this.model = assignMaterial(this.model, own, null);
    const single = this.items.flatMap(({ kind, element }) => (kind === "opening" || kind === "room" ? [] : [element]));
    for (const element of single) {
      if (element.material !== id) used.add(element.material === null ? "as its kind" : name(element.material));
    }
    this.model = assignMaterial(this.model, new Set(single.map((element) => element.id)), id);
    if (used.size) {
      const after = findMaterial(this.model, id)?.name ?? (targets ? "as its kind" : "none");
      this.change("Material", [...used], [after], "");
      // Those of a kind have no material of their own, so there is nothing of them to show.
      if (!this.items.length) this.items = this.ofKinds(kinds);
    } else this.model = before;
  }

  /** Finds or adds a material. Undefined when that is not possible. */
  private materialId(choice: MaterialChoice | null): string | null | undefined {
    if (!choice) return null;
    const same = (item: { name: string }) => item.name.toLowerCase() === choice.name.toLowerCase();
    const existing = this.model.materials.find(same);
    if (existing) return existing.id;
    const { color } = choice;
    const fresh = MATERIAL_PRESETS.find(same) ?? (color ? { name: choice.name, color } : null);
    const added = fresh && !isFull(this.model) ? addMaterial(this.model, fresh) : null;
    if (!added) {
      this.notes.push(fresh ? "The plan has too many materials already." : `There is no material “${choice.name}”.`);
      return undefined;
    }
    this.model = added.model;
    return added.id;
  }

  private kindOf(id: string): FinishKind {
    const found = elementsOf(this.model).get(id)!;
    return found.kind === "wall" ? wallKind(found.element, this.resolution) : (found.kind as FinishKind);
  }

  private ofKinds(kinds: ReadonlySet<FinishKind>): ModelElement[] {
    return withMaterial(this.model).flatMap(({ id }) => (kinds.has(this.kindOf(id)) ? [elementsOf(this.model).get(id)!] : []));
  }

  private heights({ furniture, ...storey }: Edit<"heights">): void {
    this.title = "Heights";
    const { heights } = this.model;
    const none = (key: StoreyHeight) => (key === "slab" ? "no floor" : key === "stair_slab" ? "solid" : "not set");
    const set = (label: string, before: number | null, amount: Amount | null, empty: string, allowZero = false) => {
      const result = amount && this.result(amount, before, allowZero);
      if (typeof result === "string") {
        this.notes.push(`${label}: ${result}.`);
        return before;
      }
      this.changeLength(label, [before ?? empty], [result ?? empty]);
      return result;
    };
    const next: Partial<Heights> = {};
    for (const key of Object.keys(HEIGHT_NAMES) as StoreyHeight[]) {
      const amount = storey[key];
      if (amount === undefined) continue;
      const value = set(HEIGHT_NAMES[key], heights[key], amount, none(key), key === "window_sill");
      if (value === heights[key]) continue;
      next[key] = value;
      this.keepsOwn(key);
    }
    const pieces: Partial<Heights["furniture"]> = {};
    for (const [kind, amount] of Object.entries(furniture ?? {}) as [FurnitureKind, Amount | null][]) {
      const label = `Height of ${FURNITURE_NAMES[kind][1].toLowerCase()}`;
      const value = set(label, heights.furniture[kind], amount, "not set");
      if (value === heights.furniture[kind]) continue;
      pieces[kind] = value;
      const own = this.model.furniture.filter((piece) => piece.kind === kind && piece.height !== null).length;
      this.keeps(own, lowerCase(FURNITURE_NAMES[kind]));
    }
    this.model = setHeights(this.model, { ...next, furniture: { ...heights.furniture, ...pieces } });
  }

  /** Says which elements a common height does not reach. */
  private keepsOwn(key: StoreyHeight): void {
    const { walls, columns, openings, stairs } = this.model;
    const count = (items: readonly { height: number | null }[]) => items.filter(({ height }) => height !== null).length;
    const windows = openings.filter(({ kind }) => kind === "window");
    if (key === "wall") {
      this.keeps(count(walls), NOUNS.wall);
      this.keeps(count(columns), NOUNS.column);
    } else if (key === "door" || key === "opening") {
      this.keeps(count(openings.filter(({ kind }) => kind === key)), OPENING_NOUNS[key]);
    } else if (key === "window_head") this.keeps(count(windows), OPENING_NOUNS.window);
    else if (key === "window_sill") this.keeps(windows.filter(({ sill }) => sill !== null).length, OPENING_NOUNS.window, "sill");
    else if (key === "stair") this.keeps(count(stairs), NOUNS.stair);
  }

  private keeps(count: number, [one, many]: [string, string], what = "height"): void {
    if (count) this.details.push(`${formatNumber(count)} ${count === 1 ? `${one} keeps its` : `${many} keep their`} own ${what}`);
  }

  private roof({ form, pitch, overhang, thickness, low_side: low, turn_ridge }: Edit<"roof">): void {
    this.title = "Roof";
    const before = this.model.roof;
    if (form) {
      const name = (value: Roof["form"] | "none") => (value === "none" ? "none" : ROOF_NAMES[value].toLowerCase());
      this.change("Form", [name(before?.form ?? "none")], [name(form)], "");
      this.model = setRoofForm(this.model, form === "none" ? null : form);
    }
    const { roof } = this.model;
    const values = [pitch, overhang, thickness, low, turn_ridge].some((value) => value !== undefined);
    if (!roof) {
      if (values) this.notes.push(form ? "Without a roof, there is nothing else to set." : "There is no roof yet. Say which form it has.");
      return;
    }
    if (pitch !== undefined) {
      if (roof.form === "flat") this.notes.push("A flat roof has no pitch.");
      else {
        const angle = (value: number | null) => (value === null ? "not set" : `${formatNumber(value, 1)}°`);
        this.change("Pitch", [angle(roof.pitch)], [angle(pitch)], "");
        this.model = updateRoof(this.model, { pitch });
      }
    }
    const size = (label: string, now: number | null, amount: Amount | null | undefined, empty: string, zero: boolean) => {
      if (amount === undefined) return now;
      const result = amount && this.result(amount, now, zero);
      if (typeof result === "string") {
        this.notes.push(`${label}: ${result}.`);
        return now;
      }
      this.changeLength(label, [now ?? empty], [result ?? empty]);
      return result;
    };
    const flat = roof.form === "flat";
    this.model = updateRoof(this.model, {
      thickness: size("Thickness", roof.thickness, thickness, flat ? "not set" : "solid", false),
      // Null stands for no overhang.
      overhang: size("Overhang", roof.overhang, overhang === null ? { change: "set", value: 0 } : overhang, "", true) ?? 0,
    });
    if (low) {
      if (roof.form !== "shed") this.notes.push("Only a roof with one slope has a low side.");
      else {
        this.change("Low side", [lowSide(this.model) ?? "not set"], [low], "");
        const side = lowSides(this.model).find(({ edge }) => edge === low)!;
        this.model = updateRoof(this.model, { direction: side.direction });
      }
    }
    if (turn_ridge) {
      if (form && form !== before?.form) this.notes.push("The ridge can be turned once the plan shows this roof.");
      else if (!turnable(this.model, this.resolution).length) this.notes.push("The ridge of this roof cannot be turned.");
      else {
        this.model = turnRidge(this.model, this.resolution);
        this.details.push("Turn the ridge by 90°");
      }
    }
  }
}

type Place = Pick<Opening, "id" | "wall_id" | "position" | "width">;

/** Copies of where the openings are, to change them one after the other. */
function placesOf({ openings }: BuildingModel) {
  const places = new Map<string, Place>();
  const byWall = new Map<string, Place[]>();
  for (const { id, wall_id, position, width } of openings) {
    const place = { id, wall_id, position, width };
    places.set(id, place);
    const others = byWall.get(wall_id);
    if (others) others.push(place);
    else byWall.set(wall_id, [place]);
  }
  return { places, byWall };
}

/** Whether an opening would lie over another one of its wall. */
const overlaps = (inWall: readonly Place[], { id, position, width }: Place, near: number) =>
  inWall.some((other) => other.id !== id && Math.abs(other.position - position) < (other.width + width) / 2 - near);

/** Sorts walls into groups that lie in one line, because those move together. */
function straightLines(walls: readonly Wall[], near: number): Wall[][] {
  const lines: Wall[][] = [];
  for (const wall of walls) {
    const line = lines.find(([first]) => isParallel(first!, wall) && Math.abs(beside(first!, wall.start)) <= near);
    if (line) line.push(wall);
    else lines.push([wall]);
  }
  return lines;
}
