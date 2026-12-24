"""From lines to walls, openings and rooms: hand-made cases, then a sample of the evaluation."""

import math
from collections import Counter
from dataclasses import replace

import pytest
from ezdxf.document import Drawing
from shapely import Polygon

from app.detection.detect import detect
from app.pipeline import parse_drawing
from app.schemas import model as m
from evaluation.__main__ import STYLES, run
from evaluation.score import Score
from evaluation.stairs import detect_case, judge, random_case
from tests.conftest import SAMPLES


def line(doc: Drawing, start, end, layer="A-WALL") -> None:
    doc.modelspace().add_line(start, end, dxfattribs={"layer": layer})


def box(doc: Drawing, left, bottom, right, top, layer="A-WALL", hatch=False) -> None:
    points = [(left, bottom), (right, bottom), (right, top), (left, top)]
    if hatch:
        area = doc.modelspace().add_hatch(dxfattribs={"layer": layer})
        area.paths.add_polyline_path(points, is_closed=True)
        return
    doc.modelspace().add_lwpolyline(points, close=True, dxfattribs={"layer": layer})


def swing(doc: Drawing, hinge, radius, start, end, layer="A-DOOR") -> None:
    """A door leaf at the start angle, with an arc that ends on the wall."""
    doc.modelspace().add_arc(hinge, radius, start, end, dxfattribs={"layer": layer})


@pytest.fixture
def house(new_doc):
    """A room of 4 × 3 m inside walls of 200 mm, with a door in the lower wall."""

    def build(units=4, factor=1.0, layer="A-WALL") -> Drawing:
        doc = new_doc(units)

        def at(*values):
            return tuple(value * factor for value in values)

        box(doc, *at(0, 0, 4000, 3000), layer)
        for start, end in (
            ((-200, -200), (1000, -200)),
            ((1900, -200), (4200, -200)),
            ((4200, -200), (4200, 3200)),
            ((4200, 3200), (-200, 3200)),
            ((-200, 3200), (-200, -200)),
        ):
            line(doc, at(*start), at(*end), layer)
        # Cut the inner outline where the door is.
        doc.modelspace().query("LWPOLYLINE").first.dxf.layer = "Defpoints"
        for start, end in (
            ((0, 0), (1000, 0)),
            ((1900, 0), (4000, 0)),
            ((4000, 0), (4000, 3000)),
            ((4000, 3000), (0, 3000)),
            ((0, 3000), (0, 0)),
            ((1000, -200), (1000, 0)),
            ((1900, -200), (1900, 0)),
        ):
            line(doc, at(*start), at(*end), layer)
        swing(doc, at(1000, 0), 900 * factor, 0, 90)
        line(doc, at(1000, 0), at(1000, 900), "A-DOOR")
        text = doc.modelspace().add_text("BATH", height=150 * factor)
        text.set_placement(at(1800, 1500))
        return doc

    return build


def found(drawing, unit="mm", **options) -> m.DetectionResult:
    return detect(drawing, m.DetectionOptions(unit=unit, **options))


def issues(result: m.DetectionResult) -> list[str]:
    return [item.code for item in [*result.report.issues, *result.resolution.issues]]


# --- Walls ---


def test_a_room_with_a_door(house, parse):
    result = found(parse(house()))
    walls = result.model.walls
    assert len(walls) == 4
    assert {round(wall.thickness, 6) for wall in walls} == {200.0}
    corners = {
        tuple(round(c, 6) for c in point) for wall in walls for point in (wall.start, wall.end)
    }
    assert corners == {(-100, -100), (4100, -100), (4100, 3100), (-100, 3100)}
    assert issues(result) == []

    [door] = result.model.openings
    lower = next(wall for wall in walls if wall.id == door.wall_id)
    assert (door.kind, round(door.width, 6)) == ("door", 900.0)
    forward = lower.start[0] < lower.end[0]
    assert door.position == pytest.approx(1550 if forward else 2650)
    assert door.swing == m.Swing(
        hinge="start" if forward else "end", side="left" if forward else "right"
    )

    [room] = result.model.rooms
    [space] = result.resolution.rooms
    assert (room.name, space.room_id) == ("BATH", room.id)
    assert space.area == pytest.approx(12_000_000)
    assert {wall.exposure for wall in result.resolution.walls} == {"external"}


@pytest.mark.parametrize(("units", "unit", "mm"), [(5, "cm", 10), (6, "m", 1000), (1, "in", 25.4)])
def test_the_result_is_in_drawing_units(house, parse, units, unit, mm):
    result = found(parse(house(units, 1.0 / mm)), unit)
    assert {round(wall.thickness * mm, 3) for wall in result.model.walls} == {200.0}
    assert result.model.openings[0].width * mm == pytest.approx(900.0)
    assert result.model.unit == unit


def test_far_from_the_origin_nothing_is_lost(house, parse):
    doc = house()
    for entity in doc.modelspace():
        entity.translate(4_000_000_000, 5_000_000_000, 0)
    walls = found(parse(doc)).model.walls
    assert {round(wall.thickness, 3) for wall in walls} == {200.0}
    assert min(wall.start[0] for wall in walls) == pytest.approx(3_999_999_900, abs=0.001)


def test_no_height_is_ever_made_up(house, parse):
    model = found(parse(house())).model
    assert model.heights == m.Heights()
    assert {item.height for item in [*model.walls, *model.openings]} == {None}
    assert {item.sill for item in model.openings} == {None}


def test_a_shaft_between_two_walls_is_not_a_wall(new_doc, parse):
    doc = new_doc()
    # Three walls of 100 mm with 300 mm between them.
    for left in (0, 400, 800):
        box(doc, left, 0, left + 100, 5000)
    walls = found(parse(doc)).model.walls
    assert sorted(round(wall.start[0]) for wall in walls) == [50, 450, 850]
    assert {round(wall.thickness) for wall in walls} == {100}


def test_layers_of_a_wall_are_one_wall(new_doc, parse):
    doc = new_doc()
    for x in (0, 15, 115, 215, 315, 330):
        line(doc, (x, 0), (x, 6000))
    [wall] = found(parse(doc)).model.walls
    assert (round(wall.start[0]), round(wall.thickness)) == (165, 330)


def test_crossing_walls_stay_whole(new_doc, parse):
    doc = new_doc()
    # Drawn as a cross with open corners.
    for a, b in ((-3000, -100), (100, 3000)):
        for offset in (-100, 100):
            line(doc, (a, offset), (b, offset))
            line(doc, (offset, a), (offset, b))
    result = found(parse(doc))
    assert len(result.model.walls) == 2
    assert result.model.openings == []
    assert {round(math.dist(wall.start, wall.end)) for wall in result.model.walls} == {6000}


def test_a_corridor_is_not_an_opening(new_doc, parse):
    doc = new_doc()
    # Two walls that end at both sides of a corridor stay two walls.
    for y in (0, 2000):
        for offset in (0, 100):
            line(doc, (-4000, y + offset), (6000, y + offset))
    for x in (0, 100):
        line(doc, (x, -3000), (x, 0))
        line(doc, (x, 2100), (x, 5000))
    result = found(parse(doc))
    assert len(result.model.walls) == 4
    assert result.model.openings == []


def test_hatched_areas_without_outline_are_walls(new_doc, parse):
    doc = new_doc()
    box(doc, 0, 0, 5000, 300, hatch=True)
    box(doc, 0, 300, 300, 4000, hatch=True)
    walls = found(parse(doc)).model.walls
    assert {round(wall.thickness) for wall in walls} == {300}
    assert len(walls) == 2


def test_single_lines_have_no_thickness(new_doc, parse):
    doc = new_doc()
    for start, end in (((0, 0), (5000, 0)), ((5000, 0), (5000, 4000)), ((5000, 4000), (0, 4000))):
        line(doc, start, end)
    line(doc, (0, 4000), (0, 0))
    result = found(parse(doc))
    assert [wall.thickness for wall in result.model.walls] == [None] * 4
    assert "thickness_missing" in issues(result)
    # Without a thickness the room reaches to the lines, give or take a millimetre.
    assert result.resolution.rooms[0].area == pytest.approx(20_000_000, rel=0.002)


def test_curved_walls_are_reported(new_doc, parse):
    doc = new_doc()
    for radius in (3000, 3200):
        doc.modelspace().add_arc((0, 0), radius, 0, 90, dxfattribs={"layer": "A-WALL"})
    result = found(parse(doc))
    assert result.model.walls == []
    [issue] = result.report.issues
    assert issue.code == "curved_wall"
    assert math.hypot(*issue.location) == pytest.approx(3000, rel=0.1)


# --- As others draw ---
# Each of these comes from a real floor plan that was read wrongly.


def ring(doc: Drawing, points, layer="A-WALL") -> None:
    doc.modelspace().add_lwpolyline(points, close=True, dxfattribs={"layer": layer})


def test_a_wide_polyline_can_hold_a_point_twice(new_doc, parse):
    doc = new_doc()
    points = [(0, 0), (4000, 0), *[(4000, 1200)] * 2, (4000, 3000), (0, 3000), (0, 0)]
    doc.modelspace().add_lwpolyline(points, dxfattribs={"layer": "A-WALL", "const_width": 200})
    result = found(parse(doc))
    assert len(result.model.walls) == 4
    assert len(result.resolution.rooms) == 1


def test_a_pier_in_a_corner_does_not_open_the_room(new_doc, parse):
    doc = new_doc()
    box(doc, -200, -200, 5200, 4200)
    # The pier takes 500 × 600 mm of the corner, so that no wall has two faces there.
    ring(doc, [(0, 0), (5000, 0), (5000, 3400), (4500, 3400), (4500, 4000), (0, 4000)])
    result = found(parse(doc))
    assert len(result.resolution.rooms) == 1
    assert result.model.openings == []


def test_a_niche_is_not_an_opening(new_doc, parse):
    doc = new_doc()
    box(doc, -300, -300, 6300, 4300)
    niche = [(2000, 0), (2000, -100), (3200, -100), (3200, 0)]
    ring(doc, [(0, 0), *niche, (6000, 0), (6000, 4000), (0, 4000)])
    result = found(parse(doc))
    assert len(result.resolution.rooms) == 1
    assert result.model.openings == []


def test_a_wall_that_ends_short_of_the_next_one_stays_open(new_doc, parse):
    doc = new_doc()
    box(doc, -200, -200, 6200, 4200)
    box(doc, 0, 0, 6000, 4000)
    # The end of this wall is drawn with a line: the passage beside it is meant.
    box(doc, 3000, 0, 3100, 3200)
    result = found(parse(doc))
    assert len(result.resolution.rooms) == 1


@pytest.mark.parametrize("behind", [0, 40, 80])
def test_a_leaf_can_begin_behind_the_hinge(new_doc, parse, behind):
    doc = new_doc()
    for left, right in ((-2000, 0), (900, 4000)):
        box(doc, left, 0, right, 100)
    swing(doc, (0, 100), 900, 0, 90, "0")
    line(doc, (0, 100 - behind), (0, 1000), "0")
    [door] = found(parse(doc)).model.openings
    assert (door.kind, round(door.width), door.swing is not None) == ("door", 900, True)


def test_a_leaf_with_a_thickness_is_not_a_wall(house, parse):
    drawing = house(layer="0")
    drawing.modelspace().query("LINE[layer=='A-DOOR']").first.destroy()
    box(drawing, 1000, 0, 1050, 900, "0")
    drawing.modelspace().query("ARC").first.dxf.layer = "0"
    result = found(parse(drawing))
    assert len(result.model.walls) == 4
    assert [item.kind for item in result.model.openings] == ["door"]


def test_empty_squares_in_rows_are_columns(house, parse):
    drawing = house()
    for x in range(8000, 27000, 6000):
        for y in range(0, 13000, 6000):
            box(drawing, x, y, x + 400, y + 400, "0")
    columns = found(parse(drawing)).model.columns
    assert len(columns) == 12
    assert all("stand in rows" in item.source.evidence[0] for item in columns)


@pytest.mark.parametrize(
    "places",
    [
        # Chairs around a table, then lids of manholes that are in no line.
        [(8000, 0), (8600, 0), (9200, 0), (8000, 1500), (8600, 1500), (9200, 1500)],
        [(8000, 0), (13000, 4100), (19000, 1300), (22500, 9000), (27000, 5200)],
    ],
)
def test_other_equal_squares_are_no_columns(house, parse, places):
    drawing = house()
    for x, y in places:
        box(drawing, x, y, x + 400, y + 400, "0")
    assert found(parse(drawing)).model.columns == []


@pytest.mark.parametrize(
    ("layer", "kind"), [("A-HEADER", "opening"), ("A-GARAGE-DOOR", "door"), ("0", "window")]
)
def test_the_layer_says_what_lines_along_a_gap_are(new_doc, parse, layer, kind):
    doc = new_doc()
    for left, right in ((-3000, 0), (2000, 5000)):
        box(doc, left, 0, right, 200)
    for y in (0, 200):
        line(doc, (0, y), (2000, y), layer)
    [opening] = found(parse(doc)).model.openings
    assert (opening.kind, round(opening.width)) == (kind, 2000)


def test_many_unknown_blocks_on_a_layer_for_fixtures_are_lamps(house, parse):
    drawing = house()
    block = drawing.blocks.new("LT-7")
    block.add_lwpolyline([(0, 0), (600, 0), (600, 300), (0, 300)], close=True)
    for index in range(24):
        place = (6000 + 1500 * (index % 6), 1500 * (index // 6))
        drawing.modelspace().add_blockref("LT-7", place, dxfattribs={"layer": "Fixtures"})
    result = found(parse(drawing))
    assert result.model.furniture == []
    [issue] = result.report.issues
    assert issue.code == "furniture_left_out"
    assert "24 objects on “Fixtures” are probably lamps" in issue.message

    roles = m.Roles(layers={"Fixtures": "fixture"})
    result = found(parse(drawing), user_roles=roles)
    assert len(result.model.furniture) == 24


# --- Names of rooms ---


def write(doc: Drawing, *lines, at=(500, 1500), height=150, layer="A-TEXT") -> None:
    for index, text in enumerate(lines):
        place = (at[0], at[1] - 1.6 * height * index)
        item = doc.modelspace().add_text(text, height=height, dxfattribs={"layer": layer})
        item.set_placement(place)


def names(doc: Drawing, parse) -> list[str]:
    return [room.name for room in found(parse(doc)).model.rooms]


@pytest.fixture
def nameless(house):
    drawing = house()
    drawing.modelspace().query("TEXT").first.destroy()
    return drawing


@pytest.mark.parametrize(
    ("lines", "name"),
    [
        (["MASTER", "BEDROOM"], "MASTER BEDROOM"),
        (["ROOM FOR", "GUESTS"], "ROOM FOR GUESTS"),
        (["Wohn-", "zimmer"], "Wohnzimmer"),
        (["KITCHEN", "+0.00"], "KITCHEN"),
        (["LIVING", "h=2.60"], "LIVING"),
        (["WALK-IN CLOSET"], "WALK-IN CLOSET"),
        (["ATELIER"], "ATELIER"),
    ],
)
def test_names_on_two_lines(nameless, parse, lines, name):
    write(nameless, *lines)
    assert names(nameless, parse) == [name]


@pytest.mark.parametrize(
    "text", ["KP2", "FLT-F1D", "GAS UNIT IN ATTIC", "AND WALL BETWEEN GARAGE AND", "SEE DETAIL"]
)
def test_devices_and_notes_are_no_names(nameless, parse, text):
    write(nameless, text)
    assert names(nameless, parse) == []


def test_a_word_that_stands_everywhere_is_no_name(nameless, parse):
    write(nameless, "DAC")
    assert names(nameless, parse) == ["DAC"]
    for index in range(4):
        write(nameless, "DAC", at=(9000 + 3000 * index, 0))
    assert names(nameless, parse) == []


def test_the_number_of_a_room_is_its_name(nameless, parse):
    nameless.modelspace().add_mtext("RM.\\P101", dxfattribs={"insert": (800, 1500)})
    assert names(nameless, parse) == ["RM. 101"]


def test_the_number_in_a_tag_of_a_room_is_its_name(nameless, parse):
    write(nameless, "7", at=(2500, 500))
    tag = nameless.blocks.new("Room tag")
    tag.add_lwpolyline([(-300, -150), (300, -150), (300, 150), (-300, 150)], close=True)
    tag.add_text("101", height=150)
    nameless.modelspace().add_blockref("Room tag", (1500, 1500))
    assert names(nameless, parse) == ["101"]


# --- Doubts ---


def test_a_door_away_from_any_wall_is_reported(house, parse):
    doc = house()
    swing(doc, (20_000, 0), 900, 0, 90)
    line(doc, (20_000, 0), (20_000, 900), "A-DOOR")
    result = found(parse(doc))
    assert len(result.model.openings) == 1
    [issue] = result.report.issues
    assert (issue.code, issue.location) == ("door_without_wall", (20_000.0, 0.0))


# --- Names ---


def test_unknown_layers_are_guessed_and_asked_about(house, parse):
    result = found(parse(house(layer="X-17")))
    assert len(result.model.walls) == 4
    assert result.report.guessed_wall_layers is True
    assert result.report.wall_layers == ["X-17"]
    assert max(wall.source.confidence for wall in result.model.walls) < 0.8
    question = next(item for item in result.questions if item.name == "X-17")
    assert (question.kind, question.contents) == ("layer", {"line": 12})
    # The AI only sees names and counts.
    assert "4000" not in result.questions[0].model_dump_json()


def test_roles_come_from_the_user_then_the_name_then_the_ai(house, parse):
    drawing = parse(house(layer="X-17"))
    ai = m.Roles(layers={"X-17": "wall", "A-DOOR": "furniture"})
    result = found(drawing, ai_roles=ai)
    roles = {item.name: (item.role, item.origin) for item in result.report.roles}
    assert roles["X-17"] == ("wall", "ai")
    assert roles["A-DOOR"] == ("door", "name")
    assert {wall.source.method for wall in result.model.walls} == {"ai"}
    assert result.report.guessed_wall_layers is False
    assert "X-17" not in {item.name for item in result.questions}

    user = m.Roles(layers={"X-17": "furniture"})
    result = found(drawing, user_roles=user, ai_roles=ai)
    assert result.model.walls == []
    assert {item.name: item.origin for item in result.report.roles}["X-17"] == "user"


def test_blocks_that_their_layer_explains_are_not_asked_about(apartment):
    # Door blocks named after their width on the door layer, and the ticks of dimensions.
    assert {"D900", "_ARCHTICK"} <= {
        entity.block for entity in apartment.entities if entity.type == "insert"
    }
    result = detect(apartment, m.DetectionOptions(unit="mm"))
    assert result.questions == []
    counts = {item.name: item.count for item in result.report.roles if item.kind == "block"}
    assert counts["_ARCHTICK"] == 0
    assert counts["D900"] == 3


def test_what_the_user_says_about_a_layer_beats_the_names_of_its_blocks(apartment):
    def kinds(**roles):
        options = m.DetectionOptions(unit="mm", user_roles=m.Roles(**roles))
        return Counter(opening.kind for opening in detect(apartment, options).model.openings)

    assert kinds() == {"door": 5, "window": 5}
    blocks = {
        entity.block: "window"
        for entity in apartment.entities
        if entity.type == "insert" and entity.layer == "A-GLAZ"
    }
    assert blocks
    # The gaps remain, but nothing explains them any more.
    assert kinds(layers={"A-GLAZ": "furniture"}) == {"door": 5, "opening": 5}
    # What the user says about a block is more precise than what they say about its layer.
    assert kinds(layers={"A-GLAZ": "furniture"}, blocks=blocks) == {"door": 5, "window": 5}
    # A layer for walls can hold doors as well.
    assert kinds(layers={"A-GLAZ": "wall"})["window"] == 5


def test_the_answer_of_the_ai_cannot_add_layers(house, parse):
    result = found(parse(house()), ai_roles=m.Roles(layers={"made up": "wall"}))
    assert "made up" not in {item.name for item in result.report.roles}
    assert len(result.model.walls) == 4


# --- Whole drawings ---


def test_empty_and_unusable_drawings(new_doc, parse):
    doc = new_doc()
    doc.modelspace().add_text("Nothing here")
    result = found(parse(doc))
    assert (result.model.walls, result.model.rooms) == ([], [])


def test_detection_is_repeatable(apartment):
    first, second = (found(apartment).model_dump(exclude={"report"}) for _ in range(2))
    assert first == second


@pytest.mark.parametrize("sample", ["apartment", "messy"])
def test_samples(request, sample):
    drawing = request.getfixturevalue(sample)
    result = found(drawing, drawing.units.value or "mm")
    assert len(result.model.walls) >= 4
    ids = {entity.id for entity in drawing.entities}
    used = {source for wall in result.model.walls for source in wall.source.entity_ids}
    assert used
    assert used <= ids


@pytest.mark.parametrize("style", STYLES)
def test_random_plans(style):
    """A small part of `python -m evaluation`, with limits a little below what it measures."""
    hard = style in ("one layer, all loose", "one layer, plain lines")
    total = Score()
    for seed in range(5001, 5007):
        total += run(style, seed)[2]
    assert min(total.walls.recall, total.walls.precision) >= (0.95 if hard else 0.99)
    assert min(total.openings.recall, total.openings.precision) >= (0.9 if hard else 0.97)
    # Without a thickness, the area of a small room is too large to count as right.
    rough = hard or style == "single lines"
    assert min(total.rooms.recall, total.rooms.precision) >= (0.7 if rough else 0.9)


# --- Stairs ---


@pytest.mark.parametrize("first", range(0, 120, 10))
def test_stairs_are_found_however_they_are_drawn(tmp_path, first):
    for seed in range(first, first + 10):
        case = random_case(seed)
        found = judge(case, detect_case(case, tmp_path).model)
        assert found.pop("form") == "right", seed
        # Nothing in the drawing says which way is up: then the result does not claim to know.
        direction = "missing" if case.sign == "none" else "right"
        assert found == {"direction": direction} | ({"landing": "right"} if case.landings else {})


def test_an_arrow_alone_is_only_a_suggestion(tmp_path):
    case = next(case for case in map(random_case, range(99)) if case.sign == "arrow")
    alone = detect_case(case, tmp_path).model.stairs[0]
    said = detect_case(replace(case, sign="up"), tmp_path).model.stairs[0]
    assert (alone.up, said.up) == ("forward", "forward")
    assert alone.source.confidence < 0.7 <= said.source.confidence
    assert "In most countries, it points up" in " ".join(alone.source.evidence)


def test_the_stair_of_the_sample_house():
    drawing = parse_drawing(SAMPLES / "house.dxf")
    result = detect(drawing, m.DetectionOptions(unit="m"))
    assert (result.resolution.issues, result.report.issues) == ([], [])
    (stair,) = result.model.stairs
    assert [flight.risers for flight in stair.flights] == [8, 8]
    assert stair.flights[0].start == pytest.approx((5.1, 4.2))
    assert stair.flights[1].end == pytest.approx((4.0, 4.2))
    # The landing reaches the wall behind it, although there is a window.
    assert Polygon(stair.landings[0]).bounds == pytest.approx((3.5, 6.16, 5.6, 7.26))
    assert stair.up == "forward"


def test_a_wall_can_be_the_first_step_and_stays_a_wall():
    """The stair starts at the face of a wall, and no layer says what is what."""
    _, _, score, _ = run("codes, outlines", 1031)
    assert score.stairs.found == score.stairs.expected == 1
    assert score.walls.recall > 0.99
