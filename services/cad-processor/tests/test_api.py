"""The HTTP service, including the real child process."""

import base64
import hashlib
import json
import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import app
from app.pipeline import parse_drawing
from app.security import sign
from tests.conftest import SAMPLES
from tests.test_plan import house, model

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


def post(
    client: TestClient,
    body: bytes,
    claimed: bytes | None = None,
    secret: str = SECRET,
    path: str = "/v1/parse",
    options: bytes = b"",
    claimed_options: bytes | None = None,
):
    digest = hashlib.sha256(body if claimed is None else claimed).hexdigest()
    timestamp = str(int(time.time()))
    headers = {"x-timestamp": timestamp, "x-content-sha256": digest}
    options_digest = ""
    if options:
        claimed_options = options if claimed_options is None else claimed_options
        options_digest = hashlib.sha256(claimed_options).hexdigest()
        headers |= {"x-options-length": str(len(options)), "x-options-sha256": options_digest}
    headers["x-signature"] = sign(secret, timestamp, "POST", path, digest, options_digest)
    return client.post(path, content=options + body, headers=headers)


def test_parses_a_drawing(client, tmp_path):
    response = post(client, (SAMPLES / "apartment.dxf").read_bytes())
    assert response.status_code == 200
    assert int(response.headers["content-length"]) == len(response.content)
    document = response.json()
    assert response.headers["x-content-sha256"] == hashlib.sha256(response.content).hexdigest()
    summary = json.loads(base64.urlsafe_b64decode(response.headers["x-summary"]))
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


OPTIONS = b'{"unit": "mm"}'


@pytest.fixture(scope="module")
def apartment_ir() -> bytes:
    return parse_drawing(SAMPLES / "apartment.dxf").model_dump_json().encode()


def test_detects_and_resolves(client, tmp_path, apartment_ir):
    found = post(client, apartment_ir, path="/v1/detect", options=OPTIONS)
    assert found.status_code == 200, found.text
    detection = found.json()
    assert len(detection["model"]["walls"]) > 5
    assert detection["report"]["guessed_wall_layers"] is False

    resolved = post(client, json.dumps(detection["model"]).encode(), path="/v1/resolve")
    assert resolved.status_code == 200, resolved.text
    assert resolved.json() == detection["resolution"]
    assert list(tmp_path.glob("cad-*")) == []


def test_builds_a_model(client, tmp_path):
    body = json.loads(model(house()).model_dump_json())
    body["heights"] |= {"wall": 3000, "slab": 200}
    response = post(client, json.dumps(body).encode(), path="/v1/build")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/octet-stream"
    assert int(response.headers["content-length"]) == len(response.content)
    assert response.headers["x-content-sha256"] == hashlib.sha256(response.content).hexdigest()
    summary = json.loads(base64.urlsafe_b64decode(response.headers["x-summary"]))
    assert {group["kind"]: group["count"] for group in summary["groups"]} == {
        "external_wall": 4,
        "internal_wall": 1,
        "slab": 1,
    }
    assert summary["size"] == pytest.approx([5.3, 4.3, 3.2])
    # All formats, one after another.
    beginnings, start = {}, 0
    for file in summary["files"]:
        beginnings[file["format"]] = response.content[start : start + 5]
        start += file["size"]
    assert beginnings == {"glb": b"glTF\x02", "dae": b"<?xml", "obj": b"PK\x03\x04\x14"}
    assert start == len(response.content)
    assert list(tmp_path.glob("cad-*")) == []


def test_an_incomplete_model_is_not_built(client, tmp_path):
    response = post(client, model(house()).model_dump_json().encode(), path="/v1/build")
    assert response.status_code == 422
    assert response.json()["error"] == {
        "code": "model_incomplete",
        "message": "Heights are missing for: the storey.",
        "retryable": False,
    }
    assert list(tmp_path.glob("cad-*")) == []


def test_slow_build_is_stopped(client, tmp_path):
    configure(build_timeout_seconds=0.05)
    response = post(client, model(house()).model_dump_json().encode(), path="/v1/build")
    assert response.json()["error"]["code"] == "processing_timeout"
    assert list(tmp_path.glob("cad-*")) == []


def test_detection_needs_options(client, apartment_ir):
    response = post(client, apartment_ir, path="/v1/detect")
    assert (response.status_code, response.json()["error"]["code"]) == (400, "bad_request")
    configure(max_options_bytes=5)
    response = post(client, apartment_ir, path="/v1/detect", options=OPTIONS)
    assert (response.status_code, response.json()["error"]["code"]) == (400, "bad_request")


def test_altered_options_are_refused(client, apartment_ir):
    response = post(
        client, apartment_ir, path="/v1/detect", options=OPTIONS, claimed_options=b'{"unit": "m"}'
    )
    assert response.json()["error"]["code"] == "integrity_mismatch"


def test_a_signature_is_valid_for_one_path_only(client):
    digest = hashlib.sha256(b"{}").hexdigest()
    timestamp = str(int(time.time()))
    headers = {
        "x-timestamp": timestamp,
        "x-content-sha256": digest,
        "x-signature": sign(SECRET, timestamp, "POST", "/v1/parse", digest),
    }
    assert client.post("/v1/resolve", content=b"{}", headers=headers).status_code == 401


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"[]",
        b"{}",
        b"not json",
        b'{"schema_version": "1.0.0", "unit": "mm", "walls": [{"start": [NaN, 0]}]}',
    ],
)
def test_invalid_models_are_refused_without_echoing_them(client, body):
    response = post(client, body, path="/v1/resolve")
    assert response.status_code == 400
    error = response.json()["error"]
    assert (error["code"], error["retryable"]) == ("bad_request", False)
    assert "not json" not in error["message"]


def test_each_job_has_its_own_limits(client, apartment_ir):
    configure(detect_timeout_seconds=0.05, resolve_timeout_seconds=0.05, max_model_bytes=1)
    slow = post(client, apartment_ir, path="/v1/detect", options=OPTIONS)
    assert slow.json()["error"]["code"] == "processing_timeout"
    large = post(client, b"{}", path="/v1/resolve")
    assert large.json()["error"]["code"] == "file_too_large"
    configure(max_ir_bytes=10)
    large = post(client, apartment_ir, path="/v1/detect", options=OPTIONS)
    assert large.json()["error"]["code"] == "file_too_large"


def test_a_check_does_not_wait_for_long_jobs(client):
    configure()
    app.state.slots._value = 0
    # Refused for its contents, not for lack of a slot.
    assert post(client, b"{}", path="/v1/resolve").json()["error"]["code"] == "bad_request"


def test_service_needs_a_real_secret(monkeypatch):
    monkeypatch.delenv("CAD_PROCESSOR_SECRET", raising=False)
    with pytest.raises(ValueError, match="secret"):
        Settings()
    with pytest.raises(ValueError, match="secret"):
        Settings(secret="short")
