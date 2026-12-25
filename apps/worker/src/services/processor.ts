/** Client for the Python CAD processor. */
import {
  type BuildingModel,
  type DetectionOptions,
  type DetectionResult,
  type DrawingSummary,
  type EngineTask,
  type ErrorCode,
  PROCESSOR_BUILD_PATH,
  PROCESSOR_DETECT_PATH,
  PROCESSOR_HEADERS,
  PROCESSOR_PARSE_PATH,
  PROCESSOR_RESOLVE_PATH,
  type Resolution,
  type SolidSummary,
  detectionResultSchema,
  drawingSummarySchema,
  processorErrorSchema,
  resolutionSchema,
  signRequest,
  solidSummarySchema,
} from "@planform/shared";
import type { z } from "zod";
import type { Env } from "../env";
import { logError } from "../errors";

/** Longer than the processor's own limits, which give a more useful error. */
const TIMEOUT_MS = { parse: 150_000, detect: 90_000, resolve: 30_000, build: 90_000 };
/** Python runs slower in a browser, and has to be loaded first. Longer than ENGINE_TIMEOUT_MS. */
const BROWSER_PATIENCE = 3;
/** Someone waits for a check of an edited model, so a busy processor is tried again at once. */
const RESOLVE_RETRY_DELAYS_MS = [300, 1000];

export class ProcessorFailure extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryable: boolean,
    /** Waiting before the next try would not help. */
    readonly retryAtOnce = false,
  ) {
    super(message);
  }
}

const invalidAnswer = () =>
  new ProcessorFailure("processor_error", "The drawing service gave an invalid answer.", true);

/** An answer that is stored as it is. Not buffered: it can be tens of megabytes. */
export interface ProcessedFile<Summary> {
  summary: Summary;
  body: ReadableStream;
  size: number;
  sha256: string;
}

/** Turns an uploaded file into an IR document. */
export async function parseDrawing(
  env: Env,
  userId: string,
  source: ReadableStream,
  sha256: string,
): Promise<ProcessedFile<DrawingSummary>> {
  const response = await call(env, userId, PROCESSOR_PARSE_PATH, TIMEOUT_MS.parse, source, sha256);
  return openFile(response, drawingSummarySchema);
}

/** Turns a building model into a 3D model, in all formats. */
export async function buildSolid(
  env: Env,
  userId: string,
  model: BuildingModel,
): Promise<ProcessedFile<SolidSummary>> {
  const body = new TextEncoder().encode(JSON.stringify(model));
  const sha256 = await digestHex(body);
  const response = await call(env, userId, PROCESSOR_BUILD_PATH, TIMEOUT_MS.build, body, sha256);
  const file = await openFile(response, solidSummarySchema);
  if (file.summary.files.reduce((sum, { size }) => sum + size, 0) !== file.size) {
    await file.body.cancel();
    throw invalidAnswer();
  }
  return file;
}

export interface StoredDrawing {
  body: ReadableStream;
  size: number;
  sha256: string;
}

export async function detectElements(
  env: Env,
  userId: string,
  drawing: StoredDrawing,
  options: DetectionOptions,
): Promise<DetectionResult> {
  const head = new TextEncoder().encode(JSON.stringify(options));
  const { readable, writable } = new FixedLengthStream(head.byteLength + drawing.size);
  const send = async () => {
    const writer = writable.getWriter();
    await writer.write(head);
    writer.releaseLock();
    await drawing.body.pipeTo(writable);
  };
  const [response] = await Promise.all([
    call(env, userId, PROCESSOR_DETECT_PATH, TIMEOUT_MS.detect, readable, drawing.sha256, head),
    // The processor may answer, for example that it is busy, before it has read everything. The
    // answer says what is wrong; the broken upload is only a consequence.
    send().catch(() => undefined),
  ]);
  return readAnswer(response, detectionResultSchema);
}

/** Derives footprints, rooms and warnings from a model. */
export async function resolveModel(env: Env, userId: string, model: BuildingModel): Promise<Resolution> {
  const body = new TextEncoder().encode(JSON.stringify(model));
  const sha256 = await digestHex(body);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await call(env, userId, PROCESSOR_RESOLVE_PATH, TIMEOUT_MS.resolve, body, sha256);
      return await readAnswer(response, resolutionSchema);
    } catch (error) {
      const delay = RESOLVE_RETRY_DELAYS_MS[attempt];
      const busy = error instanceof ProcessorFailure && error.code === "processor_busy";
      if (!busy || delay === undefined) throw error;
      await scheduler.wait(delay);
    }
  }
}

/** Whether the user's own browser takes the place of the CAD processor. */
export const usesBrowser = (env: Env) => !env.CAD_PROCESSOR_URL && env.ENGINES !== undefined;

async function call(
  env: Env,
  userId: string,
  path: EngineTask["path"],
  timeout: number,
  body: ReadableStream | Uint8Array<ArrayBuffer>,
  sha256: string,
  options?: Uint8Array<ArrayBuffer>,
): Promise<Response> {
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    // The length must be known to stream an answer into R2, so it may not be compressed.
    "Accept-Encoding": "identity",
    [PROCESSOR_HEADERS.contentSha256]: sha256,
  });
  if (options) headers.set(PROCESSOR_HEADERS.optionsLength, String(options.byteLength));
  let response: Response;
  try {
    if (usesBrowser(env)) {
      response = await env.ENGINES!.call(userId, path, { body, headers, timeout: timeout * BROWSER_PATIENCE });
    } else {
      await sign(env, path, headers, sha256, options);
      const init = { method: "POST", body, headers, signal: AbortSignal.timeout(timeout) };
      response = await send(env, path, init);
    }
  } catch (error) {
    if (error instanceof ProcessorFailure) throw error;
    logError("the CAD processor could not be reached", error, { path });
    throw new ProcessorFailure(
      "processor_unavailable",
      "The drawing service could not be reached.",
      true,
    );
  }
  if (!response.ok) throw await readFailure(response);
  return response;
}

/** Shows the processor who sent the request, and that it arrived as it was sent. */
async function sign(
  env: Env,
  path: string,
  headers: Headers,
  contentSha256: string,
  options?: Uint8Array<ArrayBuffer>,
): Promise<void> {
  if (!env.CAD_PROCESSOR_SECRET) throw new Error("CAD_PROCESSOR_SECRET is not set");
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const optionsSha256 = options && (await digestHex(options));
  if (optionsSha256) headers.set(PROCESSOR_HEADERS.optionsSha256, optionsSha256);
  headers.set(PROCESSOR_HEADERS.timestamp, timestamp);
  const request = { timestamp, method: "POST", path, contentSha256, optionsSha256 };
  headers.set(PROCESSOR_HEADERS.signature, await signRequest(env.CAD_PROCESSOR_SECRET, request));
}

/** One container for everybody. It has as many slots for jobs as the queue runs at a time. */
async function send(env: Env, path: string, init: RequestInit): Promise<Response> {
  if (env.CAD_PROCESSOR_URL) return fetch(new URL(path, env.CAD_PROCESSOR_URL), init);
  if (!env.PROCESSOR) throw new Error("no CAD processor is set up");
  return env.PROCESSOR.getByName("main").fetch(`http://processor${path}`, init);
}

async function openFile<T>(response: Response, schema: z.ZodType<T>): Promise<ProcessedFile<T>> {
  const size = Number(response.headers.get("Content-Length"));
  const summary = decodeSummary(response.headers.get(PROCESSOR_HEADERS.summary), schema);
  const sha256 = response.headers.get(PROCESSOR_HEADERS.contentSha256) ?? "";
  if (!response.body || !size || !summary || !/^[0-9a-f]{64}$/.test(sha256)) {
    await response.body?.cancel();
    throw invalidAnswer();
  }
  return { summary, body: response.body, size, sha256 };
}

async function readAnswer<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (parsed.success) return parsed.data;
  logError("the CAD processor broke the contract", parsed.error.issues.slice(0, 3).map(String));
  throw invalidAnswer();
}

async function readFailure(response: Response): Promise<ProcessorFailure> {
  const parsed = processorErrorSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return new ProcessorFailure("processor_error", "The drawing service failed.", true);
  }
  const { code, message, retryable } = parsed.data.error;
  if (code === "unauthenticated") {
    // A configuration problem on our side. The user's session has nothing to do with it.
    logError("CAD processor refused the request signature", message);
    return new ProcessorFailure("processor_error", "The drawing service failed.", true);
  }
  return new ProcessorFailure(code, message, retryable);
}

function decodeSummary<T>(header: string | null, schema: z.ZodType<T>): T | null {
  if (!header) return null;
  try {
    const binary = atob(header.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

async function digestHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
