"""Pydantic mirror of packages/shared/src/schemas/ir.ts, which is the source of truth.

tests/test_contract.py validates real output against the JSON Schema generated from there.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION = "1.0.0"

Point = tuple[float, float]
Unit = Literal["mm", "cm", "dm", "m", "km", "in", "ft", "yd"]
LayerCategory = Literal[
    "wall",
    "door",
    "window",
    "column",
    "stair",
    "room",
    "furniture",
    "fixture",
    "slab",
    "roof",
    "structure",
    "services",
    "grid",
    "dimension",
    "text",
    "hatch",
    "site",
    "sheet",
]

MM_PER_UNIT: dict[Unit, float] = {
    "mm": 1.0,
    "cm": 10.0,
    "dm": 100.0,
    "m": 1000.0,
    "km": 1_000_000.0,
    "in": 25.4,
    "ft": 304.8,
    "yd": 914.4,
}


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Extents(Model):
    min: Point
    max: Point


class UnitCandidate(Model):
    unit: Unit
    width_m: float
    height_m: float
    plausible: bool


class Units(Model):
    value: Unit | None
    source: Literal["header", "inferred", "unknown"]
    insunits: int
    to_mm: float | None
    needs_confirmation: bool
    reason: str
    candidates: list[UnitCandidate]


class Layer(Model):
    name: str
    color: str
    linetype: str
    visible: bool
    locked: bool
    plot: bool
    entity_count: int
    category_hint: LayerCategory | None
    category_evidence: list[str]


class EntityBase(Model):
    id: str
    handle: str | None
    layer: str
    color: str | None
    parent: str | None
    duplicate_of: str | None = None


class Line(EntityBase):
    type: Literal["line"] = "line"
    start: Point
    end: Point


class Polyline(EntityBase):
    type: Literal["polyline"] = "polyline"
    coordinates: list[Point] = Field(min_length=2)
    bulges: list[float] | None
    width: float | None
    widths: list[tuple[float, float]] | None = None
    closed: bool
    closure: Literal["flag", "coincident", "open"]


class Arc(EntityBase):
    type: Literal["arc"] = "arc"
    center: Point
    radius: float = Field(gt=0)
    start_angle: float
    end_angle: float


class Circle(EntityBase):
    type: Literal["circle"] = "circle"
    center: Point
    radius: float = Field(gt=0)


class Ellipse(EntityBase):
    type: Literal["ellipse"] = "ellipse"
    center: Point
    major_axis: Point
    ratio: float = Field(gt=0)
    start_param: float
    end_param: float


class Spline(EntityBase):
    type: Literal["spline"] = "spline"
    coordinates: list[Point] = Field(min_length=2)
    degree: int
    closed: bool


class Text(EntityBase):
    type: Literal["text"] = "text"
    text: str
    position: Point
    height: float = Field(gt=0)
    rotation: float
    halign: Literal["left", "center", "right"]
    valign: Literal["baseline", "bottom", "middle", "top"]
    wrap_width: float | None = Field(gt=0)


class Hatch(EntityBase):
    type: Literal["hatch"] = "hatch"
    pattern: str
    solid: bool
    loops: list[list[Point]]


class Solid(EntityBase):
    type: Literal["solid"] = "solid"
    coordinates: list[Point] = Field(min_length=3, max_length=4)


class PointEntity(EntityBase):
    type: Literal["point"] = "point"
    position: Point


class Insert(EntityBase):
    type: Literal["insert"] = "insert"
    block: str
    position: Point
    rotation: float
    scale: Point
    attributes: dict[str, str]
    child_count: int = 0
    extents: Extents | None = None


class Dimension(EntityBase):
    type: Literal["dimension"] = "dimension"
    kind: Literal[
        "linear", "aligned", "angular", "diameter", "radius", "ordinate", "arc", "unknown"
    ]
    measurement: float | None
    text_override: str | None
    points: list[Point]
    child_count: int = 0


Entity = Annotated[
    Line
    | Polyline
    | Arc
    | Circle
    | Ellipse
    | Spline
    | Text
    | Hatch
    | Solid
    | PointEntity
    | Insert
    | Dimension,
    Field(discriminator="type"),
]

IssueCode = Literal[
    "units_unconfirmed",
    "duplicate_geometry",
    "overlapping_lines",
    "endpoint_gap",
    "open_outline",
    "self_intersecting",
    "invalid_geometry",
    "nonzero_elevation",
    "unsupported_entities",
    "proprietary_objects",
    "external_references",
    "file_repaired",
    "hidden_layers",
]


class Issue(Model):
    code: IssueCode
    severity: Literal["info", "warning", "error"]
    message: str
    count: int = Field(gt=0)
    entity_ids: list[str] = []
    locations: list[Point] = []


class Source(Model):
    format: Literal["dxf"] = "dxf"
    dxf_version: str
    release: str
    encoding: str
    recovered: bool


class Tolerances(Model):
    coincidence: float = Field(gt=0)
    gap: float = Field(gt=0)
    flattening_ratio: float = Field(gt=0)


class Stats(Model):
    entities: dict[str, int]
    source_entities: dict[str, int]
    skipped: dict[str, int]


class DrawingIR(Model):
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    source: Source
    units: Units
    extents: Extents | None
    tolerances: Tolerances
    layers: list[Layer]
    entities: list[Entity]
    issues: list[Issue]
    stats: Stats


class IssueCounts(Model):
    info: int
    warning: int
    error: int


class DrawingSummary(Model):
    schema_version: str
    release: str
    units: Units
    extents: Extents | None
    entity_count: int
    layer_count: int
    issue_counts: IssueCounts
    duration_ms: int
