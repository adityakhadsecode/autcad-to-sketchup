"""Verifies requests signed by the Worker. Mirrors packages/shared/src/contracts/processor.ts."""

import hashlib
import hmac
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass

from app.errors import ProcessingError

SIGNATURE_WINDOW_SECONDS = 300
_SHA256_HEX = re.compile(r"[0-9a-f]{64}")


def canonical_request(
    timestamp: str, method: str, path: str, content_sha256: str, options_sha256: str = ""
) -> str:
    return "\n".join(["v2", timestamp, method.upper(), path, content_sha256, options_sha256])


def sign(
    secret: str,
    timestamp: str,
    method: str,
    path: str,
    content_sha256: str,
    options_sha256: str = "",
) -> str:
    message = canonical_request(timestamp, method, path, content_sha256, options_sha256)
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


@dataclass(frozen=True)
class SignedBody:
    """What the sender vouches for. The receiver must still compare the hashes with the body."""

    content_sha256: str
    #: Bytes of options in front of the document; 0 when there are none.
    options_length: int = 0
    options_sha256: str = ""


def verify(
    secret: str, headers: Mapping[str, str], method: str, path: str, now: float | None = None
) -> SignedBody:
    timestamp = headers.get("x-timestamp", "")
    content_sha256 = headers.get("x-content-sha256", "")
    options_sha256 = headers.get("x-options-sha256", "")
    options_length = headers.get("x-options-length", "0")
    signature = headers.get("x-signature", "")
    refused = ProcessingError("unauthenticated", "The request is not signed correctly.")
    if not _is_number(timestamp) or not _is_number(options_length):
        raise refused
    if not _SHA256_HEX.fullmatch(content_sha256):
        raise refused
    # Both or neither, so that unsigned options can never be read.
    if (int(options_length) > 0) != bool(_SHA256_HEX.fullmatch(options_sha256)):
        raise refused
    if abs((time.time() if now is None else now) - int(timestamp)) > SIGNATURE_WINDOW_SECONDS:
        raise refused
    expected = sign(secret, timestamp, method, path, content_sha256, options_sha256)
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        raise refused
    return SignedBody(content_sha256, int(options_length), options_sha256)


def _is_number(value: str) -> bool:
    return value.isascii() and value.isdigit() and len(value) <= 15
