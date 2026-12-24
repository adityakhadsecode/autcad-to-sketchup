"""Furniture: found with outline, kind and front, and built as closed solids without overlaps."""

import math
import random

import numpy as np
import pytest
import shapely
from ezdxf.document import Drawing
from shapely import Polygon, box

from app.detection.detect import detect
from app.detection.furniture import kind_in
from app.detection.settings import DetectionSettings
from app.geometry.building import build
from app.geometry.plan import resolve
from app.geometry.shapes import shape_polygon
from app.schemas import model as m
from evaluation.furniture import detect_scene as detect_drawn
from evaluation.furniture import judge, random_scene
from tests.test_building import covering, scaled_heights, with_heights
from tests.test_plan import SOURCE, codes, house, model

HEIGHTS = {
    "bed": 550,
    "sofa": 800,
    "chair": 900,
    "table": 750,
    "cabinet": 2000,
    "counter": 900,
    "appliance": 850,
    "toilet": 780,
    "basin": 850,
    "bathtub": 560,
    "shower": 150,
    "other": 700,
}


# --- What a name says ---


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        ("BED_DOUBLE", "bed"),
        ("DESK CHAIR 01", "chair"),
        ("Bedside Table", "table"),
        ("Sofa-Bed", "bed"),
        ("ARMCHAIR", "sofa"),
        ("Desk Chair", "chair"),
        ("Silla de escritorio", "chair"),
        ("Mesa de noche", "table"),
        ("Kitchen Sink", "basin"),
        ("KITCHEN", "counter"),
        ("KITCHEN TABLE", "table"),
        ("Kühlschrank", "appliance"),
        ("Waschtisch 60", "basin"),
        ("BAÑERA", "bathtub"),
        ("Carpet 2x3", "nothing"),
        ("Table Lamp", "nothing"),
        ("Bed with pillows", "bed"),
        ("F12", None),
        ("A-FURN", None),
    ],
)
def test_names(name, kind):
    assert kind_in(name) == (kind, False)


@pytest.mark.parametrize(
    "name", ["TABLE_6CHAIRS", "Mesa con sillas", "Dining table with 4 chairs", "Table+Chair"]
)
def test_tables_with_chairs(name):
    assert kind_in(name) == ("table", True)


# --- Detection ---


def rectangle(space, x0, y0, x1, y1, layer="0"):
    points = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    space.add_lwpolyline(points, close=True, dxfattribs={"layer": layer})


def room(doc: Drawing, size=6000.0):
    msp = doc.modelspace()
    rectangle(msp, 0, 0, size, size, "WALLS")
    rectangle(msp, -200, -200, size + 200, size + 200, "WALLS")
    return msp


def found(parse, doc: Drawing) -> list[m.Furniture]:
    result = detect(parse(doc), m.DetectionOptions(unit="mm"))
    assert len(result.model.walls) == 4
    return result.model.furniture


def bounds(piece: m.Furniture) -> tuple[float, ...]:
    return tuple(round(value, 1) for value in shape_polygon(piece.shape, (0.0, 0.0)).bounds)


def test_the_apartment(apartment):
    result = detect(apartment, m.DetectionOptions(unit="mm"))
    pieces = [(piece.kind, piece.front) for piece in result.model.furniture]
    # The table is a circle on the layer for furniture, which does not say that it is a table.
    assert pieces == [("bed", 270), ("bed", 270), ("sofa", 270), ("toilet", 270), ("other", None)]
    assert bounds(result.model.furniture[0]) == (9900, 400, 11700, 2400)
    assert isinstance(result.model.furniture[4].shape, m.CircleShape)
    assert all(piece.height is None for piece in result.model.furniture)
    assert result.model.heights.furniture == m.FurnitureHeights()
    assert not [code for code in codes(result.resolution) if code.startswith("furniture")]


def test_blocks_in_blocks(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    pillow = doc.blocks.new("PILLOW")
    rectangle(pillow, 0, 0, 700, 400)
    bed = doc.blocks.new("BED")
    rectangle(bed, 0, 0, 900, 2000)
    bed.add_blockref("PILLOW", (100, 1500))
    sink = doc.blocks.new("SINK")
    rectangle(sink, 0, 0, 500, 400)
    kitchen = doc.blocks.new("KITCHEN")
    rectangle(kitchen, 0, 0, 2400, 600)
    kitchen.add_blockref("SINK", (400, 100))
    rug = doc.blocks.new("RUG")
    rectangle(rug, 0, 0, 2000, 1500)
    msp.add_blockref("BED", (100, 100))
    msp.add_blockref("KITCHEN", (3000, 100), {"rotation": 0})
    msp.add_blockref("RUG", (2000, 3000))
    pieces = {piece.kind: piece for piece in found(parse, doc)}
    assert set(pieces) == {"bed", "counter", "basin"}
    assert bounds(pieces["bed"]) == (100, 100, 1000, 2100)
    assert pieces["bed"].front == 270
    assert bounds(pieces["basin"]) == (3400, 200, 3900, 600)


def test_chairs_pushed_under_a_table(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    block = doc.blocks.new("TABLE_4CHAIRS")
    rectangle(block, 0, 0, 1600, 900)
    for x in (200, 900):
        block.add_lwpolyline([(x, 900), (x, 1150), (x + 450, 1150), (x + 450, 900)])
        block.add_lwpolyline([(x, 0), (x, -250), (x + 450, -250), (x + 450, 0)])
    msp.add_blockref("TABLE_4CHAIRS", (2000, 2000))
    pieces = found(parse, doc)
    assert [piece.kind for piece in pieces] == ["table", "chair", "chair", "chair", "chair"]
    assert bounds(pieces[0]) == (2000, 2000, 3600, 2900)


def test_loose_lines_on_a_layer_for_furniture(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    # A wardrobe of single lines that miss their corners a little, with its doors open.
    corners = [(1000, 1000), (2000, 1000), (2000, 1600), (1000, 1600)]
    for (x0, y0), (x1, y1) in zip(corners, corners[1:] + corners[:1], strict=True):
        dx, dy = np.sign(x1 - x0) * 3, np.sign(y1 - y0) * 3
        msp.add_line((x0 + dx, y0 + dy), (x1 - dx, y1 - dy), {"layer": "A-FURN"})
    msp.add_line((1000, 1000), (1000, 500), {"layer": "A-FURN"})
    msp.add_arc((1000, 1000), 500, 270, 360, {"layer": "A-FURN"})
    # A counter that only the walls close.
    front = [(6000, 3000), (5400, 3000), (5400, 5400), (4000, 5400), (4000, 6000)]
    msp.add_lwpolyline(front, dxfattribs={"layer": "A-FURN"})
    wardrobe, counter = found(parse, doc)
    assert bounds(wardrobe) == (1000, 1000, 2000, 1600)
    assert bounds(counter) == (4000, 3000, 6000, 6000)
    area = shape_polygon(counter.shape, (0.0, 0.0)).area
    assert area == pytest.approx(600 * 3000 + 1400 * 600, rel=1e-3)
    assert {wardrobe.kind, counter.kind} == {"other"}


def test_a_layer_can_say_what_everything_on_it_is(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    rectangle(msp, 1000, 1000, 1450, 1450, "Chairs")
    msp.add_line((1000, 1390), (1450, 1390), {"layer": "Chairs"})
    (piece,) = found(parse, doc)
    assert (piece.kind, piece.front) == ("chair", 270)


def test_a_symmetric_symbol_has_no_front(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    sofa = doc.blocks.new("SOFA")
    rectangle(sofa, 0, 0, 2000, 900)
    rectangle(sofa, 100, 100, 1900, 800)
    msp.add_blockref("SOFA", (1000, 1000))
    (piece,) = found(parse, doc)
    assert (piece.kind, piece.front) == ("sofa", None)


def test_too_many_pieces_are_no_reason_to_refuse_a_plan(parse, new_doc, monkeypatch):
    monkeypatch.setattr(m, "MAX_FURNITURE", 3)
    doc = new_doc()
    msp = room(doc)
    for index in range(5):
        rectangle(msp, 1000 * index + 100, 1000, 1000 * index + 500 + 50 * index, 1500, "A-FURN")
    result = detect(parse(doc), m.DetectionOptions(unit="mm"))
    widths = [bounds(piece)[2] - bounds(piece)[0] for piece in result.model.furniture]
    assert widths == [500, 550, 600]
    assert [issue.code for issue in result.report.issues] == ["furniture_left_out"]


def test_furniture_that_is_too_dense_costs_no_walls(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    for step in range(400):
        place = 1000 + step * 9
        msp.add_line((place, 1000), (place, 4600), dxfattribs={"layer": "A-FURN"})
        msp.add_line((1000, place), (4600, place), dxfattribs={"layer": "A-FURN"})
    chair = doc.blocks.new("CHAIR")
    rectangle(chair, 0, 0, 450, 450)
    msp.add_blockref("CHAIR", (5000, 5000))
    result = detect(parse(doc), m.DetectionOptions(unit="mm"))
    assert len(result.model.walls) == 4
    assert [piece.kind for piece in result.model.furniture] == ["chair"]
    [issue] = result.report.issues
    assert (issue.code, issue.severity) == ("furniture_left_out", "warning")
    assert issue.message == (
        "Some furniture in “A-FURN” was left out, because too many lines cross each other."
    )


def test_the_simplest_furniture_is_kept_when_there_is_too_much(parse, new_doc):
    doc = new_doc()
    msp = room(doc)
    for name, lines in (("SOFA", 60), ("CHAIR", 0), ("BED", 40)):
        block = doc.blocks.new(name)
        rectangle(block, 0, 0, 900, 1900)
        for line in range(lines):
            block.add_line((0, 20 + line * 20), (900, 20 + line * 20))
    for index, name in enumerate(("SOFA", "CHAIR", "BED")):
        msp.add_blockref(name, (500 + index * 1500, 500))

    def kinds(limit: int):
        settings = DetectionSettings(max_furniture_contacts=limit)
        result = detect(parse(doc), m.DetectionOptions(unit="mm"), settings)
        return [p.kind for p in result.model.furniture], [i.message for i in result.report.issues]

    assert kinds(200_000) == (["sofa", "chair", "bed"], [])
    few, [message] = kinds(200)
    assert few == ["chair", "bed"]
    assert "“SOFA” was left out" in message


@pytest.mark.parametrize("seed", range(20_000, 20_012))
def test_random_symbols(seed, tmp_path):
    scene = random_scene(seed)
    answers = [answer for *_, answer in judge(scene, detect_drawn(scene, tmp_path).model)]
    assert not [answer for answer in answers if {"wrong", "invented"} & set(answer.values())]
    right = sum(answer["outline"] == "right" for answer in answers)
    assert right >= 0.9 * len(answers)


def test_settings_are_search_ranges_and_no_values(parse, new_doc):
    """No outline has a size that only stands in the settings."""
    doc = new_doc()
    msp = room(doc)
    rectangle(msp, 1003, 1007, 1770, 1420, "A-FURN")
    (piece,) = found(parse, doc)
    assert bounds(piece) == (1003, 1007, 1770, 1420)
    assert not {767.0, 413.0} & set(vars(DetectionSettings()).values())


# --- In the building model ---


def piece(name, kind, shape, front=None, height=None) -> m.Furniture:
    if isinstance(shape, Polygon):
        points = [(float(x), float(y)) for x, y in shape.exterior.coords[:-1]]
        shape = m.PolygonShape(points=points)
    return m.Furniture(id=name, kind=kind, shape=shape, front=front, height=height, source=SOURCE)


def furnished(*pieces: m.Furniture, heights=HEIGHTS, **others) -> m.BuildingModel:
    plan = with_heights(model(house()), furniture=m.FurnitureHeights(**heights), **others)
    return plan.model_copy(update={"furniture": list(pieces)})


def built(plan: m.BuildingModel) -> dict[str, m.Furniture]:
    return {item.id: item for item in build(plan).elements if item.kind == "furniture" and item.id}


def test_what_is_in_a_wall_or_too_high_is_pointed_out():
    plan = furnished(
        # Reaches 40 mm into the wall, as in many drawings.
        piece("near", "bed", box(110, 500, 1000, 2500)),
        piece("deep", "bed", box(0, 2600, 1000, 3600)),
        piece("high", "cabinet", box(4000, 500, 4500, 900), height=3500.0),
    )
    issues = [issue for issue in resolve(plan).issues if issue.code.startswith("furniture")]
    assert [(issue.code, issue.element_ids) for issue in issues] == [
        ("furniture_in_wall", ["deep"]),
        ("furniture_height", ["high"]),
    ]
    assert {issue.severity for issue in issues} == {"warning"}
    building = build(plan)
    assert {item.id for item in building.elements if item.kind == "furniture"} == {"near", "deep"}
    assert "1 piece of furniture left out, because it would be higher than the walls." in (
        building.notes
    )


def test_nothing_is_built_without_a_height():
    plan = furnished(
        piece("a", "bed", box(1000, 500, 2000, 2500)),
        piece("b", "table", box(3000, 500, 4000, 1500), height=700.0),
        heights={},
    )
    building = build(plan)
    assert [item.id for item in building.elements if item.kind == "furniture"] == ["b"]
    assert "1 piece of furniture left out, because the height is not set." in building.notes


@pytest.mark.parametrize("kind", HEIGHTS)
@pytest.mark.parametrize("front", [None, 0.0, 90.0, 233.0])
def test_a_piece_stays_within_its_outline_and_height(kind, front):
    outline = box(1000, 500, 2000, 1300)
    if front == 233.0:
        outline = shapely.affinity.rotate(outline, front, origin="center")
    solid = built(furnished(piece("a", kind, outline, front)))["a"].solid
    assert solid.problems() == []
    assert solid.vertices[:, 2].min() == 0
    assert solid.vertices[:, 2].max() == HEIGHTS[kind]
    block = outline.area * HEIGHTS[kind]
    simple = kind in ("cabinet", "counter", "appliance", "shower", "other")
    if simple or (front is None and kind in ("bed", "sofa", "chair", "toilet")):
        assert solid.volume == pytest.approx(block)
    else:
        assert 0.05 * block < solid.volume < 0.95 * block


def test_the_back_is_on_the_other_side_of_the_front():
    plan = furnished(piece("a", "chair", box(1000, 500, 1500, 1000), front=0.0))
    building = build(plan)
    # The seat is there on both sides, and the back only on the left.
    points = np.array([[1020, 750, 420], [1480, 750, 420], [1020, 750, 850], [1480, 750, 850]])
    assert covering(building, points).tolist() == [1, 1, 1, 0]


def test_the_smaller_piece_keeps_its_place():
    plan = furnished(
        piece("counter", "counter", box(500, 500, 2500, 1100)),
        piece("sink", "basin", box(1500, 600, 2000, 1000), height=900.0),
        piece("table", "table", box(3200, 2000, 4200, 2800)),
        # Half under the table, with a seat below its top.
        piece("chair", "chair", box(3500, 1750, 3950, 2200), front=90.0),
    )
    items = built(plan)
    assert set(items) == {"counter", "sink", "table", "chair"}
    # The counter leaves the bowl of the sink empty.
    points = np.array([[1750, 800, 850], [1750, 800, 400], [1000, 800, 850]])
    assert covering(build(plan), points).tolist() == [0, 1, 1]
    whole = 2000 * 600 * 900
    assert items["counter"].solid.volume == pytest.approx(whole - 500 * 400 * 900)
    alone = built(furnished(plan.furniture[2]))["table"].solid.volume
    assert items["table"].solid.volume == pytest.approx(alone)


def random_room(seed: int) -> m.BuildingModel:
    rng = random.Random(seed)
    pieces = []
    for index in range(16):
        kind = rng.choice(list(HEIGHTS))
        angle = rng.choice([0.0, 90.0, 180.0, rng.uniform(0, 360)])
        width, depth = rng.uniform(300, 2200), rng.uniform(300, 1200)
        shape = shapely.affinity.rotate(box(0, 0, width, depth), angle)
        shape = shapely.affinity.translate(shape, rng.uniform(0, 4000), rng.uniform(0, 3500))
        front = rng.choice([None, (angle + 270) % 360])
        height = rng.choice([None, float(rng.randint(50, 2900))])
        pieces.append(piece(f"p{index}", kind, shape, front, height))
    center = (rng.uniform(1000, 4000), rng.uniform(1000, 3000))
    pieces.append(piece("round", "table", m.CircleShape(center=center, radius=500.0)))
    return furnished(*pieces, slab=200.0)


@pytest.mark.parametrize("seed", range(12))
def test_no_two_solids_share_a_place(seed):
    building = build(random_room(seed))
    rng = np.random.default_rng(seed)
    points = np.column_stack(
        [rng.uniform(0, 5000, 400), rng.uniform(0, 4000, 400), rng.uniform(1, 2000, 400)]
    )
    assert covering(building, points, strict=False).max() <= 1
    assert not [note for note in building.notes if "closed solid" in note]


def test_units_and_place_do_not_matter():
    plan = random_room(3)
    volume = sum(item.solid.volume for item in built(plan).values())
    by, factor = 4.5e6, 1 / 25.4

    def moved(point):
        return ((point[0] + by) * factor, point[1] * factor)

    def shape(old):
        if isinstance(old, m.CircleShape):
            return m.CircleShape(center=moved(old.center), radius=old.radius * factor)
        return m.PolygonShape(points=[moved(point) for point in old.points])

    inches = plan.model_copy(
        update={
            "unit": "in",
            "heights": scaled_heights(plan.heights, factor),
            "walls": [
                wall.model_copy(
                    update={
                        "start": moved(wall.start),
                        "end": moved(wall.end),
                        "thickness": wall.thickness * factor,
                    }
                )
                for wall in plan.walls
            ],
            "furniture": [
                item.model_copy(
                    update={
                        "shape": shape(item.shape),
                        "height": item.height and item.height * factor,
                    }
                )
                for item in plan.furniture
            ],
        }
    )
    total = sum(item.solid.volume for item in built(inches).values())
    assert total / factor**3 == pytest.approx(volume, rel=1e-5)
    assert math.isfinite(total)
