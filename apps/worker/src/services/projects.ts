/** Project, drawing and job records. Every lookup by a user goes through the owner's ID. */
import {
  type Drawing,
  type DrawingSummary,
  type Job,
  type JobEvent,
  type JobStatus,
  type Project,
  type ProjectListItem,
  type Roles,
  type SolidInfo,
  type Unit,
  drawingSummarySchema,
  rolesSchema,
  solidSummarySchema,
} from "@planform/shared";
import type { Env } from "../env";
import { ApiError, notFound } from "../errors";
import type { JobRow } from "./jobs";
import type { ModelRow } from "./models";
import type { SolidRow } from "./solids";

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
  /** JSON `Roles`. */
  user_roles: string;
  ai_roles: string;
  uploaded_at: string;
}

export const now = () => new Date().toISOString();

function toDrawing(row: DrawingRow): Drawing {
  return {
    id: row.id,
    filename: row.filename,
    format: row.format,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    uploaded_at: row.uploaded_at,
    confirmed_unit: row.confirmed_unit,
    user_roles: readRoles(row.user_roles),
    summary: readSummary(row),
  };
}

export const readRoles = (json: string): Roles => rolesSchema.parse(JSON.parse(json));

const readSummary = (row: DrawingRow): DrawingSummary | null =>
  row.summary ? drawingSummarySchema.parse(JSON.parse(row.summary)) : null;

/** The unit to work with, or null while the user still has to confirm it. */
export function settledUnit(row: DrawingRow): Unit | null {
  if (row.confirmed_unit) return row.confirmed_unit;
  const units = readSummary(row)?.units;
  return units && !units.needs_confirmation ? units.value : null;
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

const toSolidInfo = (row: SolidRow): SolidInfo => ({
  revision: row.revision,
  summary: solidSummarySchema.parse(JSON.parse(row.summary)),
  created_at: row.created_at,
});

export async function findProject(env: Env, userId: string, projectId: string): Promise<ProjectRow> {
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
  const project = "FROM projects WHERE id = ?1 AND user_id = ?2";
  const drawingId = `(SELECT current_drawing_id ${project})`;
  const jobId = `(SELECT current_job_id ${project})`;
  const lastBuild = `FROM jobs WHERE drawing_id = ${drawingId} AND type = 'build'
    ORDER BY created_at DESC, rowid DESC LIMIT 1`;
  const events = "SELECT at, level, message FROM job_events WHERE job_id =";
  // One step, including which job is the current one. If the parse ended in between, it would look as if
  // nothing followed, and the page would stop asking.
  const [found, drawing, job, log, model, build, buildLog, solid] = await env.DB.batch<unknown>(
    [
      `SELECT * ${project}`,
      `SELECT * FROM drawings WHERE id = ${drawingId}`,
      `SELECT * FROM jobs WHERE id = ${jobId}`,
      `${events} ${jobId} ORDER BY id`,
      `SELECT * FROM models WHERE drawing_id = ${drawingId}`,
      `SELECT * ${lastBuild}`,
      `${events} (SELECT id ${lastBuild}) ORDER BY id`,
      `SELECT * FROM solids WHERE drawing_id = ${drawingId}`,
    ].map((query) => env.DB.prepare(query).bind(projectId, userId)),
  );
  const row = found?.results[0] as ProjectRow | undefined;
  if (!row) throw notFound("This project");
  const drawingRow = drawing?.results[0] as DrawingRow | undefined;
  const jobRow = job?.results[0] as JobRow | undefined;
  const modelRow = model?.results[0] as ModelRow | undefined;
  const buildRow = build?.results[0] as JobRow | undefined;
  const solidRow = solid?.results[0] as SolidRow | undefined;
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    drawing: drawingRow ? toDrawing(drawingRow) : null,
    job: jobRow ? toJob(jobRow, (log?.results ?? []) as JobEvent[]) : null,
    model: modelRow
      ? {
          revision: modelRow.revision,
          edited: modelRow.edited === 1,
          updated_at: modelRow.updated_at,
        }
      : null,
    build: buildRow ? toJob(buildRow, (buildLog?.results ?? []) as JobEvent[]) : null,
    solid: solidRow ? toSolidInfo(solidRow) : null,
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
  // Files first: if this fails the project is still listed, and deleting it again finishes the work.
  await deleteFolder(env, `${projectFolder(projectId)}/`);
  await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId).run();
}

/** Everything that belongs to a project is stored below this key. */
export const projectFolder = (projectId: string) => `projects/${projectId}`;

export const drawingFolder = (projectId: string, drawingId: string) =>
  `${projectFolder(projectId)}/drawings/${drawingId}`;

async function deleteFolder(env: Env, prefix: string): Promise<void> {
  for (;;) {
    const { objects, truncated } = await env.FILES.list({ prefix });
    if (objects.length) await env.FILES.delete(objects.map((object) => object.key));
    if (!truncated) return;
  }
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

export async function assertOwned(env: Env, userId: string, projectId: string): Promise<void> {
  await findProject(env, userId, projectId);
}
