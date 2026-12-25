/** Storage of 3D models. Only the last one of each drawing is kept. */
import { type ExportFormat, type SolidSummary, solidSummarySchema } from "@planform/shared";
import type { Env } from "../env";
import { ApiError, notFound } from "../errors";
import type { StoredFile } from "./file-store";
import { storeStream } from "./files";
import { type ClaimedJob, finishJob } from "./jobs";
import type { ProcessedFile } from "./processor";
import { currentDrawing, drawingFolder, now } from "./projects";

export interface SolidRow {
  drawing_id: string;
  revision: number;
  /** All formats in one file, so that they always show the same plan. */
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
  const key = `${drawingFolder(drawing.project_id, drawing.id)}/solid-${crypto.randomUUID()}`;
  await storeStream(env, key, file, "application/octet-stream");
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

/** Where a format starts in the stored file, and how long it is. */
function findFile({ files }: SolidSummary, format: ExportFormat): { offset: number; length: number } {
  let offset = 0;
  for (const file of files) {
    if (file.format === format) return { offset, length: file.size };
    offset += file.size;
  }
  // Models from before there were several formats.
  throw new ApiError("not_found", "Create the 3D model again to get it in this format.");
}

/** One format of the 3D model, and the name of the drawing it belongs to. */
export async function openSolid(
  env: Env,
  userId: string,
  projectId: string,
  format: ExportFormat,
  onlyIf: Headers,
): Promise<{ object: StoredFile; size: number; filename: string }> {
  const drawing = await currentDrawing(env, userId, projectId);
  // Building again removes the file, which can happen just after reading the row. So look twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await env.DB.prepare("SELECT file_key, summary FROM solids WHERE drawing_id = ?")
      .bind(drawing.id)
      .first<Pick<SolidRow, "file_key" | "summary">>();
    if (!row) break;
    const range = findFile(solidSummarySchema.parse(JSON.parse(row.summary)), format);
    const object = await env.FILES.get(row.file_key, { onlyIf, range });
    if (object) return { object, size: range.length, filename: drawing.filename };
  }
  throw notFound("The 3D model");
}
