"""Slopes over outlines of any shape, compared with other definitions of the same surface."""

import itertools
import math
import random
from collections import Counter

import numpy as np
import pytest
import shapely
from shapely import Polygon, affinity, box

from app.geometry.slopes import Side, SlopeError, Slopes, find_slopes

NEAR = 1e-3


def ring(points, gables=()) -> list[Side]:
    points = [(float(x), float(y)) for x, y in points]
    ends = zip(points, [*points[1:], points[0]], strict=True)
    return [Side(start, end, index in gables) for index, (start, end) in enumerate(ends)]


def rings(outline: Polygon) -> list[list[Side]]:
    outline = shapely.orient_polygons(outline, exterior_cw=False)
    return [ring(item.coords[:-1]) for item in (outline.exterior, *outline.interiors)]


def ridges(slopes: Slopes) -> set[tuple[float, float, float]]:
    """All points above the outline."""
    used = {node for face in slopes.faces for loop in face.loops for node in loop}
    return {
        (round(slopes.points[i][0], 6), round(slopes.points[i][1], 6), round(slopes.depths[i], 6))
        for i in used
        if slopes.depths[i] > 0
    }


def assert_sound(
    slopes: Slopes, outline: Polygon, near: float = NEAR
) -> list[tuple[Polygon, np.ndarray, np.ndarray]]:
    """Closed, flat, and over all of the outline once. Gives the slopes and their planes."""
    points, depths = np.array(slopes.points), np.array(slopes.depths)
    edges = Counter()
    planes = []
    for face in slopes.faces:
        start, end = np.array(face.side.start), np.array(face.side.end)
        ahead = (end - start) / np.linalg.norm(end - start)
        inwards = np.array([-ahead[1], ahead[0]])
        for loop in face.loops:
            edges.update(zip(loop, [*loop[1:], loop[0]], strict=True))
            away = (points[loop] - start) @ inwards
            assert away == pytest.approx(0 if face.side.gable else depths[loop], abs=5 * near)
        if not face.side.gable:
            shape = Polygon(points[face.loops[0]], [points[hole] for hole in face.loops[1:]])
            assert shape.is_valid
            planes.append((shape, start, inwards))
    for (a, b), count in edges.items():
        assert count == 1
        assert edges[b, a] == 1 or depths[a] == depths[b] == 0
    assert sum(shape.area for shape, _, _ in planes) == pytest.approx(outline.area, rel=1e-6)
    return planes


def heights(planes, xy: np.ndarray) -> np.ndarray:
    result = np.full(len(xy), np.nan)
    for shape, start, inwards in planes:
        below = shapely.intersects_xy(shape, xy)
        result[below] = (xy[below] - start) @ inwards
    return result


BLOCK = [(0, 0), (10, 0), (10, 6), (0, 6)]


@pytest.mark.parametrize(
    ("gables", "expected"),
    [
        ((), {(3, 3, 3), (7, 3, 3)}),
        ((1, 3), {(0, 3, 3), (10, 3, 3)}),
        ((1,), {(3, 3, 3), (10, 3, 3)}),
        ((0, 2), {(5, 0, 5), (5, 6, 5)}),
        # One slope: all others go up to the height that it has there.
        ((1, 2, 3), {(0, 6, 6), (10, 6, 6)}),
    ],
)
def test_ridge_of_a_block(gables, expected):
    slopes = find_slopes([ring(BLOCK, gables)], NEAR)
    assert_sound(slopes, Polygon(BLOCK))
    assert ridges(slopes) == expected
    assert sorted(face.side.gable for face in slopes.faces) == sorted(i in gables for i in range(4))


def test_square_ends_in_one_point():
    outline = box(0, 0, 6, 6)
    slopes = find_slopes(rings(outline), NEAR)
    assert_sound(slopes, outline)
    assert ridges(slopes) == {(3, 3, 3)}


def test_wings_meet_in_a_valley():
    corners = [(0, 0), (10, 0), (10, 4), (4, 4), (4, 8), (0, 8)]
    slopes = find_slopes([ring(corners)], NEAR)
    assert_sound(slopes, Polygon(corners))
    assert ridges(slopes) == {(2, 2, 2), (8, 2, 2), (2, 6, 2)}
    # A narrower wing has a lower ridge, which ends in the slope of the other.
    corners = [(0, 0), (10, 0), (10, 2), (4, 2), (4, 8), (0, 8)]
    slopes = find_slopes([ring(corners, (1, 4))], NEAR)
    assert_sound(slopes, Polygon(corners))
    assert ridges(slopes) == {(10, 1, 1), (3, 1, 1), (2, 2, 2), (2, 8, 2)}


def test_sides_in_one_line_have_one_slope():
    """Both ends of a U begin at the same line, and so does what is between them."""
    corners = [(0, 0), (12, 0), (12, 10), (8, 10), (8, 4), (4, 4), (4, 10), (0, 10)]
    slopes = find_slopes([ring(corners)], NEAR)
    assert_sound(slopes, Polygon(corners))
    assert len({face.side for face in slopes.faces}) == 7
    assert len(slopes.faces) == 8


def test_courtyard():
    outline = box(0, 0, 12, 12) - box(4, 4, 8, 8)
    slopes = find_slopes(rings(outline), NEAR)
    assert_sound(slopes, outline)
    assert ridges(slopes) == {(2, 2, 2), (10, 2, 2), (10, 10, 2), (2, 10, 2)}


@pytest.mark.parametrize("gables", [(0, 1, 2, 3)])
def test_without_a_slope_there_is_no_roof(gables):
    with pytest.raises(SlopeError):
        find_slopes([ring(BLOCK, gables)], NEAR)


def test_gable_at_an_inner_corner_is_refused():
    corners = [(0, 0), (10, 0), (10, 4), (4, 4), (4, 8), (0, 8)]
    with pytest.raises(SlopeError):
        find_slopes([ring(corners, (2,))], NEAR)


# --- Random outlines ---


def blocks(rng: random.Random) -> Polygon:
    """Overlapping blocks at right angles, sometimes with a courtyard. Many sides are in line."""
    while True:
        step = rng.choice([500, 250, 1])

        def pick(low, high, step=step):
            return round(rng.uniform(low, high) / step) * step

        shapes = []
        for _ in range(rng.randint(1, 5)):
            x, y = pick(0, 12000), pick(0, 12000)
            shapes.append(box(x, y, x + pick(2000, 9000), y + pick(2000, 9000)))
        outline = shapely.union_all(shapes)
        if rng.random() < 0.3:
            x, y = pick(0, 12000), pick(0, 12000)
            outline -= box(x, y, x + pick(1000, 3000), y + pick(1000, 3000))
        outline = max(shapely.get_parts(outline), key=lambda part: part.area).simplify(0)
        if outline.buffer(-1).geom_type == "Polygon":
            return outline


def star(rng: random.Random) -> Polygon:
    """Any number of corners at any angle."""
    while True:
        count = rng.randint(3, 12)
        points = []
        for index in range(count):
            angle = math.tau * (index + rng.uniform(-0.3, 0.3)) / count
            far = rng.uniform(2500, 9000)
            points.append((far * math.cos(angle), far * math.sin(angle)))
        outline = Polygon(points)
        if outline.is_valid and outline.buffer(-5).geom_type == "Polygon":
            return outline


def places(outline: Polygon, seed: int, count: int = 200) -> np.ndarray:
    x0, y0, x1, y1 = outline.bounds
    xy = np.random.default_rng(seed).uniform((x0, y0), (x1, y1), (count, 2))
    return xy[shapely.contains_xy(outline, xy)]


@pytest.mark.parametrize("group", range(8))
@pytest.mark.parametrize("angle", [0.0, 33.0])
def test_height_is_the_largest_square(group, angle):
    """At right angles, a slope is as high as the largest square around a place is wide."""
    for seed in range(group * 15, group * 15 + 15):
        outline = blocks(random.Random(seed))
        turned = affinity.rotate(outline, angle, origin=(0, 0))
        planes = assert_sound(find_slopes(rings(turned), NEAR), turned)
        xy = places(outline, seed)
        largest = np.full(len(xy), np.inf)
        for item in (outline.exterior, *outline.interiors):
            for a, b in itertools.pairwise(shapely.get_coordinates(item)):
                low, high = np.minimum(a, b), np.maximum(a, b)
                away = np.maximum(np.maximum(low - xy, xy - high), 0).max(axis=1)
                largest = np.minimum(largest, away)
        turn = math.radians(angle)
        matrix = np.array([[math.cos(turn), math.sin(turn)], [-math.sin(turn), math.cos(turn)]])
        assert heights(planes, xy @ matrix) == pytest.approx(largest, abs=1e-2)


@pytest.mark.parametrize("group", range(8))
def test_height_is_when_the_shrinking_outline_arrives(group):
    for seed in range(group * 5, group * 5 + 5):
        outline = shapely.orient_polygons(star(random.Random(seed)))
        slopes = find_slopes(rings(outline), NEAR)
        planes = assert_sound(slopes, outline)
        xy = places(outline, seed)
        found = heights(planes, xy)
        step = max(slopes.depths) / 200
        shrunk = outline
        for count in range(1, 201):
            shrunk = shrunk.buffer(-step, join_style="mitre", mitre_limit=1e6)
            inside = shapely.contains_xy(shrunk, xy)
            assert (found[inside] > (count - 3) * step).all()
            assert (found[~inside] < (count + 3) * step).all()


@pytest.mark.parametrize("group", range(6))
def test_inaccurate_drawings_are_closed_as_well(group):
    """Corners that are off by up to half a millimetre, so that nothing happens at the same time."""
    for seed in range(group * 20, group * 20 + 20):
        rng = random.Random(seed)
        outline = blocks(rng)

        def off(item, rng=rng):
            return [
                (x + rng.uniform(-0.5, 0.5), y + rng.uniform(-0.5, 0.5))
                for x, y in item.coords[:-1]
            ]

        outline = Polygon(off(outline.exterior), [off(item) for item in outline.interiors])
        assert_sound(find_slopes(rings(outline), NEAR), outline)


def test_corner_that_passes_just_beside_another():
    """Two corners are a little further apart than what counts as one place, at one time."""
    corners = [
        (-5323.215, 3957.385),
        (-7674.962, 481.532),
        (-5139.109, -4252.4),
        (-5139.109, -5442.244),
        (-4249.289, -5442.244),
        (-718.698, -9103.967),
        (4832.128, -4869.672),
        (7592.73, -203.126),
        (5195.533, 6580.636),
        (4429.036, 6580.636),
        (-673.312, 8949.818),
        (-4434.294, 5041.372),
        (-5323.215, 5041.372),
    ]
    for near in np.geomspace(1e-4, 1, 60):
        assert_sound(find_slopes([ring(corners)], near), Polygon(corners), near)


def test_outline_that_touches_itself_in_a_corner():
    outline = shapely.union_all([box(0, 0, 4, 4), box(4, 4, 10, 10), box(0, 4, 1, 10)])
    outline = shapely.union_all([outline, box(0, 9, 10, 10)])
    slopes = find_slopes(rings(outline), NEAR)
    assert_sound(slopes, outline)
