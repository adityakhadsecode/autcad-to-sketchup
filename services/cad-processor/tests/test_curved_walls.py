"""Curved walls in the plan and in 3D."""

import itertools
import math
import random

import numpy as np
import pytest
import shapely
import trimesh
from shapely import LineString, Polygon

from app.geometry.axis import Axis
from app.geometry.building import build
from app.geometry.curves import arc_point, arc_sweep, bulge_to_arc
from app.geometry.plan import resolve
from app.schemas import model as m
from tests.test_building import covering, solids, with_heights, written
from tests.test_plan import assert_no_overlap, codes, footprint, footprints, model, opening, wall
from tests.test_roof import roofed
from tests.test_solid import winding


def curved(name, start, end, bulge, thickness: float | None = 200.0) -> m.Wall:
    return wall(name, start, end, thickness).model_copy(update={"bulge": bulge})


def quarter(degrees: float) -> float:
    """The bulge of an arc of this many degrees."""
    return math.tan(math.radians(degrees) / 4.0)


def fine(start, end, bulge, steps=720) -> list[tuple[float, float]]:
    """Points on the arc, worked out with the code that shows the drawing."""
    if not bulge:
        return [start, end]
    center, radius, first, last = bulge_to_arc(start, end, bulge)
    sweep = arc_sweep(first, last)
    points = [arc_point(center, radius, first + sweep * step / steps) for step in range(steps + 1)]
    return points if bulge > 0 else points[::-1]


# --- The line itself ---


@pytest.mark.parametrize("bulge", [1.0, -1.0, 0.4, -0.4, 0.05, -0.05])
@pytest.mark.parametrize("mm", [1.0, 0.001, 1 / 25.4])
def test_the_flat_pieces_lie_on_the_curve(bulge, mm):
    start, end = (1000.0 * mm, 2000.0 * mm), (5000.0 * mm, -1000.0 * mm)
    axis = Axis.curved(start, end, 100.0 * mm, bulge, mm)
    truth = LineString(fine(start, end, bulge))
    assert axis.length == pytest.approx(truth.length, rel=1e-5)
    pieces = LineString([axis.at(axis.length * step / 997) for step in range(998)])
    assert pieces.hausdorff_distance(truth) <= 2.0 * mm + 1e-2 * mm
    for place, across in ((0.0, 0.0), (0.3, 60.0), (0.77, -90.0), (1.0, 40.0)):
        found = axis.locate(axis.at(place * axis.length, across * mm))
        assert found == pytest.approx((place * axis.length, across * mm), abs=2.5 * mm)
    # To the left of the way, whichever way it turns.
    before, after = axis.at(0.5 * axis.length), axis.at(0.51 * axis.length)
    left = axis.at(0.5 * axis.length, 50.0 * mm)
    assert shapely.is_ccw(shapely.linearrings([before, after, left, before]))
    assert axis.at(0.0) == pytest.approx(start)
    assert axis.at(axis.length) == pytest.approx(end)


def test_a_bulge_that_nobody_can_see_is_a_straight_line():
    assert Axis.curved((0, 0), (4000, 0), 100, 1e-6, 1.0).arc is None


def test_the_direction_at_both_ends():
    axis = Axis.curved((1000, 0), (0, 1000), 100, quarter(90), 1.0)
    assert axis.outward(at_end=False) == pytest.approx((0, 1))
    assert axis.outward(at_end=True) == pytest.approx((1, 0))


def test_a_longer_curve_keeps_its_corners():
    axis = Axis.curved((3000, 0), (0, 3000), 100, quarter(90), 1.0)
    longer = axis.longer(80.0, 120.0)
    assert longer.length == pytest.approx(axis.length + 200.0)
    corners = {(round(x, 6), round(y, 6)) for x, y in longer.quad().exterior.coords}
    inner = {(round(x, 6), round(y, 6)) for x, y in axis.quad().exterior.coords}
    assert inner <= corners
    assert math.hypot(*longer.start) == pytest.approx(3000)
    assert math.hypot(*longer.end) == pytest.approx(3000)


# --- Walls that meet ---


def test_a_free_curved_wall_has_the_area_of_its_ring():
    result = resolve(model([curved("a", (4000, 0), (0, 4000), quarter(90))]))
    exact = math.pi / 4 * (4100**2 - 3900**2)
    assert footprint(result.walls[0]).area == pytest.approx(exact, rel=1e-3)


def test_a_room_with_a_round_end():
    """A straight wall goes over into a half circle, as in an apse."""
    walls = [
        wall("south", (0, 0), (6000, 0)),
        curved("apse", (6000, 0), (6000, 4000), 1.0),
        wall("north", (6000, 4000), (0, 4000)),
        wall("west", (0, 4000), (0, 0)),
    ]
    result = resolve(model(walls))
    assert result.issues == []
    assert [item.exposure for item in result.walls] == ["external"] * 4
    [space] = result.rooms
    assert space.area == pytest.approx(5900 * 3800 + math.pi * 1900**2 / 2, rel=1e-3)
    shapes = footprints(result)
    assert_no_overlap(shapes.values())
    assert shapely.union_all(list(shapes.values())).geom_type == "Polygon"
    exact = 2 * 6100 * 200 + 3800 * 200 + math.pi / 2 * (2100**2 - 1900**2)
    assert sum(shape.area for shape in shapes.values()) == pytest.approx(exact, rel=1e-3)


@pytest.mark.parametrize("bulge", [0.3, -0.3, 0.8])
@pytest.mark.parametrize("turned", [False, True])
def test_walls_end_on_a_curved_wall(bulge, turned):
    """Two rooms, with a partition that ends on the curve, whichever way that was drawn."""
    ends = ((6000, 0), (6000, 5000))
    arc = curved("arc", *(ends[::-1] if turned else ends), -bulge if turned else bulge, 300)
    axis = Axis.curved(*ends, 150, bulge, 1.0)
    # Where the partition crosses the curve.
    cut = LineString(fine(*ends, bulge)).intersection(LineString([(0, 2500), (12000, 2500)]))
    walls = [
        wall("south", (0, 0), (6000, 0), 300),
        arc,
        wall("north", (6000, 5000), (0, 5000), 300),
        wall("west", (0, 5000), (0, 0), 300),
        wall("inner", (0, 2500), (cut.x, cut.y), 100),
    ]
    result = resolve(model(walls))
    assert codes(result) == []
    shapes = footprints(result)
    assert_no_overlap(shapes.values())
    assert len(result.rooms) == 2
    assert result.rooms[0].area == pytest.approx(result.rooms[1].area, rel=1e-6)
    assert [item.exposure for item in result.walls] == ["external"] * 4 + ["internal"]
    # The partition stops at the inner face of the curve.
    reach = max(x for x, _ in shapes["inner"].envelope.exterior.coords)
    assert axis.locate((reach, 2500))[1] == pytest.approx(150, abs=5)


def test_a_curve_beside_a_straight_wall_that_goes_on_the_same_way():
    """At a small angle, the faces of straight walls would meet far away, or not at all."""
    for degrees in (0.0, 1.0, 5.0, 15.0):
        turn = math.radians(degrees)
        radius = 3000.0
        center = (-radius * math.sin(turn), radius * math.cos(turn))
        angle = turn - math.pi / 2 + math.radians(80)
        end = (center[0] + radius * math.cos(angle), center[1] + radius * math.sin(angle))
        walls = [
            wall("line", (0, 0), (5000, 0)),
            curved("arc", (0, 0), end, quarter(80)),
            wall("before", (-3000, 0), (0, 0)),
        ]
        shapes = footprints(resolve(model(walls)))
        assert_no_overlap(shapes.values())
        whole = shapely.union_all(list(shapes.values()))
        truth = shapely.union_all(
            [
                LineString([(-3000, 0), (5000, 0)]).buffer(100, cap_style="flat"),
                LineString(fine((0, 0), end, quarter(80))).buffer(100, cap_style="flat"),
            ]
        )
        # At the joint, a wall may fill the corner between both.
        assert whole.buffer(-3).difference(truth).area < 6000
        assert truth.buffer(-3).difference(whole).area < 1


def ring_of_walls(rng: random.Random, thickness: float) -> tuple[list[m.Wall], list, list]:
    """Straight and curved walls around one room, its corners, and the centre line."""
    count = rng.randint(3, 8)
    size = rng.uniform(4000, 15000)
    angles = [math.tau * (i + rng.uniform(-0.2, 0.2)) / count for i in range(count)]
    corners = [(size * math.cos(angle), size * math.sin(angle)) for angle in angles]
    walls, line = [], []
    for index, (start, end) in enumerate(itertools.pairwise([*corners, corners[0]])):
        bulge = rng.choice([0.0, rng.uniform(-0.25, 0.6)])
        line += fine(start, end, bulge)[:-1]
        if rng.random() < 0.5:
            start, end, bulge = end, start, -bulge
        walls.append(curved(f"w{index}", start, end, bulge, thickness))
    return walls, corners, line


def random_curved_building(rng: random.Random) -> m.BuildingModel:
    walls, _, _ = ring_of_walls(rng, rng.uniform(100, 400))
    openings = []
    for item in walls:
        length = Axis.curved(item.start, item.end, 100, item.bulge, 1.0).length
        if rng.random() < 0.7:
            place, width = length * rng.uniform(0.35, 0.65), rng.uniform(700, 1800)
            kind = rng.choice(["door", "window", "opening"])
            openings.append(opening(f"o-{item.id}", item.id, place, width, kind))
        elif rng.random() < 0.5:
            walls[walls.index(item)] = item.model_copy(
                update={"height": rng.choice([1200.0, 3300.0])}
            )
    roof = m.Roof(
        form=rng.choice(["flat", "shed", "gable", "hip"]),
        pitch=rng.uniform(10, 50),
        overhang=rng.choice([0.0, 400.0]),
        thickness=rng.choice([150.0, 250.0]),
        direction=rng.uniform(0, 359),
    )
    return with_heights(model(walls, openings), slab=200.0).model_copy(update={"roof": roof})


@pytest.mark.parametrize("seed", range(150))
def test_random_plans_with_curves(seed):
    """Rings of straight and curved walls, compared with offsets of finely divided curves."""
    rng = random.Random(seed)
    half = rng.uniform(50, 200)
    walls, corners, line = ring_of_walls(rng, 2 * half)
    ring = Polygon(line)
    if not ring.is_valid or ring.buffer(-half * 3).geom_type != "Polygon":
        pytest.skip("the walls of this plan cross each other")
    outer = ring.buffer(half, join_style="mitre", mitre_limit=4.0)
    inner = ring.buffer(-half, join_style="mitre", mitre_limit=20.0)
    result = resolve(model(walls))
    assert codes(result) == []
    shapes = footprints(result)
    assert_no_overlap(shapes.values())
    whole = shapely.union_all(list(shapes.values()))
    assert isinstance(whole, Polygon) and len(whole.interiors) == 1
    [space] = result.rooms
    assert space.area == pytest.approx(inner.area, rel=2e-3)
    # Everywhere within the two millimetres that a flat piece may be off.
    room = Polygon(space.boundary[0])
    assert room.symmetric_difference(inner).buffer(-1.2).area < 1.0
    truth = outer.difference(inner)
    away = whole.symmetric_difference(truth).buffer(-1.2)
    # Outer corners are cut off a little differently by Shapely.
    assert all(
        min(math.dist(corner, part.centroid.coords[0]) for corner in corners) < 6 * half
        for part in shapely.get_parts(away)
        if not part.is_empty
    )
    assert [item.exposure for item in result.walls] == ["external"] * len(walls)


# --- Checks ---


def test_a_curve_can_be_too_tight_for_its_wall():
    result = resolve(model([curved("a", (0, 0), (300, 0), 1.0, 400)]))
    [issue] = [issue for issue in result.issues if issue.code == "curve_too_tight"]
    assert issue.severity == "error"
    assert issue.location == pytest.approx((150, -150), abs=5)


def test_openings_are_placed_along_the_curve():
    arc = curved("a", (4000, 0), (0, 4000), quarter(90))
    length = math.pi / 2 * 4000
    fits = resolve(model([arc], [opening("o", "a", length - 500, 900)]))
    assert "opening_outside_wall" not in codes(fits)
    beyond = resolve(model([arc], [opening("o", "a", length - 400, 900)]))
    [issue] = [issue for issue in beyond.issues if issue.code == "opening_outside_wall"]
    angle = (length - 400) / 4000
    assert issue.location == pytest.approx(
        (4000 * math.cos(angle), 4000 * math.sin(angle)), abs=2.5
    )


def test_a_curved_wall_that_stops_too_early_is_pointed_out():
    walls = [
        wall("line", (0, 0), (8000, 0)),
        curved("arc", (4000, 4000), (4300, 300), quarter(40)),
    ]
    result = resolve(model(walls))
    assert "wall_end_loose" in codes(result)


def test_two_curved_walls_on_top_of_each_other():
    walls = [
        curved("a", (4000, 0), (0, 4000), quarter(90)),
        curved("b", (4050, 0), (0, 4050), quarter(90)),
        # Crosses the first ones, and is no copy of them.
        wall("c", (0, 0), (5000, 5000)),
    ]
    found = [issue for issue in resolve(model(walls)).issues if issue.code == "walls_overlap"]
    assert [issue.element_ids for issue in found] == [["a", "b"]]


def test_old_plans_have_straight_walls():
    old = wall("a", (0, 0), (1, 0)).model_dump(exclude={"bulge"})
    assert m.Wall.model_validate(old).bulge == 0.0


# --- In 3D ---


def apse(openings=()) -> m.BuildingModel:
    """A straight wall goes over into a half circle with a radius of two metres."""
    walls = [
        wall("south", (0, 0), (6000, 0)),
        curved("apse", (6000, 0), (6000, 4000), 1.0),
        wall("north", (6000, 4000), (0, 4000)),
        wall("west", (0, 4000), (0, 0)),
    ]
    return with_heights(model(walls, openings), slab=200.0)


def test_a_curved_wall_with_openings_is_one_closed_solid():
    half_way = math.pi * 1000
    building = build(
        apse(
            [
                opening("window", "apse", half_way, 1500, "window"),
                opening("door", "apse", half_way / 3, 900),
            ]
        )
    )
    built = solids(building)
    ring = math.pi / 2 * (2100**2 - 1900**2) * 3000
    # Openings are measured along the centre line and cut towards the centre.
    gone = 200 * (1500 * 1200 + 900 * 2100)
    assert built["apse"].volume == pytest.approx(ring - gone, rel=2e-3)
    # In the middle of the window, beside it, above and below.
    points = np.array(
        [[8000, 2000, z] for z in (800, 1000, 2000, 2200)]
        + [[6000 + 2000 * math.cos(a), 2000 + 2000 * math.sin(a), 1500] for a in (0.365, 0.385)]
    )
    assert covering(building, points).tolist() == [1, 0, 0, 1, 0, 1]
    floor = 6100 * 4200 + math.pi * 2100**2 / 2
    assert built["Floor 1"].volume == pytest.approx(floor * 200, rel=1e-3)


def test_a_high_curved_wall_keeps_its_corners_above_a_low_one():
    building_model = apse()
    building_model.walls[0] = building_model.walls[0].model_copy(update={"height": 1000.0})
    building_model.walls[2] = building_model.walls[2].model_copy(update={"height": 1000.0})
    building = build(building_model)
    solid = next(item.solid for item in building.elements if item.id == "apse")
    # Vertical faces only: nothing steps back or out where the lower walls end.
    assert {round(abs(face.normal[2]), 6) for face in solid.faces} == {0.0, 1.0}
    assert not any("too fine" in note for note in building.notes)


@pytest.mark.parametrize("form", ["flat", "shed", "gable", "hip"])
@pytest.mark.parametrize("overhang", [0.0, 500.0])
def test_a_roof_over_a_curved_wall(form, overhang):
    building_model = roofed(apse(), form, overhang=overhang, thickness=200.0, direction=90.0)
    resolution = resolve(building_model)
    assert resolution.issues == []
    [roof] = resolution.roofs
    edge, walls = Polygon(roof.outline[0]), shapely.union_all(list(footprints(resolution).values()))
    room_for = Polygon(walls.exterior).buffer(overhang, join_style="mitre")
    assert room_for.buffer(-1.5).difference(edge).area < 1
    if form in ("flat", "shed"):
        assert edge.symmetric_difference(room_for).buffer(-1.5).area < 1
    else:
        # Few slopes, whose eaves stay close to the wall.
        assert edge.difference(room_for.buffer(35.0)).area < 1
        assert 8 <= len(roof.sides) <= 20
        assert [side.wall_ids for side in roof.sides].count(["apse"]) >= 6
        assert not any(side.can_be_gable for side in roof.sides if side.wall_ids == ["apse"])
        assert any(side.gable for side in roof.sides) == (form == "gable")
    building = build(building_model)
    built = solids(building)
    assert "Roof 1" in built
    # There is no gap between the walls and the roof, and nothing lies in anything else.
    tallest = built["Roof 1"].bounds[1][2]
    spots = [
        walls.exterior.interpolate(share, normalized=True) for share in np.linspace(0.003, 0.99, 40)
    ]
    inner = Polygon(walls.exterior).buffer(-50)
    spots = [inner.exterior.interpolate(inner.exterior.project(spot)) for spot in spots]
    levels = np.arange(2905.0, tallest + 100, 45)
    points = np.array([[spot.x, spot.y, z] for spot in spots for z in levels])
    filled = covering(building, points).reshape(len(spots), -1)
    assert filled.max() == 1
    assert (np.diff(filled, axis=1) <= 0).all() and (filled[:, 0] == 1).all()


def test_no_gable_above_a_curved_wall():
    [issue] = resolve(roofed(apse(), "hip", {"apse": "gable"})).issues
    assert issue.code == "roof_gable" and "it is curved" in issue.message


@pytest.mark.parametrize("seed", range(60))
def test_random_curved_buildings_are_closed_and_overlap_nothing(seed):
    rng = random.Random(seed)
    building_model = random_curved_building(rng)
    building = build(building_model)
    assert not any("too fine" in note or "no roof" in note for note in building.notes)
    points = []
    for _ in range(200):
        item = rng.choice(building_model.walls)
        axis = Axis.curved(item.start, item.end, item.thickness / 2, item.bulge, 1.0)
        place = axis.at(rng.uniform(0, axis.length), rng.uniform(-300, 300))
        points.append((*place, rng.uniform(-300, 6000)))
    assert covering(building, np.array(points), strict=False).max() <= 1


@pytest.mark.parametrize("bulge", [1.0, -0.3])
def test_the_file_says_where_openings_in_curves_are(tmp_path, bulge):
    walls = [curved("a", (6000, 0), (6000, 4000), bulge)]
    building_model = model(walls, [opening("w", "a", 1800, 1600, "window")])
    building = build(with_heights(building_model))
    [node] = [node for node in written(building, tmp_path)["nodes"] if "extras" in node]
    [found] = node["extras"]["openings"]
    corners = np.array(found["corners"])
    # One half on each face, opposite each other.
    count = len(corners) // 2
    assert count > 3 and len(corners) == 2 * count
    apart = np.linalg.norm(corners[:count] - corners[count:][::-1], axis=1)
    assert apart == pytest.approx([0.2] * count, abs=2e-4)
    middle = (corners[:count] + corners[count:][::-1]) / 2
    assert np.linalg.norm(np.diff(middle, axis=0), axis=1).sum() == pytest.approx(1.6, abs=0.002)
    # In the file, the wall is empty exactly there.
    scene = trimesh.load(tmp_path / "model.glb", file_type="glb")
    [wall_mesh] = scene.geometry.values()
    inside = [[x, 1.5, z] for x, z in middle[1:-1]]
    assert np.round(winding(np.array(inside), wall_mesh)).max() == 0
