"use client";

import type { Project } from "@planform/shared";
import { useEffect, useRef } from "react";
import type { EditorState } from "@/features/plan/editor";
import { isActive, useBuildSolid } from "@/lib/queries";

/** Why the 3D model cannot be made yet, or null. */
export function obstacle({ model, resolution, save }: Pick<EditorState, "model" | "resolution" | "save">): string | null {
  if (model.walls.length + model.columns.length === 0) return "There are no walls or columns to build.";
  if (save.state === "failed" || save.state === "conflict") return "The last change has to be saved first.";
  const errors = resolution.issues.filter(({ severity }) => severity === "error").length;
  const heights = resolution.missing.length > 0;
  if (errors && heights) return "Enter the missing heights and solve the problems in red under “To check”.";
  if (errors) return "Solve the problems in red under “To check” first.";
  if (heights) return "Enter the missing heights first.";
  return null;
}

export interface BuildStatus {
  /** What has to be done before a model can be made, or null. */
  reason: string | null;
  /** The last change is on its way to the server. */
  saving: boolean;
  working: "waiting" | "building" | null;
  /** There is a 3D model, and the plan has changed since. */
  outdated: boolean;
  /** Why the last attempt gave no model. */
  failure: string | null;
}

export function buildStatus(
  { build, solid }: Pick<Project, "build" | "solid">,
  state: Pick<EditorState, "model" | "resolution" | "save" | "revision">,
  request: { isPending: boolean; error: Error | null },
): BuildStatus {
  const saving = state.save.state === "pending" || state.save.state === "saving";
  const active = isActive(build) || request.isPending;
  return {
    reason: obstacle(state),
    saving,
    working: active ? (build?.status === "queued" ? "waiting" : "building") : null,
    outdated: solid !== null && (saving || solid.revision !== state.revision),
    failure: active
      ? null
      : (request.error?.message ?? (build?.status === "failed" ? (build.error?.message ?? null) : null)),
  };
}

export interface SolidBuild extends BuildStatus {
  start: () => void;
}

/**
 * Making the 3D model from the saved plan. With `automatic`, an existing model is made again after every
 * change. Each state of the plan is only tried once, so a plan that cannot be built does not go in circles.
 */
export function useSolidBuild(project: Project, state: EditorState | null, automatic: boolean): SolidBuild | null {
  const request = useBuildSolid(project.id);
  const tried = useRef<number | null>(null);
  const status = state && buildStatus(project, state, request);
  const revision = state?.revision ?? null;
  const { mutate } = request;
  const due =
    automatic && status !== null && status.outdated && !status.saving && !status.working && status.reason === null;

  useEffect(() => {
    if (!due || tried.current === revision) return;
    tried.current = revision;
    mutate();
  }, [due, revision, mutate]);

  if (!status) return null;
  return {
    ...status,
    start: () => {
      tried.current = revision;
      mutate();
    },
  };
}
