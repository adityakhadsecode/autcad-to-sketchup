"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiRequestError } from "@/lib/api";
import { queryKeys } from "@/lib/queries";
import { uploadDrawing } from "@/lib/upload";

export type UploadState =
  | { status: "idle" }
  | { status: "uploading"; progress: number }
  | { status: "failed"; message: string };

/** Uploads a drawing to a project. Leaving the page cancels a running upload. */
export function useUpload() {
  const client = useQueryClient();
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState<UploadState>({ status: "idle" });

  useEffect(() => () => controller.current?.abort(), []);

  /** `prepare` returns the project to upload to. Resolves to its ID when the file was accepted. */
  const start = async (file: File, prepare: () => Promise<string>): Promise<string | null> => {
    controller.current = new AbortController();
    setState({ status: "uploading", progress: 0 });
    try {
      const projectId = await prepare();
      const project = await uploadDrawing(projectId, file, {
        signal: controller.current.signal,
        onProgress: (progress) => setState({ status: "uploading", progress }),
      });
      client.setQueryData(queryKeys.project(projectId), project);
      return projectId;
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "cancelled") {
        setState({ status: "idle" });
      } else {
        const message = error instanceof Error ? error.message : "The upload failed. Try again.";
        setState({ status: "failed", message });
      }
      return null;
    } finally {
      void client.invalidateQueries({ queryKey: queryKeys.projects });
    }
  };

  return { state, start, cancel: () => controller.current?.abort() };
}
