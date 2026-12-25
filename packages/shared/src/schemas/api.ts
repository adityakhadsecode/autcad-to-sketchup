/** Payloads exchanged between the browser and the Worker. */
import { z } from "zod";
import { drawingSummarySchema, unitSchema } from "./ir";
import {
  buildingModelSchema,
  detectionReportSchema,
  resolutionSchema,
  roleQuestionSchema,
  rolesSchema,
} from "./model";
import { solidSummarySchema } from "./solid";

export const errorCodeSchema = z.enum([
  // Request problems
  "bad_request",
  "unauthenticated",
  "forbidden_origin",
  "not_found",
  "conflict",
  "limit_reached",
  "too_many_requests",
  "ai_unavailable",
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
  "model_incomplete",
  "geometry_failed",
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
  /**
   * `parse` reads the file, `detect` looks for walls and rooms. A detection follows every parse. `build`
   * makes the 3D model when the user asks for it.
   */
  type: z.enum(["parse", "detect", "build"]),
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
  /** What the user said layers and blocks hold. Overrides names and the AI. */
  user_roles: rolesSchema,
  summary: drawingSummarySchema.nullable(),
});
export type Drawing = z.infer<typeof drawingSchema>;

/** Where the building model of a project stands. The model itself is fetched separately. */
export const modelInfoSchema = z.object({
  /** Goes up with every change. A save must name the revision that it is based on. */
  revision: z.int().positive(),
  /** Changed by a person since the last detection. */
  edited: z.boolean(),
  updated_at: z.string(),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;

/** The last 3D model that was built. The file is fetched separately. */
export const solidInfoSchema = z.object({
  /** The revision of the building model it shows. It is out of date when that has moved on. */
  revision: z.int().positive(),
  summary: solidSummarySchema,
  created_at: z.string(),
});
export type SolidInfo = z.infer<typeof solidInfoSchema>;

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
  /** The last job that read the drawing. */
  job: jobSchema.nullable(),
  model: modelInfoSchema.nullable(),
  /** The last job that built a 3D model. The plan can be edited while it runs. */
  build: jobSchema.nullable(),
  solid: solidInfoSchema.nullable(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectNameSchema = z.string().trim().min(1, "Enter a project name.").max(120);

export const createProjectSchema = z.object({ name: projectNameSchema });
export const updateProjectSchema = z.object({ name: projectNameSchema });
export const confirmUnitSchema = z.object({ unit: unitSchema });

export const startDetectionSchema = z.object({ user_roles: rolesSchema });

/** What the AI contributed to a detection. It only ever names layers and blocks. */
export const aiReportSchema = z.object({
  status: z.enum(["not_needed", "not_configured", "used", "rejected", "failed"]),
  /** Names that were sent, and how many of them got a usable answer. */
  asked: z.int().nonnegative(),
  answered: z.int().nonnegative(),
});
export type AiReport = z.infer<typeof aiReportSchema>;

export const modelDocumentSchema = z.object({
  revision: z.int().positive(),
  edited: z.boolean(),
  model: buildingModelSchema,
  resolution: resolutionSchema,
  report: detectionReportSchema,
  /** Layers and blocks whose meaning is still unknown. */
  questions: z.array(roleQuestionSchema),
  ai: aiReportSchema,
});
export type ModelDocument = z.infer<typeof modelDocumentSchema>;

export const saveModelSchema = z.object({ revision: z.int().positive(), model: buildingModelSchema });
export type SaveModel = z.infer<typeof saveModelSchema>;

export const savedModelSchema = z.object({
  revision: z.int().positive(),
  resolution: resolutionSchema,
});
export type SavedModel = z.infer<typeof savedModelSchema>;

export const configSchema = z.object({
  max_upload_bytes: z.int().positive(),
  accepted_extensions: z.array(z.string()),
  /** Host of the AI service, or null when none is set up. What is sent there is in docs/api.md. */
  ai_host: z.string().nullable(),
  /** Where drawings are read and models are built. The page only loads the CAD engine if it is needed. */
  engine: z.enum(["browser", "server"]),
});
export type Config = z.infer<typeof configSchema>;
