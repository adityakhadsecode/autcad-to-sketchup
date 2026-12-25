"""The engine in the user's browser, where Python runs as WebAssembly. D29 in docs/architecture.md.

It gives the same answers as the HTTP service in app/main.py. What the service adds is not needed:
the page only gets its own user's drawings, the browser isolates the engine, and the page stops it
when it takes too long. See apps/web/engine/worker.mts for the other side.
"""

import base64
import hashlib
import json
import logging
from pathlib import Path

from app.errors import ProcessingError
from app.job import run
from app.pipeline import ParseOptions

logger = logging.getLogger("cad_processor")

_COMMANDS = {
    "/v1/parse": "parse",
    "/v1/detect": "detect",
    "/v1/resolve": "resolve",
    "/v1/build": "build",
}


def warm_up() -> None:
    """Loads what the jobs import when they start, so that the first one does not wait for it."""
    import app.detection.detect
    import app.exporters.files
    import app.geometry.building
    import app.geometry.plan  # noqa: F401


def answer(path: str, folder: str, options_length: int = 0) -> str:
    """Reads `request` in the folder, writes `answer`, and returns the status and headers as JSON.

    As in the HTTP service, a request can begin with options, which come before the document.
    """
    request, target = Path(folder, "request"), Path(folder, "answer")
    try:
        headers = _answer(_COMMANDS[path], request, target, options_length)
        status = 200
    except ProcessingError as error:
        status, headers = error.http_status, {}
        target.write_text(json.dumps(error.to_payload()), encoding="utf-8")
    except Exception:
        logger.exception("unhandled error")
        failure = ProcessingError("processor_error", "Internal error in the CAD engine.")
        status, headers = failure.http_status, {}
        target.write_text(json.dumps(failure.to_payload()), encoding="utf-8")
    finally:
        request.unlink(missing_ok=True)
    return json.dumps({"status": status, "headers": headers})


def _answer(command: str, request: Path, target: Path, options_length: int) -> dict[str, str]:
    arguments: list[str] = []
    if command == "parse":
        arguments = [str(ParseOptions().max_entities)]
    elif command == "detect":
        options = request.with_name("options")
        content = request.read_bytes()
        options.write_bytes(content[:options_length])
        request.write_bytes(content[options_length:])
        arguments = [str(options)]
    result = run(command, request, target, *arguments)
    if not result["ok"]:
        raise ProcessingError(**result["error"])
    if result["summary"] is None:
        return {}
    summary = json.dumps(result["summary"], separators=(",", ":")).encode()
    return {
        "X-Summary": base64.urlsafe_b64encode(summary).decode(),
        "X-Content-Sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }
