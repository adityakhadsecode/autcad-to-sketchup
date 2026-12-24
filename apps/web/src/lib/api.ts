/** Typed client for the Worker API. Every response is checked against its schema. */
import {
  type Config,
  type DrawingIR,
  type BuildingModel,
  type ErrorCode,
  type ExportFormat,
  type ModelDocument,
  type Project,
  type ProjectListItem,
  type Roles,
  type SavedModel,
  type SuggestEdits,
  type Suggestion,
  type Unit,
  apiErrorSchema,
  configSchema,
  drawingIrSchema,
  modelDocumentSchema,
  projectListSchema,
  projectSchema,
  savedModelSchema,
  suggestionSchema,
} from "@planform/shared";
import type { z } from "zod";

/** `network_error` and `invalid_response` only occur in the browser. */
export type ClientErrorCode = ErrorCode | "network_error" | "invalid_response" | "cancelled";

export class ApiRequestError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

const unreachable = () =>
  new ApiRequestError(
    "network_error",
    "The server could not be reached. Check your connection and try again.",
  );

/** Turns an error response into an exception, whatever its body looks like. */
export function toRequestError(status: number, body: string): ApiRequestError {
  try {
    const parsed = apiErrorSchema.safeParse(JSON.parse(body));
    if (parsed.success) return new ApiRequestError(parsed.data.error.code, parsed.data.error.message);
  } catch {
    // Not JSON: the error did not come from the API but from something in between.
  }
  return new ApiRequestError(
    "invalid_response",
    status >= 500
      ? "The service is not available right now. Try again in a moment."
      : `The server refused the request (status ${status}).`,
  );
}

let pendingSession: Promise<void> | null = null;

/** Starts a guest session. Parallel callers share one request, so only one session is created. */
export function startSession(): Promise<void> {
  pendingSession ??= (async () => {
    try {
      const response = await fetch("/api/session", { method: "POST" });
      if (!response.ok) throw toRequestError(response.status, await response.text());
    } catch (error) {
      throw error instanceof ApiRequestError ? error : unreachable();
    } finally {
      pendingSession = null;
    }
  })();
  return pendingSession;
}

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const attempt = async () => {
    try {
      return await fetch(`/api${path}`, init);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw unreachable();
    }
  };
  let response = await attempt();
  if (response.status === 401) {
    await startSession();
    response = await attempt();
  }
  if (!response.ok) throw toRequestError(response.status, await response.text());
  return response;
}

async function requestJson<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  return parseBody(await send(path, init), schema);
}

async function parseBody<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  console.error("Unexpected API response", parsed.error.issues.slice(0, 5));
  throw new ApiRequestError(
    "invalid_response",
    "The server sent data this page does not understand. Reload the page and try again.",
  );
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  config: (): Promise<Config> => requestJson("/config", configSchema),

  listProjects: async (): Promise<ProjectListItem[]> =>
    (await requestJson("/projects", projectListSchema)).projects,

  getProject: (id: string): Promise<Project> => requestJson(`/projects/${id}`, projectSchema),

  createProject: (name: string): Promise<Project> =>
    requestJson("/projects", projectSchema, json("POST", { name })),

  renameProject: (id: string, name: string): Promise<Project> =>
    requestJson(`/projects/${id}`, projectSchema, json("PATCH", { name })),

  deleteProject: async (id: string): Promise<void> => {
    await send(`/projects/${id}`, { method: "DELETE" });
  },

  parseAgain: (id: string): Promise<Project> =>
    requestJson(`/projects/${id}/drawing/parse`, projectSchema, { method: "POST" }),

  confirmUnit: (id: string, unit: Unit): Promise<Project> =>
    requestJson(`/projects/${id}/drawing/unit`, projectSchema, json("PUT", { unit })),

  detectAgain: (id: string, user_roles: Roles): Promise<Project> =>
    requestJson(`/projects/${id}/detection`, projectSchema, json("POST", { user_roles })),

  getModel: (id: string, signal?: AbortSignal): Promise<ModelDocument> =>
    requestJson(`/projects/${id}/model`, modelDocumentSchema, { signal }),

  saveModel: (id: string, revision: number, model: BuildingModel): Promise<SavedModel> =>
    requestJson(`/projects/${id}/model`, savedModelSchema, json("PUT", { revision, model })),

  /** What the AI would change. Nothing is changed by asking. */
  suggestEdits: (id: string, request: SuggestEdits, signal?: AbortSignal): Promise<Suggestion> =>
    requestJson(`/projects/${id}/suggestions`, suggestionSchema, { ...json("POST", request), signal }),

  buildSolid: (id: string): Promise<Project> =>
    requestJson(`/projects/${id}/solid`, projectSchema, { method: "POST" }),

  /** The GLB file of the last 3D model. */
  getSolid: async (id: string, signal?: AbortSignal): Promise<ArrayBuffer> =>
    (await send(`/projects/${id}/solid`, { signal })).arrayBuffer(),

  getDrawing: (id: string, signal?: AbortSignal): Promise<DrawingIR> =>
    requestJson(`/projects/${id}/drawing/ir`, drawingIrSchema, { signal }),
};

export const sourceUrl = (projectId: string) => `/api/projects/${projectId}/drawing/source`;
export const irDownloadUrl = (projectId: string) => `/api/projects/${projectId}/drawing/ir?download`;
export const solidDownloadUrl = (projectId: string, format: ExportFormat) =>
  `/api/projects/${projectId}/solid?format=${format}&download`;
