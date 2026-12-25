/** Storage of building models. Each save writes new objects and then moves the row in D1 to them. */
import {
  type AiReport,
  type BuildingModel,
  type DetectionResult,
  type ModelDocument,
  type SavedModel,
  type Unit,
  aiReportSchema,
  detectionResultSchema,
} from "@planform/shared";
import { z } from "zod";
import type { Env } from "../env";
import { ApiError, notFound } from "../errors";
import { type ClaimedJob, finishJob, isBusy } from "./jobs";
import { ProcessorFailure, resolveModel } from "./processor";
import { type DrawingRow, currentDrawing, drawingFolder, now } from "./projects";

export interface ModelRow {
  drawing_id: string;
  revision: number;
  edited: number;
  unit: Unit;
  model_key: string;
  report_key: string;
  updated_at: string;
}

const modelFileSchema = detectionResultSchema.pick({ model: true, resolution: true });
const reportFileSchema = detectionResultSchema
  .pick({ report: true, questions: true })
  .extend({ ai: aiReportSchema });

const CONFLICT = "This plan was changed somewhere else. Reload it to continue.";

export async function readModel(
  env: Env,
  userId: string,
  projectId: string,
): Promise<ModelDocument> {
  const drawing = await currentDrawing(env, userId, projectId);
  // A save between reading the row and reading the files removes the files, so look twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await findModel(env, drawing.id);
    if (!row) break;
    const [model, report] = await Promise.all([
      readFile(env, row.model_key, modelFileSchema),
      readFile(env, row.report_key, reportFileSchema),
    ]);
    if (model && report) {
      return { revision: row.revision, edited: row.edited === 1, ...model, ...report };
    }
  }
  throw notFound("The building model");
}

type SavedPlan = Pick<ModelDocument, "revision" | "model" | "resolution">;

/** The model and its revision, for a job. */
export async function readBuildingModel(env: Env, drawingId: string): Promise<SavedPlan | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await findModel(env, drawingId);
    if (!row) break;
    const file = await readFile(env, row.model_key, modelFileSchema);
    if (file) return { revision: row.revision, ...file };
  }
  return null;
}

/** The plan as the user sees it. A conflict when it has changed since. */
export async function readPlan(env: Env, userId: string, projectId: string, revision: number): Promise<SavedPlan> {
  const drawing = await currentDrawing(env, userId, projectId);
  const plan = await readBuildingModel(env, drawing.id);
  if (!plan) throw notFound("The building model");
  if (plan.revision !== revision) throw new ApiError("conflict", CONFLICT);
  return plan;
}

/** Stores a model edited by the user. The resolution always comes from the processor, never from outside. */
export async function saveModel(
  env: Env,
  userId: string,
  projectId: string,
  revision: number,
  model: BuildingModel,
): Promise<SavedModel> {
  const drawing = await currentDrawing(env, userId, projectId);
  const row = await findModel(env, drawing.id);
  if (!row) throw notFound("The building model");
  if (row.revision !== revision) throw new ApiError("conflict", CONFLICT);
  if (row.unit !== model.unit) {
    throw new ApiError("bad_request", "The model is in a different unit than the drawing.");
  }
  if (await isBusy(env, drawing.id)) {
    throw new ApiError("conflict", "The drawing is being processed. Wait until that is done.");
  }

  let resolution: SavedModel["resolution"];
  try {
    resolution = await resolveModel(env, userId, model);
  } catch (error) {
    if (error instanceof ProcessorFailure) throw new ApiError(error.code, error.message);
    throw error;
  }
  const key = `${drawingFolder(drawing.project_id, drawing.id)}/model-${crypto.randomUUID()}.json`;
  await writeFile(env, key, { model, resolution });
  const at = now();
  const [updated] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE models SET revision = revision + 1, edited = 1, model_key = ?, updated_at = ?
       WHERE drawing_id = ? AND revision = ?`,
    ).bind(key, at, drawing.id, revision),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(at, projectId),
  ]);
  if (!updated?.meta.changes) {
    // Someone else saved first.
    await env.FILES.delete(key);
    throw new ApiError("conflict", CONFLICT);
  }
  await env.FILES.delete(row.model_key);
  return { revision: revision + 1, resolution };
}

/** Stores the result of a detection and ends its job. An earlier model is replaced. */
export async function storeDetection(
  env: Env,
  job: ClaimedJob,
  result: DetectionResult,
  ai: AiReport,
  message: string,
): Promise<void> {
  const { drawing } = job;
  const { model, resolution, report, questions } = result;
  const folder = drawingFolder(drawing.project_id, drawing.id);
  const modelKey = `${folder}/model-${crypto.randomUUID()}.json`;
  const reportKey = `${folder}/report-${crypto.randomUUID()}.json`;
  const previous = await findModel(env, drawing.id);
  await Promise.all([
    writeFile(env, modelKey, { model, resolution }),
    writeFile(env, reportKey, { report, questions, ai }),
  ]);
  const [stored] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO models (drawing_id, revision, edited, unit, model_key, report_key, updated_at)
       SELECT id, 1, 0, ?1, ?2, ?3, ?4 FROM drawings WHERE id = ?5
       ON CONFLICT (drawing_id) DO UPDATE SET revision = revision + 1, edited = 0,
         unit = ?1, model_key = ?2, report_key = ?3, updated_at = ?4`,
    ).bind(model.unit, modelKey, reportKey, now(), drawing.id),
    ...finishJob(env, job.id, message),
  ]);
  if (!stored?.meta.changes) {
    // The project was deleted in the meantime.
    await env.FILES.delete([modelKey, reportKey]);
  } else if (previous) {
    await env.FILES.delete([previous.model_key, previous.report_key]);
  }
}

const findModel = (env: Env, drawingId: DrawingRow["id"]) =>
  env.DB.prepare("SELECT * FROM models WHERE drawing_id = ?").bind(drawingId).first<ModelRow>();

const writeFile = (env: Env, key: string, value: unknown) =>
  env.FILES.put(key, JSON.stringify(value), { httpMetadata: { contentType: "application/json" } });

async function readFile<T>(env: Env, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const object = await env.FILES.get(key);
  return object && schema.parse(await object.json());
}
