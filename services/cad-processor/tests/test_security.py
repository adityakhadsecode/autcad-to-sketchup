import pytest

from app.errors import ProcessingError
from app.security import sign, verify

SECRET = "test-secret"
BODY_HASH = "ab" * 32
NOW = 1_700_000_000


def headers(**changes):
    values = {
        "x-timestamp": str(NOW),
        "x-content-sha256": BODY_HASH,
        "x-signature": sign(SECRET, str(NOW), "POST", "/v1/parse", BODY_HASH),
    }
    return values | changes


def test_signature_matches_the_typescript_vector():
    """The same vector is asserted in packages/shared/test/shared.test.ts."""
    vector = "811f757b0a553b408a4ed9407699e988ad7e374d0af05b8b53c28743d25722a1"
    assert sign(SECRET, "1700000000", "post", "/v1/parse", BODY_HASH) == vector


def test_valid_request():
    assert verify(SECRET, headers(), "POST", "/v1/parse", now=NOW + 10) == BODY_HASH


@pytest.mark.parametrize(
    ("changes", "path", "now"),
    [
        ({"x-signature": "0" * 64}, "/v1/parse", NOW),
        ({"x-signature": ""}, "/v1/parse", NOW),
        ({"x-signature": "é"}, "/v1/parse", NOW),
        ({"x-content-sha256": "cd" * 32}, "/v1/parse", NOW),
        ({"x-content-sha256": "short"}, "/v1/parse", NOW),
        ({"x-timestamp": str(NOW + 1)}, "/v1/parse", NOW),
        ({"x-timestamp": "soon"}, "/v1/parse", NOW),
        ({}, "/v1/other", NOW),
        ({}, "/v1/parse", NOW + 301),
        ({}, "/v1/parse", NOW - 301),
    ],
)
def test_refused_requests(changes, path, now):
    with pytest.raises(ProcessingError) as error:
        verify(SECRET, headers(**changes), "POST", path, now=now)
    assert error.value.code == "unauthenticated"
