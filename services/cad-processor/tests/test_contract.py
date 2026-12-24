"""Real output must satisfy the JSON Schemas generated from the TypeScript definitions."""

import json
import os

import pytest
from jsonschema import Draft202012Validator

from app.detection.detect import detect
from app.errors import ErrorCode
from app.exporters.glb import write_glb
from app.geometry.building import build
from app.geometry.plan import resolve
from app.job import COMMANDS
from app.pipeline import parse_drawing, summarize
from app.schemas.model import DetectionOptions, Finishes, Heights, Material, Roof
from tests.conftest import REPO, SAMPLES
from tests.test_building import column, with_heights
from tests.test_plan import house, model, opening, wall
from tests.test_stairs import flight, stair

SHARED = REPO / "packages" / "shared"


def validator(name: str) -> Draft202012Validator:
    schema = json.loads((SHARED / "json-schema" / name).read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


@pytest.mark.parametrize("sample", ["apartment", "messy"])
def test_output_matches_the_shared_schema(sample):
    drawing = parse_drawing(SAMPLES / f"{sample}.dxf")
    document = json.loads(drawing.model_dump_json())
    errors = [error.message for error in validator("drawing-ir.schema.json").iter_errors(document)]
    assert errors == []
    summary = json.loads(summarize(drawing, 12).model_dump_json())
    assert list(validator("drawing-summary.schema.json").iter_errors(summary)) == []


def test_samples_cover_the_common_entity_types():
    """Otherwise the test above would prove little."""
    drawing = parse_drawing(SAMPLES / "apartment.dxf")
    assert set(drawing.stats.entities) >= {
        "line",
        "polyline",
        "arc",
        "circle",
        "ellipse",
        "text",
        "hatch",
        "insert",
        "dimension",
    }


@pytest.mark.parametrize("sample", ["apartment", "messy"])
def test_detection_matches_the_shared_schema(sample):
    drawing = parse_drawing(SAMPLES / f"{sample}.dxf")
    # Unnamed layers, so that questions are part of the answer as well.
    drawing = drawing.model_copy(
        update={
            "layers": [layer.model_copy(update={"category_hint": None}) for layer in drawing.layers]
        }
    )
    options = DetectionOptions(unit=drawing.units.value or "mm")
    assert list(validator("detection-options.schema.json").iter_errors(dumped(options))) == []
    result = dumped(detect(drawing, options))
    errors = validator("detection-result.schema.json").iter_errors(result)
    assert [error.message for error in errors] == []
    assert list(validator("building-model.schema.json").iter_errors(result["model"])) == []


def test_build_summary_matches_the_shared_schema(tmp_path):
    window = opening("w", "o0", 1500, 1200, "window")
    building_model = model([*house(), wall("thin", (9000, 0), (9000, 900))], [window])
    heights = Heights(wall=3000, window_sill=900, window_head=2100, slab=200)
    source, target = tmp_path / "model.json", tmp_path / "model.glb"
    source.write_text(building_model.model_copy(update={"heights": heights}).model_dump_json())
    summary = COMMANDS["build"](source, target)
    assert summary["notes"]
    errors = validator("solid-summary.schema.json").iter_errors(summary)
    assert [error.message for error in errors] == []
    data = target.read_bytes()
    nodes = json.loads(data[20 : 20 + int.from_bytes(data[12:16], "little")])["nodes"]
    extras = [node["extras"] for node in nodes if "mesh" in node]
    assert any("openings" in item for item in extras)
    checked = validator("solid-extras.schema.json")
    assert [error.message for item in extras for error in checked.iter_errors(item)] == []


def test_the_web_app_is_tested_with_a_current_file(tmp_path):
    """To write the file of the viewer tests again: UPDATE_FIXTURES=1 pytest -k current_file"""
    # At survey coordinates, so that the file is moved by whole kilometres.
    x, y = 447_123_456.0, 5_412_987_654.0
    openings = [
        opening("door", "inner", 1000, 900),
        opening("window", "o0", 1500, 1200, "window"),
    ]
    plan = with_heights(
        model(house((x, y)), openings, [column("post", x + 1500, y + 2000)]),
        slab=200,
        stair=2800,
        stair_slab=150,
    )
    flights = [
        flight((x + 2200, y + 500), (x + 2200, y + 2180), width=800, risers=8),
        flight((x + 600, y + 2180), (x + 600, y + 500), width=800, risers=8),
    ]
    landing = [(200, 2180), (2600, 2180), (2600, 3000), (200, 3000)]
    plan.stairs.append(stair(flights, [[(x + a, y + b) for a, b in landing]], name="up"))
    plan.materials = [Material(id="timber", name="Timber", color="#b98a57")]
    plan.finishes = Finishes(stair="timber")
    plan.roof = Roof(form="hip", pitch=30, overhang=400, thickness=200)
    assert list(validator("building-model.schema.json").iter_errors(dumped(plan))) == []
    building = build(plan)
    fixture = REPO / "apps" / "web" / "test" / "files" / "house.glb"
    write_glb(building, tmp_path / "house.glb")
    if os.environ.get("UPDATE_FIXTURES"):
        fixture.write_bytes((tmp_path / "house.glb").read_bytes())
    assert fixture.read_bytes() == (tmp_path / "house.glb").read_bytes()


def test_resolution_lists_missing_heights():
    result = dumped(resolve(model(house(), [opening("w", "o0", 1500, 1200, "window")])))
    assert [item["height"] for item in result["missing"]] == ["wall", "window_sill", "window_head"]
    assert resolution_errors(result) == []


@pytest.mark.parametrize("form", ["flat", "shed", "gable", "hip"])
def test_resolution_shows_the_roof(form):
    plan = model(house())
    plan.roof = Roof(form=form, overhang=500)
    plan.walls[1].roof_side = "slope"
    assert list(validator("building-model.schema.json").iter_errors(dumped(plan))) == []
    result = dumped(resolve(plan))
    assert len(result["roofs"]) == 1
    assert [item["code"] for item in result["issues"]] == ["roof_incomplete"]
    assert resolution_errors(result) == []


def resolution_errors(result: dict) -> list[str]:
    schema = validator("detection-result.schema.json").schema["properties"]["resolution"]
    return [error.message for error in Draft202012Validator(schema).iter_errors(result)]


def dumped(model) -> dict:
    return json.loads(model.model_dump_json())


def test_error_codes_exist_in_the_shared_definition():
    source = (SHARED / "src" / "schemas" / "api.ts").read_text()
    missing = [code for code in ErrorCode.__args__ if f'"{code}"' not in source]
    assert missing == []
