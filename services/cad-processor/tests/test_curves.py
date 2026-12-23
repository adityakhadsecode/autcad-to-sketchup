import math

import pytest
from ezdxf.math import bulge_to_arc as reference_bulge_to_arc

from app.geometry import curves


@pytest.mark.parametrize("bulge", [1.0, -1.0, 0.41421356, -0.41421356, 0.05, -3.0, 7.5])
@pytest.mark.parametrize(("start", "end"), [((0, 0), (10, 0)), ((3, -2), (-7, 11))])
def test_bulge_to_arc_agrees_with_ezdxf(start, end, bulge):
    center, radius, first, last = curves.bulge_to_arc(start, end, bulge)
    expected_center, expected_first, expected_last, expected_radius = reference_bulge_to_arc(
        start, end, bulge
    )
    assert center == pytest.approx(tuple(expected_center)[:2])
    assert radius == pytest.approx(expected_radius)
    assert math.cos(math.radians(first)) == pytest.approx(math.cos(expected_first), abs=1e-9)
    assert math.sin(math.radians(last)) == pytest.approx(math.sin(expected_last), abs=1e-9)


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (0, 90, ((0, 0), (10, 10))),
        (45, 135, ((-7.0710678, 7.0710678), (7.0710678, 10))),
        (350, 10, ((9.8480775, -1.7364818), (10, 1.7364818))),
        (90, 0, ((-10, -10), (10, 10))),
        (0, 360, ((-10, -10), (10, 10))),
    ],
)
def test_arc_extents_are_tight(start, end, expected):
    result = curves.arc_extents((0, 0), 10, start, end)
    assert result.min == pytest.approx(expected[0], abs=1e-6)
    assert result.max == pytest.approx(expected[1], abs=1e-6)


def test_ellipse_extents_match_dense_sampling():
    center, major, ratio, start, end = (3, 4), (5, 2), 0.4, 0.3, 4.0
    samples = [
        curves.ellipse_point(center, major, ratio, start + (end - start) * i / 20000)
        for i in range(20001)
    ]
    expected = curves.bounds(samples)
    result = curves.ellipse_extents(center, major, ratio, start, end)
    assert result.min == pytest.approx(expected.min, abs=1e-6)
    assert result.max == pytest.approx(expected.max, abs=1e-6)


def test_flatten_polyline_stays_on_the_arc_and_keeps_direction():
    # A full circle as two half-circle bulges.
    points = curves.flatten_polyline([(10, 0), (-10, 0)], [1.0, 1.0], closed=True)
    assert all(math.hypot(*point) == pytest.approx(10) for point in points)
    area = sum(
        x1 * y2 - x2 * y1
        for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1], strict=True)
    )
    assert area / 2 == pytest.approx(math.pi * 100, rel=0.01)  # positive: counter-clockwise


def test_polyline_extents_include_the_bulge():
    result = curves.polyline_extents([(0, 0), (10, 0)], [-1.0, 0.0], closed=False)
    assert (*result.min, *result.max) == pytest.approx((0, 0, 10, 5))
