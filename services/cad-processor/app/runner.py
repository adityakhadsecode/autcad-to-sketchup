"""Runs a parse in its own process, so a hostile or broken file can only harm itself."""

import asyncio
import json
import logging
import os
import sys
from pathlib import Path

from pydantic import ValidationError

from app.config import Settings
from app.errors import ProcessingError
from app.schemas.ir import DrawingSummary

logger = logging.getLogger("cad_processor")

_SERVICE_ROOT = Path(__file__).resolve().parent.parent
_MAX_LOGGED_STDERR = 4000


def _child_environment() -> dict[str, str]:
    """A minimal environment: in particular, none of the service's own secrets."""
    kept = {name: os.environ[name] for name in ("PATH", "LANG", "TMPDIR") if name in os.environ}
    # One thread per math library: more would only eat into the address-space limit.
    return kept | {
        "HOME": "/nonexistent",
        "XDG_CONFIG_HOME": "/nonexistent",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


async def run_parse(source: Path, target: Path, settings: Settings) -> DrawingSummary:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "app.parse_job",
        str(source),
        str(target),
        str(settings.max_entities),
        str(settings.memory_limit_mb),
        cwd=_SERVICE_ROOT,
        env=_child_environment(),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), settings.parse_timeout_seconds
        )
    except TimeoutError:
        raise ProcessingError(
            "processing_timeout",
            f"Reading the drawing took longer than {settings.parse_timeout_seconds:g} seconds. "
            "Remove unused blocks and layers, run PURGE, and try again.",
        ) from None
    finally:
        # Also reached when the client disconnects and this task is cancelled.
        if process.returncode is None:
            process.kill()
            await process.wait()

    try:
        result = json.loads(stdout.splitlines()[-1])
        if result["ok"]:
            return DrawingSummary.model_validate(result["summary"])
        error = result["error"]
    except (IndexError, KeyError, ValueError, ValidationError):
        logger.error(
            "parse process failed: exit=%s stderr=%s",
            process.returncode,
            stderr.decode(errors="replace")[-_MAX_LOGGED_STDERR:],
        )
        raise ProcessingError(
            "processor_error", "The drawing could not be processed because of an internal error."
        ) from None
    raise ProcessingError(error["code"], error["message"])
