/**
 * Contract between the Worker and the CAD processor.
 *
 * The signature covers the SHA-256 of the document and of its options, so the processor can prove both
 * who sent them and that they arrived intact. The Python counterpart is services/cad-processor/app/security.py.
 */
import { z } from "zod";
import { errorCodeSchema } from "../schemas/api";

export const PROCESSOR_PARSE_PATH = "/v1/parse";
/** Body: `DetectionOptions` as JSON, directly followed by a `DrawingIR`. Answer: `DetectionResult`. */
export const PROCESSOR_DETECT_PATH = "/v1/detect";
/** Body: a `BuildingModel`. Answer: its `Resolution`. */
export const PROCESSOR_RESOLVE_PATH = "/v1/resolve";
/**
 * Body: a `BuildingModel`. Answer: the 3D model in all formats, one after another. The `SolidSummary`
 * in the summary header says which formats, and how long each of them is.
 */
export const PROCESSOR_BUILD_PATH = "/v1/build";

export const PROCESSOR_HEADERS = {
  timestamp: "x-timestamp",
  /** Hash of the document in the body, in requests and in answers that are stored as they are. */
  contentSha256: "x-content-sha256",
  /** Options are optional. They come before the document, and have their own hash. */
  optionsLength: "x-options-length",
  optionsSha256: "x-options-sha256",
  signature: "x-signature",
  /** Response only: what the document holds, as base64url-encoded JSON. */
  summary: "x-summary",
} as const;

/** Requests older or newer than this are refused by the processor. */
export const SIGNATURE_WINDOW_SECONDS = 300;

export function canonicalRequest(input: {
  timestamp: string;
  method: string;
  path: string;
  contentSha256: string;
  /** Empty when the request has no options. */
  optionsSha256?: string;
}): string {
  const { timestamp, method, path, contentSha256, optionsSha256 = "" } = input;
  return ["v2", timestamp, method.toUpperCase(), path, contentSha256, optionsSha256].join("\n");
}

export async function signRequest(
  secret: string,
  input: Parameters<typeof canonicalRequest>[0],
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(canonicalRequest(input)));
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const processorErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    /** False when the same file would fail again. */
    retryable: z.boolean(),
  }),
});
export type ProcessorError = z.infer<typeof processorErrorSchema>;
