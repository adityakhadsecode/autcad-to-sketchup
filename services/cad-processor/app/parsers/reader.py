"""Loads a DXF file, falling back to recovery mode for files that break the format rules."""

import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

import ezdxf
from ezdxf import recover
from ezdxf.document import Drawing

from app.errors import ProcessingError
from app.parsers.signature import check_signature

#: A number written with a decimal comma, alone on its line.
_COMMA = re.compile(rb"^([ \t]*[-+]?\d+),(\d+(?:[eE][-+]?\d+)?[ \t]*\r?)$", re.MULTILINE)
#: Group codes of real numbers in the DXF reference.
_REALS = (range(10, 60), range(110, 150), range(210, 240), range(460, 470), range(1010, 1060))
_LINE = re.compile(rb"[^\n]*\n?")


@dataclass(frozen=True)
class LoadedDrawing:
    doc: Drawing
    recovered: bool
    repairs: int


def load(path: Path) -> LoadedDrawing:
    check_signature(path)
    recovered = False
    try:
        doc = ezdxf.readfile(path)
        auditor = doc.audit()
    except MemoryError:
        raise
    except Exception:
        # Broken files surface as almost any exception type, so recovery mode gets a chance at all.
        try:
            doc, auditor = recover.read(BytesIO(_with_decimal_points(path.read_bytes())))
        except MemoryError:
            raise
        except ezdxf.DXFVersionError as error:
            raise ProcessingError(
                "invalid_dxf", "This DXF version is not supported. Save it as DXF 2018 or 2013."
            ) from error
        except Exception as error:
            raise ProcessingError(
                "invalid_dxf",
                "The file is damaged and could not be read, even in recovery mode. "
                "Open it in your CAD program, run AUDIT, and save it as DXF again.",
            ) from error
        recovered = True
    return LoadedDrawing(doc, recovered, len(auditor.fixes) + len(auditor.errors))


def _with_decimal_points(content: bytes) -> bytes:
    """Some programs write numbers the way the computer is set up, such as 27,73.

    The recovery mode would cut them off at the comma, and the drawing would silently be wrong.
    Texts stay as they are: a group code says whether the line below it is a number.
    """
    if not _COMMA.search(content):
        return content
    lines = _LINE.findall(content)
    for index in range(1, len(lines), 2):
        if _is_real(lines[index - 1]):
            lines[index] = _COMMA.sub(rb"\1.\2", lines[index])
    return b"".join(lines)


def _is_real(code: bytes) -> bool:
    text = code.strip()
    return text.isdigit() and any(int(text) in numbers for numbers in _REALS)
