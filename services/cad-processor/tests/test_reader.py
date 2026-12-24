import pytest

from app.errors import ProcessingError
from app.pipeline import parse_drawing
from tests.conftest import SAMPLES, issue

MINIMAL = (
    "0\nSECTION\n2\nENTITIES\n"
    "0\nLINE\n8\nWALL\n10\n0.0\n20\n0.0\n11\n5000.0\n21\n0.0\n"
    "0\nENDSEC\n0\nEOF\n"
)


@pytest.mark.parametrize(
    ("content", "code"),
    [
        (b"", "file_empty"),
        (b"AC1032\x00\x00\x00\x00", "dwg_not_supported"),
        (b"%PDF-1.7 not a drawing", "not_a_dxf"),
        (b"0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\ngarbage", "invalid_dxf"),
    ],
)
def test_refused_files(tmp_path, content, code):
    path = tmp_path / "file.dxf"
    path.write_bytes(content)
    with pytest.raises(ProcessingError) as error:
        parse_drawing(path)
    assert error.value.code == code


@pytest.mark.parametrize("prefix", ["", "999\nmade by a script\n", "\ufeff"])
def test_minimal_file(tmp_path, prefix):
    path = tmp_path / "file.dxf"
    path.write_text(prefix + MINIMAL, encoding="utf-8")
    drawing = parse_drawing(path)
    assert drawing.entities[0].end == (5000, 0)


@pytest.mark.parametrize("version", ["R12", "R2000", "R2004", "R2007", "R2010", "R2013", "R2018"])
def test_supported_versions(new_doc, parse, version):
    doc = new_doc(version=version)
    doc.modelspace().add_line((0, 0), (5000, 0))
    assert parse(doc).source.release == version


def test_binary_dxf(new_doc, tmp_path):
    doc = new_doc()
    doc.modelspace().add_line((0, 0), (5000, 0))
    path = tmp_path / "binary.dxf"
    doc.saveas(path, fmt="bin")
    assert parse_drawing(path).entities[0].end == (5000, 0)


def test_decimal_commas_are_read_as_decimals(tmp_path):
    """Cut off at the comma, the drawing would be wrong by up to a whole unit, without a word."""
    path = tmp_path / "comma.dxf"
    text = "0\nTEXT\n8\nNOTES\n10\n1,5\n20\n-2,25\n40\n0,2\n1\n3,5\n"
    content = MINIMAL.replace("5000.0", " 4,2857142857\t").replace("0\nENDSEC", text + "0\nENDSEC")
    path.write_text(content.replace("\n", "\r\n"), newline="")
    line, label = parse_drawing(path).entities
    assert line.end == (4.2857142857, 0)
    assert (label.position, label.height) == ((1.5, -2.25), 0.2)
    # In a text, a comma is a comma.
    assert label.text == "3,5"


def test_truncated_file_is_recovered_and_says_so(tmp_path):
    content = (SAMPLES / "apartment.dxf").read_bytes()
    path = tmp_path / "truncated.dxf"
    path.write_bytes(content[: int(len(content) * 0.8)])
    try:
        drawing = parse_drawing(path)
    except ProcessingError as error:
        assert error.code in {"invalid_dxf", "empty_drawing"}
    else:
        assert issue(drawing, "file_repaired") is not None
