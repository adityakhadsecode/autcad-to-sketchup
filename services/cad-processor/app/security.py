"""Verifies requests signed by the Worker. Mirrors packages/shared/src/contracts/processor.ts."""

import hashlib
import hmac
import re
import time
from collections.abc import Mapping

from app.errors import ProcessingError

SIGNATURE_WINDOW_SECONDS = 300
_SHA256_HEX = re.compile(r"[0-9a-f]{64}")


def canonical_request(timestamp: str, method: str, path: str, content_sha256: str) -> str:
    return "\n".join(["v1", timestamp, method.upper(), path, content_sha256])


def sign(secret: str, timestamp: str, method: str, path: str, content_sha256: str) -> str:
    message = canonical_request(timestamp, method, path, content_sha256)
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


def verify(
    secret: str, headers: Mapping[str, str], method: str, path: str, now: float | None = None
) -> str:
    """Checks the signature headers and returns the body hash the sender vouches for.

    The caller must still compare that hash with the body it receives.
    """
    timestamp = headers.get("x-timestamp", "")
    content_sha256 = headers.get("x-content-sha256", "")
    signature = headers.get("x-signature", "")
    refused = ProcessingError("unauthenticated", "The request is not signed correctly.")
    if not (timestamp.isascii() and timestamp.isdigit()) or not _SHA256_HEX.fullmatch(
        content_sha256
    ):
        raise refused
    if abs((time.time() if now is None else now) - int(timestamp)) > SIGNATURE_WINDOW_SECONDS:
        raise refused
    expected = sign(secret, timestamp, method, path, content_sha256)
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        raise refused
    return content_sha256
