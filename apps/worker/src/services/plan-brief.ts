/**
 * Describes a plan to the AI in words and sizes, so that it can tell which elements a person means.
 *
 * It holds no coordinates, only where things are on a scale of 0 to 100. Elements get short names that
 * mean nothing outside of one request, and `find` turns them back into IDs. Nothing here changes a plan.
 */
import {
  type BuildingModel,
  type ColumnShape,
  type EditTarget,
  MATERIAL_PRESETS,
  MM_PER_UNIT,
  type Point,
  type Resolution,
  type Unit,
  type Wall,
} from "@planform/shared";

/** More than these are not listed one by one, to keep the request small. They still belong to groups. */
export const MAX_LISTED = 600;
const MAX_ROOMS = 300;
/** Places along each side of a wall where the room next to it is looked up. */
const SAMPLES = 8;

const DECIMALS: Record<Unit, number> = { mm: 0, cm: 1, dm: 2, m: 3, km: 6, in: 2, ft: 3, yd: 3 };

type Element =
  | BuildingModel["walls"][number]
  | BuildingModel["openings"][number]
  | BuildingModel["columns"][number]
  | BuildingModel["stairs"][number]
  | BuildingModel["furniture"][number]
  | BuildingModel["rooms"][number];

export interface PlanBrief {
  /** What the AI is told. */
  plan: Record<string, unknown>;
  /** The IDs behind a short name or a group, or null when it is unknown or of another kind. */
  find: (name: string, kinds: readonly EditTarget[]) => string[] | null;
  /** Whether a material of this name exists or can be made from the common ones. */
  hasMaterial: (name: string) => boolean;
}

export function describePlan(
  model: BuildingModel,
  resolution: Resolution,
  selection: readonly string[],
): PlanBrief {
  const { unit, heights, roof } = model;
  const size = (value: number) => Number(value.toFixed(DECIMALS[unit]));
  /** Leaves out what is not set, because it would only cost space. */
  const compact = (entry: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== null && value !== undefined));

  const aliases = new Map<string, { kind: EditTarget; id: string }>();
  const names = new Map<string, string>();
  const groups = new Map<string, { kind: EditTarget; id: string }[]>();
  const register = (kind: EditTarget, letter: string, elements: readonly Element[], groupsOf: (index: number) => string[]) => {
    for (const [index, { id }] of elements.entries()) {
      const name = `${letter}${index + 1}`;
      aliases.set(name, { kind, id });
      names.set(id, name);
      for (const group of groupsOf(index)) {
        const members = groups.get(group);
        if (members) members.push({ kind, id });
        else groups.set(group, [{ kind, id }]);
      }
    }
  };
  const exposures = new Map(resolution.walls.map(({ wall_id, exposure }) => [wall_id, exposure]));
  const positionOf = (wall: Wall) => wall.classification ?? exposures.get(wall.id) ?? null;
  const GROUP_OF_OPENING = { door: "all_doors", window: "all_windows", opening: "all_passages" };
  register("wall", "w", model.walls, (index) => {
    const position = positionOf(model.walls[index]!);
    return ["all_walls", ...(position ? [`${position}_walls`] : [])];
  });
  register("opening", "o", model.openings, (index) => [GROUP_OF_OPENING[model.openings[index]!.kind]]);
  register("column", "c", model.columns, () => ["all_columns"]);
  register("stair", "s", model.stairs, () => ["all_stairs"]);
  register("furniture", "f", model.furniture, (index) => [
    "all_furniture",
    `all_furniture_${model.furniture[index]!.kind}`,
  ]);
  register("room", "r", model.rooms, () => ["all_rooms"]);
  const kindOf = new Map([...aliases.values()].map((item) => [item.id, item.kind]));
  const selected = [...new Set(selection)].flatMap((id) => {
    const kind = kindOf.get(id);
    return kind ? [{ kind, id }] : [];
  });
  if (selected.length) groups.set("selected", selected);

  // --- Which elements are listed ---

  const count = [model.walls, model.openings, model.columns, model.stairs, model.furniture].reduce(
    (sum, list) => sum + list.length,
    0,
  );
  const chosen = new Set(selected.slice(0, MAX_LISTED).map(({ id }) => id));
  const complete = count <= MAX_LISTED && model.rooms.length <= MAX_ROOMS;
  const listed = <T extends { id: string }>(items: readonly T[]) =>
    complete ? items : items.filter(({ id }) => chosen.has(id));

  // --- Places ---

  const at = placer(model);
  const spaces = resolution.rooms.map((space) => ({ ...space, box: boxOf(space.boundary[0] ?? []) }));
  /** The name of the room around a point. "unnamed" for a room without a name, null for no room. */
  const roomAt = (point: Point): string | null => {
    const space = spaces.find(({ box, boundary }) => isInBox(point, box) && isInside(point, boundary));
    return space ? ((space.room_id && names.get(space.room_id)) ?? "unnamed") : null;
  };
  const besideWall = (wall: Wall, from: number, to: number, samples: number): string[] => {
    const [dx, dy] = [wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]];
    const length = Math.hypot(dx, dy) || 1;
    const away = (wall.thickness ?? 0) / 2 + 20 / MM_PER_UNIT[unit];
    const found = new Set<string>();
    for (const side of [1, -1]) {
      for (let index = 0; index < samples; index++) {
        const along = (from + ((index + 0.5) / samples) * (to - from)) / length;
        const room = roomAt([
          wall.start[0] + dx * along - (dy / length) * away * side,
          wall.start[1] + dy * along + (dx / length) * away * side,
        ]);
        if (room) found.add(room);
        else if (positionOf(wall) === "external") found.add("outside");
      }
    }
    return [...found];
  };

  // --- Elements ---

  const material = (id: string | null) => model.materials.find((item) => item.id === id)?.name;
  const gables = new Map(
    resolution.roofs.flatMap(({ sides }) =>
      sides.flatMap(({ wall_ids, gable }) => wall_ids.map((id) => [id, gable ? "gable" : "slope"] as const)),
    ),
  );
  const pitched = roof?.form === "gable" || roof?.form === "hip";
  const wallsById = new Map(model.walls.map((wall) => [wall.id, wall]));

  const walls = listed(model.walls).map((wall) => {
    const [dx, dy] = [wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]];
    const length = Math.hypot(dx, dy);
    return compact({
      id: names.get(wall.id),
      position: positionOf(wall),
      runs: Math.abs(dx) > 2 * Math.abs(dy) ? "left-right" : Math.abs(dy) > 2 * Math.abs(dx) ? "up-down" : "diagonal",
      length: size(length),
      thickness: wall.thickness === null ? "unknown" : size(wall.thickness),
      height: wall.height && size(wall.height),
      rooms: besideWall(wall, 0, length, SAMPLES),
      at: at([(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2]),
      roof_above: pitched ? gables.get(wall.id) : null,
      material: material(wall.material),
    });
  });
  const openings = listed(model.openings).map((opening) => {
    const wall = wallsById.get(opening.wall_id)!;
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || 1;
    const middle = opening.position / length;
    return compact({
      id: names.get(opening.id),
      kind: opening.kind,
      width: size(opening.width),
      height: opening.height && size(opening.height),
      sill: opening.sill === null ? null : size(opening.sill),
      wall: names.get(wall.id),
      between: besideWall(wall, opening.position, opening.position, 1),
      at: at([
        wall.start[0] + (wall.end[0] - wall.start[0]) * middle,
        wall.start[1] + (wall.end[1] - wall.start[1]) * middle,
      ]),
    });
  });
  const columns = listed(model.columns).map(({ id, shape, height, material: own }) =>
    compact({
      id: names.get(id),
      ...sizeOf(shape, null, size),
      height: height && size(height),
      room: roomAt(centerOf(shape)),
      at: at(centerOf(shape)),
      material: material(own),
    }),
  );
  const stairs = listed(model.stairs).map(({ id, outline, flights, up, height, material: own }) => {
    const center = centerOf({ type: "polygon", points: outline });
    return compact({
      id: names.get(id),
      flights: flights.length,
      steps: flights.map(({ risers }) => risers ?? "unknown"),
      direction_up: up ? "known" : "unknown",
      height: height && size(height),
      room: roomAt(center),
      at: at(center),
      material: material(own),
    });
  });
  const furniture = listed(model.furniture).map(({ id, kind, shape, front, height, material: own }) =>
    compact({
      id: names.get(id),
      kind,
      ...sizeOf(shape, front, size),
      height: height && size(height),
      room: roomAt(centerOf(shape)),
      at: at(centerOf(shape)),
      material: material(own),
    }),
  );
  const areas = new Map(resolution.rooms.map((space) => [space.room_id, space.area]));
  const rooms = (complete ? model.rooms : model.rooms.filter(({ id }, index) => index < MAX_ROOMS || chosen.has(id))).map(
    ({ id, name, anchor }) => {
      const area = areas.get(id);
      return compact({
        id: names.get(id),
        name,
        area_m2: area === undefined ? null : Number((area * (MM_PER_UNIT[unit] / 1000) ** 2).toFixed(1)),
        at: at(anchor),
      });
    },
  );

  const kinds = new Set(model.furniture.map(({ kind }) => kind));
  const { furniture: pieces, ...storey } = heights;
  const heightOf = (value: number | null) => (value === null ? "not set" : size(value));
  const materials = new Set([
    ...model.materials.map(({ name }) => name),
    ...MATERIAL_PRESETS.map(({ name }) => name),
  ]);
  const known = new Set([...materials].map((name) => name.toLowerCase()));

  return {
    plan: {
      unit,
      groups: Object.fromEntries([...groups].map(([name, members]) => [name, members.length])),
      ...(selected.length && { selected: selected.slice(0, MAX_LISTED).map(({ id }) => names.get(id)) }),
      ...(!complete && {
        incomplete: "This plan is large. Only the selected elements are listed. The others can only be named by a group.",
      }),
      rooms,
      walls,
      openings,
      columns,
      stairs,
      furniture,
      heights: {
        ...Object.fromEntries(Object.entries(storey).map(([key, value]) => [key, heightOf(value as number | null)])),
        furniture: Object.fromEntries([...kinds].map((kind) => [kind, heightOf(pieces[kind])])),
      },
      roof: roof
        ? {
            form: roof.form,
            pitch: roof.pitch === null ? "not set" : Number(roof.pitch.toFixed(1)),
            overhang: size(roof.overhang),
            thickness: roof.thickness === null ? "not set" : size(roof.thickness),
          }
        : "none",
      materials: [...materials],
      material_of_kinds: Object.fromEntries(
        Object.entries(model.finishes).map(([kind, id]) => [kind, material(id) ?? "none"]),
      ),
    },
    find: (name, allowed) => {
      const single = aliases.get(name);
      if (single) return allowed.includes(single.kind) ? [single.id] : null;
      // A selection can hold several kinds, and only those that fit are meant.
      const fitting = groups.get(name)?.filter(({ kind }) => allowed.includes(kind)).map(({ id }) => id);
      return fitting?.length ? fitting : null;
    },
    hasMaterial: (name) => known.has(name.trim().toLowerCase()),
  };
}

// --- Geometry, only good enough to say where something is ------------------------------------------

interface Box {
  min: Point;
  max: Point;
}

const boxOf = (points: readonly Point[]): Box => {
  const box: Box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  for (const [x, y] of points) {
    box.min = [Math.min(box.min[0], x), Math.min(box.min[1], y)];
    box.max = [Math.max(box.max[0], x), Math.max(box.max[1], y)];
  }
  return box;
};

const isInBox = ([x, y]: Point, { min, max }: Box) => x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1];

function isInside([x, y]: Point, rings: readonly (readonly Point[])[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, last = ring.length - 1; index < ring.length; last = index++) {
      const [ax, ay] = ring[index]!;
      const [bx, by] = ring[last]!;
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

const centerOf = (shape: ColumnShape): Point => {
  if (shape.type === "circle") return shape.center;
  const { min, max } = boxOf(shape.points);
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
};

/** Width from side to side as seen from the front, or along the longest edge when it has no front. */
function sizeOf(shape: ColumnShape, front: number | null, size: (value: number) => number) {
  if (shape.type === "circle") return { diameter: size(2 * shape.radius) };
  const { points } = shape;
  let angle = front === null ? 0 : ((front + 90) * Math.PI) / 180;
  if (front === null) {
    let longest = 0;
    for (const [index, [ax, ay]] of points.entries()) {
      const [bx, by] = points[(index + 1) % points.length]!;
      const length = Math.hypot(bx - ax, by - ay);
      if (length > longest * (1 + 1e-9)) [longest, angle] = [length, Math.atan2(by - ay, bx - ax)];
    }
  }
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [[ox, oy]] = points as [Point];
  const extent = (u: number, v: number) => {
    const values = points.map(([x, y]) => (x - ox) * u + (y - oy) * v);
    return Math.max(...values) - Math.min(...values);
  };
  return { width: size(extent(cos, sin)), depth: size(extent(-sin, cos)) };
}

/** Where a point is within the plan: [from the left, from the bottom], from 0 to 100. */
function placer({ walls, columns, stairs, furniture, rooms }: BuildingModel): (point: Point) => Point {
  const { min, max } = boxOf([
    ...walls.flatMap(({ start, end }) => [start, end]),
    ...columns.map(({ shape }) => centerOf(shape)),
    ...stairs.flatMap(({ outline }) => outline),
    ...furniture.map(({ shape }) => centerOf(shape)),
    ...rooms.map(({ anchor }) => anchor),
  ]);
  const share = (value: number, from: number, to: number) =>
    to > from ? Math.min(100, Math.max(0, Math.round((100 * (value - from)) / (to - from)))) : 50;
  return ([x, y]) => [share(x, min[0], max[0]), share(y, min[1], max[1])];
}
