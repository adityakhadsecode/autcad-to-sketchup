import type { BuildingModel, Opening, Point, Wall } from "@planform/shared";
import { NO_FINISHES, NO_FURNITURE_HEIGHTS } from "@planform/shared";

const source = { method: "rules" as const, confidence: 0.9, entity_ids: ["e1"], evidence: ["Two lines"] };

export const wall = (id: string, start: Point, end: Point, thickness: number | null = 200): Wall => ({
  id,
  start,
  end,
  bulge: 0,
  thickness,
  height: null,
  classification: null,
  roof_side: null,
  material: null,
  source,
});

export const opening = (id: string, wall_id: string, position: number, fields: Partial<Opening> = {}): Opening => ({
  id,
  kind: "door",
  wall_id,
  position,
  width: 900,
  height: null,
  sill: null,
  swing: null,
  source,
  ...fields,
});

export const model = (walls: Wall[], openings: Opening[] = []): BuildingModel => ({
  schema_version: "1.0.0",
  unit: "mm",
  heights: { wall: null, door: null, window_sill: null, window_head: null, opening: null, slab: null, stair: null, stair_slab: null, furniture: NO_FURNITURE_HEIGHTS },
  walls,
  openings,
  columns: [],
  stairs: [],
  furniture: [],
  rooms: [],
  roof: null,
  materials: [],
  finishes: NO_FINISHES,
});

/** Two rooms, 6 × 4 m together, with a wall between them at x = 4000 and a door in it. */
export const house = () =>
  model(
    [
      wall("south", [0, 0], [6000, 0]),
      wall("east", [6000, 0], [6000, 4000]),
      wall("north", [6000, 4000], [0, 4000]),
      wall("west", [0, 4000], [0, 0]),
      wall("middle", [4000, 0], [4000, 4000], 100),
    ],
    [opening("door", "middle", 1000), opening("window", "south", 5000, { kind: "window", width: 1200 })],
  );
