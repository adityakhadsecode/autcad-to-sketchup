import pytest

from app.detection.layer_names import classify_layer_name


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("WALL", "wall"),
        ("A-WALL-FULL", "wall"),
        ("Walls_External", "wall"),
        ("EXTWALL", "wall"),
        ("wall1", "wall"),
        ("ExternalWalls", "wall"),
        ("MUROS", "wall"),
        ("Wände", "wall"),
        ("floorplan.dwg|A-WALL", "wall"),
        ("A-DOOR", "door"),
        ("Türen", "door"),
        ("A-GLAZ", "window"),
        ("Fenêtres", "window"),
        ("S-COLS", "column"),
        ("A-FLOR-STRS", "stair"),
        ("First floor walls", "wall"),
        ("A-FLOR", "slab"),
        ("A-ANNO-DIMS", "dimension"),
        ("A-WALL-PATT", "hatch"),
        ("A-DOOR-IDEN", "text"),
        ("Defpoints", "dimension"),
        ("DOORS-WINDOWS", None),
        ("0", None),
        ("Layer1", None),
        ("", None),
    ],
)
def test_hint(name, expected):
    assert classify_layer_name(name)[0] == expected


def test_ambiguous_name_keeps_its_evidence():
    assert classify_layer_name("DOORS-WINDOWS") == (None, ["doors", "windows"])


@pytest.mark.parametrize(
    ("name", "category"),
    [
        ("Beds", "furniture"),
        ("Stühle", "furniture"),
        ("Kitchen Sinks", "fixture"),
        # A schedule, or the lights of an electrical plan.
        ("TABLE", None),
        ("E-LIT", None),
    ],
)
def test_layers_named_after_objects(name, category):
    assert classify_layer_name(name)[0] == category
