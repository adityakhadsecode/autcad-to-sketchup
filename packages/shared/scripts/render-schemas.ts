import { z } from "zod";
import { drawingIrSchema, drawingSummarySchema } from "../src/index";

export function renderSchemas(): Record<string, string> {
  const render = (schema: z.ZodType) => `${JSON.stringify(z.toJSONSchema(schema), null, 2)}\n`;
  return {
    "drawing-ir.schema.json": render(drawingIrSchema),
    "drawing-summary.schema.json": render(drawingSummarySchema),
  };
}
