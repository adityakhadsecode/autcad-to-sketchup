/**
 * Building model: what the lines of a drawing mean. Made by detection, corrected by people.
 *
 * Every length and coordinate is in drawing units and in the coordinate system of the drawing IR, so the
 * model can be laid over the drawing and compared with it. `unit` says which unit it was detected with.
 *
 * A value that the drawing does not show is null. Nothing may fill it in except a person.
 */
import { z } from "zod";
import { layerCategorySchema, pointSchema, unitSchema } from "./ir";

export const MODEL_SCHEMA_VERSION = "1.0.0";

/** Limits that keep one model small enough to check and draw interactively. */
export const MODEL_LIMITS = { walls: 5000, openings: 5000, columns: 5000, stairs: 500, furniture: 2000, rooms: 2000, materials: 100 } as const;

export const idSchema = z.string().min(1).max(64);
const lengthSchema = z.number().positive().max(1e12);
const coordinateSchema = z.tuple([
  z.number().min(-1e13).max(1e13),
  z.number().min(-1e13).max(1e13),
]);

// --- Elements --------------------------------------------------------------------------------------

export const sourceSchema = z.object({
  /** `rules`: geometry and known names. `ai`: also relied on a name labelled by the AI. `user`: drawn or edited. */
  method: z.enum(["rules", "ai", "user"]),
  /** From 0 to 1. 1 for anything a person made or approved. */
  confidence: z.number().min(0).max(1),
  /** Entities of the drawing that this element was read from. */
  entity_ids: z.array(z.string().max(64)).max(100),
  /** Reasons for the result, written for the user. */
  evidence: z.array(z.string().max(300)).max(10),
});
export type ElementSource = z.infer<typeof sourceSchema>;

/** What an element is made of. Null: as set for its kind in `finishes`. */
const materialIdSchema = idSchema.nullable().default(null);

export const wallSchema = z.object({
  id: idSchema,
  /** Centre line. Walls that meet share the point where their centre lines cross. */
  start: coordinateSchema,
  end: coordinateSchema,
  /**
   * 0 for a straight wall. Otherwise the centre line is an arc, and this is the tangent of a quarter of its angle,
   * as in DXF: positive when it runs counter-clockwise from start to end, and 1 or -1 for half a circle.
   */
  bulge: z.number().min(-1).max(1).default(0),
  /** Null when the wall is drawn as a single line. */
  thickness: lengthSchema.nullable(),
  /** Null: the storey height in `heights.wall`. */
  height: lengthSchema.nullable(),
  /** Set by a person. Null: follows from the plan, see `resolution`. */
  classification: z.enum(["external", "internal"]).nullable(),
  /** What the roof does above an outer wall. Null: follows from the form of the roof. */
  roof_side: z.enum(["slope", "gable"]).nullable().default(null),
  material: materialIdSchema,
  source: sourceSchema,
});
export type Wall = z.infer<typeof wallSchema>;

export const openingKindSchema = z.enum(["door", "window", "opening"]);
export type OpeningKind = z.infer<typeof openingKindSchema>;

export const openingSchema = z.object({
  id: idSchema,
  /** `opening` is a gap in the wall without a door or window. */
  kind: openingKindSchema,
  wall_id: idSchema,
  /** Distance from the start of the wall to the middle of the opening, along the centre line. */
  position: z.number().min(0).max(1e12),
  width: lengthSchema,
  /** Null: the height in `heights` for this kind. */
  height: lengthSchema.nullable(),
  /** Height of the lower edge above the floor. Null: `heights.window_sill` for windows, the floor otherwise. */
  sill: z.number().min(0).max(1e12).nullable(),
  /** Where a door hangs and which side of the wall it opens to, looking from the start to the end. */
  swing: z
    .object({ hinge: z.enum(["start", "end", "both"]), side: z.enum(["left", "right"]) })
    .nullable(),
  source: sourceSchema,
});
export type Opening = z.infer<typeof openingSchema>;

export const columnShapeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("polygon"), points: z.array(coordinateSchema).min(3).max(200) }),
  z.object({ type: z.literal("circle"), center: coordinateSchema, radius: lengthSchema }),
]);
export type ColumnShape = z.infer<typeof columnShapeSchema>;

export const columnSchema = z.object({
  id: idSchema,
  shape: columnShapeSchema,
  /** Null: the storey height. */
  height: lengthSchema.nullable(),
  material: materialIdSchema,
  source: sourceSchema,
});
export type Column = z.infer<typeof columnSchema>;

/** A straight run of steps. */
export const flightSchema = z.object({
  /** Middle of the first and of the last step line, where the flight meets the floor or a landing. */
  start: coordinateSchema,
  end: coordinateSchema,
  width: lengthSchema,
  /** Steps up, with the last one onto the landing or floor. As many as there are step lines. */
  risers: z.int().min(2).max(200).nullable(),
});
export type Flight = z.infer<typeof flightSchema>;

const outlineSchema = z.array(coordinateSchema).min(3).max(200);

/** A stair that starts on this floor and goes up to the next one. */
export const stairSchema = z.object({
  id: idSchema,
  /** The place it takes up. */
  outline: outlineSchema,
  /** Lines counted in the drawing, or null for a stair drawn by a person. */
  step_lines: z.int().positive().nullable(),
  /** In the order in which they are walked, up or down. Empty: only the place is known. */
  flights: z.array(flightSchema).max(10).default([]),
  /** What connects each flight with the next one, so there is one landing less than flights. */
  landings: z.array(outlineSchema).max(9).default([]),
  /** `forward`: up in the order of the flights, from start to end. Null: the drawing does not say. */
  up: z.enum(["forward", "backward"]).nullable().default(null),
  /** Height from this floor to the next. Null: `heights.stair`. */
  height: lengthSchema.nullable().default(null),
  material: materialIdSchema,
  source: sourceSchema,
});
export type Stair = z.infer<typeof stairSchema>;

/** `other`: furniture for which the drawing does not say what it is. */
export const furnitureKindSchema = z.enum([
  "bed",
  "sofa",
  "chair",
  "table",
  "cabinet",
  "counter",
  "appliance",
  "toilet",
  "basin",
  "bathtub",
  "shower",
  "other",
]);
export type FurnitureKind = z.infer<typeof furnitureKindSchema>;

/** A piece of furniture or a sanitary fixture that stands on the floor. */
export const furnitureSchema = z.object({
  id: idSchema,
  kind: furnitureKindSchema,
  shape: columnShapeSchema,
  /** From its back to its front, in degrees from the X axis, counter-clockwise. Null: not known. */
  front: z.number().min(0).lt(360).nullable().default(null),
  /** Up to its highest point. Null: as in `heights.furniture` for its kind. */
  height: lengthSchema.nullable().default(null),
  material: materialIdSchema,
  source: sourceSchema,
});
export type Furniture = z.infer<typeof furnitureSchema>;

/** A name for a space. The space itself is whatever the walls enclose around `anchor`. */
export const roomSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(120),
  anchor: coordinateSchema,
  source: sourceSchema,
});
export type Room = z.infer<typeof roomSchema>;

const furnitureHeightSchema = lengthSchema.nullable().default(null);

export const furnitureHeightsSchema = z.object({
  bed: furnitureHeightSchema,
  sofa: furnitureHeightSchema,
  chair: furnitureHeightSchema,
  table: furnitureHeightSchema,
  cabinet: furnitureHeightSchema,
  counter: furnitureHeightSchema,
  appliance: furnitureHeightSchema,
  toilet: furnitureHeightSchema,
  basin: furnitureHeightSchema,
  bathtub: furnitureHeightSchema,
  shower: furnitureHeightSchema,
  other: furnitureHeightSchema,
} satisfies Record<FurnitureKind, typeof furnitureHeightSchema>);
export type FurnitureHeights = z.infer<typeof furnitureHeightsSchema>;

export const NO_FURNITURE_HEIGHTS: FurnitureHeights = {
  bed: null,
  sofa: null,
  chair: null,
  table: null,
  cabinet: null,
  counter: null,
  appliance: null,
  toilet: null,
  basin: null,
  bathtub: null,
  shower: null,
  other: null,
};

/** Heights are not part of a plan, so all of them start empty. */
export const heightsSchema = z.object({
  wall: lengthSchema.nullable(),
  door: lengthSchema.nullable(),
  window_sill: z.number().min(0).max(1e12).nullable(),
  /** Upper edge of windows above the floor. */
  window_head: lengthSchema.nullable(),
  /** Upper edge of open passages. */
  opening: lengthSchema.nullable().default(null),
  /** Thickness of the floor below the walls. Null: the 3D model gets no floor. */
  slab: lengthSchema.nullable().default(null),
  /** From this floor to the next one, for all stairs. Null: the 3D model gets no stairs. */
  stair: lengthSchema.nullable().default(null),
  /** Thickness of flights and landings. Null: stairs are solid down to the floor. */
  stair_slab: lengthSchema.nullable().default(null),
  /** For each kind of furniture. Null: the 3D model leaves out furniture of this kind. */
  furniture: furnitureHeightsSchema.default(NO_FURNITURE_HEIGHTS),
});
export type Heights = z.infer<typeof heightsSchema>;

/**
 * One roof over everything that encloses a room. A floor plan only shows where it is, so the rest is
 * asked for. A pitched roof begins at the outer face of the outer walls, at the storey height.
 */
export const roofSchema = z.object({
  form: z.enum(["flat", "shed", "gable", "hip"]),
  /** In degrees. All slopes have the same. */
  pitch: z.number().min(1).max(80).nullable().default(null),
  /** How far it reaches over the outer walls, seen from above. */
  overhang: z.number().min(0).max(1e12).default(0),
  /** At right angles to the slope. Null: a pitched roof is solid down to the top of the walls. */
  thickness: lengthSchema.nullable().default(null),
  /** Shed roofs only: where the low side is, in degrees from the X axis, counter-clockwise. */
  direction: z.number().min(0).lt(360).nullable().default(null),
});
export type Roof = z.infer<typeof roofSchema>;
export type RoofForm = Roof["form"];

// --- Materials -------------------------------------------------------------------------------------

export const materialSchema = z.object({
  id: idSchema,
  /** Also its name in the exported files, where spaces and unusual characters become "_". */
  name: z.string().min(1).max(60),
  /** "#a5563f", in lower case. */
  color: z.string().regex(/^#[0-9a-f]{6}$/),
});
export type Material = z.infer<typeof materialSchema>;

/** The material of everything of one kind that has none of its own. Null: a neutral colour. */
export const finishesSchema = z.object({
  external_wall: materialIdSchema,
  internal_wall: materialIdSchema,
  /** Walls for which the plan does not show whether they are external. */
  wall: materialIdSchema,
  column: materialIdSchema,
  slab: materialIdSchema,
  stair: materialIdSchema,
  furniture: materialIdSchema,
  roof: materialIdSchema,
});
export type Finishes = z.infer<typeof finishesSchema>;
export type FinishKind = keyof Finishes;

export const NO_FINISHES: Finishes = {
  external_wall: null,
  internal_wall: null,
  wall: null,
  column: null,
  slab: null,
  stair: null,
  furniture: null,
  roof: null,
};

export const buildingModelSchema = z.object({
  schema_version: z.literal(MODEL_SCHEMA_VERSION),
  unit: unitSchema,
  heights: heightsSchema,
  walls: z.array(wallSchema).max(MODEL_LIMITS.walls),
  openings: z.array(openingSchema).max(MODEL_LIMITS.openings),
  columns: z.array(columnSchema).max(MODEL_LIMITS.columns),
  stairs: z.array(stairSchema).max(MODEL_LIMITS.stairs),
  furniture: z.array(furnitureSchema).max(MODEL_LIMITS.furniture).default([]),
  rooms: z.array(roomSchema).max(MODEL_LIMITS.rooms),
  /** Null: the building has no roof. */
  roof: roofSchema.nullable().default(null),
  materials: z.array(materialSchema).max(MODEL_LIMITS.materials).default([]),
  finishes: finishesSchema.default(NO_FINISHES),
}).superRefine((model, context) => {
  const fail = (path: (string | number)[], message: string) =>
    context.addIssue({ code: "custom", path, message });
  const seen = new Set<string>();
  for (const kind of ["walls", "openings", "columns", "stairs", "furniture", "rooms"] as const) {
    for (const [index, { id }] of model[kind].entries()) {
      if (seen.has(id)) fail([kind, index, "id"], "Two elements have the same ID.");
      seen.add(id);
    }
  }
  const materials = new Set(model.materials.map(({ id }) => id));
  if (materials.size < model.materials.length) fail(["materials"], "Two materials have the same ID.");
  const missing = (id: string | null) => id !== null && !materials.has(id);
  for (const kind of ["walls", "columns", "stairs", "furniture"] as const) {
    for (const [index, { material }] of model[kind].entries()) {
      if (missing(material)) fail([kind, index, "material"], "A material does not exist.");
    }
  }
  for (const [kind, id] of Object.entries(model.finishes)) {
    if (missing(id)) fail(["finishes", kind], "A material does not exist.");
  }
  const walls = new Set(model.walls.map((wall) => wall.id));
  for (const [index, opening] of model.openings.entries()) {
    if (!walls.has(opening.wall_id)) {
      fail(["openings", index, "wall_id"], "An opening belongs to a wall that does not exist.");
    }
  }
  for (const [index, { start, end }] of model.walls.entries()) {
    if (start[0] === end[0] && start[1] === end[1]) fail(["walls", index], "A wall has no length.");
  }
  for (const [index, { flights, landings }] of model.stairs.entries()) {
    if (landings.length !== Math.max(flights.length - 1, 0)) {
      fail(["stairs", index, "landings"], "A stair needs a landing between every two flights.");
    }
    for (const { start, end } of flights) {
      if (start[0] === end[0] && start[1] === end[1]) fail(["stairs", index], "A flight has no length.");
    }
  }
});
export type BuildingModel = z.infer<typeof buildingModelSchema>;

// --- Resolution ------------------------------------------------------------------------------------

const ringSchema = z.array(pointSchema).min(3);

/** The first ring is the outer edge, the others are holes. */
export const polygonSchema = z.array(ringSchema).min(1);
export type Polygon = z.infer<typeof polygonSchema>;

export const modelIssueCodeSchema = z.enum([
  "thickness_missing",
  "wall_end_loose",
  "walls_overlap",
  "opening_outside_wall",
  "openings_overlap",
  "opening_height",
  "opening_at_joint",
  "room_not_enclosed",
  "door_without_wall",
  "curved_wall",
  "curve_too_tight",
  "stair_incomplete",
  "stair_steps",
  "stair_in_wall",
  "furniture_in_wall",
  "furniture_height",
  "furniture_left_out",
  "roof_incomplete",
  "roof_gable",
  "roof_form",
]);
export type ModelIssueCode = z.infer<typeof modelIssueCodeSchema>;

export const modelIssueSchema = z.object({
  code: modelIssueCodeSchema,
  /** `error` prevents a correct 3D model. */
  severity: z.enum(["info", "warning", "error"]),
  message: z.string(),
  element_ids: z.array(z.string()),
  location: pointSchema.nullable(),
});
export type ModelIssue = z.infer<typeof modelIssueSchema>;

/** A height that the 3D model needs and nobody has given yet. */
export const missingHeightSchema = z.object({
  /** Where to set it for all of these elements at once: the key in `heights`. */
  height: z.enum(["wall", "door", "window_sill", "window_head", "opening"]),
  element_ids: z.array(z.string()).min(1),
});
export type MissingHeight = z.infer<typeof missingHeightSchema>;

export const roofLineKindSchema = z.enum(["ridge", "hip", "valley"]);
export type RoofLineKind = z.infer<typeof roofLineKindSchema>;

/** The roof over one part of the building, seen from above. */
export const resolvedRoofSchema = z.object({
  outline: polygonSchema,
  sides: z.array(
    z.object({
      start: pointSchema,
      end: pointSchema,
      /** The outer walls below it. */
      wall_ids: z.array(z.string()),
      gable: z.boolean(),
      /** Only between two corners that point outwards, and only if the roof has slopes on its sides. */
      can_be_gable: z.boolean(),
    }),
  ),
  /** Where two slopes meet. */
  lines: z.array(z.object({ kind: roofLineKindSchema, start: pointSchema, end: pointSchema })),
});
export type ResolvedRoof = z.infer<typeof resolvedRoofSchema>;

/** Geometry that follows from the model. Computed by the processor, never edited or stored on its own. */
export const resolutionSchema = z.object({
  walls: z.array(
    z.object({
      wall_id: z.string(),
      /** Footprint with joined corners. Footprints of different walls do not overlap. */
      footprint: z.array(polygonSchema),
      /** From the plan: a wall with the outside of the building on one side is external. Null when unclear. */
      exposure: z.enum(["external", "internal"]).nullable(),
    }),
  ),
  rooms: z.array(
    z.object({
      /** The entry in `rooms` that names this space, or null. */
      room_id: z.string().nullable(),
      boundary: polygonSchema,
      /** In square drawing units. */
      area: z.number().positive(),
      /** A point well inside, for the label. */
      label_point: pointSchema,
    }),
  ),
  roofs: z.array(resolvedRoofSchema).default([]),
  issues: z.array(modelIssueSchema),
  missing: z.array(missingHeightSchema).default([]),
});
export type Resolution = z.infer<typeof resolutionSchema>;

// --- Detection -------------------------------------------------------------------------------------

/** What a layer or block holds. `other` means: nothing that belongs in the building model. */
export const roleSchema = z.enum([...layerCategorySchema.options, "other"]);
export type Role = z.infer<typeof roleSchema>;

const roleMapSchema = z.record(z.string().max(300), roleSchema);
export const rolesSchema = z.object({ layers: roleMapSchema, blocks: roleMapSchema });
export type Roles = z.infer<typeof rolesSchema>;

export const roleAssignmentSchema = z.object({
  kind: z.enum(["layer", "block"]),
  name: z.string(),
  role: roleSchema.nullable(),
  /** Who decided. `none`: nobody could, and `role` is null. */
  origin: z.enum(["user", "name", "ai", "none"]),
  /** Entities on the layer, or uses of the block. */
  count: z.int().nonnegative(),
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

/** A name that the rules cannot place. This is all the AI gets to see of a drawing. */
export const roleQuestionSchema = z.object({
  id: z.string(),
  kind: z.enum(["layer", "block"]),
  name: z.string(),
  count: z.int().nonnegative(),
  /** Entity types and how often they occur. */
  contents: z.record(z.string(), z.int()),
  /** Blocks only: width and depth in metres, smaller side first. */
  size_m: z.tuple([z.number(), z.number()]).nullable(),
});
export type RoleQuestion = z.infer<typeof roleQuestionSchema>;

export const detectionReportSchema = z.object({
  roles: z.array(roleAssignmentSchema),
  /** Names of the layers whose lines were read as walls. */
  wall_layers: z.array(z.string()),
  /** No layer was known to hold walls, so all unassigned lines were considered. */
  guessed_wall_layers: z.boolean(),
  /** Things in the drawing that did not become part of the model. */
  issues: z.array(modelIssueSchema),
  duration_ms: z.int().nonnegative(),
});
export type DetectionReport = z.infer<typeof detectionReportSchema>;

/** Answer of the processor to a detection request. */
export const detectionResultSchema = z.object({
  model: buildingModelSchema,
  resolution: resolutionSchema,
  report: detectionReportSchema,
  questions: z.array(roleQuestionSchema),
});
export type DetectionResult = z.infer<typeof detectionResultSchema>;

/** Sent along with the drawing IR. */
export const detectionOptionsSchema = z.object({
  unit: unitSchema,
  user_roles: rolesSchema,
  ai_roles: rolesSchema,
});
export type DetectionOptions = z.infer<typeof detectionOptionsSchema>;
