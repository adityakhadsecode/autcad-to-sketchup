/** 3D model: what the geometry engine built from a building model. The geometry itself is in files. */
import { z } from "zod";
import { idSchema, openingKindSchema } from "./model";

export const SOLID_SCHEMA_VERSION = "1.1.0";

/** `glb` is also what the 3D view shows. `obj` is a ZIP file: the shapes and their colours. */
export const exportFormatSchema = z.enum(["glb", "dae", "obj"]);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

/** `wall`: a wall for which the plan does not show whether it is external. */
export const solidKindSchema = z.enum([
  "external_wall",
  "internal_wall",
  "wall",
  "column",
  "slab",
  "stair",
  "furniture",
  "roof",
]);
export type SolidKind = z.infer<typeof solidKindSchema>;

/** What the GLB file says about each solid, in the `extras` of its node. */
export const solidExtrasSchema = z.object({
  kind: solidKindSchema,
  /** The element of the building model. Floors and roofs follow from the walls, so they have none. */
  id: idSchema.optional(),
  /** Name of the whole, if this is only a part of it: a flight or a landing of a stair. */
  part_of: z.string().max(100).optional(),
  /** The openings of a wall as they were cut, in the coordinates of its mesh. */
  openings: z
    .array(
      z.object({
        id: idSchema,
        kind: openingKindSchema,
        /**
         * Corners in X and Z, all the way around, as wide as the wall is thick. The first half is on one face of the
         * wall and the second half on the other: two each in a straight wall, more in a curved one.
         */
        corners: z.array(z.tuple([z.number(), z.number()])).min(4).max(1000),
        bottom: z.number(),
        top: z.number(),
      }),
    )
    .optional(),
});
export type SolidExtras = z.infer<typeof solidExtrasSchema>;

export const solidSummarySchema = z.object({
  schema_version: z.literal(SOLID_SCHEMA_VERSION),
  /** Only kinds that occur. Every element is a closed solid of its own; stairs are several. */
  groups: z.array(
    z.object({
      kind: solidKindSchema,
      /** Elements, not solids. */
      count: z.int().positive(),
      /** In cubic metres, without the openings. */
      volume: z.number().positive(),
    }),
  ),
  /** Doors, windows and passages cut out of the walls. */
  openings: z.int().nonnegative(),
  triangles: z.int().positive(),
  /** Width, depth and height in metres. */
  size: z.tuple([z.number(), z.number(), z.number()]),
  /**
   * Added to the coordinates in the file, in metres, gives those of the drawing. Zero unless the drawing
   * is far away from its origin, where 3D programs lose precision.
   */
  offset: z.tuple([z.number(), z.number()]),
  /** What the model leaves out, written for the user. */
  notes: z.array(z.string().max(300)).max(10),
  /** All formats of the model. They are made and stored together, one after another in this order. */
  files: z.array(z.object({ format: exportFormatSchema, size: z.int().positive() })).min(1),
  duration_ms: z.int().nonnegative(),
});
export type SolidSummary = z.infer<typeof solidSummarySchema>;
