/**
 * Contract between the Worker and the CAD processor.
 *
 * The signature covers the SHA-256 of the body, so the processor can prove both who sent a file and
 * that it arrived intact. The Python counterpart is services/cad-processor/app/security.py.
 */
import { z } from "zod";
import { errorCodeSchema } from "../schemas/api";

export const PROCESSOR_PARSE_PATH = "/v1/parse";

export const PROCESSOR_HEADERS = {
  timestamp: "x-timestamp",
  contentSha256: "x-content-sha256",
  signature: "x-signature",
  /** Response only: base64url-encoded JSON `DrawingSummary`. */
  summary: "x-drawing-summary",
} as const;

/** Requests older or newer than this are refused by the processor. */
export const SIGNATURE_WINDOW_SECONDS = 300;

export function canonicalRequest(input: {
  timestamp: string;
  method: string;
  path: string;
  contentSha256: string;
}): string {
  return ["v1", input.timestamp, input.method.toUpperCase(), input.path, input.contentSha256].join("\n");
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
