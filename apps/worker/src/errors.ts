import type { ErrorCode } from "@planform/shared";

const STATUS: Partial<Record<ErrorCode, number>> = {
  unauthenticated: 401,
  forbidden_origin: 403,
  not_found: 404,
  conflict: 409,
  limit_reached: 409,
  length_required: 411,
  file_too_large: 413,
  unsupported_extension: 415,
  dwg_not_supported: 415,
  not_a_dxf: 415,
  too_many_requests: 429,
  internal_error: 500,
  enqueue_failed: 503,
  ai_unavailable: 503,
};

/** An expected failure whose message is written for the user. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }

  toResponse(): Response {
    return Response.json(
      { error: { code: this.code, message: this.message } },
      { status: STATUS[this.code] ?? 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const notFound = (what: string) => new ApiError("not_found", `${what} was not found.`);

export function logError(message: string, error: unknown, details: Record<string, unknown> = {}): void {
  const cause = error instanceof Error ? { error: error.message, stack: error.stack } : { error: String(error) };
  console.error(JSON.stringify({ message, ...details, ...cause }));
}
