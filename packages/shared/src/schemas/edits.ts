/**
 * Changes to a plan that the AI suggests and a person accepts. A list of what can be done, not of
 * geometry: each entry names elements and values, and the editor works out the rest with the same
 * functions that a person uses. All lengths are in drawing units.
 */
import { z } from "zod";
import {
  type FinishKind,
  NO_FINISHES,
  furnitureKindSchema,
  idSchema,
  openingKindSchema,
  roofSchema,
} from "./model";

export const elementKindSchema = z.enum(["wall", "opening", "column", "stair", "furniture", "room"]);
export type EditTarget = z.infer<typeof elementKindSchema>;

/** A length that was asked for, or by how much a length changes. */
export const amountSchema = z.strictObject({
  change: z.enum(["set", "add", "subtract"]),
  value: z.number().min(0).max(1e12),
});
export type Amount = z.infer<typeof amountSchema>;

/** One that the plan or the list of common materials has, or a new one if it has a colour. */
export const materialChoiceSchema = z.strictObject({
  name: z.string().trim().min(1).max(50),
  color: z.string().regex(/^#[0-9a-f]{6}$/).nullable(),
});
export type MaterialChoice = z.infer<typeof materialChoiceSchema>;

/** Sides as seen in the plan. */
export const planSideSchema = z.enum(["left", "right", "top", "bottom"]);
export type PlanSide = z.infer<typeof planSideSchema>;

export const finishKindSchema = z.enum(Object.keys(NO_FINISHES) as [FinishKind, ...FinishKind[]]);

/** How each value is written. The AI writes them in another way than the API, see the Worker. */
interface Notation {
  targets: (...kinds: EditTarget[]) => z.ZodType<string[]>;
  amount: z.ZodType<Amount>;
  /** In degrees. */
  slope: z.ZodType<number>;
  count: z.ZodType<number>;
  material: z.ZodType<MaterialChoice>;
}

const hasChange = (edit: Record<string, unknown>) =>
  Object.entries(edit).some(([key, value]) => key !== "do" && key !== "targets" && value !== undefined);

/** Null always means: no value of its own any more. */
export const planEditSchemaIn = ({ targets, amount, slope, count, material }: Notation) => {
  const length = amount.nullable().optional();
  return z.discriminatedUnion("do", [
    z
      .strictObject({
        do: z.literal("walls"),
        targets: targets("wall"),
        thickness: amount.optional(),
        height: length,
        /** Null: follows from the plan. */
        position: z.enum(["external", "internal"]).nullable().optional(),
        /** Null: as the form of the roof has it. */
        roof_above: z.enum(["slope", "gable"]).nullable().optional(),
      })
      .refine(hasChange),
    z
      .strictObject({
        do: z.literal("openings"),
        targets: targets("opening"),
        kind: openingKindSchema.optional(),
        width: amount.optional(),
        height: length,
        sill: length,
        /** Doors: hinges at the other end, or open to the other side of the wall. */
        swap_hinges: z.literal(true).optional(),
        swap_side: z.literal(true).optional(),
      })
      .refine(hasChange),
    z.strictObject({ do: z.literal("columns"), targets: targets("column"), height: length }).refine(hasChange),
    z
      .strictObject({
        do: z.literal("stairs"),
        targets: targets("stair"),
        /** Lines across a stair with one flight. */
        steps: count.optional(),
        height: length,
        /** Up is down, and down is up. */
        reverse: z.literal(true).optional(),
      })
      .refine(hasChange),
    z
      .strictObject({
        do: z.literal("furniture"),
        targets: targets("furniture"),
        kind: furnitureKindSchema.optional(),
        width: amount.optional(),
        depth: amount.optional(),
        height: length,
        /** Quarter turns, counter-clockwise. */
        turns: z.int().min(1).max(3).optional(),
      })
      .refine(hasChange),
    z.strictObject({ do: z.literal("rename"), targets: targets("room"), name: z.string().trim().min(1).max(120) }),
    z.strictObject({
      do: z.literal("move"),
      targets: targets("wall", "opening", "column", "stair", "furniture"),
      /** As seen in the plan. */
      direction: z.enum(["left", "right", "up", "down"]),
      distance: amount.refine(({ change }) => change === "set"),
    }),
    z.strictObject({
      do: z.literal("remove"),
      targets: targets("wall", "opening", "column", "stair", "furniture", "room"),
    }),
    z
      .strictObject({
        do: z.literal("material"),
        targets: targets("wall", "column", "stair", "furniture").optional(),
        /** Everything of a kind. Floors and the roof are not elements, so they only have this. */
        kinds: z.array(finishKindSchema).min(1).max(8).optional(),
        material: material.nullable(),
      })
      .refine((edit) => edit.targets || edit.kinds),
    z
      .strictObject({
        do: z.literal("heights"),
        /** For everything that has no height of its own. The keys are those in the plan. */
        wall: length,
        door: length,
        window_sill: length,
        window_head: length,
        opening: length,
        slab: length,
        stair: length,
        stair_slab: length,
        furniture: z.partialRecord(furnitureKindSchema, amount.nullable()).optional(),
      })
      .refine(hasChange),
    z
      .strictObject({
        do: z.literal("roof"),
        form: z.enum([...roofSchema.shape.form.options, "none"]).optional(),
        pitch: slope.optional(),
        /** Null: none. */
        overhang: length,
        thickness: length,
        /** Roofs with one slope only. */
        low_side: planSideSchema.optional(),
        turn_ridge: z.literal(true).optional(),
      })
      .refine(hasChange),
  ]);
};

export const EDIT_LIMITS = { instruction: 500, edits: 200, selection: 10_000, note: 400 } as const;

export const planEditSchema = planEditSchemaIn({
  targets: () => z.array(idSchema).min(1),
  amount: amountSchema,
  slope: z.number().min(1).max(80),
  count: z.int().min(2).max(200),
  material: materialChoiceSchema,
});
export type PlanEdit = z.infer<typeof planEditSchema>;

// --- API -------------------------------------------------------------------------------------------

export const suggestEditsSchema = z.object({
  /** What to change, in the user's own words. */
  instruction: z.string().trim().min(1, "Say what to change.").max(EDIT_LIMITS.instruction),
  /** The saved plan that it is about. */
  revision: z.int().positive(),
  /** IDs of the selected elements, for "this wall". */
  selection: z.array(idSchema).max(EDIT_LIMITS.selection),
});
export type SuggestEdits = z.infer<typeof suggestEditsSchema>;

export const suggestionSchema = z.object({
  edits: z.array(planEditSchema).max(EDIT_LIMITS.edits),
  /** What the AI says: a question, or what it cannot do. Text for people, to be shown as it is. */
  note: z.string().max(EDIT_LIMITS.note).nullable(),
  /** Parts of the answer that were not usable and are left out. */
  dropped: z.int().nonnegative(),
});
export type Suggestion = z.infer<typeof suggestionSchema>;
