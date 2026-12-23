/** Project, drawing and job records. Every lookup by a user goes through the owner's ID. */
import {
  type Drawing,
  type ErrorCode,
  type Job,
  type JobEvent,
  type JobStatus,
  type Project,
  type ProjectListItem,
  type Unit,
  drawingSummarySchema,
} from "@planform/shared";
import type { Env } from "../env";
import { ApiError, notFound } from "../errors";

export const MAX_PROJECTS_PER_USER = 100;

interface ProjectRow {
  id: string;
  name: string;
  current_drawing_id: string | null;
  current_job_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DrawingRow {
  id: string;
  project_id: string;
  filename: string;
  format: "dxf";
  size_bytes: number;
  sha256: string;
  source_key: string;
  ir_key: string | null;
  summary: string | null;
  confirmed_unit: Unit | null;
  uploaded_at: string;
}

interface JobRow {
  id: string;
  drawing_id: string;
  type: "parse";
  status: JobStatus;
  attempts: number;
  error_code: ErrorCode | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

const now = () => new Date().toISOString();

function toDrawing(row: DrawingRow): Drawing {
  return {
    id: row.id,
    filename: row.filename,
    format: row.format,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    uploaded_at: row.uploaded_at,
    confirmed_unit: row.confirmed_unit,
    summary: row.summary ? drawingSummarySchema.parse(JSON.parse(row.summary)) : null,
  };
}

function toJob(row: JobRow, events: JobEvent[]): Job {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? "" } : null,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    events,
  };
}

async function findProject(env: Env, userId: string, projectId: string): Promise<ProjectRow> {
  const row = await env.DB.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .bind(projectId, userId)
    .first<ProjectRow>();
  if (!row) throw notFound("This project");
  return row;
}

export async function listProjects(env: Env, userId: string): Promise<ProjectListItem[]> {
  const { results: projects } = await env.DB.prepare(
    `SELECT p.*, j.status AS job_status FROM projects p
     LEFT JOIN jobs j ON j.id = p.current_job_id
     WHERE p.user_id = ? ORDER BY p.updated_at DESC`,
  )
    .bind(userId)
    .all<ProjectRow & { job_status: JobStatus | null }>();
  const { results: drawings } = await env.DB.prepare(
    `SELECT d.* FROM drawings d JOIN projects p ON p.current_drawing_id = d.id WHERE p.user_id = ?`,
  )
    .bind(userId)
    .all<DrawingRow>();
  const byProject = new Map(drawings.map((row) => [row.project_id, row]));
  return projects.map((row) => {
    const drawing = byProject.get(row.id);
    return {
      id: row.id,
      name: row.name,
      created_at: row.created_at,
      updated_at: row.updated_at,
      drawing: drawing ? toDrawing(drawing) : null,
      job_status: row.job_status,
    };
  });
}

export async function getProject(env: Env, userId: string, projectId: string): Promise<Project> {
  const row = await findProject(env, userId, projectId);
  const [drawing, job, events] = await env.DB.batch<unknown>([
    env.DB.prepare("SELECT * FROM drawings WHERE id = ?").bind(row.current_drawing_id),
    env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(row.current_job_id),
    env.DB.prepare("SELECT at, level, message FROM job_events WHERE job_id = ? ORDER BY id").bind(
      row.current_job_id,
    ),
  ]);
  const drawingRow = drawing?.results[0] as DrawingRow | undefined;
  const jobRow = job?.results[0] as JobRow | undefined;
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    drawing: drawingRow ? toDrawing(drawingRow) : null,
    job: jobRow ? toJob(jobRow, (events?.results ?? []) as JobEvent[]) : null,
  };
}

export async function createProject(env: Env, userId: string, name: string): Promise<string> {
  const id = crypto.randomUUID();
  // The count and the insert are one statement, so parallel requests cannot pass the limit.
  const { meta } = await env.DB.prepare(
    `INSERT INTO projects (id, user_id, name, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?4
     WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ?2) < ?5`,
  )
    .bind(id, userId, name, now(), MAX_PROJECTS_PER_USER)
    .run();
  if (meta.changes === 0) {
    throw new ApiError(
      "limit_reached",
      `You have reached the limit of ${MAX_PROJECTS_PER_USER} projects. Delete one to continue.`,
    );
  }
  return id;
}

export async function renameProject(env: Env, userId: string, projectId: string, name: string) {
  await findProject(env, userId, projectId);
  await env.DB.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?")
    .bind(name, now(), projectId)
    .run();
}

export async function deleteProject(env: Env, userId: string, projectId: string): Promise<void> {
  await findProject(env, userId, projectId);
  const { results } = await env.DB.prepare(
    "SELECT source_key, ir_key FROM drawings WHERE project_id = ?",
  )
    .bind(projectId)
    .all<Pick<DrawingRow, "source_key" | "ir_key">>();
  const keys = results.flatMap((row) => [row.source_key, ...(row.ir_key ? [row.ir_key] : [])]);
  // Files first: if this fails the project is still listed, and deleting it again finishes the work.
  for (let start = 0; start < keys.length; start += 1000) {
    await env.FILES.delete(keys.slice(start, start + 1000));
  }
  await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId).run();
}

export async function currentDrawing(
  env: Env,
  userId: string,
  projectId: string,
): Promise<DrawingRow> {
  const project = await findProject(env, userId, projectId);
  const row = await env.DB.prepare("SELECT * FROM drawings WHERE id = ?")
    .bind(project.current_drawing_id)
    .first<DrawingRow>();
  if (!row) throw notFound("The drawing");
  return row;
}

export async function confirmUnit(env: Env, userId: string, projectId: string, unit: Unit) {
  const drawing = await currentDrawing(env, userId, projectId);
  await env.DB.batch([
    env.DB.prepare("UPDATE drawings SET confirmed_unit = ? WHERE id = ?").bind(unit, drawing.id),
    env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(now(), projectId),
  ]);
}

export async function assertOwned(env: Env, userId: string, projectId: string): Promise<void> {
  await findProject(env, userId, projectId);
}

/** Records an uploaded file and starts parsing it. */
export async function addDrawing(
  env: Env,
  projectId: string,
  drawing: Pick<DrawingRow, "id" | "filename" | "size_bytes" | "sha256" | "source_key">,
): Promise<void> {
  await startParse(env, projectId, drawing.id, [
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
  const active = await env.DB.prepare(
    "SELECT 1 FROM jobs WHERE drawing_id = ? AND status IN ('queued', 'processing')",
  )
    .bind(drawing.id)
    .first();
  if (active) throw new ApiError("conflict", "This drawing is already being processed.");
  await startParse(env, projectId, drawing.id, []);
}

async function startParse(
  env: Env,
  projectId: string,
  drawingId: string,
  first: D1PreparedStatement[],
): Promise<void> {
  const jobId = crypto.randomUUID();
  const at = now();
  await env.DB.batch([
    ...first,
    env.DB.prepare(
      "INSERT INTO jobs (id, drawing_id, type, status, created_at) VALUES (?, ?, 'parse', 'queued', ?)",
    ).bind(jobId, drawingId, at),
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
  drawing_id: string;
  source_key: string;
  /** Result of an earlier run, replaced when this one succeeds. */
  ir_key: string | null;
  sha256: string;
}

/** Marks a job as running. Returns null when it no longer exists or has already finished. */
export async function claimJob(env: Env, jobId: string): Promise<ClaimedJob | null> {
  const { meta } = await env.DB.prepare(
    `UPDATE jobs SET status = 'processing', attempts = attempts + 1, started_at = ?,
       error_code = NULL, error_message = NULL
     WHERE id = ? AND status IN ('queued', 'processing')`,
  )
    .bind(now(), jobId)
    .run();
  if (meta.changes === 0) return null;
  await addEvent(env, jobId, "info", "Reading the drawing.");
  return env.DB.prepare(
    `SELECT j.id, j.drawing_id, d.source_key, d.ir_key, d.sha256
     FROM jobs j JOIN drawings d ON d.id = j.drawing_id WHERE j.id = ?`,
  )
    .bind(jobId)
    .first<ClaimedJob>();
}

/** Stores the result. Returns false when the project was deleted in the meantime. */
export async function completeJob(
  env: Env,
  job: ClaimedJob,
  irKey: string,
  summary: string,
  message: string,
): Promise<boolean> {
  const drawing = await env.DB.prepare("UPDATE drawings SET ir_key = ?, summary = ? WHERE id = ?")
    .bind(irKey, summary, job.drawing_id)
    .run();
  if (drawing.meta.changes === 0) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE id = ?").bind(
      now(),
      job.id,
    ),
    env.DB.prepare(
      "INSERT INTO job_events (job_id, at, level, message) VALUES (?, ?, 'info', ?)",
    ).bind(job.id, now(), message),
  ]);
  return true;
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

async function addEvent(env: Env, jobId: string, level: JobEvent["level"], message: string) {
  await env.DB.prepare("INSERT INTO job_events (job_id, at, level, message) VALUES (?, ?, ?, ?)")
    .bind(jobId, now(), level, message)
    .run();
}
