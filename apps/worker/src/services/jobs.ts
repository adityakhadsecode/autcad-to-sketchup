/** Jobs: starting them for the user, and their state while the queue works on them. */
import type { ErrorCode, Job, JobEvent, JobStatus, Roles, Unit } from "@planform/shared";
import type { Env } from "../env";
import { ApiError } from "../errors";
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
  await startJob(env, "parse", projectId, drawing.id, [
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
  ]);
}

/** Parses the current drawing again, for example after a temporary failure. */
export async function restartParse(env: Env, userId: string, projectId: string): Promise<void> {
  const drawing = await currentDrawing(env, userId, projectId);
  await assertIdle(env, drawing.id);
  await startJob(env, "parse", projectId, drawing.id);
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
  await startJob(env, "detect", projectId, drawing.id, [store]);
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
  await startJob(env, "detect", projectId, drawing.id, [
    env.DB.prepare("UPDATE drawings SET user_roles = ? WHERE id = ?").bind(
      JSON.stringify(roles),
      drawing.id,
    ),
  ]);
}

export async function isBusy(env: Env, drawingId: string): Promise<boolean> {
  const active = await env.DB.prepare(
    "SELECT 1 FROM jobs WHERE drawing_id = ? AND status IN ('queued', 'processing')",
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

/** Creates a job, makes it the current one of the project and queues it. */
export async function startJob(
  env: Env,
  type: JobType,
  projectId: string,
  drawingId: string,
  first: D1PreparedStatement[] = [],
): Promise<void> {
  const jobId = crypto.randomUUID();
  const at = now();
  await env.DB.batch([
    ...first,
    env.DB.prepare(
      "INSERT INTO jobs (id, drawing_id, type, status, created_at) VALUES (?, ?, ?, 'queued', ?)",
    ).bind(jobId, drawingId, type, at),
    env.DB.prepare(
      "INSERT INTO job_events (job_id, at, level, message) VALUES (?, ?, 'info', 'Waiting to be processed.')",
    ).bind(jobId, at),
    env.DB.prepare(
      "UPDATE projects SET current_drawing_id = ?, current_job_id = ?, updated_at = ? WHERE id = ?",
    ).bind(drawingId, jobId, at, projectId),
  ]);
  try {
    await env.JOBS.send({ job_id: jobId });
  } catch (error) {
    // The file is safe. Fail the job so the user can start it again instead of waiting for nothing.
    const message = "Processing could not be started. Try again in a moment.";
    await failJob(env, jobId, "enqueue_failed", message);
    throw new ApiError("enqueue_failed", message);
  }
}

// --- Job state, used by the queue consumers ---

export interface ClaimedJob {
  id: string;
  type: JobType;
  drawing: DrawingRow;
}

const STARTED: Record<JobType, string> = {
  parse: "Reading the drawing.",
  detect: "Looking for walls, doors, windows and rooms.",
};

/** Marks a job as running. Returns null when it no longer exists or has already finished. */
export async function claimJob(env: Env, jobId: string): Promise<ClaimedJob | null> {
  const job = await env.DB.prepare(
    `UPDATE jobs SET status = 'processing', attempts = attempts + 1, started_at = ?,
       error_code = NULL, error_message = NULL
     WHERE id = ? AND status IN ('queued', 'processing') RETURNING type, drawing_id`,
  )
    .bind(now(), jobId)
    .first<Pick<JobRow, "type" | "drawing_id">>();
  if (!job) return null;
  await addEvent(env, jobId, "info", STARTED[job.type]);
  const drawing = await env.DB.prepare("SELECT * FROM drawings WHERE id = ?")
    .bind(job.drawing_id)
    .first<DrawingRow>();
  return drawing && { id: jobId, type: job.type, drawing };
}

/** The statements that end a job well, to be run together with those that store its result. */
export function finishJob(env: Env, jobId: string, message: string): D1PreparedStatement[] {
  // Selecting from `jobs` makes both do nothing when the project was deleted in the meantime.
  return [
    env.DB.prepare("UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE id = ?").bind(
      now(),
      jobId,
    ),
    env.DB.prepare(
      `INSERT INTO job_events (job_id, at, level, message)
       SELECT id, ?, 'info', ? FROM jobs WHERE id = ?`,
    ).bind(now(), message, jobId),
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

export async function addEvent(
  env: Env,
  jobId: string,
  level: JobEvent["level"],
  message: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO job_events (job_id, at, level, message)
     SELECT id, ?, ?, ? FROM jobs WHERE id = ?`,
  )
    .bind(now(), level, message, jobId)
    .run();
}
