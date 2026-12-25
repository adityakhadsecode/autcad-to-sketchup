import type { AiReport, DetectionResult, RoleQuestion, Roles } from "@planform/shared";
import type { Env } from "../env";
import { logError } from "../errors";
import { aiHost } from "../services/ai";
import { askRoles } from "../services/ai-roles";
import { type ClaimedJob, addEvent } from "../services/jobs";
import { storeDetection } from "../services/models";
import { ProcessorFailure, detectElements } from "../services/processor";
import { readRoles, settledUnit } from "../services/projects";

/**
 * Finds the building model. The rules run first; the AI is only asked about names that they cannot
 * place, and the rules then run again. Nothing depends on the AI being available.
 */
export async function runDetect(env: Env, job: ClaimedJob): Promise<void> {
  const { drawing } = job;
  const unit = settledUnit(drawing);
  if (!unit) {
    throw new ProcessorFailure("conflict", "Confirm the unit of the drawing first.", false);
  }
  const userRoles = readRoles(drawing.user_roles);
  const known = readRoles(drawing.ai_roles);
  const detect = async (aiRoles: Roles) => {
    const object = drawing.ir_key ? await env.FILES.get(drawing.ir_key) : null;
    const sha256 = object?.checksums.toJSON().sha256;
    if (!object || !sha256) {
      throw new ProcessorFailure(
        "source_missing",
        "The drawing has to be read again. Upload the file once more.",
        false,
      );
    }
    return detectElements(
      env,
      job.userId,
      { body: object.body, size: object.size, sha256 },
      { unit, user_roles: userRoles, ai_roles: aiRoles },
    );
  };

  let result = await detect(known);
  const ai: AiReport = { status: "not_needed", asked: 0, answered: 0 };
  const { questions } = result;
  if (questions.length > 0 && !aiHost(env)) {
    ai.status = "not_configured";
  } else if (questions.length > 0) {
    ai.asked = questions.length;
    const answers = await ask(env, job.id, questions);
    if (!answers) {
      ai.status = "failed";
    } else {
      ai.answered = countRoles(answers);
      ai.status = "used";
      if (ai.answered > 0) {
        const roles = {
          layers: { ...known.layers, ...answers.layers },
          blocks: { ...known.blocks, ...answers.blocks },
        };
        const second = await detect(roles);
        if (isPlausible(result, second)) {
          result = second;
          await env.DB.prepare("UPDATE drawings SET ai_roles = ? WHERE id = ?")
            .bind(JSON.stringify(roles), drawing.id)
            .run();
        } else {
          ai.status = "rejected";
          await addEvent(
            env,
            job.id,
            "warning",
            "The names suggested by the AI do not fit the lines in the drawing, so they were not used.",
          );
        }
      }
    }
  } else if (countRoles(known) > 0) {
    ai.status = "used";
  }
  await storeDetection(env, job, result, ai, describe(result));
}

async function ask(env: Env, jobId: string, questions: RoleQuestion[]): Promise<Roles | null> {
  const names = questions.length === 1 ? "1 name" : `${questions.length} names`;
  await addEvent(env, jobId, "info", `Asking the AI about ${names} that the rules do not know.`);
  try {
    return await askRoles(env, questions);
  } catch (error) {
    logError("the AI could not be asked", error, { jobId });
    const message = "The AI could not be reached. The result is based on rules only.";
    await addEvent(env, jobId, "warning", message);
    return null;
  }
}

/** Better names never make most of the walls disappear. When they do, the AI took one for another. */
export function isPlausible(before: DetectionResult, after: DetectionResult): boolean {
  return wallLength(after) >= 0.5 * wallLength(before);
}

const wallLength = ({ model }: DetectionResult) =>
  model.walls.reduce(
    (sum, { start, end }) => sum + Math.hypot(end[0] - start[0], end[1] - start[1]),
    0,
  );

const countRoles = (roles: Roles) =>
  Object.keys(roles.layers).length + Object.keys(roles.blocks).length;

function describe({ model }: DetectionResult): string {
  const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;
  const kinds = (kind: string) => model.openings.filter((opening) => opening.kind === kind).length;
  if (model.walls.length === 0) return "No walls were found. Say which layers hold walls, or draw them.";
  return `Found ${[
    count(model.walls.length, "wall"),
    count(kinds("door"), "door"),
    count(kinds("window"), "window"),
    count(model.rooms.length, "room name"),
  ].join(", ")}.`;
}
