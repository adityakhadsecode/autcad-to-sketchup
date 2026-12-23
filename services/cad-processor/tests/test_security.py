import pytest

from app.errors import ProcessingError
from app.security import SignedBody, sign, verify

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


def test_signatures_match_the_typescript_vectors():
    """The same vectors are asserted in packages/shared/test/shared.test.ts."""
    vector = "43bd33b80d3ee48ee6d111b873803794b3df3d22fbe015f9dd2fa5c1b1c66a7e"
    assert sign(SECRET, "1700000000", "post", "/v1/parse", BODY_HASH) == vector
    vector = "bf6d42fb22576c39c6d7ec3570bae717c15eff3055a42bb816cf2f4f8d3e9ab2"
    assert sign(SECRET, "1700000000", "post", "/v1/detect", BODY_HASH, "cd" * 32) == vector


def test_valid_request():
    body = verify(SECRET, headers(), "POST", "/v1/parse", now=NOW + 10)
    assert body == SignedBody(BODY_HASH)


def test_options_are_part_of_the_signature():
    options = {"x-options-length": "12", "x-options-sha256": "cd" * 32}
    signature = sign(SECRET, str(NOW), "POST", "/v1/parse", BODY_HASH, "cd" * 32)
    signed = headers(**options, **{"x-signature": signature})
    assert verify(SECRET, signed, "POST", "/v1/parse", now=NOW).options_length == 12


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
        ({"x-options-length": "12", "x-options-sha256": "cd" * 32}, "/v1/parse", NOW),
        ({"x-options-length": "12"}, "/v1/parse", NOW),
        ({"x-options-sha256": "cd" * 32}, "/v1/parse", NOW),
        ({"x-options-length": "-1"}, "/v1/parse", NOW),
        ({}, "/v1/other", NOW),
        ({}, "/v1/parse", NOW + 301),
        ({}, "/v1/parse", NOW - 301),
    ],
)
def test_refused_requests(changes, path, now):
    with pytest.raises(ProcessingError) as error:
        verify(SECRET, headers(**changes), "POST", path, now=now)
    assert error.value.code == "unauthenticated"
