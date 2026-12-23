"""The HTTP service, including the real child process."""

import base64
import hashlib
import json
import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import app
from app.security import sign
from tests.conftest import SAMPLES

SECRET = "a-secret-that-is-long-enough-for-tests"


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("CAD_PROCESSOR_SECRET", SECRET)
    monkeypatch.setattr("tempfile.tempdir", str(tmp_path))
    get_settings.cache_clear()
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client
    app.dependency_overrides.clear()
    get_settings.cache_clear()


def configure(**values) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(secret=SECRET, **values)


def post(client: TestClient, body: bytes, claimed: bytes | None = None, secret: str = SECRET):
    digest = hashlib.sha256(body if claimed is None else claimed).hexdigest()
    timestamp = str(int(time.time()))
    return client.post(
        "/v1/parse",
        content=body,
        headers={
            "x-timestamp": timestamp,
            "x-content-sha256": digest,
            "x-signature": sign(secret, timestamp, "POST", "/v1/parse", digest),
        },
    )


def test_parses_a_drawing(client, tmp_path):
    response = post(client, (SAMPLES / "apartment.dxf").read_bytes())
    assert response.status_code == 200
    assert int(response.headers["content-length"]) == len(response.content)
    document = response.json()
    summary = json.loads(base64.urlsafe_b64decode(response.headers["x-drawing-summary"]))
    assert summary["entity_count"] == len(document["entities"]) > 100
    assert list(tmp_path.glob("cad-*")) == []  # nothing left behind


def test_health(client):
    assert client.get("/healthz").json() == {"status": "ok"}


def test_unsigned_request_is_refused(client):
    response = client.post("/v1/parse", content=b"0\nSECTION\n")
    assert response.status_code == 401
    assert post(client, b"0\nSECTION\n", secret="another-secret").status_code == 401


def test_altered_body_is_refused(client, tmp_path):
    response = post(client, b"altered", claimed=b"original")
    assert response.json()["error"]["code"] == "integrity_mismatch"
    assert response.json()["error"]["retryable"] is True
    assert list(tmp_path.glob("cad-*")) == []


def test_bad_file_is_a_permanent_failure(client):
    response = post(client, b"%PDF-1.7")
    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "not_a_dxf",
            "message": "This file does not have the structure of a DXF file.",
            "retryable": False,
        }
    }


def test_oversized_file(client):
    configure(max_upload_bytes=10)
    response = post(client, b"0\nSECTION\n2\nHEADER\n")
    assert (response.status_code, response.json()["error"]["code"]) == (413, "file_too_large")


def test_slow_parse_is_stopped(client, tmp_path):
    configure(parse_timeout_seconds=0.05)
    response = post(client, (SAMPLES / "apartment.dxf").read_bytes())
    assert response.json()["error"]["code"] == "processing_timeout"
    assert response.json()["error"]["retryable"] is False
    assert list(tmp_path.glob("cad-*")) == []


def test_memory_limit_is_enforced(client):
    configure(memory_limit_mb=60)
    response = post(client, (SAMPLES / "apartment.dxf").read_bytes())
    assert response.status_code in {422, 500}
    assert response.json()["error"]["code"] in {"resource_exhausted", "processor_error"}


def test_busy_service_says_so(client):
    configure()
    app.state.slots._value = 0
    response = post(client, (SAMPLES / "apartment.dxf").read_bytes())
    assert response.status_code == 503
    assert response.json()["error"] == {
        "code": "processor_busy",
        "message": "All processing slots are in use.",
        "retryable": True,
    }


def test_service_needs_a_real_secret(monkeypatch):
    monkeypatch.delenv("CAD_PROCESSOR_SECRET", raising=False)
    with pytest.raises(ValueError, match="secret"):
        Settings()
    with pytest.raises(ValueError, match="secret"):
        Settings(secret="short")
