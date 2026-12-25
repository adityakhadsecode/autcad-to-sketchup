import type { SolidSummary } from "@planform/shared";
import type { Env } from "../env";
import type { ClaimedJob } from "../services/jobs";
import { readBuildingModel } from "../services/models";
import { ProcessorFailure, buildSolid } from "../services/processor";
import { storeSolid } from "../services/solids";

/**
 * Builds the 3D model from the plan as it is now. The plan may be edited meanwhile: the result
 * remembers which revision it shows.
 */
export async function runBuild(env: Env, job: ClaimedJob): Promise<void> {
  const source = await readBuildingModel(env, job.drawing.id);
  if (!source) {
    throw new ProcessorFailure("source_missing", "There is no plan to build from.", false);
  }
  const file = await buildSolid(env, job.userId, source.model);
  await storeSolid(env, job, source.revision, file, describe(file.summary));
}

function describe({ groups, openings }: SolidSummary): string {
  const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;
  const total = (...kinds: string[]) =>
    groups.reduce((sum, group) => sum + (kinds.includes(group.kind) ? group.count : 0), 0);
  const parts = [
    count(total("external_wall", "internal_wall", "wall"), "wall"),
    count(openings, "opening"),
    count(total("column"), "column"),
    count(total("slab"), "floor"),
    count(total("stair"), "stair"),
    `${count(total("furniture"), "piece")} of furniture`,
    count(total("roof"), "roof"),
  ];
  return `Built ${parts.join(", ")}.`;
}
