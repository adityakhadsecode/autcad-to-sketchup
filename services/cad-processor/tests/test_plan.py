"""Joined wall footprints, rooms and consistency checks."""

import itertools
import math

import pytest
import shapely
from shapely import MultiPolygon, Point, Polygon, box, unary_union

from app.geometry.plan import resolve
from app.schemas import model as m

SOURCE = m.Source(method="user", confidence=1, entity_ids=[], evidence=[])


def wall(name, start, end, thickness: float | None = 200.0) -> m.Wall:
    return m.Wall(id=name, start=start, end=end, thickness=thickness, source=SOURCE)


def opening(name, wall_id, position, width, kind="door") -> m.Opening:
    return m.Opening(
        id=name, kind=kind, wall_id=wall_id, position=position, width=width, source=SOURCE
    )


def room(name, anchor) -> m.Room:
    return m.Room(id=f"r-{name}", name=name, anchor=anchor, source=SOURCE)


def model(walls, openings=(), columns=(), rooms=(), unit="mm") -> m.BuildingModel:
    return m.BuildingModel(
        unit=unit,
        heights=m.Heights(),
        walls=list(walls),
        openings=list(openings),
        columns=list(columns),
        stairs=[],
        rooms=list(rooms),
    )


def footprint(resolved: m.ResolvedWall) -> MultiPolygon:
    return MultiPolygon([Polygon(rings[0], rings[1:]) for rings in resolved.footprint])


def footprints(resolution: m.Resolution) -> dict[str, MultiPolygon]:
    return {item.wall_id: footprint(item) for item in resolution.walls}


def assert_no_overlap(shapes) -> None:
    for a, b in itertools.combinations(shapes, 2):
        assert a.intersection(b).area == pytest.approx(0, abs=1e-6)


def codes(resolution: m.Resolution) -> list[str]:
    return [issue.code for issue in resolution.issues]


def house(origin=(0.0, 0.0), angle=0.0) -> list[m.Wall]:
    """5 × 4 m between centre lines, split by a thinner wall."""
    cos, sin = math.cos(angle), math.sin(angle)

    def at(x, y):
        return (origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos)

    corners = [at(0, 0), at(5000, 0), at(5000, 4000), at(0, 4000)]
    outer = [wall(f"o{i}", corners[i], corners[(i + 1) % 4], 300) for i in range(4)]
    return [*outer, wall("inner", at(3000, 0), at(3000, 4000), 100)]


def test_corners_are_filled_once():
    resolution = resolve(model(house()))
    shapes = footprints(resolution)
    assert_no_overlap(shapes.values())
    expected = box(-150, -150, 5150, 4150) - box(150, 150, 2950, 3850) - box(3050, 150, 4850, 3850)
    assert shapely.union_all(list(shapes.values())).symmetric_difference(expected).area < 1e-3
    # The partition ends at the faces of the outer walls.
    assert shapes["inner"].bounds == pytest.approx((2950, 150, 3050, 3850))
    assert resolution.issues == []


def test_rooms_are_what_the_walls_enclose():
    walls = house()
    resolution = resolve(
        model(walls, rooms=[room("Bath", (4000, 2000)), room("Hall", (1000, 1000))])
    )
    large, small = resolution.rooms
    assert (large.room_id, small.room_id) == ("r-Hall", "r-Bath")
    assert large.area == pytest.approx(2800 * 3700)
    assert small.area == pytest.approx(1800 * 3700)
    assert Polygon(large.boundary[0]).contains(shapely.Point(large.label_point))
    assert len(large.boundary[0]) == 4  # no left-over points on straight edges


@pytest.mark.parametrize("angle", [0.0, 0.3, 1.1, 2.6])
@pytest.mark.parametrize("origin", [(0.0, 0.0), (412_345_678.9, 5_678_901_234.5)])
def test_position_and_rotation_do_not_matter(origin, angle):
    """Plans are often drawn at survey coordinates, millions of units from zero."""
    resolution = resolve(model(house(origin, angle)))
    assert sorted(space.area for space in resolution.rooms) == pytest.approx(
        [1800 * 3700, 2800 * 3700], rel=1e-6
    )
    exposure = {item.wall_id: item.exposure for item in resolution.walls}
    assert exposure == {f"o{i}": "external" for i in range(4)} | {"inner": "internal"}
    assert codes(resolution) == []


def test_units_only_change_the_tolerances():
    walls = [
        wall(
            item.id,
            tuple(value / 1000 for value in item.start),
            tuple(value / 1000 for value in item.end),
            item.thickness / 1000,
        )
        for item in house()
    ]
    resolution = resolve(model(walls, unit="m"))
    assert sorted(space.area for space in resolution.rooms) == pytest.approx([6.66, 10.36])
    assert codes(resolution) == []


def test_walls_of_different_thickness_at_an_angle():
    walls = [
        wall("a", (0, 0), (4000, 0), 300),
        wall("b", (4000, 0), (7000, 3000), 150),
        wall("c", (4000, 0), (4000, -3000), 200),
    ]
    shapes = footprints(resolve(model(walls)))
    assert_no_overlap(shapes.values())
    joined = shapely.union_all(list(shapes.values()))
    assert joined.geom_type == "Polygon"
    # No crack or notch at the joint: a small disc around it is solid.
    assert joined.contains(shapely.Point(4000, 0).buffer(60))


def test_sharp_corner_is_cut_off():
    walls = [wall("a", (0, 0), (4000, 0)), wall("b", (0, 0), (4000, 400))]
    shapes = footprints(resolve(model(walls)))
    joined = shapely.union_all(list(shapes.values()))
    assert joined.bounds[0] > -450
    assert joined.geom_type == "Polygon"


def test_crossing_walls_do_not_overlap():
    walls = [wall("a", (-3000, 0), (3000, 0), 300), wall("b", (0, -3000), (0, 3000), 100)]
    shapes = footprints(resolve(model(walls)))
    assert_no_overlap(shapes.values())
    assert shapes["a"].area == pytest.approx(6000 * 300)
    assert len(shapes["b"].geoms) == 2


def test_wall_in_line_with_a_thinner_one():
    walls = [wall("a", (0, 0), (3000, 0), 300), wall("b", (3000, 0), (6000, 0), 100)]
    shapes = footprints(resolve(model(walls)))
    assert_no_overlap(shapes.values())
    assert sum(shape.area for shape in shapes.values()) == pytest.approx(3000 * 400)


@pytest.mark.parametrize("thinner", [0.0, 7e-13, -7e-13, 4e-10])
@pytest.mark.parametrize("off", [0.0, 1e-13, -1e-13, 3e-10])
def test_rounding_does_not_cost_a_wall_its_corners(thinner, off):
    """Walls in line, read from a drawing: the second one is the same, but for the last digits."""
    walls = [
        wall("low", (0, 0), (3000, 0)),
        wall("on", (3000, off), (7000, -off), 200.0 + thinner),
        wall("right", (7000, -off), (7000, 4000)),
        wall("left", (0, 4000), (0, 0)),
    ]
    for order in itertools.permutations(walls):
        shapes = footprints(resolve(model(order)))
        assert_no_overlap(shapes.values())
        whole = unary_union(list(shapes.values()))
        assert whole.area == pytest.approx(200 * (7200 + 2 * 3900), abs=1.0)
        assert whole.contains(Point(-99, -99))
        assert whole.contains(Point(7099, -99))


@pytest.mark.parametrize("off", [0.0, 0.004, -0.004])
def test_a_joint_with_faces_a_hair_out_of_order_keeps_the_other_corner(off):
    """A thin wall runs on from a thick one, and has a corner at its other end."""
    for thick, thin in ((200.0, 90.0), (90.0, 200.0), (200.0, 199.99)):
        walls = [
            wall("first", (0, 0), (3000, off), thick),
            wall("second", (3000, off), (7000, 0), thin),
            wall("up", (7000, 0), (7000, 4000), 300),
        ]
        for order in itertools.permutations(walls):
            shapes = footprints(resolve(model(order)))
            assert_no_overlap(shapes.values())
            whole = unary_union(list(shapes.values()))
            assert whole.contains(Point(7149, 1 - thin / 2))
            truth = thick * 3000 + thin * 4000 + 300 * 4000
            assert whole.area == pytest.approx(truth, abs=100.0)


def test_hairline_cracks_do_not_open_a_room():
    walls = house()
    walls[1] = wall("o1", (5000, 1.2), (5000, 4000), 300)
    walls[0] = wall("o0", (0, 0), (4848.6, 0), 300)  # 1.4 short of the face of the next wall
    assert len(resolve(model(walls)).rooms) == 2


def test_columns_close_gaps_and_free_columns_are_cut_out():
    walls = house()
    walls[0] = wall("o0", (400, 0), (5000, 0), 300)
    walls[3] = wall("o3", (0, 4000), (0, 400), 300)
    corner = m.Column(
        id="c1",
        shape=m.PolygonShape(points=[(-200, -200), (400, -200), (400, 400), (-200, 400)]),
        source=SOURCE,
    )
    free = m.Column(id="c2", shape=m.CircleShape(center=(1500, 2000), radius=200), source=SOURCE)
    rooms = resolve(model(walls, columns=[corner, free])).rooms
    assert len(rooms) == 2
    assert len(rooms[0].boundary) == 2
    assert rooms[0].area == pytest.approx(2800 * 3700 - 250 * 250 - math.pi * 200**2, rel=1e-3)


def test_issues():
    walls = [
        *house(),
        wall("thin", (5000, 2000), (3400, 2000), None),
        wall("dup", (0, 0), (2000, 0)),
    ]
    resolution = resolve(
        model(
            walls,
            openings=[
                opening("d1", "o0", 1000, 900),
                opening("d2", "o0", 1500, 900),
                opening("d3", "o1", 3900, 900, "window"),
                opening("d4", "gone", 100, 900),
            ],
            rooms=[
                room("Hall", (1000, 1000)),
                room("Dining", (2000, 2000)),
                room("Yard", (9000, 0)),
            ],
        )
    )
    messages = {issue.code: issue.message for issue in resolution.issues}
    assert messages["thickness_missing"] == "1 wall drawn as a single line. Set its thickness."
    assert messages["openings_overlap"] == "A door and a door overlap in the same wall."
    assert "wall_end_loose" in messages and "0.35 m" in messages["wall_end_loose"]
    assert "walls_overlap" in messages
    assert codes(resolution).count("opening_outside_wall") == 2
    assert codes(resolution).count("room_not_enclosed") == 2
    assert next(item for item in resolution.walls if item.wall_id == "thin").footprint == []


def test_empty_model():
    assert resolve(model([])) == m.Resolution(walls=[], rooms=[], issues=[])
