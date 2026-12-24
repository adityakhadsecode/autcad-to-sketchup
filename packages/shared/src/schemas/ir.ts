/**
 * Drawing IR: the parsed, non-interpreted content of a CAD file.
 *
 * Coordinates are in drawing units, in world coordinates, exactly as stored in the file. Nothing here
 * has been snapped, merged or rescaled. Problems are described in `issues`, never silently repaired.
 */
import { z } from "zod";

export const IR_SCHEMA_VERSION = "1.0.0";

export const pointSchema = z.tuple([z.number(), z.number()]);
export type Point = z.infer<typeof pointSchema>;

export const extentsSchema = z.object({ min: pointSchema, max: pointSchema });
export type Extents = z.infer<typeof extentsSchema>;

// --- Units -----------------------------------------------------------------------------------------

export const unitSchema = z.enum(["mm", "cm", "dm", "m", "km", "in", "ft", "yd"]);
export type Unit = z.infer<typeof unitSchema>;

export const MM_PER_UNIT: Record<Unit, number> = {
  mm: 1,
  cm: 10,
  dm: 100,
  m: 1000,
  km: 1_000_000,
  in: 25.4,
  ft: 304.8,
  yd: 914.4,
};

export const unitCandidateSchema = z.object({
  unit: unitSchema,
  /** Size of the whole drawing if this unit were the right one, in metres. */
  width_m: z.number(),
  height_m: z.number(),
  /** Whether that size is reasonable for a building plan. */
  plausible: z.boolean(),
});
export type UnitCandidate = z.infer<typeof unitCandidateSchema>;

export const unitsSchema = z.object({
  value: unitSchema.nullable(),
  /** `header`: declared in the file. `inferred`: guessed from size. `unknown`: no usable evidence. */
  source: z.enum(["header", "inferred", "unknown"]),
  insunits: z.int(),
  to_mm: z.number().positive().nullable(),
  needs_confirmation: z.boolean(),
  reason: z.string(),
  candidates: z.array(unitCandidateSchema),
});
export type Units = z.infer<typeof unitsSchema>;

// --- Layers ----------------------------------------------------------------------------------------

export const layerCategorySchema = z.enum([
  "wall",
  "door",
  "window",
  "column",
  "stair",
  "room",
  "furniture",
  "fixture",
  "slab",
  "roof",
  "structure",
  "services",
  "grid",
  "dimension",
  "text",
  "hatch",
  "site",
  "sheet",
]);
export type LayerCategory = z.infer<typeof layerCategorySchema>;

export const layerSchema = z.object({
  name: z.string(),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  linetype: z.string(),
  /** On and not frozen in the source file. */
  visible: z.boolean(),
  locked: z.boolean(),
  plot: z.boolean(),
  entity_count: z.int().nonnegative(),
  /** A hint from the layer name alone. It says nothing about what the layer really contains. */
  category_hint: layerCategorySchema.nullable(),
  /** The words in the name that led to the hint, or to an ambiguous result. */
  category_evidence: z.array(z.string()),
});
export type Layer = z.infer<typeof layerSchema>;

// --- Entities --------------------------------------------------------------------------------------

const entityBase = {
  /** Unique in this document. */
  id: z.string(),
  /** DXF handle of the source entity. Content of an insert shares the handle of the block entity. */
  handle: z.string().nullable(),
  layer: z.string(),
  /** Explicit colour; null means "use the layer colour". */
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/)
    .nullable(),
  /** ID of the insert or dimension this entity was expanded from. */
  parent: z.string().nullable(),
  /** ID of an earlier entity with the same geometry on the same layer. */
  duplicate_of: z.string().nullable(),
};

export const lineSchema = z.object({
  ...entityBase,
  type: z.literal("line"),
  start: pointSchema,
  end: pointSchema,
});

export const polylineSchema = z.object({
  ...entityBase,
  type: z.literal("polyline"),
  coordinates: z.array(pointSchema).min(2),
  /** DXF bulge per vertex (tan of a quarter of the arc angle), or null when all segments are straight. */
  bulges: z.array(z.number()).nullable(),
  /** Constant drawn width. Walls are sometimes drawn as one wide polyline. Null when zero or varying. */
  width: z.number().positive().nullable(),
  /** Drawn width at the start and end of each segment, if it varies. Arrow heads are often drawn like this. */
  widths: z.array(z.tuple([z.number().nonnegative(), z.number().nonnegative()])).nullable().default(null),
  closed: z.boolean(),
  /** `flag`: closed in the file. `coincident`: first and last vertex are the same point. */
  closure: z.enum(["flag", "coincident", "open"]),
});

/** Counter-clockwise from start to end, in degrees. */
export const arcSchema = z.object({
  ...entityBase,
  type: z.literal("arc"),
  center: pointSchema,
  radius: z.number().positive(),
  start_angle: z.number(),
  end_angle: z.number(),
});

export const circleSchema = z.object({
  ...entityBase,
  type: z.literal("circle"),
  center: pointSchema,
  radius: z.number().positive(),
});

/** Counter-clockwise from start_param to end_param, in radians. */
export const ellipseSchema = z.object({
  ...entityBase,
  type: z.literal("ellipse"),
  center: pointSchema,
  major_axis: pointSchema,
  ratio: z.number().positive(),
  start_param: z.number(),
  end_param: z.number(),
});

/** Flattened to a polyline; see `tolerances.flattening_ratio`. */
export const splineSchema = z.object({
  ...entityBase,
  type: z.literal("spline"),
  coordinates: z.array(pointSchema).min(2),
  degree: z.int().positive(),
  closed: z.boolean(),
});

export const textSchema = z.object({
  ...entityBase,
  type: z.literal("text"),
  text: z.string(),
  position: pointSchema,
  height: z.number().positive(),
  rotation: z.number(),
  halign: z.enum(["left", "center", "right"]),
  valign: z.enum(["baseline", "bottom", "middle", "top"]),
  /** Longer lines are broken at this width. Null: only at the line breaks in the text. */
  wrap_width: z.number().positive().nullable(),
});

export const hatchSchema = z.object({
  ...entityBase,
  type: z.literal("hatch"),
  pattern: z.string(),
  solid: z.boolean(),
  /** Boundary loops, flattened. Fill with the even-odd rule. */
  loops: z.array(z.array(pointSchema).min(3)),
});

export const solidSchema = z.object({
  ...entityBase,
  type: z.literal("solid"),
  coordinates: z.array(pointSchema).min(3).max(4),
});

export const pointEntitySchema = z.object({
  ...entityBase,
  type: z.literal("point"),
  position: pointSchema,
});

export const insertSchema = z.object({
  ...entityBase,
  type: z.literal("insert"),
  block: z.string(),
  position: pointSchema,
  rotation: z.number(),
  scale: pointSchema,
  attributes: z.record(z.string(), z.string()),
  child_count: z.int().nonnegative(),
  extents: extentsSchema.nullable(),
});

export const dimensionSchema = z.object({
  ...entityBase,
  type: z.literal("dimension"),
  kind: z.enum(["linear", "aligned", "angular", "diameter", "radius", "ordinate", "arc", "unknown"]),
  /** Measured value in drawing units (degrees for angular); null when it cannot be computed. */
  measurement: z.number().nullable(),
  /** Text typed over the measured value, if any. It can disagree with the geometry. */
  text_override: z.string().nullable(),
  points: z.array(pointSchema),
  child_count: z.int().nonnegative(),
});

export const entitySchema = z.discriminatedUnion("type", [
  lineSchema,
  polylineSchema,
  arcSchema,
  circleSchema,
  ellipseSchema,
  splineSchema,
  textSchema,
  hatchSchema,
  solidSchema,
  pointEntitySchema,
  insertSchema,
  dimensionSchema,
]);
export type Entity = z.infer<typeof entitySchema>;
export type EntityType = Entity["type"];
export type EntityOf<T extends EntityType> = Extract<Entity, { type: T }>;

// --- Issues ----------------------------------------------------------------------------------------

export const issueCodeSchema = z.enum([
  "units_unconfirmed",
  "duplicate_geometry",
  "overlapping_lines",
  "endpoint_gap",
  "open_outline",
  "self_intersecting",
  "invalid_geometry",
  "nonzero_elevation",
  "unsupported_entities",
  "proprietary_objects",
  "external_references",
  "file_repaired",
  "hidden_layers",
]);
export type IssueCode = z.infer<typeof issueCodeSchema>;

export const issueSeveritySchema = z.enum(["info", "warning", "error"]);
export type IssueSeverity = z.infer<typeof issueSeveritySchema>;

export const issueSchema = z.object({
  code: issueCodeSchema,
  severity: issueSeveritySchema,
  message: z.string(),
  /** Total occurrences. `entity_ids` and `locations` are capped and may hold fewer. */
  count: z.int().positive(),
  entity_ids: z.array(z.string()),
  locations: z.array(pointSchema),
});
export type Issue = z.infer<typeof issueSchema>;

// --- Document --------------------------------------------------------------------------------------

export const drawingIrSchema = z.object({
  schema_version: z.literal(IR_SCHEMA_VERSION),
  source: z.object({
    format: z.literal("dxf"),
    dxf_version: z.string(),
    release: z.string(),
    encoding: z.string(),
    /** The file broke the DXF rules and was read in recovery mode. */
    recovered: z.boolean(),
  }),
  units: unitsSchema,
  extents: extentsSchema.nullable(),
  /** Tolerances used while parsing. The first two are in drawing units. */
  tolerances: z.object({
    /** Points closer than this count as the same point. */
    coincidence: z.number().positive(),
    /** Points closer than this, but not coincident, are reported as a gap. */
    gap: z.number().positive(),
    /** Largest chord error of flattened curves, as a fraction of the size of the curve itself. */
    flattening_ratio: z.number().positive(),
  }),
  layers: z.array(layerSchema),
  entities: z.array(entitySchema),
  issues: z.array(issueSchema),
  stats: z.object({
    /** IR entities by type. */
    entities: z.record(z.string(), z.int()),
    /** Modelspace entities by DXF type, before expansion. */
    source_entities: z.record(z.string(), z.int()),
    /** DXF types that could not be represented. */
    skipped: z.record(z.string(), z.int()),
  }),
});
export type DrawingIR = z.infer<typeof drawingIrSchema>;

/** Small digest of an IR, stored with the job so listings never load the full document. */
export const drawingSummarySchema = z.object({
  schema_version: z.string(),
  release: z.string(),
  units: unitsSchema,
  extents: extentsSchema.nullable(),
  entity_count: z.int().nonnegative(),
  layer_count: z.int().nonnegative(),
  issue_counts: z.object({
    info: z.int().nonnegative(),
    warning: z.int().nonnegative(),
    error: z.int().nonnegative(),
  }),
  duration_ms: z.int().nonnegative(),
});
export type DrawingSummary = z.infer<typeof drawingSummarySchema>;
