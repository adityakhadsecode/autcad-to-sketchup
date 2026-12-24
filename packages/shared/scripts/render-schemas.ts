import { z } from "zod";
import {
  buildingModelSchema,
  detectionOptionsSchema,
  detectionResultSchema,
  drawingIrSchema,
  drawingSummarySchema,
  solidExtrasSchema,
  solidSummarySchema,
} from "../src/index";

export function renderSchemas(): Record<string, string> {
  const render = (schema: z.ZodType) => `${JSON.stringify(z.toJSONSchema(schema), null, 2)}\n`;
  return {
    "drawing-ir.schema.json": render(drawingIrSchema),
    "drawing-summary.schema.json": render(drawingSummarySchema),
    "building-model.schema.json": render(buildingModelSchema),
    "detection-options.schema.json": render(detectionOptionsSchema),
    "detection-result.schema.json": render(detectionResultSchema),
    "solid-extras.schema.json": render(solidExtrasSchema),
    "solid-summary.schema.json": render(solidSummarySchema),
  };
}
