/** Jobs: starting them for the user, and their state while the queue works on them. */
import type { ErrorCode, Job, JobEvent, JobStatus, Roles, Unit } from "@planform/shared";
import type { Env } from "../env";
import { ApiError, notFound } from "../errors";
import { type DrawingRow, currentDrawing, now, settledUnit } from "./projects";

type JobType = Job["type"];

export interface JobRow {
  id: string;
  drawing_id: string;
  type: JobType;
  status: JobStatus;
  attempts: number;
  error_code: ErrorCode | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

/** Records an uploaded file and starts parsing it. */
export async function addDrawing(
  env: Env,
  projectId: string,
  drawing: Pick<DrawingRow, "id" | "filename" | "size_bytes" | "sha256" | "source_key">,
): Promise<void> {
  await startJob(env, "parse", drawing.id, [
    env.DB.prepare(
      `INSERT INTO drawings (id, project_id, filename, format, size_bytes, sha256, source_key, uploaded_at)
       VALUES (?, ?, ?, 'dxf', ?, ?, ?, ?)`,
    ).bind(
      drawing.id,
      projectId,
      drawing.filename,
      drawing.size_bytes,
      drawing.sha256,
      drawing.source_key,
      now(),
    ),
    env.DB.prepare("UPDATE projects SET current_drawing_id = ? WHERE id = ?").bind(
      drawing.id,
      projectId,
    ),
  ]);
}

/** Parses the current drawing again, for example after a temporary failure. */
export async function restartParse(env: Env, userId: string, projectId: string): Promise<void> {
  const drawing = await currentDrawing(env, userId, projectId);
  await assertIdle(env, drawing.id);
  await startJob(env, "parse", drawing.id);
}

/** Stores the unit. Detection measures in it, so it starts, or starts again, when the unit changes. */
export async function confirmUnit(env: Env, userId: string, projectId: string, unit: Unit) {
  const drawing = await currentDrawing(env, userId, projectId);
  const store = env.DB.prepare("UPDATE drawings SET confirmed_unit = ? WHERE id = ?").bind(
    unit,
    drawing.id,
  );
  if (!drawing.ir_key) {
    // Still being read. Detection follows with this unit.
    await store.run();
    return;
  }
  const model = await env.DB.prepare("SELECT unit FROM models WHERE drawing_id = ?")
    .bind(drawing.id)
    .first<{ unit: Unit }>();
  if (model?.unit === unit) {
    await store.run();
    return;
  }
  await assertIdle(env, drawing.id);
  await startJob(env, "detect", drawing.id, [store]);
}

/** Looks for walls again, with what the user says about layers and blocks. */
export async function restartDetection(
  env: Env,
  userId: string,
  projectId: string,
  roles: Roles,
): Promise<void> {
  const drawing = await currentDrawing(env, userId, projectId);
  if (!drawing.ir_key) throw new ApiError("conflict", "The drawing has not been read yet.");
  if (!settledUnit(drawing)) {
    throw new ApiError("conflict", "Confirm the unit of the drawing first.");
  }
  await assertIdle(env, drawing.id);
  await startJob(env, "detect", drawing.id, [
    env.DB.prepare("UPDATE drawings SET user_roles = ? WHERE id = ?").bind(
      JSON.stringify(roles),
      drawing.id,
    ),
  ]);
}

/** Builds the 3D model from the plan as it is saved. */
export async function startBuild(env: Env, userId: string, projectId: string): Promise<void> {
  const drawing = await currentDrawing(env, userId, projectId);
  const jobId = crypto.randomUUID();
  // The check and the insert are one statement, so two requests cannot both start a build.
  const [created, , model] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO jobs (id, drawing_id, type, status, created_at)
       SELECT ?1, drawing_id, 'build', 'queued', ?2 FROM models
       WHERE drawing_id = ?3 AND NOT EXISTS (
         SELECT 1 FROM jobs WHERE drawing_id = ?3 AND status IN ('queued', 'processing'))`,
    ).bind(jobId, now(), drawing.id),
    eventStatement(env, jobId, "info", "Waiting to be built."),
    env.DB.prepare("SELECT 1 FROM models WHERE drawing_id = ?").bind(drawing.id),
  ]);
  if (!created?.meta.changes) {
    if (!model?.results.length) throw notFound("The building model");
    throw new ApiError("conflict", "This drawing is already being processed.");
  }
  await enqueue(env, jobId);
}

/** Whether the plan is about to be replaced. Building the 3D model only reads it. */
export async function isBusy(env: Env, drawingId: string): Promise<boolean> {
  const active = await env.DB.prepare(
    `SELECT 1 FROM jobs
     WHERE drawing_id = ? AND type <> 'build' AND status IN ('queued', 'processing')`,
  )
    .bind(drawingId)
    .first();
  return active !== null;
}

async function assertIdle(env: Env, drawingId: string): Promise<void> {
  if (await isBusy(env, drawingId)) {
    throw new ApiError("conflict", "This drawing is already being processed.");
  }
}

/**
 * Creates a job that reads the current drawing of a project and queues it. `first` runs in the same
 * transaction, and its results are returned. Without that drawing, no job is created.
 */
export async function startJob(
  env: Env,
  type: Exclude<JobType, "build">,
  drawingId: string,
  first: D1PreparedStatement[] = [],
): Promise<D1Result[]> {
  const jobId = crypto.randomUUID();
  const at = now();
  const results = await env.DB.batch([
    ...first,
    env.DB.prepare(
      `INSERT INTO jobs (id, drawing_id, type, status, created_at)
       SELECT ?, current_drawing_id, ?, 'queued', ? FROM projects WHERE current_drawing_id = ?`,
    ).bind(jobId, type, at, drawingId),
    eventStatement(env, jobId, "info", "Waiting to be processed."),
    env.DB.prepare(
      `UPDATE projects SET current_job_id = ?, updated_at = ?
       WHERE current_drawing_id = ?`,
    ).bind(jobId, at, drawingId),
  ]);
  if (results[first.length]?.meta.changes) await enqueue(env, jobId);
  return results.slice(0, first.length);
}

async function enqueue(env: Env, jobId: string): Promise<void> {
  try {
    await env.JOBS.send({ job_id: jobId });
  } catch {
    // Nothing is lost. Fail the job so the user can start it again instead of waiting for nothing.
    const message = "Processing could not be started. Try again in a moment.";
    await failJob(env, jobId, "enqueue_failed", message);
    throw new ApiError("enqueue_failed", message);
  }
}

// --- Job state, used by the queue consumers ---

export interface ClaimedJob {
  id: string;
  type: JobType;
  /** This one included. */
  attempts: number;
  userId: string;
  drawing: DrawingRow;
}

const STARTED: Record<JobType, string> = {
  parse: "Reading the drawing.",
  detect: "Looking for walls, doors, windows and rooms.",
  build: "Building the 3D model.",
};

/** Marks a job as running. Returns null when it no longer exists or has already finished. */
export async function claimJob(env: Env, jobId: string): Promise<ClaimedJob | null> {
  const job = await env.DB.prepare(
    `UPDATE jobs SET status = 'processing', attempts = attempts + 1, started_at = ?,
       error_code = NULL, error_message = NULL
     WHERE id = ? AND status IN ('queued', 'processing') RETURNING type, drawing_id, attempts`,
  )
    .bind(now(), jobId)
    .first<Pick<JobRow, "type" | "drawing_id" | "attempts">>();
  if (!job) return null;
  await addEvent(env, jobId, "info", STARTED[job.type]);
  const drawing = await env.DB.prepare(
    "SELECT d.*, p.user_id FROM drawings d JOIN projects p ON p.id = d.project_id WHERE d.id = ?",
  )
    .bind(job.drawing_id)
    .first<DrawingRow & { user_id: string }>();
  return drawing && { id: jobId, type: job.type, attempts: job.attempts, userId: drawing.user_id, drawing };
}

/** Jobs of a user that were started and have not ended, oldest first. */
export async function unfinishedJobs(env: Env, userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT j.id FROM jobs j JOIN drawings d ON d.id = j.drawing_id JOIN projects p ON p.id = d.project_id
     WHERE p.user_id = ? AND j.status IN ('queued', 'processing') ORDER BY j.created_at`,
  )
    .bind(userId)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
}

/** The statements that end a job well, to be run together with those that store its result. */
export function finishJob(env: Env, jobId: string, message: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE id = ?").bind(
      now(),
      jobId,
    ),
    eventStatement(env, jobId, "info", message),
  ];
}

export async function requeueJob(env: Env, jobId: string, message: string): Promise<void> {
  const { meta } = await env.DB.prepare(
    "UPDATE jobs SET status = 'queued' WHERE id = ? AND status = 'processing'",
  )
    .bind(jobId)
    .run();
  if (meta.changes) await addEvent(env, jobId, "warning", message);
}

export async function failJob(
  env: Env,
  jobId: string,
  code: ErrorCode,
  message: string,
): Promise<void> {
  const { meta } = await env.DB.prepare(
    `UPDATE jobs SET status = 'failed', error_code = ?, error_message = ?, finished_at = ?
     WHERE id = ? AND status IN ('queued', 'processing')`,
  )
    .bind(code, message, now(), jobId)
    .run();
  if (meta.changes) await addEvent(env, jobId, "error", message);
}

/** Does nothing when the job was deleted in the meantime. */
const eventStatement = (env: Env, jobId: string, level: JobEvent["level"], message: string) =>
  env.DB.prepare(
    `INSERT INTO job_events (job_id, at, level, message)
     SELECT id, ?, ?, ? FROM jobs WHERE id = ?`,
  ).bind(now(), level, message, jobId);

export async function addEvent(
  env: Env,
  jobId: string,
  level: JobEvent["level"],
  message: string,
): Promise<void> {
  await eventStatement(env, jobId, level, message).run();
}
