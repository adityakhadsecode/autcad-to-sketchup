/** Storage of 3D models. Only the last one of each drawing is kept. */
import type { SolidSummary } from "@planform/shared";
import type { Env } from "../env";
import { notFound } from "../errors";
import { storeStream } from "./files";
import { type ClaimedJob, finishJob } from "./jobs";
import type { ProcessedFile } from "./processor";
import { currentDrawing, drawingFolder, now } from "./projects";

export interface SolidRow {
  drawing_id: string;
  revision: number;
  file_key: string;
  size_bytes: number;
  /** JSON `SolidSummary`. */
  summary: string;
  created_at: string;
}

/** Stores the file and ends the job. An earlier 3D model is replaced. */
export async function storeSolid(
  env: Env,
  { id, drawing }: ClaimedJob,
  revision: number,
  file: ProcessedFile<SolidSummary>,
  message: string,
): Promise<void> {
  const key = `${drawingFolder(drawing.project_id, drawing.id)}/solid-${crypto.randomUUID()}.glb`;
  await storeStream(env, key, file, "model/gltf-binary");
  const [previous, stored] = await env.DB.batch<Pick<SolidRow, "file_key">>([
    env.DB.prepare("SELECT file_key FROM solids WHERE drawing_id = ?").bind(drawing.id),
    env.DB.prepare(
      `INSERT INTO solids (drawing_id, revision, file_key, size_bytes, summary, created_at)
       SELECT id, ?1, ?2, ?3, ?4, ?5 FROM drawings WHERE id = ?6
       ON CONFLICT (drawing_id) DO UPDATE SET
         revision = ?1, file_key = ?2, size_bytes = ?3, summary = ?4, created_at = ?5`,
    ).bind(revision, key, file.size, JSON.stringify(file.summary), now(), drawing.id),
    ...finishJob(env, id, message),
  ]);
  // Without a row, the project was deleted in the meantime.
  const unused = stored?.meta.changes ? previous?.results[0]?.file_key : key;
  if (unused) await env.FILES.delete(unused);
}

/** The GLB file, and the name of the drawing it belongs to. */
export async function openSolid(
  env: Env,
  userId: string,
  projectId: string,
  onlyIf: Headers,
): Promise<{ object: R2Object | R2ObjectBody; filename: string }> {
  const drawing = await currentDrawing(env, userId, projectId);
  // Building again removes the file, which can happen just after reading the row. So look twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await env.DB.prepare("SELECT file_key FROM solids WHERE drawing_id = ?")
      .bind(drawing.id)
      .first<Pick<SolidRow, "file_key">>();
    if (!row) break;
    const object = await env.FILES.get(row.file_key, { onlyIf });
    if (object) return { object, filename: drawing.filename };
  }
  throw notFound("The 3D model");
}
