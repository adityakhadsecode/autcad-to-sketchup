import pytest

from app.parsers.units import detect_units
from app.schemas.ir import Extents


def detect(insunits, size, doors=(), measurement=None):
    extents = Extents(min=(0, 0), max=(size, size * 0.7))
    return detect_units(insunits, measurement, extents, doors)


def test_plausible_declared_unit_is_accepted():
    units = detect(4, 12000, [900, 900, 800])
    assert (units.value, units.source, units.to_mm) == ("mm", "header", 1.0)
    assert not units.needs_confirmation


def test_template_default_is_questioned_by_size():
    """Drawn in millimetres, but the file still says metres."""
    units = detect(6, 12000)
    assert (units.value, units.needs_confirmation) == ("m", True)
    assert "12.0 km" in units.reason


def test_template_default_is_questioned_by_doors():
    """12,000 inches is 305 m, which could be a building; 900-inch doors could not."""
    units = detect(1, 12000, [900, 900])
    assert (units.value, units.needs_confirmation) == ("in", True)
    assert "door" in units.reason


def test_rounded_furniture_does_not_raise_doubt():
    assert not detect(4, 12000, [50, 50, 50, 50, 900]).needs_confirmation
    assert not detect(4, 12000, [50, 50, 50]).needs_confirmation


@pytest.mark.parametrize(
    ("size", "door", "expected"),
    [(12000, 900, "mm"), (1200, 90, "cm"), (12, 0.9, "m"), (480, 36, "in"), (40, 3, "ft")],
)
def test_missing_unit_is_inferred_from_doors_and_must_be_confirmed(size, door, expected):
    units = detect(0, size, [door, door, door])
    assert (units.value, units.source) == (expected, "inferred")
    assert units.needs_confirmation


def test_measurement_system_breaks_ties():
    assert detect(0, 40, measurement=1).value == "m"
    assert detect(0, 40, measurement=0).value == "ft"


def test_no_evidence_gives_no_unit():
    units = detect(0, 0.001)
    assert (units.value, units.source, units.to_mm) == (None, "unknown", None)
    assert units.needs_confirmation


def test_unsupported_unit_code_is_not_guessed_silently():
    units = detect(18, 12)  # astronomical units
    assert units.source == "inferred"
    assert units.needs_confirmation
