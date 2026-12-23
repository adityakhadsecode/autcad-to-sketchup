"""HTTP surface of the CAD processor. Stateless: a file comes in, JSON goes out."""

import asyncio
import base64
import hashlib
import logging
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.background import BackgroundTask

from app.config import Settings, get_settings
from app.errors import ProcessingError
from app.runner import run_parse
from app.security import verify

logger = logging.getLogger("cad_processor")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.slots = asyncio.Semaphore(get_settings().max_concurrent_jobs)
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


@app.post("/v1/parse")
async def parse(
    request: Request, settings: Annotated[Settings, Depends(get_settings)]
) -> FileResponse:
    # Checked before the body is read, so unauthenticated callers cannot make us do work.
    expected_sha256 = verify(
        settings.secret.get_secret_value(), request.headers, request.method, request.url.path
    )
    slots: asyncio.Semaphore = request.app.state.slots
    if slots.locked():
        raise ProcessingError("processor_busy", "All processing slots are in use.")

    async with slots:
        workdir = Path(tempfile.mkdtemp(prefix="cad-"))
        try:
            source, target = workdir / "source.dxf", workdir / "ir.json"
            await _receive(request, source, settings.max_upload_bytes, expected_sha256)
            summary = await run_parse(source, target, settings)
        except BaseException:
            shutil.rmtree(workdir, ignore_errors=True)
            raise

    encoded = base64.urlsafe_b64encode(summary.model_dump_json().encode()).decode()
    return FileResponse(
        target,
        media_type="application/json",
        headers={"X-Drawing-Summary": encoded},
        background=BackgroundTask(shutil.rmtree, workdir, ignore_errors=True),
    )


async def _receive(request: Request, target: Path, limit: int, expected_sha256: str) -> None:
    digest = hashlib.sha256()
    size = 0
    with target.open("wb") as file:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise ProcessingError(
                    "file_too_large", f"The file is larger than {limit // (1024 * 1024)} MB."
                )
            digest.update(chunk)
            file.write(chunk)
    if digest.hexdigest() != expected_sha256:
        raise ProcessingError("integrity_mismatch", "The file was damaged in transit.")
