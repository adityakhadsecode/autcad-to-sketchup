"""Real output must satisfy the JSON Schemas generated from the TypeScript definitions."""

import json

import pytest
from jsonschema import Draft202012Validator

from app.detection.detect import detect
from app.errors import ErrorCode
from app.geometry.plan import resolve
from app.job import COMMANDS
from app.pipeline import parse_drawing, summarize
from app.schemas.model import DetectionOptions, Heights
from tests.conftest import REPO, SAMPLES
from tests.test_plan import house, model, opening, wall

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


def test_resolution_lists_missing_heights():
    result = dumped(resolve(model(house(), [opening("w", "o0", 1500, 1200, "window")])))
    assert [item["height"] for item in result["missing"]] == ["wall", "window_sill", "window_head"]
    schema = validator("detection-result.schema.json").schema["properties"]["resolution"]
    assert list(Draft202012Validator(schema).iter_errors(result)) == []


def dumped(model) -> dict:
    return json.loads(model.model_dump_json())


def test_error_codes_exist_in_the_shared_definition():
    source = (SHARED / "src" / "schemas" / "api.ts").read_text()
    missing = [code for code in ErrorCode.__args__ if f'"{code}"' not in source]
    assert missing == []
