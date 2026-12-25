"""One job: a document comes in, another one goes out. Entry point of the disposable child process.

Usage: python -m app.job MEMORY_LIMIT_MB parse  SOURCE.dxf OUTPUT.json MAX_ENTITIES
       python -m app.job MEMORY_LIMIT_MB detect IR.json OUTPUT.json OPTIONS.json
       python -m app.job MEMORY_LIMIT_MB resolve MODEL.json OUTPUT.json
       python -m app.job MEMORY_LIMIT_MB build MODEL.json OUTPUT

Writes the answer to OUTPUT and one JSON line to stdout: {"ok": true, "summary": {...} or null} or
{"ok": false, "error": {"code": ..., "message": ...}}.
"""

import json
import logging
import sys
import time
from pathlib import Path


def _parse(source: Path, target: Path, max_entities: str) -> dict:
    from app.pipeline import ParseOptions, parse_drawing, summarize

    started = time.monotonic()
    logging.getLogger("ezdxf").setLevel(logging.CRITICAL)
    drawing = parse_drawing(source, ParseOptions(max_entities=int(max_entities)))
    target.write_text(drawing.model_dump_json(), encoding="utf-8")
    return summarize(drawing, int((time.monotonic() - started) * 1000)).model_dump(mode="json")


def _detect(source: Path, target: Path, options: str) -> None:
    from app.detection.detect import detect
    from app.schemas.ir import DrawingIR
    from app.schemas.model import DetectionOptions

    chosen = DetectionOptions.model_validate_json(Path(options).read_bytes())
    drawing = DrawingIR.model_validate_json(source.read_bytes())
    target.write_text(detect(drawing, chosen).model_dump_json(), encoding="utf-8")


def _resolve(source: Path, target: Path) -> None:
    from app.geometry.plan import resolve
    from app.schemas.model import BuildingModel

    model = BuildingModel.model_validate_json(source.read_bytes())
    target.write_text(resolve(model).model_dump_json(), encoding="utf-8")


def _build(source: Path, target: Path) -> dict:
    from app.exporters.files import write_files
    from app.exporters.scene import offset
    from app.geometry.building import build
    from app.schemas.model import BuildingModel
    from app.schemas.solid import SolidSummary

    started = time.monotonic()
    building = build(BuildingModel.model_validate_json(source.read_bytes()))
    files = write_files(building, target)
    return SolidSummary(
        groups=building.groups(),
        openings=building.openings,
        triangles=sum(len(element.solid.triangles) for element in building.elements),
        size=building.size(),
        offset=offset(building),
        notes=building.notes,
        files=files,
        duration_ms=int((time.monotonic() - started) * 1000),
    ).model_dump(mode="json")


COMMANDS = {"parse": _parse, "detect": _detect, "resolve": _resolve, "build": _build}


def run(command: str, source: Path, target: Path, *arguments: str) -> dict:
    """Does the job and describes how it went. Also used by app/browser.py."""
    from pydantic import ValidationError

    from app.errors import ProcessingError

    try:
        return {"ok": True, "summary": COMMANDS[command](source, target, *arguments)}
    except ProcessingError as error:
        return _failure(error.code, error.message)
    except ValidationError as error:
        # Without the values: they come from a drawing and may be long or private.
        problems = "; ".join(
            f"{'.'.join(str(part) for part in item['loc'])}: {item['msg']}"
            for item in error.errors(include_input=False, include_url=False)[:3]
        )
        message = f"The data does not have the expected form. {problems}"[:500]
        return _failure("bad_request", message)
    except MemoryError:
        what = "3D model" if command == "build" else "drawing"
        message = f"The {what} needs more memory than is allowed. Remove unused content and retry."
        return _failure("resource_exhausted", message)


def _failure(code: str, message: str) -> dict:
    return {"ok": False, "error": {"code": code, "message": message}}


def main() -> None:
    # Not available in a browser.
    import resource

    memory_limit_mb, command, source, target, *arguments = sys.argv[1:]
    limit = int(memory_limit_mb) * 1024 * 1024
    # Everything else is imported after the limits are set, so that they cover it.
    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    print(json.dumps(run(command, Path(source), Path(target), *arguments)), flush=True)


if __name__ == "__main__":
    main()
