"""Entry point of the disposable child process that parses one file.

Usage: python -m app.parse_job INPUT OUTPUT MAX_ENTITIES MEMORY_LIMIT_MB

Writes the IR to OUTPUT and one JSON line to stdout: {"ok": true, "summary": {...}} or
{"ok": false, "error": {"code": ..., "message": ...}}.
"""

import json
import logging
import resource
import sys
import time
from pathlib import Path


def main() -> None:
    source, target, max_entities, memory_limit_mb = sys.argv[1:5]
    limit = int(memory_limit_mb) * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

    # Imported after the limits are set, so that they cover everything.
    from app.errors import ProcessingError
    from app.pipeline import ParseOptions, parse_drawing, summarize

    logging.getLogger("ezdxf").setLevel(logging.CRITICAL)
    started = time.monotonic()
    try:
        drawing = parse_drawing(Path(source), ParseOptions(max_entities=int(max_entities)))
        Path(target).write_text(drawing.model_dump_json(), encoding="utf-8")
        summary = summarize(drawing, int((time.monotonic() - started) * 1000))
        result = {"ok": True, "summary": summary.model_dump(mode="json")}
    except ProcessingError as error:
        result = {"ok": False, "error": {"code": error.code, "message": error.message}}
    except MemoryError:
        message = "The drawing needs more memory than is allowed. Remove unused content and retry."
        result = {"ok": False, "error": {"code": "resource_exhausted", "message": message}}
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
