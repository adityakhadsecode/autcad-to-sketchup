"""Runs each job in its own process, so a hostile or broken file can only harm itself."""

import asyncio
import json
import logging
import os
import sys
from pathlib import Path

from app.config import Settings
from app.errors import ProcessingError
from app.schemas.ir import DrawingSummary
from app.schemas.solid import SolidSummary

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
    summary = await _run(
        settings,
        settings.parse_timeout_seconds,
        f"Reading the drawing took longer than {settings.parse_timeout_seconds:g} seconds. "
        "Remove unused blocks and layers, run PURGE, and try again.",
        "parse",
        source,
        target,
        str(settings.max_entities),
    )
    return DrawingSummary.model_validate(summary)


async def run_detect(source: Path, options: Path, target: Path, settings: Settings) -> None:
    await _run(
        settings,
        settings.detect_timeout_seconds,
        f"Looking for walls took longer than {settings.detect_timeout_seconds:g} seconds. "
        "Try a file that holds only one floor plan.",
        "detect",
        source,
        target,
        options,
    )


async def run_resolve(source: Path, target: Path, settings: Settings) -> None:
    await _run(
        settings,
        settings.resolve_timeout_seconds,
        "Checking the plan took too long.",
        "resolve",
        source,
        target,
    )


async def run_build(source: Path, target: Path, settings: Settings) -> SolidSummary:
    summary = await _run(
        settings,
        settings.build_timeout_seconds,
        f"Building the 3D model took longer than {settings.build_timeout_seconds:g} seconds. "
        "Try a plan with fewer elements.",
        "build",
        source,
        target,
    )
    return SolidSummary.model_validate(summary)


async def _run(settings: Settings, timeout: float, timeout_message: str, *arguments: Path | str):
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "app.job",
        str(settings.memory_limit_mb),
        *(str(argument) for argument in arguments),
        cwd=_SERVICE_ROOT,
        env=_child_environment(),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout)
    except TimeoutError:
        raise ProcessingError("processing_timeout", timeout_message) from None
    finally:
        # Also reached when the client disconnects and this task is cancelled.
        if process.returncode is None:
            process.kill()
            await process.wait()

    try:
        result = json.loads(stdout.splitlines()[-1])
        if result["ok"]:
            return result["summary"]
        error = result["error"]
    except (IndexError, KeyError, ValueError):
        logger.error(
            "%s process failed: exit=%s stderr=%s",
            arguments[0],
            process.returncode,
            stderr.decode(errors="replace")[-_MAX_LOGGED_STDERR:],
        )
        raise ProcessingError(
            "processor_error", "The drawing could not be processed because of an internal error."
        ) from None
    if error["code"] == "geometry_failed":
        # A mistake in our geometry, not in the plan.
        logger.error("invalid geometry: %s", stderr.decode(errors="replace")[-_MAX_LOGGED_STDERR:])
    raise ProcessingError(error["code"], error["message"])
