"""Curved walls found in drawings: hand-made cases, then a sample of the evaluation."""

import itertools
import math

import pytest
import shapely
from shapely import Polygon

from app.detection.detect import detect
from app.pipeline import parse_drawing
from app.schemas import model as m
from evaluation.curves import STYLES, run
from tests.conftest import SAMPLES
from tests.test_detection import box, line

#: A half circle with a radius of 2 m to the middle of the wall, on a room of 6 × 4 m.
INNER, OUTER = 1900.0, 2100.0


def found(drawing, unit="mm") -> m.DetectionResult:
    return detect(drawing, m.DetectionOptions(unit=unit))


def curved(result: m.DetectionResult) -> list[m.Wall]:
    return [wall for wall in result.model.walls if wall.bulge]


def arc(doc, radius, start, end, center=(6000.0, 2000.0), layer="A-WALL") -> None:
    doc.modelspace().add_arc(center, radius, start, end, dxfattribs={"layer": layer})


def straight_part(doc, layer="A-WALL") -> None:
    """The three straight walls, open to the right."""
    for start, end in (
        ((6000, -100), (-100, -100)),
        ((-100, -100), (-100, 4100)),
        ((-100, 4100), (6000, 4100)),
        ((6000, 100), (100, 100)),
        ((100, 100), (100, 3900)),
        ((100, 3900), (6000, 3900)),
    ):
        line(doc, start, end, layer)


def area_of_the_room() -> float:
    return 5900 * 3800 + math.pi * INNER**2 / 2


def test_a_room_with_a_round_end(new_doc, parse):
    doc = new_doc()
    straight_part(doc)
    arc(doc, INNER, -90, 90)
    arc(doc, OUTER, -90, 90)
    result = found(parse(doc))
    assert len(result.model.walls) == 4
    [wall] = curved(result)
    assert wall.thickness == pytest.approx(200.0)
    assert abs(wall.bulge) == pytest.approx(1.0)
    ends = sorted([wall.start, wall.end], key=lambda point: point[1])
    assert ends[0] == pytest.approx((6000, 0), abs=1e-6)
    assert ends[1] == pytest.approx((6000, 4000), abs=1e-6)
    assert result.resolution.issues == result.report.issues == []
    # The flat pieces lie at most 2 mm beside the arc.
    [room] = result.resolution.rooms
    assert room.area == pytest.approx(area_of_the_room(), rel=0.002)


@pytest.mark.parametrize("more", [0.0, 0.02, -0.02])
def test_half_a_circle_is_one_wall_at_any_place(new_doc, parse, more):
    """Also when rounding, or a drawing that is not exact, makes it a hair more."""
    doc = new_doc()
    places = [(index * 9000.0 + 17.3, index * 311.7, 2000.0 + index * 37.1) for index in range(30)]
    for index, (x, y, radius) in enumerate(places):
        first = index * 23.7
        for face in (radius - 100.0, radius + 100.0):
            arc(doc, face, first - more, first + 180.0 + more, (x, y))
    walls = curved(found(parse(doc)))
    assert len(walls) == len(places)
    assert [abs(wall.bulge) for wall in walls] == pytest.approx([1.0] * len(places), abs=1e-3)


def test_the_sample_pavilion():
    """Its walls are drawn as closed outlines with arcs in them, between the doors and windows."""
    result = found(parse_drawing(SAMPLES / "pavilion.dxf"))
    assert (result.resolution.issues, result.report.issues) == ([], [])
    walls = {wall.id: wall for wall in result.model.walls}
    assert len(walls) == 7
    corner = math.tan(math.pi / 8.0)
    assert [(*wall.start, *wall.end, wall.bulge, wall.thickness) for wall in curved(result)] == [
        pytest.approx((7000, 0, 7000, 6000, 1.0, 200), abs=1e-6),
        pytest.approx((1500, 6000, 0, 4500, corner, 200), abs=1e-6),
        pytest.approx((2200, 0, 0, 2200, corner, 100), abs=1e-6),
    ]
    places = [
        (item.kind, item.position, item.width)
        for item in result.model.openings
        if walls[item.wall_id].bulge
    ]
    window = ("window", 1500 * math.pi, 3000 * math.radians(50))
    door = ("door", 2200 * math.radians(35) + 400, 800)
    assert [kind for kind, *_ in places] == ["window", "door"]
    assert places[0][1:] == pytest.approx(window[1:], abs=0.1)
    assert places[1][1:] == pytest.approx(door[1:], abs=0.1)
    assert sorted(room.name for room in result.model.rooms) == ["BATH", "LOUNGE", "STUDIO"]
    assert len(result.resolution.rooms) == 3
    # Together, the walls and rooms fill the outline of the building, corners included.
    solid = [Polygon(ring[0]) for item in result.resolution.walls for ring in item.footprint]
    outside = shapely.union_all(solid).buffer(1.0).buffer(-1.0)
    [shell] = [Polygon(part.exterior) for part in shapely.get_parts(outside)]
    truth = 7100 * 6200 - 1600**2 * (1 - math.pi / 4) + math.pi * 3100**2 / 2
    assert shell.area == pytest.approx(truth, rel=0.002)


def test_a_door_and_a_window_in_a_curve(new_doc, parse):
    """Both are measured along the curve."""
    doc = new_doc()
    straight_part(doc)
    around = 2000.0 * math.pi / 180.0  # one degree on the centre line
    door, window = (-60.0, -60.0 + 900.0 / around), (20.0, 20.0 + 1200.0 / around)
    for radius in (INNER, OUTER):
        for start, end in ((-90.0, door[0]), (door[1], window[0]), (window[1], 90.0)):
            arc(doc, radius, start, end)
        arc(doc, radius, *window, layer="A-WINDOW")
    arc(doc, 2000.0, *window, layer="A-WINDOW")
    for angle in (*door, *window):
        x, y = math.cos(math.radians(angle)), math.sin(math.radians(angle))
        line(doc, (6000 + INNER * x, 2000 + INNER * y), (6000 + OUTER * x, 2000 + OUTER * y))
    result = found(parse(doc))
    [wall] = curved(result)
    openings = {item.kind: item for item in result.model.openings}
    assert len(openings) == len(result.model.openings) == 2
    assert {item.wall_id for item in openings.values()} == {wall.id}
    assert openings["window"].width == pytest.approx(1200.0)
    other = next(item for kind, item in openings.items() if kind != "window")
    assert other.width == pytest.approx(900.0)
    length = math.pi * 2000.0
    from_below = (30.0 * around + 450.0, 110.0 * around + 600.0)
    if wall.start[1] > wall.end[1]:
        from_below = tuple(length - position for position in from_below)
    assert other.position == pytest.approx(from_below[0], abs=0.01)
    assert openings["window"].position == pytest.approx(from_below[1], abs=0.01)
    assert len(result.resolution.rooms) == 1


def test_a_round_building(new_doc, parse):
    """A full circle has no ends, so it becomes three equal walls."""
    doc = new_doc()
    for radius in (4000, 4300):
        doc.modelspace().add_circle((0, 0), radius, dxfattribs={"layer": "A-WALL"})
    result = found(parse(doc))
    walls = result.model.walls
    assert [abs(wall.bulge) for wall in walls] == pytest.approx([math.tan(math.pi / 6)] * 3)
    assert [wall.thickness for wall in walls] == pytest.approx([300.0] * 3)
    assert {wall.start for wall in walls} == {wall.end for wall in walls}
    [room] = result.resolution.rooms
    assert room.area == pytest.approx(math.pi * 4000**2, rel=0.002)
    assert result.resolution.issues == result.report.issues == []


def test_a_curve_drawn_as_short_lines(new_doc, parse):
    """Some programs cannot write arcs. The result is still one wall and not twenty."""
    doc = new_doc()
    straight_part(doc)
    for radius in (INNER, OUTER):
        points = [
            (
                6000 + radius * math.cos(math.radians(angle)),
                2000 + radius * math.sin(math.radians(angle)),
            )
            for angle in range(-90, 91, 9)
        ]
        for start, end in itertools.pairwise(points):
            line(doc, start, end)
    result = found(parse(doc))
    [wall] = curved(result)
    assert len(result.model.walls) == 4
    assert abs(wall.bulge) == pytest.approx(1.0, abs=0.001)
    assert len(result.resolution.rooms) == 1


def test_a_bay_with_corners_stays_straight(new_doc, parse):
    """Three sides of an octagon are three walls, not a curve."""
    doc = new_doc()
    straight_part(doc)
    for radius in (INNER, OUTER):
        side = radius * math.tan(math.radians(22.5))
        points = [
            (6000, 2000 - radius),
            (6000 + side, 2000 - radius),
            (6000 + radius, 2000 - side),
            (6000 + radius, 2000 + side),
            (6000 + side, 2000 + radius),
            (6000, 2000 + radius),
        ]
        for start, end in itertools.pairwise(points):
            line(doc, start, end)
    result = found(parse(doc))
    assert curved(result) == []
    assert len(result.resolution.rooms) == 1


def test_door_swings_are_no_curved_walls(new_doc, parse):
    """Two leaves beside each other look like two arcs at wall distance."""
    doc = new_doc()
    box(doc, 0, 0, 8000, 5000, "0")
    box(doc, -200, -200, 8200, 5200, "0")
    for radius in (800, 950):
        doc.modelspace().add_arc((3000, 0), radius, 0, 90, dxfattribs={"layer": "0"})
        line(doc, (3000, 0), (3000, radius), "0")
    assert curved(found(parse(doc))) == []


def test_a_curve_that_is_no_wall_is_reported(new_doc, parse):
    """Two arcs so short that they are only marks: say so instead of leaving them out silently."""
    doc = new_doc()
    straight_part(doc)
    line(doc, (6000, -100), (6000, 4100))
    line(doc, (5800, 100), (5800, 3900))
    for radius in (300, 420):
        arc(doc, radius, 0, 25, center=(2500.0, 2000.0))
    result = found(parse(doc))
    assert curved(result) == []
    assert [item.code for item in result.report.issues] == ["curved_wall"]
    x, y = result.report.issues[0].location
    assert math.hypot(x - 2500, y - 2000) == pytest.approx(360.0)


@pytest.mark.parametrize("name", STYLES)
def test_random_plans(name):
    """A small part of `python -m evaluation.curves`, with limits below what it measures."""
    least = 0.9 if name in ("only filled", "short lines") else 0.999
    results = [run(name, seed)[2] for seed in range(1, 11)]
    for part in ("straight", "curved", "openings", "rooms"):
        tallies = [getattr(result, part) for result in results]
        right = sum(tally.found for tally in tallies)
        assert right >= least * sum(tally.expected for tally in tallies), part
        right = sum(tally.right for tally in tallies)
        assert right >= least * sum(tally.detected for tally in tallies), part
