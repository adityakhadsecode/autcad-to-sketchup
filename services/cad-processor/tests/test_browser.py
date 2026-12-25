"""The engine as it runs in the browser. It must answer each request like the HTTP service."""

import base64
import json

import pytest

from app import browser
from tests.conftest import SAMPLES
from tests.test_api import OPTIONS, apartment_ir, client, post  # noqa: F401
from tests.test_plan import house, model


def ask(tmp_path, path: str, body: bytes, options: bytes = b"") -> tuple[int, dict, bytes]:
    folder = tmp_path / "engine"
    folder.mkdir(exist_ok=True)
    (folder / "request").write_bytes(options + body)
    told = json.loads(browser.answer(path, str(folder), len(options)))
    assert not (folder / "request").exists()
    return told["status"], told["headers"], (folder / "answer").read_bytes()


def without_times(value):
    if isinstance(value, dict):
        return {k: without_times(v) for k, v in value.items() if k != "duration_ms"}
    return [without_times(v) for v in value] if isinstance(value, list) else value


def summary_of(headers) -> dict:
    return without_times(json.loads(base64.urlsafe_b64decode(headers["X-Summary"])))


def complete_house() -> bytes:
    body = json.loads(model(house()).model_dump_json())
    body["heights"] |= {"wall": 3000, "slab": 200}
    return json.dumps(body).encode()


@pytest.mark.parametrize("name", ["apartment", "house", "messy", "pavilion"])
def test_reads_drawings_like_the_service(client, tmp_path, name):  # noqa: F811
    body = (SAMPLES / f"{name}.dxf").read_bytes()
    expected = post(client, body)
    status, headers, content = ask(tmp_path, "/v1/parse", body)
    assert (status, content) == (200, expected.content)
    assert headers["X-Content-Sha256"] == expected.headers["x-content-sha256"]
    assert summary_of(headers) == summary_of(expected.headers)


def test_detects_and_resolves_like_the_service(client, tmp_path, apartment_ir):  # noqa: F811
    expected = post(client, apartment_ir, path="/v1/detect", options=OPTIONS).json()
    status, headers, content = ask(tmp_path, "/v1/detect", apartment_ir, OPTIONS)
    assert (status, headers) == (200, {})
    assert without_times(json.loads(content)) == without_times(expected)

    plan = json.dumps(expected["model"]).encode()
    status, _, content = ask(tmp_path, "/v1/resolve", plan)
    assert (status, content) == (200, post(client, plan, path="/v1/resolve").content)


def test_builds_like_the_service(client, tmp_path):  # noqa: F811
    expected = post(client, complete_house(), path="/v1/build")
    status, headers, content = ask(tmp_path, "/v1/build", complete_house())
    assert status == 200
    assert len(content) == len(expected.content)
    assert summary_of(headers) == summary_of(expected.headers)


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/v1/parse", b"%PDF-1.7"),
        ("/v1/resolve", b'{"unit": "mm"}'),
        ("/v1/build", model(house()).model_dump_json().encode()),
    ],
)
def test_refuses_like_the_service(client, tmp_path, path, body):  # noqa: F811
    expected = post(client, body, path=path)
    status, headers, content = ask(tmp_path, path, body)
    assert (status, headers) == (expected.status_code, {})
    assert status >= 400
    assert json.loads(content) == expected.json()


def test_a_mistake_in_the_engine_is_reported_without_details(tmp_path, monkeypatch):
    def fail(*_):
        raise RuntimeError("private details")

    monkeypatch.setattr(browser, "run", fail)
    status, _, content = ask(tmp_path, "/v1/parse", b"0\nSECTION\n")
    assert status == 500
    assert json.loads(content)["error"] == {
        "code": "processor_error",
        "message": "Internal error in the CAD engine.",
        "retryable": True,
    }
