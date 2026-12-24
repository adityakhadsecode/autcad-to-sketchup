"""Errors that are safe to show to a user. Codes mirror packages/shared/src/schemas/api.ts."""

from typing import Literal

ErrorCode = Literal[
    "unauthenticated",
    "bad_request",
    "file_empty",
    "file_too_large",
    "integrity_mismatch",
    "dwg_not_supported",
    "not_a_dxf",
    "invalid_dxf",
    "empty_drawing",
    "too_complex",
    "model_incomplete",
    "geometry_failed",
    "processing_timeout",
    "resource_exhausted",
    "processor_busy",
    "processor_error",
]

HTTP_STATUS: dict[str, int] = {
    "unauthenticated": 401,
    "bad_request": 400,
    "file_too_large": 413,
    "processor_busy": 503,
    "processor_error": 500,
}

# Everything else fails the same way every time, so retrying only wastes compute.
RETRYABLE: frozenset[str] = frozenset({"processor_busy", "processor_error", "integrity_mismatch"})


class ProcessingError(Exception):
    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message

    @property
    def http_status(self) -> int:
        return HTTP_STATUS.get(self.code, 422)

    def to_payload(self) -> dict[str, object]:
        return {
            "error": {
                "code": self.code,
                "message": self.message,
                "retryable": self.code in RETRYABLE,
            }
        }
