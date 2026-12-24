"use client";

import type { Project } from "@planform/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** The objects of the last 3D model. While a newer one loads, this stays the one before. */
export const useSolid = ({ id, solid }: Project, enabled: boolean) =>
  useQuery({
    queryKey: ["solid", id, solid?.created_at, solid?.revision],
    queryFn: async ({ signal }) => {
      // Three.js is large, so it is only loaded with the first model.
      const [{ readSolid }, file] = await Promise.all([import("./read"), api.getSolid(id, signal)]);
      return readSolid(file).catch((error: unknown) => {
        console.error("The 3D model could not be read", error);
        throw new Error("The file could not be read. Create the 3D model again.");
      });
    },
    enabled: enabled && solid !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 0,
    structuralSharing: false,
  });
