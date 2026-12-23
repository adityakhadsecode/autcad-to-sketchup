"""Loads a DXF file, falling back to recovery mode for files that break the format rules."""

from dataclasses import dataclass
from pathlib import Path

import ezdxf
from ezdxf import recover
from ezdxf.document import Drawing

from app.errors import ProcessingError
from app.parsers.signature import check_signature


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
            doc, auditor = recover.readfile(path)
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
