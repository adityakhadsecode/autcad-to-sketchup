"""Stairs: closed solids with the right steps, and what is still unknown about them."""

import math
import random

import numpy as np
import pytest
from shapely import Polygon

from app.geometry.building import build
from app.geometry.plan import resolve
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from tests.test_building import covering, with_heights
from tests.test_plan import SOURCE, codes, house, model, wall
from tests.test_solid import mesh, winding

RISE = 3200.0


def flight(start, end, width=1000.0, risers: int | None = 10) -> m.Flight:
    return m.Flight(start=start, end=end, width=width, risers=risers)


def stair(flights, landings=(), up: str | None = "forward", name="s", height=None) -> m.Stair:
    shapes = [Polygon(outline) for outline in landings]
    shapes += [Polygon(corners(item)) for item in flights]
    x0, y0, x1, y1 = np.array([shape.bounds for shape in shapes]).T
    box = [(x0.min(), y0.min()), (x1.max(), y0.min()), (x1.max(), y1.max()), (x0.min(), y1.max())]
    return m.Stair(
        id=name,
        outline=[(float(x), float(y)) for x, y in box],
        step_lines=None,
        flights=list(flights),
        landings=list(landings),
        up=up,
        height=height,
        source=SOURCE,
    )


def corners(item: m.Flight):
    (x0, y0), (x1, y1) = item.start, item.end
    length = math.dist(item.start, item.end)
    nx, ny = -(y1 - y0) / length * item.width / 2, (x1 - x0) / length * item.width / 2
    return [(x0 + nx, y0 + ny), (x0 - nx, y0 - ny), (x1 - nx, y1 - ny), (x1 + nx, y1 + ny)]


def straight(risers=16, tread=280.0, **options) -> m.Stair:
    return stair([flight((0, 0), (0, tread * (risers - 1)), risers=risers)], **options)


def u_shaped(**options) -> m.Stair:
    """Two flights of eight steps side by side, 100 mm apart, and a landing of 1.1 m behind them."""
    length = 7 * 280.0
    flights = [
        flight((500, 0), (500, length), risers=8),
        flight((1600, length), (1600, 0), risers=8),
    ]
    landing = [(0, length), (2100, length), (2100, length + 1100), (0, length + 1100)]
    return stair(flights, [landing], **options)


def l_shaped(**options) -> m.Stair:
    flights = [
        flight((500, 0), (500, 1400), risers=6),
        flight((1000, 1900), (3520, 1900), risers=10),
    ]
    return stair(flights, [[(0, 1400), (1000, 1400), (1000, 2400), (0, 2400)]], **options)


def built(stairs, slab: float | None = None, rise: float | None = RISE, walls=(), unit="mm"):
    base = model(walls or [wall("far", (9000, -5000), (9000, 5000))], unit=unit)
    base = with_heights(base, stair=rise, stair_slab=slab)
    return build(base.model_copy(update={"stairs": list(stairs)}))


def parts(building) -> dict[str, object]:
    found = {item.name: item for item in building.elements if item.kind == "stair"}
    for item in found.values():
        assert item.solid.problems() == []
        shape = mesh(item.solid)
        assert shape.is_watertight and shape.is_winding_consistent
        assert item.id == "s"
    return found


def test_a_straight_stair_down_to_the_floor():
    building = built([straight()])
    ((name, element),) = parts(building).items()
    assert (name, element.part_of) == ("Stair 1", None)
    # Fifteen steps, the sixteenth is the next floor.
    riser = RISE / 16
    assert element.solid.volume == pytest.approx(sum(range(1, 16)) * riser * 280 * 1000)
    assert element.solid.vertices[:, 2].max() == pytest.approx(RISE - riser)
    # Two sides, fifteen steps up, fifteen treads, back and underside.
    assert len(element.solid.faces) == 2 + 15 + 15 + 2


@pytest.mark.parametrize("up", ["forward", "backward"])
def test_steps_rise_in_the_right_direction(up):
    building = built([straight(up=up)], slab=150)
    riser = RISE / 16
    for step in range(1, 16):
        along = (step - 0.5) * 280.0
        y = along if up == "forward" else 15 * 280.0 - along
        points = np.array([[0.0, y, step * riser - 1], [0.0, y, step * riser + 1]])
        assert covering_stairs(building, points).tolist() == [1, 0]


def covering_stairs(building, points):
    local = points - [*building.origin, 0.0]
    solids = [mesh(item.solid) for item in building.elements if item.kind == "stair"]
    return np.sum([np.round(winding(local, item)) for item in solids], axis=0)


def test_the_underside_is_parallel_to_the_slope():
    building = built([straight()], slab=150)
    (element,) = parts(building).values()
    riser, tread = RISE / 16, 280.0
    slope = math.atan2(riser, tread)
    sloping = [face for face in element.solid.faces if -0.99 < face.normal[2] < -0.01]
    assert len(sloping) == 1
    assert sloping[0].normal == pytest.approx((0, math.sin(slope), -math.cos(slope)))
    # Its distance from the line through the inner corners of the steps.
    points = element.solid.vertices[sloping[0].loops[0]] + [*building.origin, 0]
    for _, y, z in points:
        assert (y * riser / tread - z) * math.cos(slope) == pytest.approx(150)
    assert element.solid.vertices[:, 2].min() == 0


@pytest.mark.parametrize("slab", [None, 120.0, 150.0, 250.0, 400.0])
@pytest.mark.parametrize("make", [u_shaped, l_shaped])
def test_stairs_with_a_landing(make, slab):
    shape = make()
    building = built([shape], slab=slab)
    found = parts(building)
    assert list(found) == ["Stair 1 flight 1", "Stair 1 landing 1", "Stair 1 flight 2"]
    assert {item.part_of for item in found.values()} == {"Stair 1"}
    first, second = (item.risers for item in shape.flights)
    riser = RISE / (first + second)
    landing = found["Stair 1 landing 1"].solid.vertices[:, 2]
    assert landing.max() == pytest.approx(first * riser)
    assert landing.min() == pytest.approx(max(first * riser - slab, 0) if slab else 0)
    assert found["Stair 1 flight 1"].solid.vertices[:, 2].max() == pytest.approx(
        (first - 1) * riser if not slab or slab >= riser else first * riser - slab
    )
    assert found["Stair 1 flight 2"].solid.vertices[:, 2].max() == pytest.approx(RISE - riser)
    # The pieces touch, but are never in the same place.
    rng = np.random.default_rng(1)
    points = rng.uniform([-100, -100, -100], [4000, 3200, RISE], (6000, 3))
    assert covering_stairs(building, points).max() == 1
    group = next(item for item in building.groups() if item.kind == "stair")
    assert group.count == 1


def test_a_step_can_be_higher_than_the_landing_is_thick():
    building = built([u_shaped()], slab=100, rise=3200)
    found = parts(building)
    # Riser 200, landing 100: without a face below the landing, one could look through.
    points = np.array([[500.0, 7 * 280.0 + 1.0, z] for z in (1450.0, 1550.0)])
    assert covering_stairs(building, points).tolist() == [1, 1]
    assert len(found) == 3


def test_backward_is_the_same_stair_from_the_other_end():
    forward = built([u_shaped()], slab=150)
    turned = u_shaped()
    turned = stair(
        [flight(item.end, item.start, risers=8) for item in reversed(turned.flights)],
        turned.landings,
        up="backward",
    )
    again = built([turned], slab=150)
    for name, element in parts(forward).items():
        other = parts(again)[name].solid
        assert np.sort(other.vertices, axis=0) == pytest.approx(
            np.sort(element.solid.vertices, axis=0)
        )


def test_step_lines_that_run_into_a_wall_a_little_end_at_it():
    shape = stair([flight((490, 0), (490, 2800), width=1020, risers=11)])
    left = wall("left", (-100, -1000), (-100, 5000), 200)
    building = built([shape], walls=[left], slab=150)
    points = np.array([[-10.0, 1000.0, 1100.0], [5.0, 1000.0, 1100.0]])
    assert covering(building, points).tolist() == [1, 1]
    assert "stair_in_wall" not in codes(resolve(with_stairs([left], [shape])))


def with_stairs(walls, stairs, **heights) -> m.BuildingModel:
    base = with_heights(model(walls), **heights)
    return base.model_copy(update={"stairs": list(stairs)})


def test_a_stair_through_a_wall_is_pointed_out():
    across = wall("across", (-1000, 1000), (1000, 1000), 200)
    issues = resolve(with_stairs([across], [straight()])).issues
    (issue,) = [issue for issue in issues if issue.code == "stair_in_wall"]
    assert (issue.severity, issue.element_ids) == ("warning", ["s"])


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"up": None}, "which way is up"),
        ({"flights": [flight((0, 0), (0, 2800), risers=None)]}, "the number of steps"),
        (
            {"up": None, "flights": [flight((0, 0), (0, 2800), risers=None)]},
            "which way is up and the number of steps",
        ),
        ({"flights": [], "up": None}, "the form"),
    ],
)
def test_nothing_is_assumed(change, message):
    shape = straight().model_copy(update=change)
    building_model = with_stairs(house(), [shape], stair=RISE)
    (issue,) = [i for i in resolve(building_model).issues if i.code == "stair_incomplete"]
    assert f"Set {message} of this stair." in issue.message
    building = build(building_model)
    assert all(item.kind != "stair" for item in building.elements)
    assert any("1 stair left out, because the direction" in note for note in building.notes)


def test_without_the_height_to_the_next_floor_there_is_no_stair():
    building = built([straight()], rise=None)
    assert parts(building) == {}
    assert any("height to the next floor" in note for note in building.notes)
    # Its own height wins over the one for all.
    building = built([straight(height=1600)], rise=RISE)
    (element,) = parts(building).values()
    assert element.solid.vertices[:, 2].max() == pytest.approx(1500)


@pytest.mark.parametrize(
    ("rise", "unit", "expected"),
    [(3200, "mm", None), (6400, "mm", "400 mm"), (800, "mm", "50 mm"), (22, "ft", "16.5 inches")],
)
def test_unusual_steps_are_pointed_out(rise, unit, expected):
    scale = MM_PER_UNIT[unit]
    shape = stair([flight((0, 0), (0, 4200 / scale), width=1000 / scale, risers=16)])
    base = model(
        [wall("a", (9000 / scale, 0), (9000 / scale, 3000 / scale), 200 / scale)], unit=unit
    )
    base = base.model_copy(update={"stairs": [shape], "heights": m.Heights(stair=rise)})
    found = [issue.message for issue in resolve(base).issues if issue.code == "stair_steps"]
    assert bool(found) == bool(expected)
    if expected:
        assert f"is {expected} high" in found[0]


@pytest.mark.parametrize("seed", range(40))
def test_random_stairs(seed):
    """Any place, direction, size and unit."""
    rng = random.Random(seed)
    unit = rng.choice(["mm", "cm", "m", "in", "ft"])
    scale = 1.0 / MM_PER_UNIT[unit]
    angle = rng.choice([0.0, 0.0, math.pi / 2, rng.uniform(0, 6)])
    away = (rng.choice([0.0, 4.5e8]), rng.choice([0.0, -6e6]))

    def at(point):
        x, y = point
        return (
            (x * math.cos(angle) - y * math.sin(angle) + away[0]) * scale,
            (x * math.sin(angle) + y * math.cos(angle) + away[1]) * scale,
        )

    width, tread = rng.uniform(600, 2500), rng.uniform(200, 400)
    first, second = rng.randint(2, 20), rng.randint(2, 20)
    length, back, gap = (first - 1) * tread, (second - 1) * tread, rng.choice([0.0, 80.0])
    deep = rng.uniform(300, 2500)
    flights = [
        flight(at((0, 0)), at((0, length)), width * scale, first),
        flight(at((width + gap, length)), at((width + gap, length - back)), width * scale, second),
    ]
    low, high = -width / 2, width * 1.5 + gap
    landing = [
        at(point)
        for point in ((low, length), (high, length), (high, length + deep), (low, length + deep))
    ]
    shape = stair(flights, [landing], up=rng.choice(["forward", "backward"]))
    slab = rng.choice([None, rng.uniform(60, 500) * scale])
    walls = [wall("w", at((-9000, 0)), at((-9000, 3000)), 200 * scale)]
    building = built([shape], slab, rng.uniform(1500, 6000) * scale, walls, unit)
    assert len(parts(building)) == 3
    points = np.random.default_rng(seed).uniform(
        [low, length - back, 0], [high, length + deep, 6000], (1500, 3)
    )
    spots = np.array([[*at((x, y)), z * scale] for x, y, z in points])
    assert covering_stairs(building, spots).max() <= 1
