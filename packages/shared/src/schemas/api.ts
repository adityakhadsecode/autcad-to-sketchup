/** Payloads exchanged between the browser and the Worker. */
import { z } from "zod";
import { drawingSummarySchema, unitSchema } from "./ir";

export const errorCodeSchema = z.enum([
  // Request problems
  "bad_request",
  "unauthenticated",
  "forbidden_origin",
  "not_found",
  "conflict",
  "limit_reached",
  "internal_error",
  // Upload problems
  "length_required",
  "file_empty",
  "file_too_large",
  "unsupported_extension",
  "dwg_not_supported",
  "not_a_dxf",
  "upload_incomplete",
  // Processing problems
  "invalid_dxf",
  "empty_drawing",
  "too_complex",
  "processing_timeout",
  "resource_exhausted",
  "processor_busy",
  "processor_unavailable",
  "processor_error",
  "integrity_mismatch",
  "source_missing",
  "enqueue_failed",
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const apiErrorSchema = z.object({
  error: z.object({ code: errorCodeSchema, message: z.string() }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const jobStatusSchema = z.enum(["queued", "processing", "succeeded", "failed"]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const jobEventSchema = z.object({
  at: z.string(),
  level: z.enum(["info", "warning", "error"]),
  message: z.string(),
});
export type JobEvent = z.infer<typeof jobEventSchema>;

export const jobSchema = z.object({
  id: z.string(),
  type: z.enum(["parse"]),
  status: jobStatusSchema,
  attempts: z.int().nonnegative(),
  error: z.object({ code: errorCodeSchema, message: z.string() }).nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  events: z.array(jobEventSchema),
});
export type Job = z.infer<typeof jobSchema>;

export const drawingSchema = z.object({
  id: z.string(),
  filename: z.string(),
  format: z.enum(["dxf"]),
  size_bytes: z.int().nonnegative(),
  sha256: z.string(),
  uploaded_at: z.string(),
  /** Unit chosen by the user. Overrides whatever the file says. */
  confirmed_unit: unitSchema.nullable(),
  summary: drawingSummarySchema.nullable(),
});
export type Drawing = z.infer<typeof drawingSchema>;

export const projectListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  drawing: drawingSchema.nullable(),
  job_status: jobStatusSchema.nullable(),
});
export type ProjectListItem = z.infer<typeof projectListItemSchema>;

export const projectListSchema = z.object({ projects: z.array(projectListItemSchema) });

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  drawing: drawingSchema.nullable(),
  job: jobSchema.nullable(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectNameSchema = z.string().trim().min(1, "Enter a project name.").max(120);

export const createProjectSchema = z.object({ name: projectNameSchema });
export const updateProjectSchema = z.object({ name: projectNameSchema });
export const confirmUnitSchema = z.object({ unit: unitSchema });

export const configSchema = z.object({
  max_upload_bytes: z.int().positive(),
  accepted_extensions: z.array(z.string()),
});
export type Config = z.infer<typeof configSchema>;
