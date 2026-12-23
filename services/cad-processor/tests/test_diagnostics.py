import pytest

from tests.conftest import by_type, issue


def lines(doc, *pairs, **attribs):
    for start, end in pairs:
        doc.modelspace().add_line(start, end, dxfattribs=attribs)


def test_messy_sample_reports_each_planted_problem(messy):
    assert {item.code: item.count for item in messy.issues} == {
        "units_unconfirmed": 1,
        "endpoint_gap": 1,
        "open_outline": 1,
        "self_intersecting": 1,
        "invalid_geometry": 1,
        "nonzero_elevation": 1,
        "duplicate_geometry": 2,
        "overlapping_lines": 1,
    }


def test_clean_sample_has_no_geometry_problems(apartment):
    assert [item.code for item in apartment.issues] == ["hidden_layers"]


def test_duplicates_ignore_direction_and_type_but_not_layer(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    lines(doc, ((0, 0), (5000, 0)), ((5000, 0), (0, 0)))
    msp.add_lwpolyline([(0, 0), (5000, 0)])
    lines(doc, ((0, 0), (5000, 0)), layer="OTHER")
    drawing = parse(doc)
    first, reverse, polyline, other = drawing.entities
    assert reverse.duplicate_of == polyline.duplicate_of == first.id
    assert first.duplicate_of is other.duplicate_of is None
    assert issue(drawing, "duplicate_geometry").count == 2


def test_duplicate_outline_may_start_at_another_vertex(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    ring = [(0, 0), (4000, 0), (4000, 3000), (0, 3000)]
    msp.add_lwpolyline(ring, close=True)
    msp.add_lwpolyline(ring[2:] + ring[:2], close=True)
    msp.add_lwpolyline(ring[::-1], close=True)
    assert [item.duplicate_of for item in parse(doc).entities] == [None, "e1", "e1"]


def test_mirrored_bulges_are_not_duplicates(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_lwpolyline([(0, 0, 0.5), (4000, 0, 0)], format="xyb")
    msp.add_lwpolyline([(0, 0, -0.5), (4000, 0, 0)], format="xyb")
    msp.add_lwpolyline([(4000, 0, -0.5), (0, 0, 0)], format="xyb")  # first one, backwards
    assert [item.duplicate_of for item in parse(doc).entities] == [None, None, "e1"]


def test_noise_in_the_last_digits_is_still_a_duplicate(new_doc, parse):
    doc = new_doc()
    lines(doc, ((0, 0), (5000, 2500)), ((1e-9, -1e-9), (5000.000000001, 2499.999999999)))
    assert issue(parse(doc), "duplicate_geometry").count == 1


def test_repeated_block_counts_once(new_doc, parse):
    doc = new_doc()
    block = doc.blocks.new("DOOR")
    block.add_line((0, 0), (900, 0))
    block.add_arc((0, 0), 900, 0, 90)
    for _ in range(2):
        doc.modelspace().add_blockref("DOOR", (1000, 1000))
    drawing = parse(doc)
    assert issue(drawing, "duplicate_geometry").count == 1
    assert sum(item.duplicate_of is not None for item in drawing.entities) == 3


@pytest.mark.parametrize("angle_end", [(6000, 0), (0, 6000), (6000, 3500), (-6000, 3500)])
def test_partial_overlap_at_any_angle(new_doc, parse, angle_end):
    x, y = angle_end
    doc = new_doc()
    lines(doc, ((0, 0), (x, y)), ((x / 2, y / 2), (x * 1.5, y * 1.5)))
    found = issue(parse(doc), "overlapping_lines")
    assert found.count == 1
    assert found.locations[0] == pytest.approx((x * 0.75, y * 0.75), abs=0.1)


def test_touching_and_parallel_lines_do_not_overlap(new_doc, parse):
    doc = new_doc()
    lines(doc, ((0, 0), (5000, 0)), ((5000, 0), (9000, 0)), ((0, 115), (9000, 115)))
    assert issue(parse(doc), "overlapping_lines") is None


def test_gap_uses_the_drawing_unit(new_doc, parse):
    """4 mm is a gap whether the drawing is in millimetres or in metres; 50 mm never is."""
    for units, scale in ((4, 1.0), (6, 0.001)):
        for gap, expected in ((4, True), (50, False)):
            doc = new_doc(units=units)
            corner = 5000 * scale
            lines(doc, ((0, 0), (corner, 0)), ((corner, gap * scale), (corner, 4 * corner)))
            found = issue(parse(doc), "endpoint_gap")
            assert (found is not None) is expected, (units, gap)


def test_connected_corner_is_not_a_gap(new_doc, parse):
    doc = new_doc()
    lines(doc, ((0, 0), (5000, 0)), ((5000, 0), (5000, 4000)))
    assert issue(parse(doc), "endpoint_gap") is None


def test_diagnostics_never_move_geometry(messy):
    """The planted 3-unit gap must still be there."""
    location = issue(messy, "endpoint_gap").locations[0]
    ends = [point for line in by_type(messy, "line") for point in (line.start, line.end)]
    near = {
        point for point in ends if abs(point[0] - location[0]) + abs(point[1] - location[1]) < 4
    }
    assert len(near) == 2
