"""HTTP surface of the CAD processor. Stateless: a document comes in, another one goes out."""

import asyncio
import base64
import hashlib
import logging
import shutil
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from app.config import Settings, get_settings
from app.errors import ProcessingError
from app.runner import run_build, run_detect, run_parse, run_resolve
from app.security import SignedBody, verify

logger = logging.getLogger("cad_processor")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.slots = asyncio.Semaphore(get_settings().max_concurrent_jobs)
    app.state.check_slots = asyncio.Semaphore(get_settings().max_concurrent_checks)
    yield


# No interactive docs: this service is internal.
app = FastAPI(title="CAD processor", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.exception_handler(ProcessingError)
async def on_processing_error(_: Request, error: ProcessingError) -> JSONResponse:
    headers = {"Retry-After": "10"} if error.code == "processor_busy" else None
    return JSONResponse(error.to_payload(), status_code=error.http_status, headers=headers)


@app.exception_handler(Exception)
async def on_unexpected_error(_: Request, error: Exception) -> JSONResponse:
    logger.exception("unhandled error", exc_info=error)
    failure = ProcessingError("processor_error", "Internal error in the CAD processor.")
    return JSONResponse(failure.to_payload(), status_code=failure.http_status)


@app.get("/healthz")
async def health() -> dict[str, str]:
    return {"status": "ok"}


Config = Annotated[Settings, Depends(get_settings)]


@app.post("/v1/parse")
async def parse(request: Request, settings: Config) -> FileResponse:
    slots = request.app.state.slots
    async with _workspace(request, settings, slots) as (workdir, signed):
        source, target = workdir / "source.dxf", workdir / "ir.json"
        await _receive(request, signed, source, settings.max_upload_bytes)
        summary = await run_parse(source, target, settings)
        headers = await _description(target, summary)
    return _answer(target, headers)


@app.post("/v1/detect")
async def detect(request: Request, settings: Config) -> FileResponse:
    """The body holds the options and then the drawing, so that the drawing can be streamed."""
    slots = request.app.state.slots
    async with _workspace(request, settings, slots) as (workdir, signed):
        source, target = workdir / "ir.json", workdir / "detection.json"
        options = workdir / "options.json"
        if not 0 < signed.options_length <= settings.max_options_bytes:
            raise ProcessingError("bad_request", "The detection options are missing or too long.")
        await _receive(request, signed, source, settings.max_ir_bytes, options)
        await run_detect(source, options, target, settings)
    return _answer(target)


@app.post("/v1/resolve")
async def resolve(request: Request, settings: Config) -> FileResponse:
    slots = request.app.state.check_slots
    async with _workspace(request, settings, slots) as (workdir, signed):
        source, target = workdir / "model.json", workdir / "resolution.json"
        await _receive(request, signed, source, settings.max_model_bytes)
        await run_resolve(source, target, settings)
    return _answer(target)


@app.post("/v1/build")
async def build(request: Request, settings: Config) -> FileResponse:
    slots = request.app.state.slots
    async with _workspace(request, settings, slots) as (workdir, signed):
        source, target = workdir / "model.json", workdir / "files"
        await _receive(request, signed, source, settings.max_model_bytes)
        summary = await run_build(source, target, settings)
        headers = await _description(target, summary)
    return _answer(target, headers, "application/octet-stream")


@asynccontextmanager
async def _workspace(
    request: Request, settings: Settings, slots: asyncio.Semaphore
) -> AsyncIterator[tuple[Path, SignedBody]]:
    """Checks the signature, waits for no one, and offers a folder that is gone after a failure."""
    # Checked before the body is read, so unauthenticated callers cannot make us do work.
    signed = verify(
        settings.secret.get_secret_value(), request.headers, request.method, request.url.path
    )
    if slots.locked():
        raise ProcessingError("processor_busy", "All processing slots are in use.")
    async with slots:
        workdir = Path(tempfile.mkdtemp(prefix="cad-"))
        try:
            yield workdir, signed
        except BaseException:
            shutil.rmtree(workdir, ignore_errors=True)
            raise


async def _description(target: Path, summary: BaseModel) -> dict[str, str]:
    """With the hash, the caller can store the answer and send it back without reading it."""
    encoded = base64.urlsafe_b64encode(summary.model_dump_json().encode()).decode()
    digest = await asyncio.to_thread(_sha256, target)
    return {"X-Summary": encoded, "X-Content-Sha256": digest}


def _answer(
    target: Path, headers: dict[str, str] | None = None, media_type: str = "application/json"
) -> FileResponse:
    return FileResponse(
        target,
        media_type=media_type,
        headers=headers,
        background=BackgroundTask(shutil.rmtree, target.parent, ignore_errors=True),
    )


def _sha256(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


async def _receive(
    request: Request, signed: SignedBody, target: Path, limit: int, options: Path | None = None
) -> None:
    """Writes the body to disk and compares it with what was signed.

    The hash of the document does not include the options, which come first and have their own.
    """
    expected = signed.options_length if options else 0
    head = bytearray()
    digest = hashlib.sha256()
    size = 0
    with target.open("wb") as file:
        async for chunk in request.stream():
            if len(head) < expected:
                missing = expected - len(head)
                head += chunk[:missing]
                chunk = chunk[missing:]
            size += len(chunk)
            if size > limit:
                raise ProcessingError(
                    "file_too_large", f"The file is larger than {limit // (1024 * 1024)} MB."
                )
            digest.update(chunk)
            file.write(chunk)
    damaged = digest.hexdigest() != signed.content_sha256
    if options:
        damaged = damaged or hashlib.sha256(head).hexdigest() != signed.options_sha256
        options.write_bytes(head)
    if damaged:
        raise ProcessingError("integrity_mismatch", "The file was damaged in transit.")
