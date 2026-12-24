import math

import pytest
from ezdxf import bbox
from ezdxf.math import Matrix44, Vec3

from app.errors import ProcessingError
from tests.conftest import by_type, issue


def test_coordinates_survive_exactly(new_doc, parse):
    """Survey coordinates in the millions must not lose a digit."""
    doc = new_doc(units=6)
    start, end = (500123.456789, 4649776.123456), (500135.987654321, 4649776.123456)
    doc.modelspace().add_line(start, end)
    line = parse(doc).entities[0]
    assert (line.start, line.end) == (start, end)


def test_closed_polyline(new_doc, parse):
    doc = new_doc()
    points = [(0, 0), (5000, 0), (5000, 200), (0, 200)]
    doc.modelspace().add_lwpolyline(points, close=True, dxfattribs={"layer": "WALL"})
    wall = parse(doc).entities[0]
    assert (wall.type, wall.layer, wall.closed, wall.closure) == ("polyline", "WALL", True, "flag")
    assert wall.coordinates == points
    assert wall.bulges is None


def test_repeated_closing_vertex_is_a_closed_outline(new_doc, parse):
    doc = new_doc()
    doc.modelspace().add_lwpolyline([(0, 0), (100, 0), (100, 100), (0, 0)])
    outline = parse(doc).entities[0]
    assert (outline.closed, outline.closure) == (True, "coincident")
    assert outline.coordinates == [(0, 0), (100, 0), (100, 100)]


def test_wide_polyline_keeps_its_width(new_doc, parse):
    doc = new_doc()
    doc.modelspace().add_lwpolyline([(0, 0), (4000, 0)], dxfattribs={"const_width": 230})
    assert parse(doc).entities[0].width == 230


def test_old_style_polyline_with_bulge(new_doc, parse):
    doc = new_doc(version="R12")
    doc.modelspace().add_polyline2d([(0, 0, 1.0), (100, 0, 0.0)], format="xyb")
    polyline = parse(doc).entities[0]
    assert polyline.coordinates == [(0, 0), (100, 0)]
    assert polyline.bulges == [1.0, 0.0]


def test_flat_blocks_without_height_scale(new_doc, parse):
    """Some programs write a height scale of zero. In a plan, the height does not matter."""
    doc = new_doc()
    doc.blocks.new("LEAF").add_line((0, 0), (900, 0))
    flat = {"xscale": 2, "yscale": 2, "zscale": 0}
    doc.blocks.new("DOOR").add_blockref("LEAF", (0, 100), dxfattribs=flat)
    doc.modelspace().add_blockref("DOOR", (1000, 0), dxfattribs=flat)
    drawing = parse(doc)
    assert by_type(drawing, "line")[0].end == pytest.approx((1000 + 4 * 900, 200))
    assert issue(drawing, "invalid_geometry") is None


def test_object_that_cannot_be_converted_does_not_stop_the_file(new_doc, parse, monkeypatch):
    """Files come from many programs, and each finds its own way to break the rules."""

    def broken(*_args):
        raise ValueError("not what the file promised")

    monkeypatch.setattr("app.parsers.extract.Extractor._circle", broken)
    doc = new_doc()
    block = doc.blocks.new("LAMP")
    block.add_circle((0, 0), 50)
    block.add_line((0, 0), (50, 0))
    doc.modelspace().add_blockref("LAMP", (100, 0))
    drawing = parse(doc)
    assert [entity.type for entity in drawing.entities] == ["insert", "line"]
    assert drawing.entities[0].child_count == 1
    assert issue(drawing, "invalid_geometry") is not None


def test_insert_is_kept_and_expanded(new_doc, parse):
    doc = new_doc()
    block = doc.blocks.new("DOOR", base_point=(10, 0))
    block.add_line((10, 0), (910, 0))
    block.add_line((10, 0), (10, 50), dxfattribs={"layer": "A-HARDWARE"})
    insert = doc.modelspace().add_blockref(
        "DOOR", (1000, 2000), dxfattribs={"layer": "A-DOOR", "rotation": 90}
    )
    insert.add_attrib("MARK", "D1", (0, 0), dxfattribs={"height": 100})
    drawing = parse(doc)

    door = by_type(drawing, "insert")[0]
    assert (door.block, door.position, door.child_count) == ("DOOR", (1000, 2000), 3)
    assert door.rotation == pytest.approx(90)
    assert door.attributes == {"MARK": "D1"}

    leaf, hardware = by_type(drawing, "line")
    assert leaf.parent == hardware.parent == door.id
    assert leaf.start == pytest.approx((1000, 2000))
    assert leaf.end == pytest.approx((1000, 2900))
    # Content on layer 0 takes the layer of the insert; other content keeps its own.
    assert (leaf.layer, hardware.layer) == ("A-DOOR", "A-HARDWARE")


def test_mirrored_insert(new_doc, parse):
    doc = new_doc()
    doc.blocks.new("DOOR").add_arc((0, 0), 900, 0, 90)
    doc.modelspace().add_blockref("DOOR", (0, 0), dxfattribs={"xscale": -1})
    drawing = parse(doc)
    arc = by_type(drawing, "arc")[0]
    assert (arc.start_angle % 360, arc.end_angle % 360) == pytest.approx((90, 180))
    insert = by_type(drawing, "insert")[0]
    assert math.prod(insert.scale) == pytest.approx(-1)


def test_unevenly_scaled_arc_becomes_an_ellipse(new_doc, parse):
    doc = new_doc()
    doc.blocks.new("ARC").add_arc((0, 0), 100, 0, 180)
    doc.modelspace().add_blockref("ARC", (0, 0), dxfattribs={"xscale": 3})
    drawing = parse(doc)
    assert drawing.extents.min == pytest.approx((-300, 0), abs=1e-6)
    assert drawing.extents.max == pytest.approx((300, 100), abs=1e-6)


def test_nested_inserts_match_ezdxf(new_doc, parse):
    """Two levels of rotated and scaled blocks, compared with ezdxf's own bounding box."""
    doc = new_doc()
    inner = doc.blocks.new("INNER")
    inner.add_lwpolyline([(0, 0), (100, 0, 0, 0, 0.5), (100, 60)], close=True)
    outer = doc.blocks.new("OUTER", base_point=(5, 5))
    outer.add_blockref("INNER", (50, 20), dxfattribs={"rotation": 30, "xscale": 2, "yscale": 2})
    doc.modelspace().add_blockref("OUTER", (1000, -400), dxfattribs={"rotation": 200})
    drawing = parse(doc)
    expected = bbox.extents(doc.modelspace())
    assert drawing.extents.min == pytest.approx(tuple(expected.extmin)[:2], abs=0.1)
    assert drawing.extents.max == pytest.approx(tuple(expected.extmax)[:2], abs=0.1)
    outer_insert, inner_insert = by_type(drawing, "insert")
    assert inner_insert.parent == outer_insert.id


def test_array_insert_is_expanded(new_doc, parse):
    doc = new_doc()
    doc.blocks.new("COL").add_circle((0, 0), 150)
    attribs = {"row_count": 2, "column_count": 3, "row_spacing": 4000, "column_spacing": 5000}
    doc.modelspace().add_blockref("COL", (0, 0), dxfattribs=attribs)
    centers = {circle.center for circle in by_type(parse(doc), "circle")}
    assert centers == {(x, y) for x in (0, 5000, 10000) for y in (0, 4000)}


def test_arc_drawn_upside_down(new_doc, parse):
    """Extrusion (0, 0, -1) is what AutoCAD writes after MIRROR."""
    doc = new_doc()
    arc = doc.modelspace().add_arc((100, 50), 10, 0, 90, dxfattribs={"extrusion": (0, 0, -1)})
    result = parse(doc).entities[0]
    assert result.center == pytest.approx((-100, 50))
    assert (result.start_angle, result.end_angle) == pytest.approx((90, 180))
    assert Vec3(arc.start_point).isclose((-110, 50))


def test_tilted_circle_is_projected(new_doc, parse):
    doc = new_doc()
    circle = doc.modelspace().add_circle((0, 0), 100)
    circle.transform(Matrix44.x_rotate(math.radians(60)))
    outline = parse(doc).entities[0]
    assert outline.type == "polyline"
    ys = [y for _, y in outline.coordinates]
    assert (min(ys), max(ys)) == pytest.approx((-50, 50), abs=0.5)


def test_dimension_reports_measurement_and_override(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_linear_dim(base=(0, 500), p1=(0, 0), p2=(3600, 0)).render()
    msp.add_linear_dim(base=(0, 900), p1=(0, 0), p2=(3600, 0), text="3500").render()
    plain, overridden = by_type(parse(doc), "dimension")
    assert (plain.kind, plain.text_override) == ("linear", None)
    assert plain.measurement == pytest.approx(3600)
    assert (overridden.measurement, overridden.text_override) == (pytest.approx(3600), "3500")
    assert plain.child_count > 0


def test_text_is_decoded_and_aligned(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_text("%%c20 @ 150", height=100, dxfattribs={"rotation": 45})
    msp.add_mtext(
        r"{\fArial|b1;KITCHEN}\P3.0 x 2.4", dxfattribs={"char_height": 200, "attachment_point": 5}
    )
    text, mtext = by_type(parse(doc), "text")
    assert (text.text, text.rotation) == ("Ø20 @ 150", pytest.approx(45))
    assert (mtext.text, mtext.halign, mtext.valign) == ("KITCHEN\n3.0 x 2.4", "center", "middle")


def test_colours_resolve_through_blocks(new_doc, parse):
    doc = new_doc()
    block = doc.blocks.new("B")
    block.add_line((0, 0), (1, 0), dxfattribs={"color": 0})  # by block
    block.add_line((0, 1), (1, 1), dxfattribs={"color": 256})  # by layer
    block.add_line((0, 2), (1, 2), dxfattribs={"true_color": 0x336699})
    doc.modelspace().add_blockref("B", (0, 0), dxfattribs={"color": 1})
    assert [line.color for line in by_type(parse(doc), "line")] == ["#ff0000", None, "#336699"]


def test_layer_names_ignore_case(new_doc, parse):
    doc = new_doc()
    doc.layers.add("A-Wall", color=3)
    doc.modelspace().add_line((0, 0), (1000, 0), dxfattribs={"layer": "a-WALL"})
    drawing = parse(doc)
    assert drawing.entities[0].layer == "A-Wall"
    layer = next(item for item in drawing.layers if item.name == "A-Wall")
    assert (layer.entity_count, layer.color, layer.category_hint) == (1, "#00ff00", "wall")


def test_hidden_visibility_states_of_dynamic_blocks_are_dropped(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_line((0, 0), (1000, 0))
    msp.add_line((0, 10), (1000, 10), dxfattribs={"invisible": 1})
    drawing = parse(doc)
    assert len(drawing.entities) == 1
    assert drawing.stats.skipped == {"(invisible)": 1}
    assert issue(drawing, "unsupported_entities") is None


def test_unsupported_types_are_reported_not_hidden(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_line((0, 0), (1000, 0))
    msp.add_ray((0, 0), (1, 0))
    found = issue(parse(doc), "unsupported_entities")
    assert found.count == 1
    assert "RAY (1)" in found.message


def test_external_reference_is_reported(new_doc, parse):
    doc = new_doc()
    doc.modelspace().add_line((0, 0), (5000, 0))
    doc.add_xref_def("C:/clients/secret/site.dwg", "SITE")
    doc.modelspace().add_blockref("SITE", (0, 0))
    found = issue(parse(doc), "external_references")
    assert "SITE" in found.message
    assert "clients" not in found.message


def test_empty_drawing(new_doc, parse):
    with pytest.raises(ProcessingError) as error:
        parse(new_doc())
    assert error.value.code == "empty_drawing"


def test_drawing_on_a_layout_sheet_explains_itself(new_doc, parse):
    doc = new_doc()
    doc.layout("Layout1").add_line((0, 0), (1, 1))
    with pytest.raises(ProcessingError, match="Model space is empty"):
        parse(doc)


def test_block_bomb_stops_at_the_limit(new_doc, parse):
    """Ten levels of ten inserts: 10^10 lines from a file of a few kilobytes."""
    doc = new_doc()
    doc.blocks.new("L0").add_line((0, 0), (1, 0))
    for level in range(1, 11):
        block = doc.blocks.new(f"L{level}")
        for index in range(10):
            block.add_blockref(f"L{level - 1}", (index, 0))
    doc.modelspace().add_blockref("L10", (0, 0))
    with pytest.raises(ProcessingError) as error:
        parse(doc, max_entities=5000)
    assert error.value.code == "too_complex"


def test_array_bomb_stops_at_the_limit(new_doc, parse):
    doc = new_doc()
    doc.blocks.new("B").add_line((0, 0), (1, 0))
    attribs = {"row_count": 30000, "column_count": 30000, "row_spacing": 1, "column_spacing": 1}
    doc.modelspace().add_blockref("B", (0, 0), dxfattribs=attribs)
    with pytest.raises(ProcessingError) as error:
        parse(doc, max_entities=5000)
    assert error.value.code == "too_complex"


def test_block_that_contains_itself(new_doc, parse):
    doc = new_doc()
    block = doc.blocks.new("LOOP")
    block.add_line((0, 0), (1, 0))
    block.add_blockref("LOOP", (1, 1))
    doc.modelspace().add_blockref("LOOP", (0, 0))
    doc.modelspace().add_line((0, 0), (5000, 0))
    try:
        drawing = parse(doc)  # ezdxf may break the cycle while auditing ...
    except ProcessingError as error:
        assert error.code == "too_complex"  # ... otherwise the depth limit does
    else:
        assert len(drawing.entities) < 10


def test_mtext_keeps_the_width_at_which_it_wraps(new_doc, parse):
    doc = new_doc()
    msp = doc.modelspace()
    msp.add_mtext("All sizes to be checked on site.", dxfattribs={"char_height": 100, "width": 900})
    msp.add_mtext("No limit", dxfattribs={"char_height": 100})
    limited, unlimited = by_type(parse(doc), "text")
    assert limited.wrap_width == 900
    assert unlimited.wrap_width is None


@pytest.mark.parametrize(
    ("block", "expected"),
    [
        # Position of the text's lower left corner is (40, 40) in the block.
        ({}, ((1040, 1040), 0, "left", "baseline")),
        # Mirrored left to right: the box now extends to the left of the position.
        ({"xscale": -1}, ((960, 1040), 0, "right", "baseline")),
        # Mirrored top to bottom: the box now lies below the position.
        ({"yscale": -1}, ((1040, 960), 0, "left", "top")),
        # A plain rotation by 180 degrees is not mirrored, and stays upside down as drawn.
        ({"xscale": -1, "yscale": -1}, ((960, 960), 180, "left", "baseline")),
        ({"rotation": 90, "xscale": -1}, ((960, 960), 90, "right", "baseline")),
    ],
)
def test_text_in_mirrored_blocks_is_readable_and_in_the_same_place(new_doc, parse, block, expected):
    doc = new_doc()
    tag = doc.blocks.new("TAG")
    tag.add_text("D1", height=80).set_placement((40, 40))
    doc.modelspace().add_blockref("TAG", (1000, 1000), dxfattribs=block)
    (text,) = by_type(parse(doc), "text")
    position, rotation, halign, valign = expected
    assert text.position == pytest.approx(position)
    assert abs(text.rotation) == pytest.approx(rotation)
    assert (text.halign, text.valign) == (halign, valign)


def test_mtext_columns_are_read_completely(new_doc, parse):
    doc = new_doc()
    doc.modelspace().add_mtext_static_columns(
        ["first column", "second column"], width=500, gutter_width=50, height=900
    )
    (text,) = by_type(parse(doc), "text")
    assert text.text == "first column second column"
    assert text.wrap_width == 500
