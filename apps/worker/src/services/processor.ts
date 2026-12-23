/** Client for the Python CAD processor. */
import {
  type DrawingSummary,
  type ErrorCode,
  PROCESSOR_HEADERS,
  PROCESSOR_PARSE_PATH,
  drawingSummarySchema,
  processorErrorSchema,
  signRequest,
} from "@planform/shared";
import type { Env } from "../env";

/** Longer than the processor's own limit (120 s), which gives a more useful error. */
const TIMEOUT_MS = 150_000;

export class ProcessorFailure extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface ParseResult {
  summary: DrawingSummary;
  /** The IR document. Not buffered: it can be tens of megabytes. */
  body: ReadableStream;
  size: number;
}

export async function parseDrawing(
  env: Env,
  source: ReadableStream,
  sha256: string,
): Promise<ParseResult> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = await signRequest(env.CAD_PROCESSOR_SECRET, {
    timestamp,
    method: "POST",
    path: PROCESSOR_PARSE_PATH,
    contentSha256: sha256,
  });

  let response: Response;
  try {
    response = await fetch(new URL(PROCESSOR_PARSE_PATH, env.CAD_PROCESSOR_URL), {
      method: "POST",
      body: source,
      headers: {
        "Content-Type": "application/octet-stream",
        // The length must be known to stream the answer into R2, so it may not be compressed.
        "Accept-Encoding": "identity",
        [PROCESSOR_HEADERS.timestamp]: timestamp,
        [PROCESSOR_HEADERS.contentSha256]: sha256,
        [PROCESSOR_HEADERS.signature]: signature,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ProcessorFailure(
      "processor_unavailable",
      "The drawing service could not be reached.",
      true,
    );
  }

  if (!response.ok) throw await readFailure(response);

  const size = Number(response.headers.get("Content-Length"));
  const summary = decodeSummary(response.headers.get(PROCESSOR_HEADERS.summary));
  if (!response.body || !size || !summary) {
    await response.body?.cancel();
    throw new ProcessorFailure("processor_error", "The drawing service gave an invalid answer.", true);
  }
  return { summary, body: response.body, size };
}

async function readFailure(response: Response): Promise<ProcessorFailure> {
  const parsed = processorErrorSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return new ProcessorFailure("processor_error", "The drawing service failed.", true);
  }
  const { code, message, retryable } = parsed.data.error;
  if (code === "unauthenticated") {
    // A configuration problem on our side. The user's session has nothing to do with it.
    console.error(JSON.stringify({ message: "CAD processor refused the request signature" }));
    return new ProcessorFailure("processor_error", "The drawing service failed.", true);
  }
  return new ProcessorFailure(code, message, retryable);
}

function decodeSummary(header: string | null): DrawingSummary | null {
  if (!header) return null;
  try {
    const binary = atob(header.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return drawingSummarySchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}
