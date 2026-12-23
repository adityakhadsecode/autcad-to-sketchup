from collections.abc import Callable
from pathlib import Path

import ezdxf
import pytest
from ezdxf.document import Drawing

from app.pipeline import ParseOptions, parse_drawing
from app.schemas import ir

REPO = Path(__file__).resolve().parents[3]
SAMPLES = REPO / "samples"

Parse = Callable[..., ir.DrawingIR]


@pytest.fixture
def new_doc() -> Callable[..., Drawing]:
    return lambda units=4, version="R2018": ezdxf.new(version, units=units)


@pytest.fixture
def parse(tmp_path: Path) -> Parse:
    """Saves a document and parses the file, so that tests cover the real DXF round trip."""

    def run(doc: Drawing, **options) -> ir.DrawingIR:
        path = tmp_path / "drawing.dxf"
        doc.saveas(path)
        return parse_drawing(path, ParseOptions(**options))

    return run


@pytest.fixture(scope="session")
def apartment() -> ir.DrawingIR:
    return parse_drawing(SAMPLES / "apartment.dxf")


@pytest.fixture(scope="session")
def messy() -> ir.DrawingIR:
    return parse_drawing(SAMPLES / "messy.dxf")


def by_type(drawing: ir.DrawingIR, kind: str) -> list:
    return [entity for entity in drawing.entities if entity.type == kind]


def issue(drawing: ir.DrawingIR, code: str) -> ir.Issue | None:
    return next((item for item in drawing.issues if item.code == code), None)
