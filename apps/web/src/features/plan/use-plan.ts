"use client";

import type { BuildingModel, Project } from "@planform/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isActive } from "@/lib/queries";
import { PlanEditor } from "./editor";

/**
 * The building model with the editor that holds all later changes. Never loaded again by itself, only
 * after another detection.
 */
export const usePlan = (project: Project) =>
  useQuery({
    queryKey: ["plan", project.id, project.job?.id],
    queryFn: async ({ signal }) => {
      const document = await api.getModel(project.id, signal);
      const save = (revision: number, model: BuildingModel) => api.saveModel(project.id, revision, model);
      return { document, editor: new PlanEditor(document, save) };
    },
    enabled: project.model !== null && !isActive(project.job),
    staleTime: Infinity,
    gcTime: 0,
    structuralSharing: false,
  });
