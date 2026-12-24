"use client";

import type { Job, Project, Roles, Unit } from "@planform/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export const queryKeys = {
  config: ["config"] as const,
  projects: ["projects"] as const,
  project: (id: string) => ["project", id] as const,
};

const POLL_MS = 1000;
/** Building takes less than a second for most plans, and a person waits for it. */
const BUILD_POLL_MS = 400;

export const isActive = (job: Pick<Job, "status"> | null) =>
  job?.status === "queued" || job?.status === "processing";

export const useConfig = () =>
  useQuery({ queryKey: queryKeys.config, queryFn: api.config, staleTime: Infinity });

export const useProjects = () =>
  useQuery({
    queryKey: queryKeys.projects,
    queryFn: api.listProjects,
    refetchInterval: ({ state }) =>
      state.data?.some(({ job_status }) => job_status === "queued" || job_status === "processing")
        ? POLL_MS * 2
        : false,
  });

/** Polls while the drawing is being processed or the 3D model is being built. */
export const useProject = (id: string) =>
  useQuery({
    queryKey: queryKeys.project(id),
    queryFn: () => api.getProject(id),
    refetchInterval: ({ state: { data } }) =>
      !data ? false : isActive(data.build) ? BUILD_POLL_MS : isActive(data.job) ? POLL_MS : false,
  });

/** The parsed drawing. A file always gives the same document, so it is loaded once. */
export const useDrawingIr = (project: Project) =>
  useQuery({
    queryKey: ["ir", project.id, project.drawing?.id],
    queryFn: ({ signal }) => api.getDrawing(project.id, signal),
    staleTime: Infinity,
    // Documents can be tens of megabytes: do not keep them after leaving, and never deep-compare them.
    gcTime: 0,
    structuralSharing: false,
  });

/** A change to one project whose response is the updated project. */
function useProjectMutation<T>(id: string, mutationFn: (value: T) => Promise<Project>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (project) => {
      client.setQueryData(queryKeys.project(id), project);
      void client.invalidateQueries({ queryKey: queryKeys.projects });
    },
  });
}

export const useConfirmUnit = (id: string) =>
  useProjectMutation(id, (unit: Unit) => api.confirmUnit(id, unit));

export const useDetectAgain = (id: string) =>
  useProjectMutation(id, (roles: Roles) => api.detectAgain(id, roles));

export const useBuildSolid = (id: string) => useProjectMutation<void>(id, () => api.buildSolid(id));

export const useRenameProject = (id: string) =>
  useProjectMutation(id, (name: string) => api.renameProject(id, name));

export const useParseAgain = (id: string) =>
  useProjectMutation<void>(id, () => api.parseAgain(id));

export function useDeleteProject() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.deleteProject,
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.projects }),
  });
}
