import pytest

from app.parsers.units import detect_units
from app.schemas.ir import Extents


def detect(insunits, size, doors=(), measurement=None, linear_format=None):
    extents = Extents(min=(0, 0), max=(size, size * 0.7))
    return detect_units(insunits, measurement, extents, doors, linear_format)


def test_plausible_declared_unit_is_accepted():
    units = detect(4, 12000, [900, 900, 800])
    assert (units.value, units.source, units.to_mm) == ("mm", "header", 1.0)
    assert not units.needs_confirmation


def test_template_default_is_questioned_by_size():
    """Drawn in millimetres, but the file still says metres."""
    units = detect(6, 12000)
    assert (units.value, units.source, units.needs_confirmation) == ("mm", "inferred", True)
    assert "says metres" in units.reason
    assert "12.0 km" in units.reason
    assert "Millimetres is the best fit" in units.reason


def test_template_default_is_questioned_by_doors():
    """12,000 inches is 305 m, which could be a building; 900-inch doors could not."""
    units = detect(1, 12000, [900, 900])
    assert (units.value, units.needs_confirmation) == ("mm", True)
    assert "door swings about 22.9 m wide" in units.reason


def test_the_unit_system_of_a_wrong_template_is_not_trusted():
    """The file says millimetres and metric, but it is a house drawn in inches."""
    assert detect(4, 400, [36, 36, 30], measurement=1).value == "in"


def test_lengths_shown_in_feet_and_inches_mean_inches():
    """Without doors, 2,500 units could also be a plan in centimetres."""
    assert detect(2, 2500).value == "cm"
    assert detect(2, 2500, linear_format=4).value == "in"
    # Doors say more than how lengths are shown.
    assert detect(0, 25000, [900, 900], linear_format=4).value == "mm"


def test_a_doubtful_unit_stays_selected_when_no_other_fits():
    units = detect(6, 0.0)
    assert (units.value, units.source, units.needs_confirmation) == ("m", "header", True)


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
