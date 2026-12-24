"""From a building model to solids, and to a GLB file. Files are read again with Trimesh."""

import json
import math
import random
import struct

import numpy as np
import pytest
import shapely
import trimesh
from shapely import Polygon

from app.errors import ProcessingError
from app.exporters.glb import write_glb
from app.exporters.scene import offset
from app.geometry.building import Building, build
from app.geometry.plan import build_plan, opening_span, wall_height
from app.geometry.solid import stack
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from tests.test_plan import SOURCE, codes, house, model, opening, wall
from tests.test_solid import mesh, winding

HEIGHTS = {"wall": 3000, "door": 2100, "window_sill": 900, "window_head": 2100, "opening": 2400}


def with_heights(building_model: m.BuildingModel, **heights) -> m.BuildingModel:
    return building_model.model_copy(update={"heights": m.Heights(**(HEIGHTS | heights))})


def scaled_heights(heights: m.Heights, scale: float) -> m.Heights:
    def scaled(value):
        if isinstance(value, dict):
            return {name: scaled(item) for name, item in value.items()}
        return None if value is None else value * scale

    return m.Heights(**scaled(heights.model_dump()))


def column(name, x, y, size=400.0, height=None) -> m.Column:
    half = size / 2
    points = [
        (x - half, y - half),
        (x + half, y - half),
        (x + half, y + half),
        (x - half, y + half),
    ]
    return m.Column(id=name, shape=m.PolygonShape(points=points), height=height, source=SOURCE)


def solids(building: Building, strict: bool = True) -> dict[str, trimesh.Trimesh]:
    """With `strict`, no solid may touch itself. It can where walls lie on top of each other."""
    result = {}
    for element in building.elements:
        assert element.solid.problems() == []
        built = mesh(element.solid)
        assert built.is_winding_consistent and (built.is_watertight or not strict)
        result[element.id or element.name] = built
    return result


def covering(building: Building, points: np.ndarray, strict: bool = True) -> np.ndarray:
    """How many solids each point is in. Points are in the coordinates of the drawing."""
    local = points - [*building.origin, 0.0]
    inside = [np.round(winding(local, built)) for built in solids(building, strict).values()]
    return np.sum(inside, axis=0)


def refused(building_model: m.BuildingModel) -> ProcessingError:
    with pytest.raises(ProcessingError) as caught:
        build(building_model)
    assert not caught.value.to_payload()["error"]["retryable"]
    return caught.value


def test_walls_stand_on_their_footprints():
    building = build(with_heights(model(house())))
    built = solids(building)
    assert set(built) == {"o0", "o1", "o2", "o3", "inner"}
    assert built["inner"].bounds[1] - built["inner"].bounds[0] == pytest.approx([100, 3700, 3000])
    ring = 5300 * 4300 - 4700 * 3700
    total = sum(item.volume for item in built.values())
    assert total == pytest.approx((ring + 100 * 3700) * 3000)
    assert [element.name for element in building.elements] == [
        *(f"External wall {i}" for i in range(1, 5)),
        "Internal wall 1",
    ]


def test_openings_have_the_size_that_was_given():
    openings = [
        opening("d", "inner", 1000, 900),
        opening("w", "o0", 1500, 1200, "window"),
        opening("p", "o2", 1000, 800, "opening"),
    ]
    plain = solids(build(with_heights(model(house()))))
    cut = solids(build(with_heights(model(house(), openings))))
    removed = {name: plain[name].volume - cut[name].volume for name in plain}
    assert removed == pytest.approx(
        {
            "inner": 900 * 100 * 2100,
            "o0": 1200 * 300 * 1200,
            "o1": 0,
            "o2": 800 * 300 * 2400,
            "o3": 0,
        },
        abs=1,
    )


def test_single_openings_can_differ():
    window = opening("w", "o0", 1500, 1000, "window")
    plain = solids(build(with_heights(model(house()))))["o0"].volume
    for values, height in [
        ({"sill": 300.0}, 1800),
        ({"height": 500.0}, 500),
        ({"height": 400.0, "sill": 0.0}, 400),
    ]:
        changed = window.model_copy(update=values)
        cut = solids(build(with_heights(model(house(), [changed]))))["o0"]
        assert plain - cut.volume == pytest.approx(1000 * 300 * height)


def test_openings_are_where_the_plan_says():
    building = build(
        with_heights(model(house(), [opening("w", "o0", 1500, 1200, "window")]), wall=2700)
    )
    points = np.array(
        [
            [1500, 0, 1500],  # in the window
            [1500, 0, 800],  # below the sill
            [1500, 0, 2200],  # above it
            [850, 0, 1500],  # next to it
            [2150, 0, 1500],
            [950, 140, 910],  # just inside its corners
            [2050, -140, 2090],
            [1500, 0, 2750],  # above the wall
        ]
    )
    assert covering(building, points).tolist() == [0, 1, 1, 1, 1, 0, 0, 0]


def test_a_high_wall_is_complete_above_a_low_one():
    """The corner that both share belongs to the high wall alone, once the low one has ended."""
    low = wall("low", (0, 0), (4000, 0)).model_copy(update={"height": 1000})
    high = wall("high", (0, 0), (0, 4000))
    built = solids(build(with_heights(model([low, high]))))
    assert built["low"].bounds[1][2] == 1000
    corner = 200 * 200
    volume = (4100 * 200 - corner / 2) * 1000
    assert built["low"].volume == pytest.approx(volume)
    assert built["high"].volume == pytest.approx(volume + 4100 * 200 * 2000)


def test_a_high_wall_ends_where_a_low_one_goes_on():
    low = wall("low", (4000, 0), (8000, 0)).model_copy(update={"height": 1000})
    built = solids(build(with_heights(model([wall("high", (0, 0), (4000, 0)), low]))))
    assert built["high"].volume == pytest.approx(4000 * 200 * 3000)
    assert built["high"].bounds[1][0] == built["low"].bounds[0][0]


def test_two_high_walls_keep_their_corner_above_a_low_one():
    low = wall("low", (0, 0), (-4000, 0)).model_copy(update={"height": 1000})
    walls = [wall("a", (0, 0), (4000, 0)), wall("b", (0, 0), (0, 4000)), low]
    building = build(with_heights(model(walls)))
    points = [[x, y, z] for x, y in ((-90, -70), (90, 70), (-70, 90)) for z in (500, 2000)]
    assert covering(building, np.array(points, dtype=float)).tolist() == [1] * 6
    assert covering(building, np.array([[-150.0, 0, 500], [-150, 0, 2000]])).tolist() == [1, 0]


def test_a_wall_goes_on_above_a_low_column():
    building_model = model(
        [wall("w", (0, 0), (4000, 0))], columns=[column("c", 2000, 0, height=1000)]
    )
    built = solids(build(with_heights(building_model)))
    assert built["c"].volume == pytest.approx(400 * 400 * 1000)
    assert built["w"].volume == pytest.approx(3600 * 200 * 1000 + 4000 * 200 * 2000)


def test_columns_that_overlap_share_nothing():
    columns = [column("a", 0, 0), column("b", 200, 0), column("inside", 0, 0, size=100)]
    building = build(with_heights(model([], columns=columns)))
    built = solids(building)
    assert set(built) == {"a", "b"}
    assert sum(item.volume for item in built.values()) == pytest.approx(600 * 400 * 3000)
    assert any("1 element left out" in note for note in building.notes)


def test_an_opening_up_to_the_ceiling_parts_the_wall():
    passage = opening("p", "w", 2000, 1000, "opening")
    for height in (3000, 2999.5):
        building = build(
            with_heights(model([wall("w", (0, 0), (4000, 0))], [passage]), opening=height)
        )
        (built,) = solids(building).values()
        assert built.volume == pytest.approx(3000 * 200 * 3000)
        assert len(building.elements[0].solid.faces) == 12


def test_no_sliver_stays_next_to_a_door():
    """Half a millimetre between a door and the next wall comes from drawing, not from building."""
    door = opening("d", "inner", 150.5 + 450, 900)
    building = build(with_heights(model(house(), [door])))
    inner = next(element for element in building.elements if element.id == "inner")
    assert mesh(inner.solid).bounds[0][1] == pytest.approx(150 - 2000)
    assert covering(building, np.array([[3000, 150.2, 1000.0]])).tolist() == [0]
    assert len(inner.solid.faces) == 8


def test_the_floor_reaches_to_the_outer_faces():
    building = build(with_heights(model(house()), slab=180))
    floor = solids(building)["Floor 1"]
    assert floor.bounds[1] - floor.bounds[0] == pytest.approx([5300, 4300, 180])
    assert floor.bounds[1][2] == 0
    assert building.size() == pytest.approx((5.3, 4.3, 3.18))


@pytest.mark.parametrize(
    ("walls", "slab", "reason"),
    [(house(), None, "thickness is not set"), (house()[:3], 200, "do not enclose a room")],
)
def test_without_a_floor_the_reason_is_given(walls, slab, reason):
    building = build(with_heights(model(walls), slab=slab))
    assert all(element.kind != "slab" for element in building.elements)
    assert any(reason in note for note in building.notes)


def test_a_garden_wall_gets_no_floor():
    walls = [*house(), wall("garden", (9000, 0), (9000, 4000))]
    building = build(with_heights(model(walls), slab=200))
    floors = [element for element in building.elements if element.kind == "slab"]
    assert [floor.solid.volume for floor in floors] == pytest.approx([5300 * 4300 * 200])


# --- What is refused ---


def test_heights_are_never_assumed():
    openings = [
        opening("d", "inner", 1000, 900),
        opening("w", "o0", 1500, 1200, "window"),
        opening("p", "o2", 1000, 800, "opening"),
    ]
    error = refused(model(house(), openings))
    assert error.code == "model_incomplete"
    assert error.message == (
        "Heights are missing for: the storey, doors, window sills, window tops, passages."
    )
    # One element without a height is enough.
    walls = [item.model_copy(update={"height": 2500}) for item in house()]
    assert build(model(walls)).elements
    walls[2] = house()[2]
    assert refused(model(walls)).message == "Heights are missing for: the storey."


def test_an_unknown_thickness_is_refused():
    error = refused(with_heights(model([wall("w", (0, 0), (4000, 0), None)])))
    assert "Set its thickness" in error.message


@pytest.mark.parametrize(
    ("kind", "values", "message"),
    [
        ("door", {"height": 3100.0}, "A door is higher than its wall."),
        ("window", {"sill": 2100.0}, "The top of a window is not above its sill."),
        ("window", {"sill": 2500.0, "height": 600.0}, "A window is higher than its wall."),
        ("door", {"position": 100.0}, "A door reaches past the end of its wall."),
    ],
)
def test_impossible_openings_are_refused(kind, values, message):
    item = opening("x", "o0", 2000, 900, kind).model_copy(update=values)
    assert refused(with_heights(model(house(), [item]))).message == message


def test_nothing_to_build_is_said():
    assert refused(with_heights(model([]))).message == "There are no walls or columns to build."


def test_too_many_different_heights_are_refused():
    walls = [
        wall(f"w{i}", (0, 1000 * i), (900, 1000 * i)).model_copy(update={"height": 2000 + i})
        for i in range(101)
    ]
    assert refused(model(walls)).code == "too_complex"


@pytest.mark.parametrize("problem", ["exception", "broken surface"])
def test_no_model_rather_than_a_wrong_one(monkeypatch, problem):
    def broken(layers, grid):
        if problem == "exception":
            raise shapely.errors.GEOSException("TopologyException: side location conflict")
        solid = stack(layers, grid)
        solid.triangles, solid.face_of = solid.triangles[1:], solid.face_of[1:]
        return solid

    monkeypatch.setattr("app.geometry.building.stack", broken)
    error = refused(with_heights(model([wall("a", (0, 0), (4000, 0))])))
    assert error.code == "geometry_failed"
    # Says where to look, in words of the drawing.
    assert "“Wall 1”" in error.message and "2000, 0" in error.message
    assert "Topology" not in error.message


def test_openings_in_a_corner_are_pointed_out():
    from app.geometry.plan import resolve

    near = opening("near", "inner", 700, 900)
    into = opening("into", "inner", 500, 900)
    assert codes(resolve(model(house(), [near]))) == []
    resolution = resolve(model(house(), [into]))
    assert codes(resolution) == ["opening_at_joint"]
    assert resolution.issues[0].severity == "warning"
    in_column = model(house(), [near], columns=[column("c", 3000, 1200)])
    assert codes(resolve(in_column)) == ["opening_at_joint"]


# --- Random buildings ---


def random_model(rng: random.Random) -> m.BuildingModel:
    """Walls in all directions that cross, meet and overlap, with their openings and heights."""
    corners = [(rng.randrange(0, 9000, 500), rng.randrange(0, 9000, 500)) for _ in range(8)]
    walls, openings = [], []
    for i in range(rng.randint(2, 12)):
        start, end = rng.sample(corners, 2)
        if start == end:
            continue
        item = wall(f"w{i}", start, end, rng.choice([75.0, 115.0, 200.0, 300.0]))
        height = rng.choice([None, None, 1100.0, 2400.0, 3500.0])
        walls.append(item.model_copy(update={"height": height}))
        length = float(np.hypot(end[0] - start[0], end[1] - start[1]))
        if length > 1500 and height != 1100.0:
            kind = rng.choice(["door", "window", "opening"])
            position = rng.uniform(600, length - 600)
            openings.append(opening(f"o{i}", f"w{i}", position, 1000, kind))
    columns = [
        column(f"c{i}", *rng.choice(corners), size=rng.choice([250.0, 400.0]), height=height)
        for i, height in enumerate(rng.choices([None, 2000.0], k=rng.randint(0, 2)))
    ]
    return with_heights(model(walls, openings, columns), slab=rng.choice([None, 200.0]))


@pytest.mark.parametrize("seed", range(80))
def test_random_buildings_are_closed_and_never_overlap(seed):
    rng = random.Random(seed)
    building_model = random_model(rng)
    building = build(building_model)
    points = np.array([[rng.uniform(-500, 9500) for _ in range(2)] for _ in range(150)])
    # Most random points are in the air, so half of them are taken from the middle of walls.
    for index in range(75):
        item = rng.choice(building_model.walls)
        share = rng.random()
        points[index] = np.array(item.start) * share + np.array(item.end) * (1 - share)
    heights = [rng.uniform(-300, 3700) for _ in points]
    count = covering(building, np.column_stack([points, heights]), strict=False)
    assert count.max() <= 1


def disturbed(seed: int) -> m.BuildingModel:
    """A random building as people draw it: in any unit, turned, far away and never quite exact."""
    rng = random.Random(seed)
    exact = random_model(rng)
    unit = rng.choice(["mm", "cm", "m", "in", "ft"])
    scale = 1 / MM_PER_UNIT[unit]
    noise = rng.choice([0, 0, 1e-6, 0.01, 0.4, 3])
    x0, y0 = rng.choice([(0, 0), (4.5e8, 5.4e9)])
    angle = rng.choice([0, 0, 0.1, math.pi / 4])
    cos, sin = math.cos(angle), math.sin(angle)

    def moved(point):
        x, y = (value + rng.uniform(-noise, noise) for value in point)
        return ((x * cos - y * sin + x0) * scale, (x * sin + y * cos + y0) * scale)

    def scaled(value):
        return None if value is None else value * scale

    walls = [
        item.model_copy(
            update={
                "start": moved(item.start),
                "end": moved(item.end),
                "thickness": scaled(item.thickness),
                "height": scaled(item.height),
            }
        )
        for item in exact.walls
    ]
    openings = [
        item.model_copy(update={"position": scaled(item.position), "width": scaled(item.width)})
        for item in exact.openings
    ]
    columns = [
        item.model_copy(
            update={
                "shape": m.PolygonShape(points=[moved(point) for point in item.shape.points]),
                "height": scaled(item.height),
            }
        )
        for item in exact.columns
    ]
    return exact.model_copy(
        update={
            "unit": unit,
            "heights": scaled_heights(exact.heights, scale),
            "walls": walls,
            "openings": openings,
            "columns": columns,
        }
    )


#: Each of these went wrong once: edges that almost coincide, turns between points that are very
#: close, points where three faces meet, areas that GEOS returned crossing themselves.
DIFFICULT = [1005, 1015, 1016, 1019, 1021, 1026, 1027, 1029, 1063, 2120]


@pytest.mark.parametrize("seed", [*range(3000, 3090), *DIFFICULT])
def test_inaccurate_drawings_are_built_as_they_are(seed):
    building_model = disturbed(seed)
    building = build(building_model)
    mm = 1 / MM_PER_UNIT[building_model.unit]
    plan = build_plan(building_model)
    tops = [wall_height(building_model, wall) for wall in building_model.walls]
    lowest = min([*tops, *(wall_height(building_model, item) for item in building_model.columns)])

    # Around each wall, below the lowest top. There, the plan says what has to be where.
    rng = random.Random(seed)
    points, expected = [], []
    edges = shapely.union_all([part.boundary for part in [*plan.footprints, plan.solid]])
    while len(points) < 60:
        axis = rng.choice(plan.axes)
        along = rng.uniform(-200 * mm, axis.length + 200 * mm)
        x, y = axis.at(along, rng.uniform(-200, 200) * mm)
        z = rng.uniform(0, lowest)
        if edges.distance(shapely.Point(x, y)) < 5 * mm:
            continue
        filled = bool(shapely.contains_xy(plan.solid, x, y))
        near_edge = False
        for opening_ in building_model.openings:
            index = next(i for i, w in enumerate(building_model.walls) if w.id == opening_.wall_id)
            if not shapely.contains_xy(plan.footprints[index], x, y):
                continue
            place = plan.axes[index].locate((x, y))[0] - opening_.position
            bottom, top = opening_span(building_model, opening_)
            near_edge |= abs(abs(place) - opening_.width / 2) < 5 * mm
            if abs(place) < opening_.width / 2 and bottom < z < top:
                filled = False
        if not near_edge:
            points.append((x + plan.origin[0], y + plan.origin[1], z))
            expected.append(int(filled))
    found = covering(building, np.array(points), strict=False)
    assert found.tolist() == expected


# --- The file ---


def written(building: Building, folder) -> dict:
    """The JSON part of the file."""
    write_glb(building, folder / "model.glb")
    data = (folder / "model.glb").read_bytes()
    assert data[:4] == b"glTF"
    return json.loads(data[20 : 20 + struct.unpack("<I", data[12:16])[0]])


def test_the_file_says_what_everything_is(tmp_path):
    openings = [opening("d", "inner", 1000, 900)]
    building = build(with_heights(model(house(), openings, [column("c", 1500, 2000)]), slab=200))
    document = written(building, tmp_path)
    nodes = {node["name"]: node for node in document["nodes"]}
    groups = {
        name: [document["nodes"][child]["name"] for child in nodes[name]["children"]]
        for name in ("External walls", "Internal walls", "Columns", "Floors")
    }
    assert groups == {
        "External walls": [f"External wall {i}" for i in range(1, 5)],
        "Internal walls": ["Internal wall 1"],
        "Columns": ["Column 1"],
        "Floors": ["Floor 1"],
    }
    inner = nodes["Internal wall 1"]["extras"]
    assert (inner["kind"], inner["id"]) == ("internal_wall", "inner")
    assert [item["id"] for item in inner["openings"]] == ["d"]
    assert nodes["External wall 1"]["extras"] == {"kind": "external_wall", "id": "o0"}
    assert nodes["Floor 1"]["extras"] == {"kind": "slab"}
    colors = {
        item["name"]: item["pbrMetallicRoughness"]["baseColorFactor"]
        for item in document["materials"]
    }
    assert set(colors) == {"External wall", "Internal wall", "Column", "Floor"}
    # The floor is (150, 146, 140) on a screen. The file holds the light that this stands for.
    assert colors["Floor"] == pytest.approx([0.305, 0.288, 0.262, 1.0], abs=0.003)


@pytest.mark.parametrize("angle", [0.0, 0.6])
@pytest.mark.parametrize("origin", [(0.0, 0.0), (447_123_456.0, 5_412_987_654.0)])
def test_the_file_says_where_openings_are(tmp_path, origin, angle):
    openings = [
        opening("door", "inner", 1000, 900),
        opening("window", "o0", 1500, 1200, "window"),
        opening("passage", "o1", 2000, 800, "opening"),
    ]
    building = build(with_heights(model(house(origin, angle), openings), door=2999.5, slab=200))
    document = written(building, tmp_path)
    nodes = [node for node in document["nodes"] if "openings" in node.get("extras", {})]
    found = {
        item["id"]: (node["name"], item) for node in nodes for item in node["extras"]["openings"]
    }
    # The lintel over this door would be thinner than the tolerance, so the door goes to the top.
    heights = {
        name: (item["kind"], item["bottom"], item["top"]) for name, (_, item) in found.items()
    }
    assert heights == {
        "door": ("door", 0.0, 3.0),
        "window": ("window", 0.9, 2.1),
        "passage": ("opening", 0.0, 2.4),
    }
    scene = trimesh.load(tmp_path / "model.glb", file_type="glb")
    for name, item in found.values():
        first, second, third, _ = (np.array([x, 0.0, z]) for x, z in item["corners"])
        middle = (first + third) / 2 + [0.0, (item["bottom"] + item["top"]) / 2, 0.0]
        along, across = (second - first) / 2, (third - second) / 2
        # Just inside its corners the wall is empty. Just past them, along the wall, it is not.
        for reach, filled in ((0.98, 0), (1.02, 1)):
            points = [
                middle + i * reach * along + j * 0.98 * across for i in (-1, 1) for j in (-1, 1)
            ]
            assert (
                np.round(winding(np.array(points), scene.geometry[name])).tolist() == [filled] * 4
            )
            assert np.linalg.norm(across) == pytest.approx(0.05 if name.startswith("Int") else 0.15)


SCALES = {"mm": 1.0, "cm": 10.0, "m": 1000.0, "in": 25.4, "ft": 304.8}


@pytest.mark.parametrize("unit", SCALES)
@pytest.mark.parametrize("origin", [(0.0, 0.0), (447_123_456.0, 5_412_987_654.0)])
def test_the_file_is_in_metres_at_the_place_of_the_drawing(tmp_path, unit, origin):
    scale = SCALES[unit]
    walls = [
        item.model_copy(
            update={
                "start": (item.start[0] / scale, item.start[1] / scale),
                "end": (item.end[0] / scale, item.end[1] / scale),
                "thickness": item.thickness / scale,
            }
        )
        for item in house(origin)
    ]
    heights = m.Heights(wall=3000 / scale, slab=200 / scale)
    building = build(model(walls, unit=unit).model_copy(update={"heights": heights}))
    write_glb(building, tmp_path / "model.glb")
    scene = trimesh.load(tmp_path / "model.glb", file_type="glb")
    low, high = scene.bounds
    away = offset(building)
    assert away == ((0, 0) if origin == (0.0, 0.0) else (447_000, 5_413_000))
    # X stays, up is Y, and north is -Z.
    corner = np.array([origin[0] / 1000 - 0.15 - away[0], origin[1] / 1000 - 0.15 - away[1]])
    assert [low[0], -high[2]] == pytest.approx(corner, abs=1e-5)
    assert high - low == pytest.approx([5.3, 3.2, 4.3], abs=1e-5)
    assert low[1] == pytest.approx(-0.2)
    for geometry in scene.geometry.values():
        assert geometry.is_watertight and geometry.is_winding_consistent and geometry.volume > 0
    volume = (5.3 * 4.3 - 4.7 * 3.7 + 0.1 * 3.7) * 3 + 5.3 * 4.3 * 0.2
    assert sum(item.volume for item in scene.geometry.values()) == pytest.approx(volume, rel=1e-5)
    assert sum(group.volume for group in building.groups()) == pytest.approx(volume)


def test_sections_match_the_plan():
    """Cut at a height, the solids give the footprints of the plan, apart from the openings."""
    from app.geometry.plan import build_plan

    building_model = with_heights(model(house(angle=0.3), [opening("d", "inner", 1000, 900)]))
    building = build(building_model)
    plan = build_plan(building_model)
    tops = []
    for element in building.elements:
        for face in element.solid.faces:
            if face.normal[2] > 0:
                rings = [element.solid.vertices[loop][:, :2] for loop in face.loops]
                tops.append(Polygon(rings[0], rings[1:]))
    assert shapely.union_all(tops).symmetric_difference(plan.solid).area < 1
