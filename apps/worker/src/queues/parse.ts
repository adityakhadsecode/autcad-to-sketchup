import type { Unit } from "@planform/shared";
import type { Env } from "../env";
import { type ClaimedJob, finishJob, startJob } from "../services/jobs";
import { ProcessorFailure, parseDrawing } from "../services/processor";
import { drawingFolder } from "../services/projects";

/** Reads the uploaded file. Detection follows as soon as the unit is certain. */
export async function runParse(env: Env, { id, drawing }: ClaimedJob): Promise<void> {
  const source = await env.FILES.get(drawing.source_key);
  if (!source) {
    throw new ProcessorFailure(
      "source_missing",
      "The uploaded file is no longer available. Upload it again.",
      false,
    );
  }
  const result = await parseDrawing(env, source.body, drawing.sha256);

  const irKey = `${drawingFolder(drawing.project_id, drawing.id)}/ir-${id}.json`;
  const fixed = new FixedLengthStream(result.size);
  await Promise.all([
    // Refused by R2 when the hash is wrong. It is stored, and needed to send the document back.
    env.FILES.put(irKey, fixed.readable, {
      httpMetadata: { contentType: "application/json" },
      sha256: result.sha256,
    }),
    result.body.pipeTo(fixed.writable),
  ]);

  const { entity_count: entities, layer_count: layers } = result.summary;
  const message = `Read ${entities.toLocaleString("en")} objects on ${layers.toLocaleString("en")} layers.`;
  const finish = [
    env.DB.prepare("UPDATE drawings SET ir_key = ?, summary = ? WHERE id = ?").bind(
      irKey,
      JSON.stringify(result.summary),
      drawing.id,
    ),
    ...finishJob(env, id, message),
  ];
  // The user may have confirmed a unit while the file was being read.
  const current = await env.DB.prepare("SELECT confirmed_unit FROM drawings WHERE id = ?")
    .bind(drawing.id)
    .first<{ confirmed_unit: Unit | null }>();
  const { units } = result.summary;
  const certain = Boolean(current?.confirmed_unit) || !units.needs_confirmation;
  // In one step, so that no one ever sees a drawing that is read but not going to be examined.
  const [stored] = await (certain
    ? startJob(env, "detect", drawing.id, finish)
    : env.DB.batch(finish));
  if (!stored?.meta.changes) {
    // The project was deleted in the meantime.
    await env.FILES.delete(irKey);
    return;
  }
  if (drawing.ir_key && drawing.ir_key !== irKey) await env.FILES.delete(drawing.ir_key);
}
