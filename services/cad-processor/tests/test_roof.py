"""Roofs: what the plan needs, where their edges and slopes are, and the solids below and above."""

import math
import random

import numpy as np
import pytest
import shapely
from shapely import Polygon, box

from app.exporters.scene import offset
from app.geometry.building import Building, build
from app.geometry.plan import resolve
from app.schemas import model as m
from tests.test_building import column, covering, solids, with_heights
from tests.test_exporters import in_unit
from tests.test_plan import codes, house, model, opening, wall

TAN = math.tan(math.radians(30))
COS = math.cos(math.radians(30))


def roofed(building_model: m.BuildingModel, form="gable", sides=(), **values) -> m.BuildingModel:
    """With a pitch of 30° and nothing else, unless given. `sides` is what single walls do."""
    roof = m.Roof(form=form, **({"pitch": 30.0} | values))
    walls = [
        item.model_copy(update={"roof_side": dict(sides).get(item.id)})
        for item in building_model.walls
    ]
    return with_heights(building_model.model_copy(update={"roof": roof, "walls": walls}))


def around(points, thickness=300.0) -> list[m.Wall]:
    ends = zip(points, [*points[1:], points[0]], strict=True)
    return [wall(f"o{index}", a, b, thickness) for index, (a, b) in enumerate(ends)]


L_SHAPE = [(0, 0), (9000, 0), (9000, 4000), (4000, 4000), (4000, 9000), (0, 9000)]


def top(building: Building, name: str) -> float:
    return solids(building)[name].bounds[1][2]


def roof_shape(resolution: m.Resolution) -> list[Polygon]:
    return [Polygon(item.outline[0], item.outline[1:]) for item in resolution.roofs]


# --- What has to be known ---


def test_plan_without_a_roof_has_none():
    resolution = resolve(model(house()))
    assert resolution.roofs == [] and resolution.issues == []


@pytest.mark.parametrize(
    ("values", "missing"),
    [
        ({"form": "gable", "pitch": None}, "the pitch"),
        ({"form": "hip", "pitch": None, "thickness": 200}, "the pitch"),
        ({"form": "shed"}, "the low side"),
        ({"form": "shed", "pitch": None}, "the pitch and the low side"),
        ({"form": "flat"}, "the thickness"),
    ],
)
def test_nothing_is_assumed(values, missing):
    plan = roofed(model(house()), **values)
    (issue,) = resolve(plan).issues
    assert (issue.code, issue.severity) == ("roof_incomplete", "warning")
    assert missing in issue.message
    building = build(plan)
    assert not any(element.kind == "roof" for element in building.elements)
    assert any(f"There is no roof, because {missing}" in note for note in building.notes)
    assert solids(building)["o1"].bounds[1][2] == 3000


def test_ridge_is_shown_before_the_pitch_is_known():
    (roof,) = resolve(roofed(model(house()), pitch=None)).roofs
    assert [line.kind for line in roof.lines] == ["ridge"]


def test_roof_needs_a_room():
    plan = roofed(model([wall("a", (0, 0), (5000, 0)), wall("b", (5000, 0), (5000, 4000))]))
    assert "roof_form" in codes(resolve(plan))
    assert not any(element.kind == "roof" for element in build(plan).elements)


# --- Seen from above ---


def test_edge_is_the_outer_face_and_the_overhang():
    resolution = resolve(roofed(model(house()), overhang=500))
    (shape,) = roof_shape(resolution)
    assert shape.symmetric_difference(box(-650, -650, 5650, 4650)).area < 1
    (roof,) = resolution.roofs
    assert {tuple(side.wall_ids): side.gable for side in roof.sides} == {
        ("o0",): False,
        ("o1",): True,
        ("o2",): False,
        ("o3",): True,
    }
    assert all(side.can_be_gable for side in roof.sides)
    (ridge,) = roof.lines
    assert sorted([ridge.start, ridge.end]) == [
        pytest.approx((-650, 2000)),
        pytest.approx((5650, 2000)),
    ]


def test_hip_roof_has_four_hips():
    (roof,) = resolve(roofed(model(house()), "hip")).roofs
    assert sorted(line.kind for line in roof.lines) == ["hip"] * 4 + ["ridge"]
    assert not any(side.gable for side in roof.sides)


def test_wings_end_in_gables_and_meet_in_a_valley():
    resolution = resolve(roofed(model(around(L_SHAPE))))
    (roof,) = resolution.roofs
    assert {side.wall_ids[0] for side in roof.sides if side.gable} == {"o1", "o4"}
    # At the inner corner, the building goes on.
    assert {side.wall_ids[0] for side in roof.sides if not side.can_be_gable} == {"o2", "o3"}
    assert sorted(line.kind for line in roof.lines) == ["hip", "ridge", "ridge", "valley"]
    assert resolution.issues == []


def test_walls_can_turn_the_ridge():
    sides = {"o0": "gable", "o1": "slope", "o2": "gable", "o3": "slope"}
    (roof,) = resolve(roofed(model(house()), sides=sides.items())).roofs
    (ridge,) = roof.lines
    assert ridge.start[0] == ridge.end[0] == pytest.approx(2500)


def test_one_wall_of_a_gable_roof_can_slope():
    (roof,) = resolve(roofed(model(house()), sides=[("o1", "slope")])).roofs
    assert {side.wall_ids[0] for side in roof.sides if side.gable} == {"o3"}
    assert sorted(line.kind for line in roof.lines) == ["hip", "hip", "ridge"]


def test_square_gets_two_gables_on_opposite_sides():
    corners = [(0, 0), (6000, 0), (6000, 6000), (0, 6000)]
    (roof,) = resolve(roofed(model(around(corners)))).roofs
    gables = [side.wall_ids[0] for side in roof.sides if side.gable]
    assert gables in (["o0", "o2"], ["o1", "o3"])


def test_impossible_gable_is_pointed_out():
    resolution = resolve(roofed(model(around(L_SHAPE)), sides=[("o2", "gable")]))
    (issue,) = resolution.issues
    assert (issue.code, issue.element_ids) == ("roof_gable", ["o2"])
    assert not next(side for side in resolution.roofs[0].sides if "o2" in side.wall_ids).gable
    assert any(element.kind == "roof" for element in build(roofed(model(house()))).elements)


def test_only_gables_are_no_roof():
    plan = roofed(model(house()), sides=[(f"o{i}", "gable") for i in range(4)])
    resolution = resolve(plan)
    assert codes(resolution) == ["roof_form"] and resolution.roofs == []
    building = build(plan)
    assert any("could not be closed" in note for note in building.notes)
    assert top(building, "o1") == 3000


def test_small_steps_and_columns_do_not_show_in_the_roof():
    # The front steps back by 200 mm, and a column stands out of the corner.
    walls = around([(0, 0), (4000, 0), (4000, 200), (9000, 200), (9000, 5000), (0, 5000)])
    plan = roofed(model(walls, columns=[column("post", 9000, 5000, 500)]))
    resolution = resolve(plan)
    (shape,) = roof_shape(resolution)
    assert shape.symmetric_difference(box(-150, -150, 9150, 5150)).area < 1
    front = next(side for side in resolution.roofs[0].sides if "o0" in side.wall_ids)
    assert set(front.wall_ids) == {"o0", "o2"}


def test_garden_walls_carry_no_roof():
    plan = roofed(model([*house(), wall("garden", (5000, 1000), (9000, 1000), 200)]), overhang=300)
    (shape,) = roof_shape(resolve(plan))
    assert shape.bounds == pytest.approx((-450, -450, 5450, 4450))
    building = build(plan.model_copy(update={"roof": m.Roof(form="hip", pitch=30, thickness=200)}))
    assert top(building, "garden") == 3000
    assert covering(building, np.array([[7000, 1000, 1500.0], [7000, 1000, 3100.0]])).tolist() == [
        1,
        0,
    ]


def test_two_buildings_have_two_roofs_until_the_eaves_meet():
    second = [
        item.model_copy(
            update={
                "id": f"b{item.id}",
                "start": (item.start[0] + 6500, item.start[1]),
                "end": (item.end[0] + 6500, item.end[1]),
            }
        )
        for item in house()
    ]
    plan = model([*house(), *second])
    assert len(resolve(roofed(plan, "hip", overhang=500)).roofs) == 2
    (one,) = resolve(roofed(plan, "hip", overhang=700)).roofs
    assert sorted(set(one.sides[0].wall_ids)) in (["bo0", "o0"], ["bo1"], ["bo2", "o2"], ["o3"])


# --- Solids ---


def test_gable_roof_lies_on_walls_that_go_up_to_it():
    building = build(roofed(model(house()), overhang=500, thickness=200))
    built = solids(building)
    roof = built["Roof 1"]
    assert roof.volume == pytest.approx(6300 * 5300 * 200 / COS, rel=1e-6)
    assert roof.bounds[0] == pytest.approx([-3150, -2650, 3000 - 500 * TAN], abs=1e-3)
    assert roof.bounds[1][2] == pytest.approx(3000 + 2150 * TAN + 200 / COS, abs=1e-3)
    # The outer face of the eaves is at the storey height, that of the gables goes up to the ridge.
    assert built["o0"].bounds[1][2] == pytest.approx(3000 + 300 * TAN, abs=1e-3)
    assert built["o1"].bounds[1][2] == pytest.approx(3000 + 2150 * TAN, abs=1e-3)
    assert built["inner"].bounds[1][2] == 3000
    # A gable wall stays one solid with one outer face.
    gable = next(element for element in building.elements if element.id == "o1").solid
    outside = [face for face in gable.faces if face.normal == pytest.approx((1, 0, 0))]
    assert [len(face.loops[0]) for face in outside] == [5]


def test_solid_roof_is_flat_below():
    building = build(roofed(model(house()), "hip", overhang=300))
    roof = solids(building)["Roof 1"]
    assert roof.bounds[0][2] == 3000
    assert roof.bounds[1][2] == pytest.approx(3000 + 2450 * TAN, abs=1e-3)
    # A wedge along the ridge and a pyramid at both ends.
    width, length, height = 4900, 5900, 2450 * TAN
    volume = width * height * (length - width) / 2 + width * width * height / 3
    assert roof.volume == pytest.approx(volume, rel=1e-6)
    assert top(building, "o1") == 3000


@pytest.mark.parametrize(
    ("direction", "low", "high"), [(0, "o1", "o3"), (90, "o2", "o0"), (270, "o0", "o2")]
)
def test_shed_roof_falls_towards_its_low_side(direction, low, high):
    building = build(roofed(model(house()), "shed", direction=direction, thickness=150))
    built = solids(building)
    across = 5300 if direction == 0 else 4300
    assert built[high].bounds[1][2] == pytest.approx(3000 + across * TAN, abs=1e-3)
    assert built[low].bounds[1][2] == pytest.approx(3000 + 300 * TAN, abs=1e-3)
    assert built["Roof 1"].volume == pytest.approx(5300 * 4300 * 150 / COS, rel=1e-6)


def test_flat_roof_lies_between_walls_that_are_higher():
    walls = [item.model_copy(update={"height": 3400}) for item in house()[:4]]
    plan = roofed(model([*walls, house()[4]]), "flat", thickness=250)
    building = build(plan)
    roof = solids(building)["Roof 1"]
    assert (roof.bounds[0][2], roof.bounds[1][2]) == (3000, 3250)
    assert roof.volume == pytest.approx(4700 * 3700 * 250)
    # Without, it covers them.
    building = build(roofed(model(house()), "flat", thickness=250, overhang=100))
    assert solids(building)["Roof 1"].volume == pytest.approx(5500 * 4500 * 250)


def test_openings_stay_below_the_gable():
    window = opening("w", "o1", 2000, 1000, "window")
    # As high as the storey: the wall above it only begins at the roof.
    plan = roofed(model(house(), [window]), thickness=200)
    plan.heights.window_head = 3000
    building = build(plan)
    points = np.array([[5000, 2000, z] for z in (500, 1500, 2990, 3010, 4000)], dtype=float)
    assert covering(building, points).tolist() == [1, 0, 0, 1, 1]


def test_columns_in_outer_walls_go_up_with_them():
    columns = [column("edge", 5000, 2000, 400), column("free", 1500, 2000, 400)]
    building = build(roofed(model(house(), columns=columns), overhang=400, thickness=200))
    assert top(building, "edge") == pytest.approx(3000 + 2150 * TAN, abs=1e-3)
    assert top(building, "free") == 3000


def test_column_that_stands_out_ends_below_the_eave():
    columns = [column("post", 2500, 0, 500)]
    building = build(roofed(model(house(), columns=columns), overhang=600, thickness=200))
    points = np.array(
        [[2500, -240, 3000 - 90 * TAN - 5], [2500, -240, 3000 - 90 * TAN + 5]], dtype=float
    )
    assert covering(building, points).tolist() == [1, 1]
    # It is one storey high inside of the wall, and lower than that in front of it.
    post = solids(building)["post"].vertices
    front = post[np.isclose(post[:, 1], post[:, 1].min())]
    assert front[:, 2].max() == pytest.approx(3000 - 100 * TAN, abs=1e-3)


def test_walls_with_a_height_of_their_own_stay_as_they_are():
    walls = house()
    walls[0] = walls[0].model_copy(update={"height": 2500})
    walls[1] = walls[1].model_copy(update={"height": 6000})
    building = build(roofed(model(walls), thickness=200))
    built = solids(building)
    assert built["o0"].bounds[1][2] == 2500
    assert built["o1"].bounds[1][2] == 6000
    # The roof ends at the higher one.
    assert built["Roof 1"].bounds[1][0] == pytest.approx(2500 - 150, abs=1e-3)


@pytest.mark.parametrize("unit", ["m", "in", "ft"])
def test_unit_does_not_matter(unit):
    scale = {"m": 0.001, "in": 1 / 25.4, "ft": 1 / 304.8}[unit]
    plain = build(roofed(model(house()), overhang=500, thickness=200))
    plan = in_unit(roofed(model(house())), unit)
    roof = m.Roof(form="gable", pitch=30, overhang=500 * scale, thickness=200 * scale)
    scaled = build(plan.model_copy(update={"roof": roof}))
    for a, b in zip(plain.elements, scaled.elements, strict=True):
        assert (a.id, a.name) == (b.id, b.name)
        assert a.solid.volume * scale**3 == pytest.approx(b.solid.volume, rel=1e-6)
        assert len(a.solid.faces) == len(b.solid.faces)


@pytest.mark.parametrize("form", ["shed", "gable", "hip"])
def test_position_and_rotation_do_not_matter(form):
    plain = build(roofed(model(house()), form, direction=0, overhang=500, thickness=200))
    origin, angle = (447_123_456.0, 5_412_987_654.0), 0.6
    turned = build(
        roofed(
            model(house(origin, angle)),
            form,
            direction=math.degrees(angle),
            overhang=500,
            thickness=200,
        )
    )
    assert offset(turned) != (0, 0)
    for a, b in zip(plain.elements, turned.elements, strict=True):
        assert a.solid.volume == pytest.approx(b.solid.volume, rel=1e-6)
        assert len(a.solid.faces) == len(b.solid.faces)


# --- Random buildings ---


def random_house(seed: int) -> tuple[m.BuildingModel, list]:
    """An outline of five to nine corners at any angle, or of blocks at right angles."""
    rng = random.Random(seed)
    if seed % 2:
        count = rng.randint(4, 9)
        points = []
        for index in range(count):
            angle = math.tau * (index + rng.uniform(-0.2, 0.2)) / count
            far = rng.uniform(4000, 9000)
            points.append((far * math.cos(angle), far * math.sin(angle)))
    else:
        x, y = (sorted(rng.sample(range(0, 14000, 500), 4)) for _ in range(2))
        shape = shapely.union_all(
            [
                box(x[0], y[0], x[2] + 4000, y[1] + 4000),
                box(x[1], y[0], x[1] + 4500, y[3] + 5000),
                box(x[0], y[2], x[1] + 1000, y[2] + 3500),
            ]
        )
        shape = max(shapely.get_parts(shape), key=lambda part: part.area)
        points = list(shapely.orient_polygons(Polygon(shape.exterior)).simplify(0).exterior.coords)
        points = points[:-1]
    walls = around(points, rng.choice([200, 300, 365]))
    sides = [(item.id, rng.choice(["gable", "slope"])) for item in walls if rng.random() < 0.15]
    columns = [column(f"c{i}", *points[i], 400) for i in range(len(points)) if rng.random() < 0.2]
    form = rng.choice(["shed", "gable", "gable", "hip"])
    return roofed(
        model(walls, columns=columns),
        form,
        sides,
        pitch=rng.uniform(5, 65),
        overhang=rng.choice([0, rng.uniform(20, 1200)]),
        thickness=rng.choice([None, rng.uniform(60, 400)]),
        direction=rng.uniform(0, 359),
    ), points


@pytest.mark.parametrize("seed", range(120))
def test_random_roofs_are_closed_and_overlap_nothing(seed):
    plan, points = random_house(seed)
    resolution = resolve(plan)
    building = build(plan)
    built = solids(building)
    known = {"roof_gable", "roof_form"}
    assert set(codes(resolution)) <= known
    if "roof_form" in codes(resolution):
        assert "Roof 1" not in built
        return
    assert "Roof 1" in built
    rng = np.random.default_rng(seed)
    xs, ys = np.array(points).T
    low, high = (xs.min() - 1000, ys.min() - 1000), (xs.max() + 1000, ys.max() + 1000)
    xy = rng.uniform(low, high, (400, 2))
    tallest = max(item.bounds[1][2] for item in built.values())
    places = np.column_stack([xy, rng.uniform(0, tallest + 100, 400)])
    assert covering(building, places).max() <= 1
    # Just below the underside of the roof, there is an outer wall all around the building.
    if plan.roof.thickness is None:
        return
    ring = Polygon(points)
    ring = ring.buffer(-50, join_style="mitre").exterior
    spots = [ring.interpolate(along, normalized=True) for along in np.linspace(0.003, 0.99, 20)]
    levels = np.arange(2950.0, tallest + 200, 60)
    columns = np.array([[spot.x, spot.y, z] for spot in spots for z in levels])
    filled = covering(building, columns).reshape(len(spots), -1)
    # Solid from the storey height to the top of the roof, and nothing above.
    assert (np.diff(filled, axis=1) <= 0).all() and (filled[:, 0] == 1).all()
