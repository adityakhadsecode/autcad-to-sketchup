"""Leading-byte checks. Mirrors packages/shared/src/contracts/dxf-signature.ts."""

import re
from pathlib import Path

from app.errors import ProcessingError

_HEAD_BYTES = 4096
_COMMENTS = re.compile(rb"^(\s*999[ \t]*\r?\n[^\r\n]*\r?\n)+")
_SECTION = re.compile(rb"^\s*0[ \t]*\r?\n[ \t]*SECTION\b")


def check_signature(path: Path) -> None:
    with path.open("rb") as file:
        head = file.read(_HEAD_BYTES)
    if not head:
        raise ProcessingError("file_empty", "The file is empty.")
    if head.startswith(b"AutoCAD Binary DXF\r\n\x1a\x00"):
        return
    if re.match(rb"AC(1\.|10|2\.)", head):
        raise ProcessingError(
            "dwg_not_supported",
            "This is a DWG file. DWG is not supported yet: save it as DXF and upload that.",
        )
    if not _SECTION.match(_COMMENTS.sub(b"", head.removeprefix(b"\xef\xbb\xbf"))):
        raise ProcessingError("not_a_dxf", "This file does not have the structure of a DXF file.")
